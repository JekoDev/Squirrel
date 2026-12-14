import { salesSql } from './sales-report.ts';
import { valuationSql } from './valuation.ts';
import { readTaxProfile } from './tax-profile.ts';
import type { DatabaseSync } from 'node:sqlite';
import { formatQuantity, lineNetMinor, parseQuantity, taxMinor } from '@squirrel/domain';

export type InventoryReadRow = Record<string, unknown>;
export type DashboardCounts = {
  customerCount: number;
  openOrderCount: number;
  openPurchaseOrderCount: number;
  pendingQualityCount: number;
  warehouseCount: number;
};
export type AdminDashboardSummary = DashboardCounts & {
  productCount: number;
  onHand: string;
  reserved: string;
  lowStockCount: number;
  updatedAt: string;
};
export type ReplenishmentSuggestion = {
  productId: string;
  sku: string;
  productName: string;
  uom: string;
  available: string;
  incoming: string;
  reorderPoint: string;
  safetyStock: string;
  maxStock: string | null;
  targetQuantity: string;
  suggestedQuantity: string;
  supplierId: string | null;
  supplierName: string | null;
  supplierSku: string | null;
  orderQuantity: string | null;
};
export type MovementReportQuery = {
  tenantId: string;
  start: string;
  endExclusive: string;
  warehouseIds: readonly string[];
  warehouseId?: string;
};
export type CapacityReportQuery = {
  tenantId: string;
  warehouseIds: readonly string[];
  warehouseId?: string;
};
export type ValuationQuery = Pick<CapacityReportQuery,'tenantId'|'warehouseIds'> & { endExclusive?:string };

/** Async port for the inventory projection used by dashboard, reports and Brain. */
export interface InventoryReadRepository {
  listOrders(tenantId: string, exactOrderNumber?: string, warehouseIds?: readonly string[]): Promise<InventoryReadRow[]>;
  listMovements(tenantId: string, warehouseIds: readonly string[], limit?: number): Promise<InventoryReadRow[]>;
  getSalesReportRows(query: MovementReportQuery): Promise<InventoryReadRow[]>;
  getValuationRows(query: ValuationQuery): Promise<InventoryReadRow[]>;
  getMovementReportRows(query: MovementReportQuery): Promise<InventoryReadRow[]>;
  getCapacityReportRows(query: CapacityReportQuery): Promise<InventoryReadRow[]>;
  listInventory(tenantId: string, businessDate: string, warehouseIds?: readonly string[]): Promise<InventoryReadRow[]>;
  getDashboardCounts(tenantId: string, warehouseIds?: readonly string[]): Promise<DashboardCounts>;
  getAdminDashboard(tenantId: string, businessDate: string, updatedAt: string): Promise<AdminDashboardSummary>;
  getReplenishmentSuggestions(
    tenantId: string,
    inventory: readonly InventoryReadRow[],
    warehouseIds?: readonly string[],
  ): Promise<{ count: number; items: ReplenishmentSuggestion[] }>;
}

export type StockReadRepository = InventoryReadRepository & {
  withSnapshot?<T>(tenantId: string, work: (reader: StockReadRepository) => Promise<T>): Promise<T>;
};

import {readNote} from './context-note.ts';
import { handlingFor } from '../../../packages/domain/src/handling.ts';

export function projectInventory(rows: InventoryReadRow[], lotRows: InventoryReadRow[], businessDate: string) {
  const lotsByPosition = new Map<string, InventoryReadRow[]>();
  for (const lot of lotRows) {
    const key = `${String(lot.product_id)}\u0000${String(lot.location_id)}`;
    const items = lotsByPosition.get(key) ?? [];
    items.push(lot);
    lotsByPosition.set(key, items);
  }
  return rows.map((row) => {
    const lotDetails = (lotsByPosition.get(`${String(row.product_id)}\u0000${String(row.location_id)}`) ?? []).map((lot) => {
      const expired = typeof lot.expiry_date === 'string' && lot.expiry_date < businessDate;
      const pendingInspection = Number(lot.pending_milli);
      const locationBlocksAvailability = row.location_kind === 'quarantine' || row.location_kind === 'shipping';
      const available = expired || locationBlocksAvailability
        ? 0 : Number(lot.on_hand_milli) - Number(lot.reserved_milli) - pendingInspection;
      return {
        id: lot.lot_id, lotCode: lot.lot_code, expiryDate: lot.expiry_date, ...handlingFor(lot), note:readNote(lot.context_note),
        onHand: formatQuantity(Number(lot.on_hand_milli)), reserved: formatQuantity(Number(lot.reserved_milli)),
        version: Number(lot.version),
        pendingInspection: formatQuantity(pendingInspection), available: formatQuantity(Math.max(0, available)), expired,
      };
    });
    const pickableLocation = row.location_kind === 'storage' || row.location_kind === 'pick-face';
    const available = pickableLocation
      ? lotDetails.filter((lot) => !lot.expired).reduce((sum, lot) => sum + parseQuantity(String(lot.available), { allowZero: true }), 0)
      : 0;
    return {
      productId: row.product_id, sku: row.sku, productName: row.product_name, category: row.category, uom: row.uom, ...handlingFor(row),
      productNote:readNote(row.product_note), locationNote:readNote(row.location_note),
      reorderPoint: formatQuantity(Number(row.reorder_point_milli)),
      safetyStock: formatQuantity(Number(row.safety_stock_milli)),
      stockTarget: formatQuantity(Number(row.reorder_point_milli) + Number(row.safety_stock_milli)),
      locationId: row.location_id,
      locationCode: row.location_code, locationName: row.location_name, locationKind: row.location_kind,
      warehouseId: row.warehouse_id, warehouseCode: row.warehouse_code,
      onHand: formatQuantity(Number(row.on_hand_milli)), reserved: formatQuantity(Number(row.reserved_milli)),
      available: formatQuantity(available), lots: lotDetails,
    };
  });
}

export function projectReplenishment(inventory: readonly InventoryReadRow[], warehouseIds: readonly string[] | undefined,
  productRows: InventoryReadRow[], inboundRows: InventoryReadRow[], supplierRows: InventoryReadRow[]) {
  const totals = new Map<string, { available: number; pendingInspection: number; receivingReady: number }>();
  const allowedWarehouses = warehouseIds ? new Set(warehouseIds) : undefined;
  for (const row of inventory) {
    if (allowedWarehouses && (typeof row.warehouseId !== 'string' || !allowedWarehouses.has(row.warehouseId))) continue;
    const productId = String(row.productId);
    const total = totals.get(productId) ?? { available: 0, pendingInspection: 0, receivingReady: 0 };
    total.available += parseQuantity(String(row.available), { allowZero: true });
    if (Array.isArray(row.lots)) {
      for (const lot of row.lots as InventoryReadRow[]) {
        total.pendingInspection += parseQuantity(String(lot.pendingInspection ?? '0'), { allowZero: true });
        if (row.locationKind === 'receiving') {
          total.receivingReady += parseQuantity(String(lot.available ?? '0'), { allowZero: true });
        }
      }
    }
    totals.set(productId, total);
  }

  const outstandingByProduct = new Map(inboundRows.map((row) => [String(row.product_id), Number(row.outstanding_milli)]));

  const offersByProduct = new Map<string, InventoryReadRow[]>();
  for (const offer of supplierRows) {
    const productId = String(offer.product_id);
    const offers = offersByProduct.get(productId) ?? [];
    offers.push(offer);
    offersByProduct.set(productId, offers);
  }

  const suggestions: Array<ReplenishmentSuggestion & { deficitMilli: number }> = [];
  for (const product of productRows) {
    const productId = String(product.id);
    const reorderPoint = Number(product.reorder_point_milli);
    const safetyStock = Number(product.safety_stock_milli);
    const minimumTarget = reorderPoint + safetyStock;
    const maxStock = product.max_stock_milli === null ? null : Number(product.max_stock_milli);
    const targetQuantity = maxStock ?? minimumTarget;
    const stock = totals.get(productId) ?? { available: 0, pendingInspection: 0, receivingReady: 0 };
    const incoming = stock.pendingInspection + stock.receivingReady + (outstandingByProduct.get(productId) ?? 0);
    const projectedStock = stock.available + incoming;
    const deficitMilli = projectedStock < minimumTarget ? Math.max(0, targetQuantity - projectedStock) : 0;
    if (deficitMilli === 0) continue;
    const offers = offersByProduct.get(productId) ?? [];
    const selectedOffer = offers.find((offer) => Number(offer.preferred) === 1)
      ?? (offers.length === 1 ? offers[0] : undefined);
    const orderMultiple = selectedOffer ? Number(selectedOffer.order_multiple_milli) : null;
    const minimumOrder = selectedOffer ? Number(selectedOffer.minimum_order_milli) : null;
    const roundedOrderQuantity = selectedOffer && orderMultiple !== null && minimumOrder !== null
      ? Math.ceil(Math.max(deficitMilli, minimumOrder) / orderMultiple) * orderMultiple
      : null;
    const validOrderQuantity = roundedOrderQuantity !== null && Number.isSafeInteger(roundedOrderQuantity)
      && roundedOrderQuantity > 0 && roundedOrderQuantity <= 9_000_000_000_000;
    suggestions.push({
      productId,
      sku: String(product.sku),
      productName: String(product.name),
      uom: String(product.uom),
      available: formatQuantity(stock.available),
      incoming: formatQuantity(incoming),
      reorderPoint: formatQuantity(reorderPoint),
      safetyStock: formatQuantity(safetyStock),
      maxStock: maxStock === null ? null : formatQuantity(maxStock),
      targetQuantity: formatQuantity(targetQuantity),
      suggestedQuantity: formatQuantity(deficitMilli),
      supplierId: selectedOffer ? String(selectedOffer.supplier_id) : null,
      supplierName: selectedOffer ? String(selectedOffer.supplier_name) : null,
      supplierSku: selectedOffer?.supplier_sku == null ? null : String(selectedOffer.supplier_sku),
      orderQuantity: validOrderQuantity ? formatQuantity(roundedOrderQuantity!) : null,
      deficitMilli,
    });
  }
  suggestions.sort((left, right) => right.deficitMilli - left.deficitMilli
    || left.productName.localeCompare(right.productName) || left.sku.localeCompare(right.sku));
  return {
    count: suggestions.length,
    items: suggestions.map(({ deficitMilli: _deficitMilli, ...suggestion }) => suggestion),
  };
}

export function projectMovements(rows: InventoryReadRow[]) {
  return rows.map((row) => ({
    id: row.id, kind: row.kind, quantity: formatQuantity(Number(row.quantity_milli)), reason: row.reason,
    reference: row.reference, createdAt: row.created_at, sku: row.sku, productName: row.product_name,
    lotCode: row.lot_code, expiryDate: row.expiry_date,
    sourceWarehouseCode: row.source_warehouse_code ?? null, destinationWarehouseCode: row.destination_warehouse_code ?? null,
    source: row.source_code ?? 'External', destination: row.destination_code ?? 'External', actorName: row.actor_name,
    direction: row.kind === 'shipment' ? 'out' : row.kind === 'count_adjustment' && row.source_code ? 'out' : row.kind === 'transfer' ? 'internal' : 'in',
  }));
}

export function projectOrder(order: InventoryReadRow, lines: InventoryReadRow[],
  pickDestination: InventoryReadRow | undefined, pickTask: InventoryReadRow | undefined,
  packages: InventoryReadRow[], lineDetails: (line: InventoryReadRow) => InventoryReadRow): InventoryReadRow {
  const hasShipped = lines.some((line) => Number(line.shipped_milli) > 0);
  const hasPicked = lines.some((line) => Number(line.picked_milli) > 0);
  const allPicked = lines.every((line) => Number(line.picked_milli) >= Number(line.requested_milli));
  const hasBackorder = lines.some((line) => Number(line.requested_milli) > Number(line.shipped_milli) + Number(line.reserved_milli));
  const status = order.status === 'shipped' || order.status === 'cancelled'
    ? order.status
    : hasShipped ? 'partially_shipped'
      : hasPicked ? (allPicked ? 'picked' : 'partially_picked')
        : hasBackorder ? 'backordered' : order.status;
  const financialsConfigured = lines.every((line) => line.unit_price_minor !== null && line.tax_rate_bps !== null);
  const netMinor = financialsConfigured
    ? lines.reduce((sum, line) => sum + lineNetMinor(Number(line.unit_price_minor), Number(line.requested_milli)), 0) : null;
  const totalTaxMinor = financialsConfigured
    ? lines.reduce((sum, line) => {
      const net = lineNetMinor(Number(line.unit_price_minor), Number(line.requested_milli));
      return sum + taxMinor(net, Number(line.tax_rate_bps));
    }, 0) : null;
  return {
    id: order.id, orderNumber: order.order_number, customerName: order.customer_name, currencyCode: order.currency_code,
    warehouseId: order.warehouse_id, warehouseCode: order.warehouse_code, warehouseName: order.warehouse_name,
    pickDestinationId: pickDestination?.id ?? null, pickDestinationCode: pickDestination?.code ?? null,
    status, createdAt: order.created_at, shippedAt: order.shipped_at,
    pickTask: pickTask ? {
      id: pickTask.id, status: pickTask.status,
      assignedUserId: pickTask.assigned_user_id ?? null,
      assignedUserName: pickTask.assigned_user_name ?? null,
      assignedByName: pickTask.assigned_by_name ?? null,
      assignedAt: pickTask.assigned_at ?? null,
      version: Number(pickTask.version), updatedAt: pickTask.updated_at,
    } : null,
    financialsConfigured, netMinor, taxMinor: totalTaxMinor,
    grossMinor: netMinor === null || totalTaxMinor === null ? null : netMinor + totalTaxMinor,
    packages,
    lines: lines.map((line) => {
      const configured = line.unit_price_minor !== null && line.tax_rate_bps !== null;
      const netMinor = configured ? lineNetMinor(Number(line.unit_price_minor), Number(line.requested_milli)) : null;
      const taxAmountMinor = configured && netMinor !== null ? taxMinor(netMinor, Number(line.tax_rate_bps)) : null;
      return {
        id: line.id, productId: line.product_id, sku: line.sku, name: line.name, uom: line.uom,
        trackingMode: line.tracking_mode,
        barcode: line.barcode ?? null,
        barcodes: [line.barcode, line.internal_barcode].filter((value): value is string => typeof value === 'string' && value.length > 0),
        unitPriceMinor: line.unit_price_minor === null ? null : Number(line.unit_price_minor),
        taxProfile: readTaxProfile(line.tax_profile),
        taxRateBps: line.tax_rate_bps === null ? null : Number(line.tax_rate_bps),
        netMinor, taxMinor: taxAmountMinor, grossMinor: netMinor === null || taxAmountMinor === null ? null : netMinor + taxAmountMinor,
        requested: formatQuantity(Number(line.requested_milli)),
        reserved: formatQuantity(Number(line.reserved_milli)),
        backordered: formatQuantity(Math.max(0, Number(line.requested_milli) - Number(line.shipped_milli) - Number(line.reserved_milli))),
        picked: formatQuantity(Number(line.picked_milli)),
        shippable: formatQuantity(Number(line.shippable_milli)),
        packable: formatQuantity(Number(line.packable_milli)),
        shipped: formatQuantity(Number(line.shipped_milli)),
        ...lineDetails(line),
      };
    }),
  };
}

/** SQLite adapter for the local demo's tenant-scoped inventory projection. */
export class SqliteInventoryReadRepository implements InventoryReadRepository {
  constructor(private readonly db: DatabaseSync) {}

  async listInventory(tenantId: string, businessDate: string): Promise<InventoryReadRow[]> {
    const rows = this.db.prepare(`SELECT p.id AS product_id, p.sku, p.name AS product_name, p.category, p.uom, p.handling_flags, p.handling_version,p.context_note AS product_note,l.context_note AS location_note,
        p.reorder_point_milli, p.safety_stock_milli, l.id AS location_id, l.code AS location_code, l.name AS location_name, l.kind AS location_kind,
        warehouses.id AS warehouse_id, warehouses.code AS warehouse_code,
        COALESCE(b.on_hand_milli, 0) AS on_hand_milli, COALESCE(b.reserved_milli, 0) AS reserved_milli
      FROM products p CROSS JOIN locations l
      JOIN warehouses ON warehouses.tenant_id = l.tenant_id AND warehouses.id = l.warehouse_id
      LEFT JOIN stock_balances b ON b.tenant_id = p.tenant_id AND b.product_id = p.id AND b.location_id = l.id
      WHERE p.tenant_id = ? AND p.active = 1 AND l.tenant_id = ? AND l.active = 1
        AND l.kind IN ('storage', 'pick-face', 'receiving', 'shipping', 'quarantine')
        AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = l.tenant_id AND child.parent_id = l.id)
      ORDER BY p.name, warehouses.code, l.code`).all(tenantId, tenantId) as InventoryReadRow[];
    const lotRows = this.db.prepare(`SELECT lb.product_id, lb.location_id, lb.lot_id, lb.on_hand_milli, lb.reserved_milli, lb.version,
        COALESCE(qi.pending_milli, 0) AS pending_milli, lots.lot_code, lots.expiry_date, lots.handling_flags, lots.handling_version,lots.context_note
      FROM lot_balances lb JOIN lots ON lots.id = lb.lot_id AND lots.tenant_id = lb.tenant_id
      LEFT JOIN (
        SELECT tenant_id, product_id, lot_id, receipt_location_id, SUM(pending_milli) AS pending_milli
        FROM quality_inspections WHERE pending_milli > 0
        GROUP BY tenant_id, product_id, lot_id, receipt_location_id
      ) qi ON qi.tenant_id = lb.tenant_id AND qi.product_id = lb.product_id
        AND qi.lot_id = lb.lot_id AND qi.receipt_location_id = lb.location_id
      WHERE lb.tenant_id = ? ORDER BY lots.expiry_date IS NULL, lots.expiry_date, lots.lot_code`)
      .all(tenantId) as InventoryReadRow[];
    return projectInventory(rows, lotRows, businessDate);
  }

  async getDashboardCounts(tenantId: string, warehouseIds?: readonly string[]): Promise<DashboardCounts> {
    if (warehouseIds !== undefined && warehouseIds.length === 0) {
      return { customerCount: 0, openOrderCount: 0, openPurchaseOrderCount: 0, pendingQualityCount: 0, warehouseCount: 0 };
    }
    const scoped = warehouseIds !== undefined;
    const placeholders = scoped ? warehouseIds!.map(() => '?').join(',') : '';
    const poWarehouseFilter = scoped ? ` AND warehouse_id IN (${placeholders})` : '';
    const qualityWarehouseFilter = scoped ? ` AND location.warehouse_id IN (${placeholders})` : '';
    const warehouseFilter = scoped ? ` AND id IN (${placeholders})` : '';
    const orders = this.db.prepare(`SELECT COUNT(DISTINCT customers.id) AS customer_count,
        SUM(CASE WHEN orders.status = 'reserved' THEN 1 ELSE 0 END) AS open_order_count
      FROM orders LEFT JOIN customers ON customers.tenant_id = orders.tenant_id AND customers.id = orders.customer_id
      WHERE orders.tenant_id = ?${scoped ? ` AND orders.warehouse_id IN (${placeholders})` : ''}`)
      .get(tenantId, ...(warehouseIds ?? [])) as InventoryReadRow;
    const purchaseOrders = this.db.prepare(`SELECT COUNT(*) AS count FROM purchase_orders
      WHERE tenant_id = ? AND cancelled_at IS NULL AND status IN ('open', 'partially_received')${poWarehouseFilter}`)
      .get(tenantId, ...(warehouseIds ?? [])) as InventoryReadRow;
    const quality = this.db.prepare(`SELECT COUNT(*) AS count FROM quality_inspections inspection
      JOIN locations location ON location.tenant_id = inspection.tenant_id AND location.id = inspection.receipt_location_id
      WHERE inspection.tenant_id = ? AND inspection.pending_milli > 0${qualityWarehouseFilter}`)
      .get(tenantId, ...(warehouseIds ?? [])) as InventoryReadRow;
    const warehouses = this.db.prepare(`SELECT COUNT(*) AS count FROM warehouses WHERE tenant_id = ?${warehouseFilter}`)
      .get(tenantId, ...(warehouseIds ?? [])) as InventoryReadRow;
    return {
      customerCount: Number(orders.customer_count ?? 0),
      openOrderCount: Number(orders.open_order_count ?? 0),
      openPurchaseOrderCount: Number(purchaseOrders.count),
      pendingQualityCount: Number(quality.count),
      warehouseCount: Number(warehouses.count),
    };
  }

  async getAdminDashboard(tenantId: string, businessDate: string, updatedAt: string): Promise<AdminDashboardSummary> {
    const products = this.db.prepare(`SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND active = 1`).get(tenantId) as InventoryReadRow;
    const totals = this.db.prepare(`SELECT COALESCE(SUM(on_hand_milli), 0) AS on_hand,
        COALESCE(SUM(reserved_milli), 0) AS reserved FROM stock_balances WHERE tenant_id = ?`).get(tenantId) as InventoryReadRow;
    const low = this.db.prepare(`SELECT COUNT(*) AS count FROM (
        SELECT p.id, p.reorder_point_milli + p.safety_stock_milli AS stock_target_milli,
          COALESCE(SUM(CASE WHEN lots.expiry_date IS NULL OR lots.expiry_date >= ?
            THEN lb.on_hand_milli - lb.reserved_milli - COALESCE(qi.pending_milli, 0) ELSE 0 END), 0) AS available
        FROM products p LEFT JOIN lot_balances lb ON lb.tenant_id = p.tenant_id AND lb.product_id = p.id
          AND lb.location_id IN (SELECT parent.id FROM locations parent WHERE parent.tenant_id = p.tenant_id
            AND parent.kind IN ('storage', 'pick-face')
            AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = parent.tenant_id AND child.parent_id = parent.id))
        LEFT JOIN lots ON lots.tenant_id = lb.tenant_id AND lots.id = lb.lot_id
        LEFT JOIN (
          SELECT tenant_id, product_id, lot_id, receipt_location_id, SUM(pending_milli) AS pending_milli
          FROM quality_inspections WHERE pending_milli > 0
          GROUP BY tenant_id, product_id, lot_id, receipt_location_id
        ) qi ON qi.tenant_id = lb.tenant_id AND qi.product_id = lb.product_id
          AND qi.lot_id = lb.lot_id AND qi.receipt_location_id = lb.location_id
        WHERE p.tenant_id = ? AND p.active = 1 GROUP BY p.id
      ) WHERE available <= stock_target_milli`).get(businessDate, tenantId) as InventoryReadRow;
    const counts = await this.getDashboardCounts(tenantId);
    return {
      productCount: Number(products.count),
      onHand: formatQuantity(Number(totals.on_hand)),
      reserved: formatQuantity(Number(totals.reserved)),
      lowStockCount: Number(low.count),
      ...counts,
      updatedAt,
    };
  }

  async getReplenishmentSuggestions(
    tenantId: string,
    inventory: readonly InventoryReadRow[],
    warehouseIds?: readonly string[],
  ): Promise<{ count: number; items: ReplenishmentSuggestion[] }> {
    if (warehouseIds?.length === 0) return { count: 0, items: [] };
    const productRows = this.db.prepare(`SELECT id, sku, name, uom, reorder_point_milli, safety_stock_milli, max_stock_milli FROM products
      WHERE tenant_id = ? AND active = 1 AND (reorder_point_milli > 0 OR safety_stock_milli > 0 OR max_stock_milli IS NOT NULL)`).all(tenantId) as InventoryReadRow[];
    const warehouseFilter = warehouseIds ? ` AND orders.warehouse_id IN (${warehouseIds.map(() => '?').join(',')})` : '';
    const inboundRows: InventoryReadRow[] = warehouseIds?.length === 0 ? [] : this.db.prepare(`SELECT lines.product_id,
        SUM(CASE WHEN lines.ordered_milli > lines.received_milli
          THEN lines.ordered_milli - lines.received_milli ELSE 0 END) AS outstanding_milli
      FROM purchase_order_lines AS lines
      JOIN purchase_orders AS orders ON orders.tenant_id = lines.tenant_id AND orders.id = lines.purchase_order_id
      WHERE orders.tenant_id = ? AND orders.cancelled_at IS NULL AND orders.status IN ('open', 'partially_received')${warehouseFilter}
      GROUP BY lines.product_id`).all(tenantId, ...(warehouseIds ?? [])) as InventoryReadRow[];
    const supplierRows = this.db.prepare(`SELECT offer.product_id, offer.supplier_id, suppliers.name AS supplier_name,
        offer.supplier_sku, offer.order_multiple_milli, offer.minimum_order_milli, offer.preferred
      FROM product_suppliers offer JOIN suppliers ON suppliers.tenant_id = offer.tenant_id AND suppliers.id = offer.supplier_id
      WHERE offer.tenant_id = ? AND suppliers.active = 1
      ORDER BY offer.product_id, offer.preferred DESC, suppliers.name, offer.supplier_id`).all(tenantId) as InventoryReadRow[];
    return projectReplenishment(inventory, warehouseIds, productRows, inboundRows, supplierRows);
  }

  async listMovements(tenantId: string, warehouseIds: readonly string[], limit = 25): Promise<InventoryReadRow[]> {
    if (warehouseIds.length === 0) return [];
    const allowedValues = warehouseIds.map(() => '(?)').join(', ');
    const rows = this.db.prepare(`WITH allowed_warehouses(id) AS (VALUES ${allowedValues})
      SELECT m.id, m.kind, m.quantity_milli, m.reason, m.reference, m.created_at, lots.lot_code, lots.expiry_date,
        p.sku, p.name AS product_name, src.code AS source_code, dst.code AS destination_code,
        src.warehouse_id AS source_warehouse_id, dst.warehouse_id AS destination_warehouse_id,
        source_warehouse.code AS source_warehouse_code, destination_warehouse.code AS destination_warehouse_code,
        COALESCE(actor.display_name, m.actor_id) AS actor_name
      FROM inventory_movements m
      JOIN products p ON p.tenant_id = m.tenant_id AND p.id = m.product_id
      LEFT JOIN lots ON lots.tenant_id = m.tenant_id AND lots.id = m.lot_id
      LEFT JOIN locations src ON src.tenant_id = m.tenant_id AND src.id = m.source_location_id
      LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id AND dst.id = m.destination_location_id
      LEFT JOIN warehouses source_warehouse ON source_warehouse.tenant_id = src.tenant_id AND source_warehouse.id = src.warehouse_id
      LEFT JOIN warehouses destination_warehouse ON destination_warehouse.tenant_id = dst.tenant_id AND destination_warehouse.id = dst.warehouse_id
      LEFT JOIN user_accounts actor ON actor.tenant_id = m.tenant_id AND actor.id = m.actor_id
      WHERE m.tenant_id = ?
        AND (src.warehouse_id IS NULL OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = src.warehouse_id))
        AND (dst.warehouse_id IS NULL OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = dst.warehouse_id))
        AND (EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = src.warehouse_id)
          OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = dst.warehouse_id))
      ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(...warehouseIds, tenantId, limit) as InventoryReadRow[];
    return projectMovements(rows);
  }

  async getValuationRows(query: ValuationQuery): Promise<InventoryReadRow[]> {
    if (!query.warehouseIds.length) return [];
    return this.db.prepare(valuationSql(false,!!query.endExclusive)).all({
      ...(query.endExclusive ? { end:query.endExclusive } : {}),
      tenant: query.tenantId, sites: JSON.stringify(query.warehouseIds),
    }) as InventoryReadRow[];
  }

  async getSalesReportRows(query: MovementReportQuery): Promise<InventoryReadRow[]> {
    if (!query.warehouseIds.length) return [];
    return this.db.prepare(salesSql(false)).all({
      tenant: query.tenantId, sites: JSON.stringify(query.warehouseIds), start: query.start, end: query.endExclusive,
    }) as InventoryReadRow[];
  }

  async getMovementReportRows(query: MovementReportQuery): Promise<InventoryReadRow[]> {
    if (query.warehouseIds.length === 0) return [];
    const allowedValues = query.warehouseIds.map(() => '(?)').join(', ');
    const where = ['m.tenant_id = ?', 'm.created_at >= ?', 'm.created_at < ?',
      '(src.warehouse_id IS NULL OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = src.warehouse_id))',
      '(dst.warehouse_id IS NULL OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = dst.warehouse_id))',
      '(EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = src.warehouse_id) OR EXISTS (SELECT 1 FROM allowed_warehouses WHERE id = dst.warehouse_id))'];
    const params: string[] = [...query.warehouseIds, query.tenantId, query.start, query.endExclusive];
    if (query.warehouseId) {
      where.push('(src.warehouse_id = ? OR dst.warehouse_id = ?)');
      params.push(query.warehouseId, query.warehouseId);
    }
    return this.db.prepare(`WITH allowed_warehouses(id) AS (VALUES ${allowedValues})
      SELECT substr(m.created_at, 1, 10) AS report_date, m.kind, p.uom,
        COUNT(*) AS movement_count, SUM(m.quantity_milli) AS quantity_milli
      FROM inventory_movements m
      JOIN products p ON p.tenant_id = m.tenant_id AND p.id = m.product_id
      LEFT JOIN locations src ON src.tenant_id = m.tenant_id AND src.id = m.source_location_id
      LEFT JOIN locations dst ON dst.tenant_id = m.tenant_id AND dst.id = m.destination_location_id
      WHERE ${where.join(' AND ')}
      GROUP BY report_date, m.kind, p.uom
      ORDER BY report_date DESC, m.kind ASC, p.uom ASC`).all(...params) as InventoryReadRow[];
  }

  async getCapacityReportRows(query: CapacityReportQuery): Promise<InventoryReadRow[]> {
    if (query.warehouseIds.length === 0) return [];
    const allowedValues = query.warehouseIds.map(() => '(?)').join(', ');
    const where: string[] = [
      'l.tenant_id = ?',
      'l.warehouse_id IN (SELECT id FROM allowed_warehouses)',
      'l.active = 1',
      "l.kind IN ('receiving', 'storage', 'pick-face', 'shipping', 'quarantine')",
      'l.capacity_cm3 IS NOT NULL',
      'NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = l.tenant_id AND child.parent_id = l.id AND child.active = 1)',
    ];
    const params: string[] = [...query.warehouseIds, query.tenantId];
    if (query.warehouseId) {
      where.push('l.warehouse_id = ?');
      params.push(query.warehouseId);
    }
    return this.db.prepare(`WITH allowed_warehouses(id) AS (VALUES ${allowedValues})
      SELECT l.id AS location_id, l.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
        l.code AS location_code, l.name AS location_name, l.kind, l.capacity_cm3,
        b.product_id, b.on_hand_milli, p.sku, p.name AS product_name, p.uom, p.unit_volume_cm3
      FROM locations l
      JOIN warehouses w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id
      LEFT JOIN stock_balances b ON b.tenant_id = l.tenant_id AND b.location_id = l.id AND b.on_hand_milli > 0
      LEFT JOIN products p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
      WHERE ${where.join(' AND ')}
      ORDER BY w.code ASC, l.code ASC, p.sku ASC`).all(...params) as InventoryReadRow[];
  }

  private queryOrderPackages(tenantId: string, orderId: string) {
    const packageRows = this.db.prepare(`SELECT id, package_code, status, created_at, shipped_at, voided_at, void_reason
      FROM order_packages WHERE tenant_id = ? AND order_id = ? ORDER BY created_at, id`).all(tenantId, orderId) as InventoryReadRow[];
    return packageRows.map((packageRow) => {
      const lines = this.db.prepare(`SELECT allocation.order_line_id, product.sku, SUM(allocation.quantity_milli) AS quantity_milli
        FROM order_package_allocations allocation
        JOIN order_lines line ON line.tenant_id = allocation.tenant_id AND line.id = allocation.order_line_id
        JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
        WHERE allocation.tenant_id = ? AND allocation.package_id = ?
        GROUP BY allocation.order_line_id, product.sku ORDER BY product.sku`)
        .all(tenantId, String(packageRow.id)) as InventoryReadRow[];
      return {
        id: String(packageRow.id), code: String(packageRow.package_code), status: String(packageRow.status),
        createdAt: String(packageRow.created_at), shippedAt: packageRow.shipped_at ?? null,
        voidedAt: packageRow.voided_at ?? null, voidReason: packageRow.void_reason ?? null,
        lines: lines.map((line) => ({
          lineId: String(line.order_line_id), sku: String(line.sku), quantity: formatQuantity(Number(line.quantity_milli)),
          serialNumbers: (this.db.prepare(`SELECT serial.serial_number FROM order_package_allocations allocation
            JOIN order_package_serial_units package_serial ON package_serial.tenant_id = allocation.tenant_id
              AND package_serial.package_allocation_id = allocation.id
            JOIN serial_units serial ON serial.tenant_id = package_serial.tenant_id AND serial.id = package_serial.serial_unit_id
            WHERE allocation.tenant_id = ? AND allocation.package_id = ? AND allocation.order_line_id = ?
            ORDER BY serial.serial_key`).all(tenantId, String(packageRow.id), String(line.order_line_id)) as InventoryReadRow[])
            .map((serial) => String(serial.serial_number)),
        })),
      };
    });
  }
  
  async listOrders(tenantId: string, exactOrderNumber?: string, warehouseIds?: readonly string[]): Promise<InventoryReadRow[]> {
    if (warehouseIds !== undefined && warehouseIds.length === 0) return [];
    const exactOrderFilter = exactOrderNumber ? ' AND orders.order_number = ?' : '';
    const warehouseFilter = warehouseIds ? ` AND orders.warehouse_id IN (${warehouseIds.map(() => '?').join(',')})` : '';
    const orderLimit = exactOrderNumber ? 1 : 50;
    const orderQueryValues = exactOrderNumber
      ? [tenantId, exactOrderNumber, ...(warehouseIds ?? []), orderLimit]
      : [tenantId, ...(warehouseIds ?? []), orderLimit];
    const orders = this.db.prepare(`SELECT orders.id, orders.order_number, orders.customer_name, orders.currency_code, orders.status,
        orders.created_at, orders.shipped_at, orders.warehouse_id, warehouses.code AS warehouse_code, warehouses.name AS warehouse_name
      FROM orders JOIN warehouses ON warehouses.tenant_id = orders.tenant_id AND warehouses.id = orders.warehouse_id
      WHERE orders.tenant_id = ?${exactOrderFilter}${warehouseFilter} ORDER BY orders.created_at DESC LIMIT ?`).all(...orderQueryValues) as InventoryReadRow[];
    const orderIds = orders.map((order) => String(order.id));
    const pickSourcesByLine = new Map<string, InventoryReadRow[]>();
    const serialNumbersByReservation = new Map<string, string[]>();
    const packableSerialsByLine = new Map<string, string[]>();
    if (orderIds.length > 0) {
      const sourceRows = this.db.prepare(`SELECT r.id AS reservation_id, r.order_line_id, r.location_id, locations.code AS location_code,
          r.quantity_milli - COALESCE((SELECT SUM(pc.quantity_milli) FROM pick_confirmations pc
            WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0) AS remaining_milli
        FROM reservations r JOIN order_lines ol ON ol.tenant_id = r.tenant_id AND ol.id = r.order_line_id
        JOIN locations ON locations.tenant_id = r.tenant_id AND locations.id = r.location_id
        JOIN lots ON lots.tenant_id = r.tenant_id AND lots.id = r.lot_id
        WHERE r.tenant_id = ? AND ol.order_id IN (${orderIds.map(() => '?').join(',')}) AND r.status = 'active'
          AND locations.kind IN ('storage', 'pick-face')
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
          AND r.quantity_milli > COALESCE((SELECT SUM(pc.quantity_milli) FROM pick_confirmations pc
            WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0)
        ORDER BY r.order_line_id, lots.expiry_date IS NULL, lots.expiry_date, r.created_at, r.id`)
        .all(tenantId, ...orderIds) as InventoryReadRow[];
      for (const source of sourceRows) {
        const lineId = String(source.order_line_id);
        const lineSources = pickSourcesByLine.get(lineId) ?? [];
        lineSources.push(source);
        pickSourcesByLine.set(lineId, lineSources);
      }
      const reservationIds = sourceRows.map((source) => String(source.reservation_id));
      for (let offset = 0; offset < reservationIds.length; offset += 500) {
        const reservationChunk = reservationIds.slice(offset, offset + 500);
        const reservedSerials = this.db.prepare(`SELECT reservation_serial.reservation_id, serial.serial_number
          FROM reservation_serial_units reservation_serial
          JOIN serial_units serial ON serial.tenant_id = reservation_serial.tenant_id AND serial.id = reservation_serial.serial_unit_id
          WHERE reservation_serial.tenant_id = ? AND reservation_serial.status = 'active'
            AND reservation_serial.reservation_id IN (${reservationChunk.map(() => '?').join(',')})
            AND NOT EXISTS (SELECT 1 FROM pick_confirmation_serial_units picked_serial
              JOIN pick_confirmations prior ON prior.tenant_id = picked_serial.tenant_id AND prior.id = picked_serial.pick_confirmation_id
              WHERE prior.reservation_id = reservation_serial.reservation_id
                AND picked_serial.tenant_id = reservation_serial.tenant_id
                AND picked_serial.serial_unit_id = reservation_serial.serial_unit_id)
          ORDER BY reservation_serial.reservation_id, serial.serial_key`)
          .all(tenantId, ...reservationChunk) as InventoryReadRow[];
        for (const serial of reservedSerials) {
          const reservationId = String(serial.reservation_id);
          const numbers = serialNumbersByReservation.get(reservationId) ?? [];
          numbers.push(String(serial.serial_number));
          serialNumbersByReservation.set(reservationId, numbers);
        }
      }
      const packableSerialRows = this.db.prepare(`SELECT DISTINCT line.id AS order_line_id, serial.serial_number, serial.serial_key
        FROM order_lines line
        JOIN pick_confirmations pc ON pc.tenant_id = line.tenant_id AND pc.order_line_id = line.id
        JOIN pick_confirmation_serial_units picked ON picked.tenant_id = pc.tenant_id AND picked.pick_confirmation_id = pc.id
        JOIN serial_units serial ON serial.tenant_id = picked.tenant_id AND serial.id = picked.serial_unit_id
        WHERE line.tenant_id = ? AND line.order_id IN (${orderIds.map(() => '?').join(',')})
          AND EXISTS (SELECT 1 FROM reservation_serial_units active
            WHERE active.tenant_id = pc.tenant_id AND active.reservation_id = pc.reservation_id
              AND active.serial_unit_id = picked.serial_unit_id AND active.status = 'active')          AND (SELECT movement.destination_location_id FROM movement_serial_units link
            JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
            WHERE link.tenant_id = picked.tenant_id AND link.serial_unit_id = picked.serial_unit_id
            ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) = pc.location_id
          AND NOT EXISTS (SELECT 1 FROM order_package_serial_units assigned
            JOIN order_package_allocations a ON a.tenant_id = assigned.tenant_id AND a.id = assigned.package_allocation_id
            JOIN order_packages pkg ON pkg.tenant_id = a.tenant_id AND pkg.id = a.package_id
            WHERE pkg.status = 'packed' AND assigned.tenant_id = picked.tenant_id AND assigned.serial_unit_id = picked.serial_unit_id AND assigned.status = 'assigned')
        ORDER BY line.id, serial.serial_key`).all(tenantId, ...orderIds) as InventoryReadRow[];
      for (const serial of packableSerialRows) {
        const lineId = String(serial.order_line_id);
        const serialNumbers = packableSerialsByLine.get(lineId) ?? [];
        serialNumbers.push(String(serial.serial_number));
        packableSerialsByLine.set(lineId, serialNumbers);
      }
    }
    return orders.map((order) => {
      const pickDestination = this.db.prepare(`SELECT id, code FROM locations WHERE tenant_id = ? AND warehouse_id = ?
          AND kind = 'shipping' AND active = 1
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        ORDER BY code LIMIT 1`).get(tenantId, String(order.warehouse_id)) as InventoryReadRow | undefined;
      const lines = this.db.prepare(`SELECT ol.id, ol.product_id, p.sku, p.name, p.uom, p.tracking_mode, ol.requested_milli, ol.shipped_milli,
          ol.unit_price_minor, ol.tax_rate_bps, ol.tax_profile,
          p.barcode, p.internal_barcode,
          COALESCE(r.reserved_milli, 0) AS reserved_milli,
          COALESCE(pc.picked_milli, 0) AS picked_milli,
          COALESCE(pc.shippable_milli, 0) AS shippable_milli,
          COALESCE(pc.packable_milli, 0) AS packable_milli
        FROM order_lines ol JOIN products p ON p.tenant_id = ol.tenant_id AND p.id = ol.product_id
        LEFT JOIN (
          SELECT r.tenant_id, r.order_line_id,
            SUM(r.quantity_milli - COALESCE(ps.shipped_milli, 0)) AS reserved_milli
          FROM reservations r
          LEFT JOIN (
            SELECT tenant_id, reservation_id, SUM(shipped_milli) AS shipped_milli
            FROM pick_confirmations GROUP BY tenant_id, reservation_id
          ) ps ON ps.tenant_id = r.tenant_id AND ps.reservation_id = r.id
          WHERE r.status = 'active'
          GROUP BY r.tenant_id, r.order_line_id
        ) r ON r.tenant_id = ol.tenant_id AND r.order_line_id = ol.id
        LEFT JOIN (
          SELECT tenant_id, order_line_id, SUM(quantity_milli) AS picked_milli,
            SUM(quantity_milli - shipped_milli) AS shippable_milli,
            SUM(CASE WHEN quantity_milli - shipped_milli - COALESCE((
              SELECT SUM(allocation.quantity_milli) FROM order_package_allocations allocation
              JOIN order_packages package ON package.tenant_id = allocation.tenant_id AND package.id = allocation.package_id
              WHERE allocation.tenant_id = pick_confirmations.tenant_id
                AND allocation.pick_confirmation_id = pick_confirmations.id AND package.status = 'packed'
            ), 0) > 0 THEN quantity_milli - shipped_milli - COALESCE((
              SELECT SUM(allocation.quantity_milli) FROM order_package_allocations allocation
              JOIN order_packages package ON package.tenant_id = allocation.tenant_id AND package.id = allocation.package_id
              WHERE allocation.tenant_id = pick_confirmations.tenant_id
                AND allocation.pick_confirmation_id = pick_confirmations.id AND package.status = 'packed'
            ), 0) ELSE 0 END) AS packable_milli
          FROM pick_confirmations GROUP BY tenant_id, order_line_id
        ) pc ON pc.tenant_id = ol.tenant_id AND pc.order_line_id = ol.id
        WHERE ol.tenant_id = ? AND ol.order_id = ?`).all(tenantId, String(order.id)) as InventoryReadRow[];
      const pickTask = this.db.prepare(`SELECT tasks.id, tasks.status, tasks.assigned_user_id, tasks.assigned_by,
          tasks.assigned_at, tasks.version, tasks.updated_at,
          assigned.display_name AS assigned_user_name, assigner.display_name AS assigned_by_name
        FROM order_pick_tasks tasks
        LEFT JOIN user_accounts assigned ON assigned.tenant_id = tasks.tenant_id AND assigned.id = tasks.assigned_user_id
        LEFT JOIN user_accounts assigner ON assigner.tenant_id = tasks.tenant_id AND assigner.id = tasks.assigned_by
        WHERE tasks.tenant_id = ? AND tasks.order_id = ?`)
        .get(tenantId, String(order.id)) as InventoryReadRow | undefined;
      return projectOrder(order, lines, pickDestination, pickTask,
        this.queryOrderPackages(tenantId, String(order.id)), (line) => ({
          packableSerialNumbers: packableSerialsByLine.get(String(line.id)) ?? [],
          pickSources: (pickSourcesByLine.get(String(line.id)) ?? []).map((source) => ({
              locationId: source.location_id, locationCode: source.location_code,
              remaining: formatQuantity(Number(source.remaining_milli)),
              serialNumbers: serialNumbersByReservation.get(String(source.reservation_id)) ?? [],
            })),
          lots: (this.db.prepare(`SELECT DISTINCT lots.lot_code, lots.expiry_date FROM reservations
            JOIN lots ON lots.tenant_id = reservations.tenant_id AND lots.id = reservations.lot_id
            WHERE reservations.tenant_id = ? AND reservations.order_line_id = ?
            ORDER BY lots.expiry_date IS NULL, lots.expiry_date, lots.lot_code`)
            .all(tenantId, String(line.id)) as InventoryReadRow[]).map((lot) => ({ lotCode: lot.lot_code, expiryDate: lot.expiry_date })),
          returnLots: (this.db.prepare(`SELECT lots.id AS lot_id, lots.lot_code, lots.expiry_date,
              SUM(pc.shipped_milli) AS shipped_milli, COALESCE(MAX(returned.returned_milli), 0) AS returned_milli
            FROM pick_confirmations pc
            JOIN reservations reservation ON reservation.tenant_id = pc.tenant_id AND reservation.id = pc.reservation_id
            JOIN lots ON lots.tenant_id = reservation.tenant_id AND lots.id = reservation.lot_id
            LEFT JOIN (
              SELECT order_line_id, lot_id, SUM(quantity_milli) AS returned_milli
              FROM customer_return_receipts WHERE tenant_id = ? GROUP BY order_line_id, lot_id
            ) returned ON returned.order_line_id = pc.order_line_id AND returned.lot_id = reservation.lot_id
            WHERE pc.tenant_id = ? AND pc.order_line_id = ? AND pc.shipped_milli > 0
            GROUP BY lots.id, lots.lot_code, lots.expiry_date
            ORDER BY lots.expiry_date IS NULL, lots.expiry_date, lots.lot_code`)
            .all(tenantId, tenantId, String(line.id)) as InventoryReadRow[]).map((lot) => ({
              lotId: lot.lot_id, lotCode: lot.lot_code, expiryDate: lot.expiry_date,
              shipped: formatQuantity(Number(lot.shipped_milli)),
              returned: formatQuantity(Number(lot.returned_milli)),
              returnable: formatQuantity(Math.max(0, Number(lot.shipped_milli) - Number(lot.returned_milli))),
              serialNumbers: line.tracking_mode === 'serial'
                ? (this.db.prepare(`SELECT serial.serial_number
                  FROM pick_confirmation_serial_units picked_serial
                  JOIN pick_confirmations picked ON picked.tenant_id = picked_serial.tenant_id AND picked.id = picked_serial.pick_confirmation_id
                  JOIN reservations reservation ON reservation.tenant_id = picked.tenant_id AND reservation.id = picked.reservation_id
                  JOIN serial_units serial ON serial.tenant_id = picked_serial.tenant_id AND serial.id = picked_serial.serial_unit_id
                  WHERE picked_serial.tenant_id = ? AND picked.order_line_id = ? AND reservation.lot_id = ?
                    AND EXISTS (
                      SELECT 1 FROM movement_serial_units last_link
                      JOIN inventory_movements last_move ON last_move.tenant_id = last_link.tenant_id AND last_move.id = last_link.movement_id
                      WHERE last_link.tenant_id = serial.tenant_id AND last_link.serial_unit_id = serial.id
                        AND last_move.id = (
                          SELECT latest_move.id FROM movement_serial_units latest_link
                          JOIN inventory_movements latest_move ON latest_move.tenant_id = latest_link.tenant_id AND latest_move.id = latest_link.movement_id
                          WHERE latest_link.tenant_id = serial.tenant_id AND latest_link.serial_unit_id = serial.id
                          ORDER BY latest_move.created_at DESC, latest_move.id DESC LIMIT 1
                        )
                        AND last_move.kind = 'shipment' AND last_move.reference = ? AND last_move.destination_location_id IS NULL
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM customer_return_receipts returned
                      JOIN movement_serial_units returned_serial ON returned_serial.tenant_id = returned.tenant_id
                        AND returned_serial.movement_id = returned.inventory_movement_id
                      WHERE returned.tenant_id = serial.tenant_id AND returned.order_line_id = ?
                        AND returned_serial.serial_unit_id = serial.id
                    )
                  GROUP BY serial.id ORDER BY serial.serial_key`)
                  .all(tenantId, String(line.id), String(lot.lot_id), String(order.order_number), String(line.id)) as InventoryReadRow[])
                  .map((serial) => String(serial.serial_number))
                : [],
            })),
        }));
    });
  }
}
