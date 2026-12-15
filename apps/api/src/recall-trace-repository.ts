import { sqliteTransaction, withPostgresTenantTransaction, type PostgresConnectionPool } from '@squirrel/db';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DomainError, formatQuantity } from '@squirrel/domain';

type Row = Record<string, unknown>;

export class AmbiguousTraceSerial extends DomainError {
  readonly #options:readonly string[];
  constructor(options:string[]) {
    super('AMBIGUOUS_RECALL_TRACE_SERIAL','This serial number belongs to more than one product. Enter its SKU to select the correct unit.',409);
    this.#options=options;
  }
  get options() { return this.#options; }
}

export type RecallTraceQuery = {
  sku?: string;
  lotCode?: string;
  serialNumber?: string;
  cursor?: string;
  limit?: number;
};

export type RecallTrace = {
  selector: 'lot' | 'serial';
  product: { id: string; sku: string; name: string; uom: string; trackingMode: 'none' | 'lot' | 'serial' };
  lot: { id: string; lotCode: string; expiryDate: string | null; expired: boolean };
  stock: Array<{
    warehouseId: string; warehouseCode: string; warehouseName: string;
    locationId: string; locationCode: string; locationName: string; locationKind: string;
    onHand: string; reserved: string; pendingInspection: string; available: string;
  }>;
  stockTotals: { onHand: string; reserved: string; pendingInspection: string; available: string };
  serial: null | {
    serialNumber: string; state: 'in_stock' | 'reserved' | 'pending_inspection' | 'shipped' | 'counted_out' | 'out_of_stock' | 'outside_scope' | 'unknown';
    currentWarehouseCode: string | null; currentLocationCode: string | null;
    latestMovementKind: string | null; latestMovementAt: string | null; qualityStatus: string | null;
    reservationOrderNumber: string | null;
  };
  totalEvents: number;
  events: Array<{
    id: string; kind: string; quantity: string; reason: string; reference: string | null; createdAt: string;
    sourceWarehouseCode: string | null; sourceLocationCode: string | null;
    destinationWarehouseCode: string | null; destinationLocationCode: string | null;
    purchaseOrderNumber: string | null; supplierName: string | null;
    customerOrderNumber: string | null; customerName: string | null;
    returnReason: string | null; qualityStatus: string | null; serialCount: number;
  }>;
  nextCursor: string | null;
};

type Cursor = {
  createdAt: string; id: string; tenantId: string; selector: 'lot' | 'serial'; targetId: string; warehouseScopeHash: string;
};

function businessDate(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([
    cursor.createdAt, cursor.id, cursor.tenantId, cursor.selector, cursor.targetId, cursor.warehouseScopeHash,
  ]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): Cursor | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 6
      || typeof parsed[0] !== 'string' || parsed[0].length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/.test(parsed[0]) || !Number.isFinite(Date.parse(parsed[0]))
      || new Date(parsed[0]).toISOString().slice(0, 23) !== parsed[0].slice(0, 23)
      || parsed[0].startsWith('0000-')
      || typeof parsed[1] !== 'string' || parsed[1].length < 1 || parsed[1].length > 80 || parsed[1].includes('\u0000')
      || typeof parsed[2] !== 'string' || parsed[2].length < 1 || parsed[2].length > 200
      || (parsed[3] !== 'lot' && parsed[3] !== 'serial')
      || typeof parsed[4] !== 'string' || parsed[4].length < 1 || parsed[4].length > 80
      || typeof parsed[5] !== 'string' || !/^[a-f0-9]{64}$/.test(parsed[5])) {
      throw new Error('shape');
    }
    return {
      createdAt: parsed[0], id: parsed[1], tenantId: parsed[2], selector: parsed[3],
      targetId: parsed[4], warehouseScopeHash: parsed[5],
    };
  } catch {
    throw new DomainError('INVALID_RECALL_TRACE_CURSOR', 'The trace cursor is invalid. Reload the trace before continuing.', 400);
  }
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function authorizedMovementPredicate(): string {
  return `((m.kind = 'transfer'
      AND EXISTS (SELECT 1 FROM allowed_warehouses allowed_src WHERE allowed_src.id = src.warehouse_id)
      AND EXISTS (SELECT 1 FROM allowed_warehouses allowed_dst WHERE allowed_dst.id = dst.warehouse_id))
    OR (m.kind <> 'transfer'
      AND (EXISTS (SELECT 1 FROM allowed_warehouses allowed_src WHERE allowed_src.id = src.warehouse_id)
        OR EXISTS (SELECT 1 FROM allowed_warehouses allowed_dst WHERE allowed_dst.id = dst.warehouse_id))))`;
}

export interface RecallTraceRepository {
  getTrace(tenantId: string, warehouseIds: string[], query: RecallTraceQuery): Promise<RecallTrace>;
}

type Binding = string | number;
type QueryRows = (sql: string, values: Binding[]) => Promise<Row[]>;

export class SqliteRecallTraceRepository implements RecallTraceRepository {
  constructor(private readonly db: DatabaseSync) {}

  getTrace(tenantId: string, warehouseIds: string[], query: RecallTraceQuery) {
    return sqliteTransaction(this.db, () => new TraceReader('sqlite', async (sql, values) =>
      this.db.prepare(sql).all(...values) as Row[]).getTrace(tenantId, warehouseIds, query), 'read-snapshot');
  }
}

export class PostgresRecallTraceRepository implements RecallTraceRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  getTrace(tenantId: string, warehouseIds: string[], query: RecallTraceQuery) {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      await client.query('SET LOCAL search_path = pg_catalog, public, pg_temp');
      return new TraceReader('postgres', async (sql, values) => {
        // These fixed trace queries use ? only for parameter slots. Values are always bound separately.
        let index = 0;
        const statement = sql.replaceAll('?', () => '$' + (++index));
        return (await client.query(statement, values) as { rows: Row[] }).rows;
      }).getTrace(tenantId, warehouseIds, query);
    }, 'read-snapshot');
  }
}

class TraceReader {
  private readonly allowedCte: string;
  private readonly expiry: string;
  private readonly movementTime: string;

  constructor(driver: 'sqlite' | 'postgres', private readonly rows: QueryRows) {
    this.allowedCte = driver === 'postgres'
      ? 'WITH allowed_warehouses(id) AS (SELECT jsonb_array_elements_text(?::jsonb))'
      : 'WITH allowed_warehouses(id) AS (SELECT value FROM json_each(?))';
    this.expiry = driver === 'postgres' ? "to_char(lot.expiry_date,'YYYY-MM-DD')" : 'lot.expiry_date';
    // Preserve microseconds at page boundaries, including movements created by the database clock.
    this.movementTime = driver === 'postgres'
      ? `to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` : 'm.created_at';
  }

  private async first(sql: string, values: Binding[]) {
    return (await this.rows(sql, values))[0];
  }

  async getTrace(tenantId: string, warehouseIds: string[], query: RecallTraceQuery): Promise<RecallTrace> {
    const serialQuery = typeof query.serialNumber === 'string' && query.serialNumber.trim() !== '';
    const skuQuery = typeof query.sku === 'string' && query.sku.trim() !== '';
    const lotCodeQuery = typeof query.lotCode === 'string' && query.lotCode.trim() !== '';
    const lotQuery = skuQuery && lotCodeQuery && !serialQuery;
    if ((query.serialNumber !== undefined && !serialQuery)
      || (serialQuery && query.lotCode !== undefined)
      || (serialQuery && query.sku !== undefined && !skuQuery)
      || (!serialQuery && !lotQuery)) {
      throw new DomainError('INVALID_RECALL_TRACE_QUERY', 'Search by SKU plus lot code, or by serial number with an optional SKU.', 400);
    }
    if (!warehouseIds.length) throw new DomainError('RECALL_TRACE_NOT_FOUND', 'No trace evidence is available in your viewable warehouses.', 404);
    const pageSize = query.limit ?? 50;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new DomainError('INVALID_RECALL_TRACE_LIMIT', 'Trace page size must be between 1 and 100.', 400);
    }
    let serialId: string | null = null;
    let serialNumber: string | null = null;
    let productId: string;
    let productSku: string;
    let productName: string;
    let productUom: string;
    let trackingMode: RecallTrace['product']['trackingMode'];
    let lotId: string;
    let lotCode: string;
    let expiryDate: string | null;

    if (serialQuery) {
      const inputSerial = query.serialNumber!.trim();
      const serialSku = query.sku?.trim().toUpperCase();
      if (inputSerial.length > 120 || /[\u0000-\u001f\u007f]/.test(inputSerial)) {
        throw new DomainError('INVALID_RECALL_TRACE_SERIAL', 'Serial number must contain 1 to 120 printable characters.', 400);
      }
      if (serialSku && (serialSku.length > 48 || /[\u0000-\u001f\u007f]/.test(serialSku))) {
        throw new DomainError('INVALID_RECALL_TRACE_SELECTOR', 'SKU must contain at most 48 printable characters.', 400);
      }
      const rows = await this.rows(`${this.allowedCte}
        SELECT serial.id AS serial_id, serial.serial_number, product.id AS product_id,
          product.sku, product.name AS product_name, product.uom, product.tracking_mode, lot.id AS lot_id,
          lot.lot_code, ${this.expiry} AS expiry_date
        FROM serial_units serial
        JOIN products product ON product.tenant_id = serial.tenant_id AND product.id = serial.product_id
        JOIN lots lot ON lot.tenant_id = serial.tenant_id AND lot.id = serial.lot_id
        WHERE serial.tenant_id = ? AND serial.serial_key = ? ${serialSku ? 'AND product.sku = ?' : ''}
          AND EXISTS (
            SELECT 1 FROM movement_serial_units serial_link
            JOIN inventory_movements m ON m.tenant_id = serial_link.tenant_id
              AND m.id = serial_link.movement_id
            LEFT JOIN locations src ON src.tenant_id = m.tenant_id
              AND src.id = m.source_location_id
            LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id
              AND dst.id = m.destination_location_id
            WHERE serial_link.tenant_id = serial.tenant_id AND serial_link.serial_unit_id = serial.id
              AND m.product_id = serial.product_id AND m.lot_id = serial.lot_id
              AND ${authorizedMovementPredicate()}
          )
        ORDER BY product.sku,serial.id LIMIT 6`, [JSON.stringify(warehouseIds), tenantId, inputSerial.toUpperCase(), ...(serialSku ? [serialSku] : [])]);
      if (!rows.length) throw new DomainError('RECALL_TRACE_NOT_FOUND', 'No trace evidence was found for that serial number.', 404);
      if (rows.length > 1) {
        throw new AmbiguousTraceSerial(rows.map(row=>String(row.sku)));
      }
      const row = rows[0]!;
      serialId = String(row.serial_id);
      serialNumber = String(row.serial_number);
      productId = String(row.product_id);
      productSku = String(row.sku);
      productName = String(row.product_name);
      productUom = String(row.uom);
      trackingMode = String(row.tracking_mode) as RecallTrace['product']['trackingMode'];
      lotId = String(row.lot_id);
      lotCode = String(row.lot_code);
      expiryDate = nullableText(row.expiry_date);
    } else {
      const sku = query.sku!.trim().toUpperCase();
      const searchedLotCode = query.lotCode!.trim().toUpperCase();
      if (sku.length > 48 || searchedLotCode.length > 64
        || /[\u0000-\u001f\u007f]/.test(sku) || /[\u0000-\u001f\u007f]/.test(searchedLotCode)) {
        throw new DomainError('INVALID_RECALL_TRACE_SELECTOR', 'SKU and lot code must be printable; SKU is limited to 48 characters and lot code to 64.', 400);
      }
      // Apply warehouse scope before returning lot metadata, including lots whose
      // only visible evidence is a current balance or a historical movement.
      const row = await this.first(`${this.allowedCte}
        SELECT product.id AS product_id, product.sku, product.name AS product_name,
          product.uom, product.tracking_mode, lot.id AS lot_id, lot.lot_code, ${this.expiry} AS expiry_date
        FROM products product JOIN lots lot ON lot.tenant_id = product.tenant_id AND lot.product_id = product.id
        WHERE product.tenant_id = ? AND product.sku = ? AND lot.lot_code = ?
          AND (EXISTS (
            SELECT 1 FROM lot_balances lb
            JOIN locations loc ON loc.tenant_id = lb.tenant_id AND loc.id = lb.location_id
            JOIN allowed_warehouses allowed ON allowed.id = loc.warehouse_id
            WHERE lb.tenant_id = lot.tenant_id AND lb.product_id = product.id AND lb.lot_id = lot.id
              AND (lb.on_hand_milli > 0 OR lb.reserved_milli > 0)
          ) OR EXISTS (
            SELECT 1 FROM inventory_movements m
            LEFT JOIN locations src ON src.tenant_id = m.tenant_id AND src.id = m.source_location_id
            LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id AND dst.id = m.destination_location_id
            WHERE m.tenant_id = lot.tenant_id AND m.product_id = product.id AND m.lot_id = lot.id
              AND ${authorizedMovementPredicate()}
          ))`, [JSON.stringify(warehouseIds), tenantId, sku, searchedLotCode]);
      if (!row) throw new DomainError('RECALL_TRACE_NOT_FOUND', 'No trace evidence was found in your viewable warehouses.', 404);
      productId = String(row.product_id);
      productSku = String(row.sku);
      productName = String(row.product_name);
      productUom = String(row.uom);
      trackingMode = String(row.tracking_mode) as RecallTrace['product']['trackingMode'];
      lotId = String(row.lot_id);
      lotCode = String(row.lot_code);
      expiryDate = nullableText(row.expiry_date);
    }

    const selector = serialId ? 'serial' : 'lot';
    const targetId = serialId ?? lotId;
    const warehouseScopeHash = createHash('sha256').update([...new Set(warehouseIds)].sort().join('\u0000')).digest('hex');
    const today = businessDate();
    const expired = expiryDate !== null && expiryDate < today;
    const stocks = await this.rows(`${this.allowedCte}
      SELECT lb.location_id, location.code AS location_code, location.name AS location_name, location.kind AS location_kind,
        location.warehouse_id, warehouse.code AS warehouse_code, warehouse.name AS warehouse_name,
        lb.on_hand_milli, lb.reserved_milli, COALESCE(qc.pending_milli, 0) AS pending_milli
      FROM lot_balances lb
      JOIN locations location ON location.tenant_id = lb.tenant_id AND location.id = lb.location_id
      JOIN warehouses warehouse ON warehouse.tenant_id = location.tenant_id AND warehouse.id = location.warehouse_id
      LEFT JOIN (
        SELECT tenant_id, product_id, lot_id, receipt_location_id, SUM(pending_milli) AS pending_milli
        FROM quality_inspections WHERE tenant_id = ? AND product_id = ? AND lot_id = ? AND pending_milli > 0
        GROUP BY tenant_id, product_id, lot_id, receipt_location_id
      ) qc ON qc.tenant_id = lb.tenant_id AND qc.product_id = lb.product_id AND qc.lot_id = lb.lot_id
        AND qc.receipt_location_id = lb.location_id
      WHERE lb.tenant_id = ? AND lb.product_id = ? AND lb.lot_id = ?
        AND EXISTS (SELECT 1 FROM allowed_warehouses allowed WHERE allowed.id = warehouse.id)
        AND (lb.on_hand_milli > 0 OR lb.reserved_milli > 0)
      ORDER BY warehouse.code, location.code`, [JSON.stringify(warehouseIds), tenantId, productId, lotId, tenantId, productId, lotId]);
    const stock = stocks.map((row) => {
      const onHand = Number(row.on_hand_milli);
      const reserved = Number(row.reserved_milli);
      const pendingInspection = Number(row.pending_milli);
      const locationKind = String(row.location_kind);
      const available = expired || (locationKind !== 'storage' && locationKind !== 'pick-face')
        ? 0 : Math.max(0, onHand - reserved - pendingInspection);
      return {
        warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code), warehouseName: String(row.warehouse_name),
        locationId: String(row.location_id), locationCode: String(row.location_code), locationName: String(row.location_name), locationKind,
        onHand: formatQuantity(onHand), reserved: formatQuantity(reserved), pendingInspection: formatQuantity(pendingInspection),
        available: formatQuantity(available),
      };
    });
    const stockTotals = {
      onHand: formatQuantity(stocks.reduce((sum, row) => sum + Number(row.on_hand_milli), 0)),
      reserved: formatQuantity(stocks.reduce((sum, row) => sum + Number(row.reserved_milli), 0)),
      pendingInspection: formatQuantity(stocks.reduce((sum, row) => sum + Number(row.pending_milli), 0)),
      available: formatQuantity(stocks.reduce((sum, row) => {
        const locationKind = String(row.location_kind);
        if (expired || (locationKind !== 'storage' && locationKind !== 'pick-face')) return sum;
        return sum + Math.max(0, Number(row.on_hand_milli) - Number(row.reserved_milli) - Number(row.pending_milli));
      }, 0)),
    };

    let serial: RecallTrace['serial'] = null;
    if (serialId && serialNumber) serial = await this.readSerialState(tenantId, warehouseIds, serialId, serialNumber);

    const visibility = authorizedMovementPredicate();
    const serialPredicate = serialId
      ? 'AND EXISTS (SELECT 1 FROM movement_serial_units serial_link WHERE serial_link.tenant_id = m.tenant_id AND serial_link.movement_id = m.id AND serial_link.serial_unit_id = ?)'
      : '';
    const countParams: Array<string | number> = [JSON.stringify(warehouseIds), tenantId, productId, lotId, ...(serialId ? [serialId] : [])];
    const totalEvents = Number((await this.first(`${this.allowedCte}
      SELECT COUNT(*) AS count
      FROM inventory_movements m
      LEFT JOIN locations src ON src.tenant_id = m.tenant_id AND src.id = m.source_location_id
      LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id AND dst.id = m.destination_location_id
      WHERE m.tenant_id = ? AND m.product_id = ? AND m.lot_id = ? AND ${visibility} ${serialPredicate}`, countParams))!.count);
    if (totalEvents === 0 && stock.length === 0) {
      throw new DomainError('RECALL_TRACE_NOT_FOUND', 'No trace evidence was found in your viewable warehouses.', 404);
    }

    const cursor = decodeCursor(query.cursor);
    if (cursor && (cursor.tenantId !== tenantId || cursor.selector !== selector || cursor.targetId !== targetId
      || cursor.warehouseScopeHash !== warehouseScopeHash)) {
      throw new DomainError('INVALID_RECALL_TRACE_CURSOR', 'The trace cursor belongs to a different search or warehouse scope.', 400);
    }

    const cursorFilter = cursor ? 'AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))' : '';
    const eventParams: Array<string | number> = [...countParams,
      ...(cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : []), pageSize + 1];
    const eventRows = await this.rows(`${this.allowedCte}
      SELECT m.id, m.kind, m.quantity_milli, m.reason, m.reference, ${this.movementTime} AS created_at,
        src.code AS source_location_code, source_warehouse.code AS source_warehouse_code,
        dst.code AS destination_location_code, destination_warehouse.code AS destination_warehouse_code,
        receipt_order.order_number AS purchase_order_number, supplier.name AS supplier_name,
        customer_order.order_number AS customer_order_number, customer_order.customer_name,
        returned.reason AS return_reason, inspection.status AS quality_status,
        (SELECT COUNT(*) FROM movement_serial_units serial_link
          WHERE serial_link.tenant_id = m.tenant_id AND serial_link.movement_id = m.id) AS serial_count
      FROM inventory_movements m
      LEFT JOIN locations src ON src.tenant_id = m.tenant_id AND src.id = m.source_location_id
      LEFT JOIN warehouses source_warehouse ON source_warehouse.tenant_id = src.tenant_id AND source_warehouse.id = src.warehouse_id
      LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id AND dst.id = m.destination_location_id
      LEFT JOIN warehouses destination_warehouse ON destination_warehouse.tenant_id = dst.tenant_id AND destination_warehouse.id = dst.warehouse_id
      LEFT JOIN purchase_receipt_lines receipt ON receipt.tenant_id = m.tenant_id AND receipt.inventory_movement_id = m.id
      LEFT JOIN purchase_orders receipt_order ON receipt_order.tenant_id = receipt.tenant_id AND receipt_order.id = receipt.purchase_order_id
      LEFT JOIN suppliers supplier ON supplier.tenant_id = receipt_order.tenant_id AND supplier.id = receipt_order.supplier_id
      LEFT JOIN orders customer_order ON customer_order.tenant_id = m.tenant_id AND customer_order.order_number = m.reference
        AND ((m.kind = 'shipment' AND customer_order.warehouse_id = src.warehouse_id)
          OR (m.kind = 'receipt' AND EXISTS (SELECT 1 FROM customer_return_receipts cr
            WHERE cr.tenant_id = m.tenant_id AND cr.inventory_movement_id = m.id AND cr.order_id = customer_order.id)))
      LEFT JOIN customer_return_receipts returned ON returned.tenant_id = m.tenant_id AND returned.inventory_movement_id = m.id
      LEFT JOIN quality_inspections inspection ON inspection.tenant_id = m.tenant_id AND inspection.inventory_movement_id = m.id
      WHERE m.tenant_id = ? AND m.product_id = ? AND m.lot_id = ? AND ${visibility} ${serialPredicate} ${cursorFilter}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ?`, eventParams);
    const hasMore = eventRows.length > pageSize;
    const pageRows = hasMore ? eventRows.slice(0, pageSize) : eventRows;
    const events = pageRows.map((row) => ({
      id: String(row.id), kind: String(row.kind), quantity: formatQuantity(serialId ? 1_000 : Number(row.quantity_milli)),
      reason: String(row.reason), reference: nullableText(row.reference), createdAt: String(row.created_at),
      sourceWarehouseCode: nullableText(row.source_warehouse_code), sourceLocationCode: nullableText(row.source_location_code),
      destinationWarehouseCode: nullableText(row.destination_warehouse_code), destinationLocationCode: nullableText(row.destination_location_code),
      purchaseOrderNumber: nullableText(row.purchase_order_number), supplierName: nullableText(row.supplier_name),
      customerOrderNumber: nullableText(row.customer_order_number), customerName: nullableText(row.customer_name),
      returnReason: nullableText(row.return_reason), qualityStatus: nullableText(row.quality_status), serialCount: Number(row.serial_count),
    }));
    const last = hasMore ? pageRows.at(-1) : undefined;
    return {
      selector,
      product: { id: productId, sku: productSku, name: productName, uom: productUom, trackingMode },
      lot: { id: lotId, lotCode, expiryDate, expired }, stock, stockTotals, serial,
      totalEvents, events, nextCursor: last ? encodeCursor({
        createdAt: String(last.created_at), id: String(last.id), tenantId, selector, targetId, warehouseScopeHash,
      }) : null,
    };
  }

  private async readSerialState(tenantId: string, warehouseIds: string[], serialId: string, serialNumber: string): Promise<NonNullable<RecallTrace['serial']>> {
    const latest = await this.first(`SELECT m.id, m.kind, ${this.movementTime} AS created_at, m.source_location_id, m.destination_location_id,
        source_warehouse.id AS source_warehouse_id, source_location.code AS source_location_code, source_warehouse.code AS source_warehouse_code,
        destination_warehouse.id AS destination_warehouse_id, destination_location.code AS destination_location_code, destination_warehouse.code AS destination_warehouse_code
      FROM movement_serial_units link
      JOIN inventory_movements m ON m.tenant_id = link.tenant_id AND m.id = link.movement_id
      LEFT JOIN locations source_location ON source_location.tenant_id = m.tenant_id AND source_location.id = m.source_location_id
      LEFT JOIN warehouses source_warehouse ON source_warehouse.tenant_id = source_location.tenant_id AND source_warehouse.id = source_location.warehouse_id
      LEFT JOIN locations destination_location ON destination_location.tenant_id = m.tenant_id AND destination_location.id = m.destination_location_id
      LEFT JOIN warehouses destination_warehouse ON destination_warehouse.tenant_id = destination_location.tenant_id AND destination_warehouse.id = destination_location.warehouse_id
      WHERE link.tenant_id = ? AND link.serial_unit_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 1`, [tenantId, serialId]);
    const visible = latest && (String(latest.kind) === 'transfer'
      ? warehouseIds.includes(String(latest.source_warehouse_id)) && warehouseIds.includes(String(latest.destination_warehouse_id))
      : warehouseIds.includes(String(latest.source_warehouse_id)) || warehouseIds.includes(String(latest.destination_warehouse_id)));
    if (latest && !visible) return { serialNumber, state: 'outside_scope', currentWarehouseCode: null, currentLocationCode: null,
      latestMovementKind: null, latestMovementAt: null, qualityStatus: null, reservationOrderNumber: null };

    const inspection = await this.first(`${this.allowedCte}
      SELECT inspection_serial.status
      FROM quality_inspection_serial_units inspection_serial
      JOIN quality_inspections inspection ON inspection.tenant_id = inspection_serial.tenant_id
        AND inspection.id = inspection_serial.quality_inspection_id
      LEFT JOIN locations receiving ON receiving.tenant_id = inspection.tenant_id AND receiving.id = inspection.receipt_location_id
      LEFT JOIN locations quarantine ON quarantine.tenant_id = inspection.tenant_id AND quarantine.id = inspection.quarantine_location_id
      WHERE inspection_serial.tenant_id = ? AND inspection_serial.serial_unit_id = ?
        AND (EXISTS (SELECT 1 FROM allowed_warehouses allowed WHERE allowed.id = receiving.warehouse_id)
          OR EXISTS (SELECT 1 FROM allowed_warehouses allowed WHERE allowed.id = quarantine.warehouse_id))
      ORDER BY inspection.updated_at DESC, inspection.id DESC LIMIT 1`, [JSON.stringify(warehouseIds), tenantId, serialId]);
    const reservation = await this.first(`${this.allowedCte}
      SELECT orders.order_number, location.code AS location_code, warehouse.code AS warehouse_code
      FROM reservation_serial_units serial_reservation
      JOIN reservations reservation ON reservation.tenant_id = serial_reservation.tenant_id AND reservation.id = serial_reservation.reservation_id
      JOIN order_lines line ON line.tenant_id = reservation.tenant_id AND line.id = reservation.order_line_id
      JOIN orders ON orders.tenant_id = line.tenant_id AND orders.id = line.order_id
      JOIN locations location ON location.tenant_id = reservation.tenant_id AND location.id = reservation.location_id
      JOIN warehouses warehouse ON warehouse.tenant_id = location.tenant_id AND warehouse.id = location.warehouse_id
      WHERE serial_reservation.tenant_id = ? AND serial_reservation.serial_unit_id = ? AND serial_reservation.status = 'active'
        AND EXISTS (SELECT 1 FROM allowed_warehouses allowed WHERE allowed.id = warehouse.id)
      LIMIT 1`, [JSON.stringify(warehouseIds), tenantId, serialId]);

    const destinationLocationId = nullableText(latest?.destination_location_id);
    const kind = nullableText(latest?.kind);
    let state: NonNullable<RecallTrace['serial']>['state'] = !latest ? 'unknown'
      : destinationLocationId ? 'in_stock'
        : kind === 'shipment' ? 'shipped' : kind === 'count_adjustment' ? 'counted_out' : 'out_of_stock';
    if (reservation) state = 'reserved';
    else if (state === 'in_stock' && inspection && String(inspection.status) === 'pending') state = 'pending_inspection';
    return {
      serialNumber, state,
      currentWarehouseCode: destinationLocationId ? nullableText(latest?.destination_warehouse_code) : null,
      currentLocationCode: destinationLocationId ? nullableText(latest?.destination_location_code) : null,
      latestMovementKind: kind, latestMovementAt: nullableText(latest?.created_at),
      qualityStatus: nullableText(inspection?.status), reservationOrderNumber: nullableText(reservation?.order_number),
    };
  }
}
