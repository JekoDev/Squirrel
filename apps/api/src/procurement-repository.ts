import { sqliteTransaction } from '@squirrel/db';
import { decideReorder, sqliteReorderTx, type ReorderApproval } from './reorders.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError, formatQuantity, parseQuantity } from '@squirrel/domain';

type Row = Record<string, unknown>;

export type ProcurementContext = { tenantId: string; actorId: string; idempotencyKey: string };
export type CreateSupplierInput = { name: string; email?: string; phone?: string };
export type Supplier = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  version: number;
  createdAt: string;
};
export type PurchaseOrderLineInput = { sku: string; quantity: string };
export type CreatePurchaseOrderInput = { supplierId: string; warehouseId?: string; expectedDate?: string; lines: PurchaseOrderLineInput[]; reorderApproval?: ReorderApproval };
export type UpdatePurchaseOrderInput = {
  expectedVersion: number;
  supplierId?: string;
  warehouseId?: string;
  expectedDate?: string | null;
  lines: Array<{ lineId?: string; sku: string; quantity: string }>;
};
export type PurchaseOrder = {
  id: string;
  orderNumber: string;
  supplierId: string;
  supplierName: string;
  warehouseId: string;
  warehouseCode: string;
  status: 'open' | 'partially_received' | 'received' | 'cancelled';
  expectedDate: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  lines: Array<{
    id: string;
    lineNumber: number;
    productId: string;
    sku: string;
    name: string;
    uom: string;
    ordered: string;
    received: string;
    outstanding: string;
  }>;
};

type SupplierOfferSnapshot = {
  supplierSkuSnapshot: string | null;
  supplierUnitCostMinor: number | null;
  supplierCurrencyCode: string | null;
};

function resolveSupplierOffer(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  supplierId: string,
  quantityMilli: number,
): SupplierOfferSnapshot {
  const offers = db.prepare(`SELECT supplier_id, supplier_sku, unit_cost_minor, currency_code,
      order_multiple_milli, minimum_order_milli
    FROM product_suppliers WHERE tenant_id = ? AND product_id = ? ORDER BY supplier_id`)
    .all(tenantId, productId) as Row[];
  return supplierOfferSnapshot(offers, supplierId, quantityMilli);
}

export function supplierOfferSnapshot(offers: Row[], supplierId: string, quantityMilli: number): SupplierOfferSnapshot {
  if (offers.length === 0) {
    return { supplierSkuSnapshot: null, supplierUnitCostMinor: null, supplierCurrencyCode: null };
  }
  const offer = offers.find((candidate) => String(candidate.supplier_id) === supplierId);
  if (!offer) {
    throw new DomainError('PRODUCT_SUPPLIER_REQUIRED', 'Choose a supplier linked to every product on this purchase order.', 409);
  }
  const minimum = Number(offer.minimum_order_milli);
  const multiple = Number(offer.order_multiple_milli);
  if (quantityMilli < minimum || quantityMilli % multiple !== 0) {
    throw new DomainError('SUPPLIER_ORDER_QUANTITY_INVALID',
      `Order quantity must meet the supplier minimum of ${formatQuantity(minimum)} and use multiples of ${formatQuantity(multiple)}.`, 400);
  }
  return {
    supplierSkuSnapshot: offer.supplier_sku === null ? null : String(offer.supplier_sku),
    supplierUnitCostMinor: offer.unit_cost_minor === null ? null : Number(offer.unit_cost_minor),
    supplierCurrencyCode: String(offer.currency_code),
  };
}
export type PurchaseOrderDiscrepancyKind = 'shortage' | 'overage' | 'wrong_item' | 'damaged' | 'documentation' | 'other';
export type PurchaseOrderDiscrepancyStatus = 'open' | 'resolved';
export type PurchaseOrderDiscrepancyResolutionAction = 'supplier_credit' | 'replacement' | 'refund' | 'no_action' | 'other';
export type PurchaseOrderDiscrepancy = {
  id: string;
  purchaseOrderId: string;
  orderNumber: string;
  lineId: string;
  lineNumber: number;
  sku: string;
  warehouseId: string;
  warehouseCode: string;
  kind: PurchaseOrderDiscrepancyKind;
  expectedAtReport: string;
  observedQuantity: string;
  note: string;
  status: PurchaseOrderDiscrepancyStatus;
  version: number;
  reportedBy: string;
  reportedAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  resolutionAction: PurchaseOrderDiscrepancyResolutionAction | null;
};
export type ReportPurchaseOrderDiscrepancyInput = {
  kind: PurchaseOrderDiscrepancyKind;
  observedQuantity: string;
  note: string;
};
export type ResolvePurchaseOrderDiscrepancyInput = {
  expectedVersion: number;
  resolutionNote: string;
  resolutionAction: PurchaseOrderDiscrepancyResolutionAction;
};
export type AdvanceShipmentPackageType = 'pallet' | 'carton' | 'crate' | 'bag' | 'envelope' | 'other';
const advanceShipmentPackageTypes = new Set<AdvanceShipmentPackageType>(['pallet', 'carton', 'crate', 'bag', 'envelope', 'other']);
export type CreateAdvanceShipmentNoticePackage = {
  code: string;
  type: AdvanceShipmentPackageType;
  parentPackageCode?: string;
  contents: Array<{ purchaseOrderLineId: string; quantity: string }>;
};
export type CreateAdvanceShipmentNoticeInput = {
  expectedArrival?: string;
  trackingReference?: string;
  lines: Array<{ purchaseOrderLineId: string; expectedQuantity: string }>;
  packages?: CreateAdvanceShipmentNoticePackage[];
};
export type AdvanceShipmentNotice = {
  id: string; purchaseOrderId: string; orderNumber: string; warehouseId: string; warehouseCode: string;
  supplierId: string; supplierName: string; status: 'announced' | 'arrived' | 'cancelled';
  expectedArrival: string | null; trackingReference: string | null; version: number; createdBy: string; createdAt: string;
  arrivedBy: string | null; arrivedAt: string | null; cancelledBy: string | null; cancelledAt: string | null;
  cancellationReason: string | null;
  lines: Array<{ id: string; purchaseOrderLineId: string; lineNumber: number; sku: string; productName: string; uom: string; expectedQuantity: string }>;
  packages: Array<{ id: string; code: string; type: AdvanceShipmentPackageType; parentPackageCode: string | null;
    contents: Array<{ purchaseOrderLineId: string; lineNumber: number; sku: string; productName: string; uom: string; quantity: string }> }>;
};
export type IdempotentResult<T> = { result: T; replayed: boolean };

export interface ProcurementRepository {
  listSuppliers(tenantId: string): Promise<Supplier[]>;
  createSupplier(context: ProcurementContext, input: CreateSupplierInput): Promise<IdempotentResult<Supplier>>;
  listPurchaseOrders(tenantId: string): Promise<PurchaseOrder[]>;
  searchPurchaseOrders(tenantId: string, warehouseIds: readonly string[], exactOrderNumber?: string): Promise<{ orders: PurchaseOrder[]; totalCount: number }>;
  createPurchaseOrder(context: ProcurementContext, input: CreatePurchaseOrderInput): Promise<IdempotentResult<PurchaseOrder>>;
  updatePurchaseOrder(context: ProcurementContext, purchaseOrderId: string, input: UpdatePurchaseOrderInput): Promise<IdempotentResult<PurchaseOrder>>;
  cancelPurchaseOrder(context: ProcurementContext, purchaseOrderId: string, expectedVersion: number): Promise<IdempotentResult<PurchaseOrder>>;
  listPurchaseOrderDiscrepancies(tenantId: string): Promise<PurchaseOrderDiscrepancy[]>;
  reportPurchaseOrderDiscrepancy(
    context: ProcurementContext,
    purchaseOrderId: string,
    lineId: string,
    input: ReportPurchaseOrderDiscrepancyInput,
  ): Promise<IdempotentResult<PurchaseOrderDiscrepancy>>;
  resolvePurchaseOrderDiscrepancy(
    context: ProcurementContext,
    purchaseOrderId: string,
    discrepancyId: string,
    input: ResolvePurchaseOrderDiscrepancyInput,
  ): Promise<IdempotentResult<PurchaseOrderDiscrepancy>>;
  listAdvanceShipmentNotices(tenantId: string): Promise<AdvanceShipmentNotice[]>;
  createAdvanceShipmentNotice(context: ProcurementContext, purchaseOrderId: string, input: CreateAdvanceShipmentNoticeInput): Promise<IdempotentResult<AdvanceShipmentNotice>>;
  arriveAdvanceShipmentNotice(context: ProcurementContext, noticeId: string, expectedVersion: number): Promise<IdempotentResult<AdvanceShipmentNotice>>;
  cancelAdvanceShipmentNotice(context: ProcurementContext, noticeId: string, expectedVersion: number, reason?: string): Promise<IdempotentResult<AdvanceShipmentNotice>>;
}

export function prepareShipmentNotice(order: PurchaseOrder, input: CreateAdvanceShipmentNoticeInput) {
  if (input.expectedArrival !== undefined && (input.expectedArrival.startsWith('0000-') || !validDate(input.expectedArrival))) throw new DomainError('INVALID_EXPECTED_ARRIVAL', 'Expected arrival must be a real calendar date in YYYY-MM-DD format.');
  const trackingReference = input.trackingReference?.trim() || null;
  if (trackingReference && trackingReference.length > 160) throw new DomainError('INVALID_TRACKING_REFERENCE', 'Tracking reference must be 160 characters or fewer.');
  if (!input.lines.length || input.lines.length > 50) throw new DomainError('INVALID_ASN', 'An advance shipment notice must contain between 1 and 50 lines.');
  if (order.status === 'cancelled') throw new DomainError('PURCHASE_ORDER_CANCELLED', 'A cancelled purchase order cannot have an advance shipment notice.', 409);
  if (order.status === 'received') throw new DomainError('PURCHASE_ORDER_RECEIVED', 'A fully received purchase order cannot have an advance shipment notice.', 409);
  const orderLines = new Map(order.lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const resolved = input.lines.map((line) => {
    if (seen.has(line.purchaseOrderLineId)) throw new DomainError('DUPLICATE_ASN_LINE', 'Each purchase-order line may appear only once in an ASN.');
    seen.add(line.purchaseOrderLineId);
    const poLine = orderLines.get(line.purchaseOrderLineId);
    if (!poLine) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND', 'That line does not belong to this purchase order.', 404);
    return { poLine, quantity: parseQuantity(line.expectedQuantity) };
  });
  type NormalizedPackage = {
    key: string; code: string; type: AdvanceShipmentPackageType; parentKey: string | null; depth: number;
    contents: Array<{ purchaseOrderLineId: string; quantity: number }>;
  };
  const packageInputs = input.packages ?? [];
  if (packageInputs.length > 100) throw new DomainError('INVALID_ASN_PACKAGES', 'An ASN may contain at most 100 packages.');
  const packageByKey = new Map<string, NormalizedPackage>();
  const normalizedPackages = packageInputs.map((packageInput) => {
    const code = packageInput.code.trim();
    if (!code || code.length > 80 || /[\u0000-\u001f\u007f]/.test(code)) {
      throw new DomainError('INVALID_ASN_PACKAGE_CODE', 'Package codes must contain 1 to 80 visible characters.');
    }
    if (!advanceShipmentPackageTypes.has(packageInput.type)) throw new DomainError('INVALID_ASN_PACKAGE_TYPE', 'That package type is not supported.');
    const key = code.toLowerCase();
    if (packageByKey.has(key)) throw new DomainError('DUPLICATE_ASN_PACKAGE_CODE', 'Package codes must be unique within an ASN.');
    if (!Array.isArray(packageInput.contents) || packageInput.contents.length > 50) {
      throw new DomainError('INVALID_ASN_PACKAGE_CONTENTS', 'A package may contain up to 50 distinct ASN lines.');
    }
    const item: NormalizedPackage = { key, code, type: packageInput.type,
      parentKey: packageInput.parentPackageCode?.trim().toLowerCase() || null, depth: 0, contents: [] };
    packageByKey.set(key, item);
    return { item, contents: packageInput.contents };
  }).map(({ item }) => item);
  const childPackageKeys = new Set<string>();
  for (const [index, packageInput] of packageInputs.entries()) {
    const parentCode = packageInput.parentPackageCode?.trim();
    const child = normalizedPackages[index]!;
    if (!parentCode) continue;
    if (parentCode.length > 80 || child.parentKey === child.key) {
      throw new DomainError('INVALID_ASN_PACKAGE_PARENT', 'A package cannot be its own parent.');
    }
    if (!packageByKey.has(child.parentKey!)) throw new DomainError('INVALID_ASN_PACKAGE_PARENT', 'Every parent package must belong to the same ASN.');
    childPackageKeys.add(child.parentKey!);
  }
  const packageDepth = (key: string, visiting: Set<string>): number => {
    if (visiting.has(key)) throw new DomainError('ASN_PACKAGE_CYCLE', 'Package hierarchy cannot contain a cycle.');
    const item = packageByKey.get(key)!;
    if (!item.parentKey) return 0;
    const nextVisiting = new Set(visiting);
    nextVisiting.add(key);
    return packageDepth(item.parentKey, nextVisiting) + 1;
  };
  for (const item of normalizedPackages) {
    item.depth = packageDepth(item.key, new Set());
    if (item.depth > 7) throw new DomainError('ASN_PACKAGE_DEPTH_EXCEEDED', 'Package hierarchies may contain at most 8 levels.');
  }
  let packageContentCount = 0;
  const packageQuantityByLine = new Map<string, number>();
  const expectedAsnLineIds = new Set(resolved.map(({ poLine }) => poLine.id));
  for (const [index, packageInput] of packageInputs.entries()) {
    const item = normalizedPackages[index]!;
    if (childPackageKeys.has(item.key) && packageInput.contents.length > 0) {
      throw new DomainError('ASN_CONTAINER_HAS_CONTENTS', 'Only leaf packages may contain ASN line quantities.');
    }
    const seenContents = new Set<string>();
    for (const content of packageInput.contents) {
      if (!expectedAsnLineIds.has(content.purchaseOrderLineId)) {
        throw new DomainError('ASN_PACKAGE_LINE_NOT_FOUND', 'Package contents must refer to a line included in this ASN.', 404);
      }
      if (seenContents.has(content.purchaseOrderLineId)) {
        throw new DomainError('DUPLICATE_ASN_PACKAGE_CONTENT', 'A package may list each ASN line only once.');
      }
      seenContents.add(content.purchaseOrderLineId);
      packageContentCount += 1;
      if (packageContentCount > 1000) throw new DomainError('INVALID_ASN_PACKAGE_CONTENTS', 'An ASN may contain at most 1,000 package-line assignments.');
      const quantity = parseQuantity(content.quantity);
      const total = (packageQuantityByLine.get(content.purchaseOrderLineId) ?? 0) + quantity;
      if (!Number.isSafeInteger(total)) throw new DomainError('INVALID_ASN_PACKAGE_CONTENTS', 'Packaged quantities exceed the supported precision.');
      packageQuantityByLine.set(content.purchaseOrderLineId, total);
      item.contents.push({ purchaseOrderLineId: content.purchaseOrderLineId, quantity });
    }
  }
  if (normalizedPackages.length > 0) {
    for (const { poLine, quantity } of resolved) {
      if (packageQuantityByLine.get(poLine.id) !== quantity) {
        throw new DomainError('ASN_PACKAGE_QUANTITY_MISMATCH', `Package quantities for ${poLine.sku} must equal its expected ASN quantity.`, 409);
      }
    }
  }
  const details = { orderNumber: order.orderNumber, warehouseId: order.warehouseId, expectedArrival: input.expectedArrival ?? null,
    trackingReference, lines: resolved.map(({ poLine, quantity }) => ({ lineNumber: poLine.lineNumber, sku: poLine.sku, expectedQuantity: formatQuantity(quantity) })),
    packages: normalizedPackages.map((item) => ({ code: item.code, type: item.type,
      parentPackageCode: item.parentKey ? packageByKey.get(item.parentKey)!.code : null,
      contents: item.contents.map((content) => ({ lineNumber: resolved.find(({ poLine }) => poLine.id === content.purchaseOrderLineId)!.poLine.lineNumber,
        quantity: formatQuantity(content.quantity) })) })) };
  return { trackingReference, resolved, normalizedPackages, packageByKey, details };
}

function isoNow(): string {
  return new Date().toISOString();
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function parseStoredQuantity(value: string): number {
  return Number(value) === 0 ? 0 : parseQuantity(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function requestHash(value: unknown): string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function supplierFromRow(row: Row): Supplier {
  return {
    id: String(row.id),
    name: String(row.name),
    email: row.email === null ? null : String(row.email),
    phone: row.phone === null ? null : String(row.phone),
    active: Number(row.active) === 1,
    version: Number(row.version),
    createdAt: String(row.created_at),
  };
}

const discrepancyKinds: PurchaseOrderDiscrepancyKind[] = ['shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other'];
const discrepancyResolutionActions: PurchaseOrderDiscrepancyResolutionAction[] = ['supplier_credit', 'replacement', 'refund', 'no_action', 'other'];

export function validateDiscrepancy(input: ReportPurchaseOrderDiscrepancyInput) {
  if (!discrepancyKinds.includes(input.kind)) {
    throw new DomainError('INVALID_PURCHASE_ORDER_DISCREPANCY_KIND', 'Choose a supported discrepancy type.', 400);
  }
  const observed = parseStoredQuantity(input.observedQuantity);
  const note = input.note.trim().replace(/\s+/g, ' ');
  if (note.length < 3 || note.length > 240) {
    throw new DomainError('INVALID_PURCHASE_ORDER_DISCREPANCY_NOTE', 'Describe the discrepancy in 3 to 240 characters.', 400);
  }
  if (input.kind !== 'shortage' && observed <= 0) {
    throw new DomainError('INVALID_PURCHASE_ORDER_DISCREPANCY_QUANTITY', 'Enter a positive affected quantity.', 400);
  }
  return { observed, note };
}

export function checkObserved(input: ReportPurchaseOrderDiscrepancyInput, observed: number, expected: number) {
  if (input.kind === 'shortage' && observed >= expected) {
    throw new DomainError('DISCREPANCY_QUANTITY_INVALID', 'A shortage quantity must be less than the outstanding quantity.', 400);
  }
  if (input.kind === 'overage' && observed <= expected) {
    throw new DomainError('DISCREPANCY_QUANTITY_INVALID', 'An overage quantity must be greater than the outstanding quantity.', 400);
  }
}

export function validateResolution(input: ResolvePurchaseOrderDiscrepancyInput) {
  const resolutionNote = input.resolutionNote.trim().replace(/\s+/g, ' ');
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new DomainError('INVALID_DISCREPANCY_VERSION', 'A positive discrepancy version is required.', 400);
  }
  if (resolutionNote.length < 3 || resolutionNote.length > 240) {
    throw new DomainError('INVALID_PURCHASE_ORDER_DISCREPANCY_RESOLUTION', 'Describe the resolution in 3 to 240 characters.', 400);
  }
  if (!discrepancyResolutionActions.includes(input.resolutionAction)) {
    throw new DomainError('INVALID_PURCHASE_ORDER_DISCREPANCY_RESOLUTION_ACTION', 'Choose a valid resolution action.', 400);
  }
  return resolutionNote;
}

export function checkResolution(current: PurchaseOrderDiscrepancy, input: ResolvePurchaseOrderDiscrepancyInput) {
  if (current.status !== 'open') {
    throw new DomainError('PURCHASE_ORDER_DISCREPANCY_RESOLVED', 'This discrepancy is already resolved.', 409);
  }
  if (current.version !== input.expectedVersion) {
    throw new DomainError('PURCHASE_ORDER_DISCREPANCY_VERSION_CONFLICT', 'This discrepancy changed. Reload it before resolving.', 409);
  }
}

export function discrepancyFromRow(row: Row): PurchaseOrderDiscrepancy {
  return {
    id: String(row.id),
    purchaseOrderId: String(row.purchase_order_id),
    orderNumber: String(row.order_number),
    lineId: String(row.purchase_order_line_id),
    lineNumber: Number(row.line_number),
    sku: String(row.sku_snapshot),
    warehouseId: String(row.warehouse_id),
    warehouseCode: String(row.warehouse_code),
    kind: String(row.kind) as PurchaseOrderDiscrepancyKind,
    expectedAtReport: formatQuantity(Number(row.expected_milli)),
    observedQuantity: formatQuantity(Number(row.observed_milli)),
    note: String(row.note),
    status: String(row.status) as PurchaseOrderDiscrepancyStatus,
    version: Number(row.version),
    reportedBy: String(row.reported_by),
    reportedAt: String(row.reported_at),
    resolvedBy: row.resolved_by === null ? null : String(row.resolved_by),
    resolvedAt: row.resolved_at === null ? null : String(row.resolved_at),
    resolutionNote: row.resolution_note === null ? null : String(row.resolution_note),
    resolutionAction: row.resolution_action === null || row.resolution_action === undefined
      ? null : String(row.resolution_action) as PurchaseOrderDiscrepancyResolutionAction,
  };
}

/** Async supplier and purchase-order port; the local adapter owns tenant-scoped transactions. */
export class SqliteProcurementRepository implements ProcurementRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async listSuppliers(tenantId: string): Promise<Supplier[]> {
    const rows = this.db.prepare(`SELECT id, name, email, phone, active, version, created_at
      FROM suppliers WHERE tenant_id = ? AND active = 1 ORDER BY name, id`).all(tenantId) as Row[];
    return rows.map(supplierFromRow);
  }

  async createSupplier(context: ProcurementContext, input: CreateSupplierInput): Promise<IdempotentResult<Supplier>> {
    return this.withIdempotency(context, 'procurement.supplier.create', input, async () => {
      const name = input.name.trim().replace(/\s+/g, ' ');
      if (!name) throw new DomainError('INVALID_SUPPLIER', 'Supplier name is required.');
      const nameKey = name.normalize('NFKC').toLocaleLowerCase('en');
      const email = input.email?.trim().toLowerCase() || null;
      const phone = input.phone?.trim() || null;
      const createdAt = isoNow();
      const id = randomUUID();
      try {
        this.db.prepare(`INSERT INTO suppliers
          (id, tenant_id, name, name_key, email, phone, active, version, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)`)
          .run(id, context.tenantId, name, nameKey, email, phone, context.actorId, createdAt, createdAt);
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: suppliers.tenant_id, suppliers.name_key')) {
          throw new DomainError('SUPPLIER_ALREADY_EXISTS', 'A supplier with that name already exists.', 409);
        }
        throw error;
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.supplier.create',
        resourceType: 'supplier', resourceId: id, details: { name }, occurredAt: createdAt,
      });
      const row = this.db.prepare(`SELECT id, name, email, phone, active, version, created_at
        FROM suppliers WHERE tenant_id = ? AND id = ?`).get(context.tenantId, id) as Row;
      return supplierFromRow(row);
    });
  }

  async listPurchaseOrders(tenantId: string): Promise<PurchaseOrder[]> {
    return this.readPurchaseOrders(tenantId);
  }

  async searchPurchaseOrders(
    tenantId: string,
    warehouseIds: readonly string[],
    exactOrderNumber?: string,
  ): Promise<{ orders: PurchaseOrder[]; totalCount: number }> {
    const scopedWarehouseIds = [...new Set(warehouseIds.filter((warehouseId) => warehouseId.length > 0))];
    if (scopedWarehouseIds.length === 0) return { orders: [], totalCount: 0 };
    const where = `tenant_id = ? AND warehouse_id IN (${scopedWarehouseIds.map(() => '?').join(',')})${exactOrderNumber ? ' AND upper(order_number) = ?' : ''}`;
    const values = [tenantId, ...scopedWarehouseIds, ...(exactOrderNumber ? [exactOrderNumber] : [])];
    const countRow = this.db.prepare(`SELECT COUNT(*) AS count FROM purchase_orders WHERE ${where}`).get(...values) as Row;
    const selected = this.db.prepare(`SELECT id FROM purchase_orders WHERE ${where}
      ORDER BY created_at DESC, order_number, id LIMIT 4`).all(...values) as Row[];
    const orders = this.readPurchaseOrders(tenantId, selected.map((row) => String(row.id)));
    return { orders, totalCount: Number(countRow.count) };
  }

  async listAdvanceShipmentNotices(tenantId: string): Promise<AdvanceShipmentNotice[]> {
    const rows = this.db.prepare(`SELECT n.id, n.purchase_order_id, n.order_number, n.warehouse_id, n.warehouse_code,
        n.supplier_id, n.supplier_name, n.status, n.expected_arrival, n.tracking_reference, n.version,
        n.created_by, n.created_at, n.arrived_by, n.arrived_at, n.cancelled_by, n.cancelled_at, n.cancellation_reason,
        l.id AS line_id, l.purchase_order_line_id, l.line_number, l.sku_snapshot, l.product_name_snapshot,
        l.uom_snapshot, l.expected_milli
      FROM advance_shipment_notices n LEFT JOIN advance_shipment_notice_lines l
        ON l.tenant_id = n.tenant_id AND l.notice_id = n.id
      WHERE n.tenant_id = ? ORDER BY n.created_at DESC, n.id, l.line_number`).all(tenantId) as Row[];
    const notices = new Map<string, AdvanceShipmentNotice>();
    for (const row of rows) {
      const id = String(row.id);
      let notice = notices.get(id);
      if (!notice) {
        notice = { id, purchaseOrderId: String(row.purchase_order_id), orderNumber: String(row.order_number),
          warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code), supplierId: String(row.supplier_id),
          supplierName: String(row.supplier_name), status: String(row.status) as AdvanceShipmentNotice['status'],
          expectedArrival: row.expected_arrival === null ? null : String(row.expected_arrival),
          trackingReference: row.tracking_reference === null ? null : String(row.tracking_reference), version: Number(row.version),
          createdBy: String(row.created_by), createdAt: String(row.created_at), arrivedBy: row.arrived_by === null ? null : String(row.arrived_by),
          arrivedAt: row.arrived_at === null ? null : String(row.arrived_at), cancelledBy: row.cancelled_by === null ? null : String(row.cancelled_by),
          cancelledAt: row.cancelled_at === null ? null : String(row.cancelled_at),
          cancellationReason: row.cancellation_reason === null ? null : String(row.cancellation_reason), lines: [], packages: [] };
        notices.set(id, notice);
      }
      if (row.line_id !== null) notice.lines.push({ id: String(row.line_id), purchaseOrderLineId: String(row.purchase_order_line_id),
        lineNumber: Number(row.line_number), sku: String(row.sku_snapshot), productName: String(row.product_name_snapshot),
        uom: String(row.uom_snapshot), expectedQuantity: formatQuantity(Number(row.expected_milli)) });
    }
    const packageRows = this.db.prepare(`SELECT p.id, p.notice_id, p.package_code, p.package_type, parent.package_code AS parent_package_code,
        c.notice_line_id, c.quantity_milli, l.purchase_order_line_id, l.line_number, l.sku_snapshot, l.product_name_snapshot, l.uom_snapshot
      FROM advance_shipment_notice_packages p
      LEFT JOIN advance_shipment_notice_packages parent
        ON parent.tenant_id = p.tenant_id AND parent.notice_id = p.notice_id AND parent.id = p.parent_package_id
      LEFT JOIN advance_shipment_notice_package_contents c
        ON c.tenant_id = p.tenant_id AND c.notice_id = p.notice_id AND c.package_id = p.id
      LEFT JOIN advance_shipment_notice_lines l
        ON l.tenant_id = c.tenant_id AND l.notice_id = c.notice_id AND l.id = c.notice_line_id
      WHERE p.tenant_id = ? ORDER BY p.notice_id, p.package_code COLLATE NOCASE, l.line_number`).all(tenantId) as Row[];
    const packages = new Map<string, AdvanceShipmentNotice['packages'][number]>();
    for (const row of packageRows) {
      const notice = notices.get(String(row.notice_id));
      if (!notice) continue;
      const packageId = String(row.id);
      let item = packages.get(packageId);
      if (!item) {
        item = { id: packageId, code: String(row.package_code), type: String(row.package_type) as AdvanceShipmentPackageType,
          parentPackageCode: row.parent_package_code === null ? null : String(row.parent_package_code), contents: [] };
        packages.set(packageId, item);
        notice.packages.push(item);
      }
      if (row.notice_line_id !== null) item.contents.push({ purchaseOrderLineId: String(row.purchase_order_line_id),
        lineNumber: Number(row.line_number), sku: String(row.sku_snapshot), productName: String(row.product_name_snapshot),
        uom: String(row.uom_snapshot), quantity: formatQuantity(Number(row.quantity_milli)) });
    }
    return [...notices.values()];
  }

  async createAdvanceShipmentNotice(context: ProcurementContext, purchaseOrderId: string, input: CreateAdvanceShipmentNoticeInput): Promise<IdempotentResult<AdvanceShipmentNotice>> {
    const result = await this.withIdempotency(context, 'procurement.asn.create', { purchaseOrderId, ...input }, async () => {
      const order = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === purchaseOrderId);
      if (!order) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
      const { trackingReference, resolved, normalizedPackages, details } = prepareShipmentNotice(order, input);
      const aggregate = this.db.prepare(`SELECT COALESCE(SUM(l.expected_milli), 0) AS expected_milli
        FROM advance_shipment_notice_lines l JOIN advance_shipment_notices n ON n.tenant_id = l.tenant_id AND n.id = l.notice_id
        WHERE n.tenant_id = ? AND n.status <> 'cancelled' AND l.purchase_order_line_id = ?`);
      for (const { poLine, quantity } of resolved) {
        const existing = Number((aggregate.get(context.tenantId, poLine.id) as Row).expected_milli);
        if (existing + quantity > parseStoredQuantity(poLine.ordered)) throw new DomainError('ASN_QUANTITY_EXCEEDS_ORDERED', `Expected ASN quantity for ${poLine.sku} exceeds its ordered quantity.`, 409);
      }
      const row = this.db.prepare(`SELECT po.order_number, po.warehouse_id, w.code AS warehouse_code, po.supplier_id, s.name AS supplier_name
        FROM purchase_orders po JOIN warehouses w ON w.tenant_id = po.tenant_id AND w.id = po.warehouse_id
        JOIN suppliers s ON s.tenant_id = po.tenant_id AND s.id = po.supplier_id WHERE po.tenant_id = ? AND po.id = ?`)
        .get(context.tenantId, purchaseOrderId) as {
          order_number: string; warehouse_id: string; warehouse_code: string; supplier_id: string; supplier_name: string;
        } | undefined;
      if (!row) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
      const id = randomUUID(); const createdAt = isoNow();
      this.db.prepare(`INSERT INTO advance_shipment_notices
        (id, tenant_id, purchase_order_id, order_number, warehouse_id, warehouse_code, supplier_id, supplier_name,
         status, expected_arrival, tracking_reference, version, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'announced', ?, ?, 1, ?, ?)`)
        .run(id, context.tenantId, purchaseOrderId, row.order_number, row.warehouse_id, row.warehouse_code, row.supplier_id, row.supplier_name,
          input.expectedArrival ?? null, trackingReference, context.actorId, createdAt);
      const insert = this.db.prepare(`INSERT INTO advance_shipment_notice_lines
        (id, tenant_id, notice_id, purchase_order_line_id, line_number, sku_snapshot, product_name_snapshot, uom_snapshot, expected_milli)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const noticeLineIds = new Map<string, string>();
      for (const { poLine, quantity } of resolved) {
        const lineId = randomUUID();
        insert.run(lineId, context.tenantId, id, poLine.id, poLine.lineNumber, poLine.sku, poLine.name, poLine.uom, quantity);
        noticeLineIds.set(poLine.id, lineId);
      }
      const insertPackage = this.db.prepare(`INSERT INTO advance_shipment_notice_packages
        (id, tenant_id, notice_id, package_code, package_type, parent_package_id) VALUES (?, ?, ?, ?, ?, ?)`);
      const packageIds = new Map<string, string>();
      for (const item of [...normalizedPackages].sort((a, b) => a.depth - b.depth)) {
        const packageId = randomUUID();
        insertPackage.run(packageId, context.tenantId, id, item.code, item.type, item.parentKey ? packageIds.get(item.parentKey) ?? null : null);
        packageIds.set(item.key, packageId);
      }
      const insertPackageContent = this.db.prepare(`INSERT INTO advance_shipment_notice_package_contents
        (tenant_id, notice_id, package_id, notice_line_id, quantity_milli) VALUES (?, ?, ?, ?, ?)`);
      for (const item of normalizedPackages) {
        for (const content of item.contents) {
          insertPackageContent.run(context.tenantId, id, packageIds.get(item.key)!, noticeLineIds.get(content.purchaseOrderLineId)!, content.quantity);
        }
      }
      await this.auditEvents.append({ tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.asn.announce',
        resourceType: 'advance_shipment_notice', resourceId: id,
        details, occurredAt: createdAt });
      return this.readAdvanceShipmentNotice(context.tenantId, id);
    });
    if (!Array.isArray((result.result as AdvanceShipmentNotice & { packages?: unknown }).packages)) {
      result.result = await this.readAdvanceShipmentNotice(context.tenantId, result.result.id);
    }
    return result;
  }

  async arriveAdvanceShipmentNotice(context: ProcurementContext, noticeId: string, expectedVersion: number): Promise<IdempotentResult<AdvanceShipmentNotice>> {
    return this.transitionAdvanceShipmentNotice(context, noticeId, expectedVersion, 'arrived');
  }

  async cancelAdvanceShipmentNotice(context: ProcurementContext, noticeId: string, expectedVersion: number, reason?: string): Promise<IdempotentResult<AdvanceShipmentNotice>> {
    return this.transitionAdvanceShipmentNotice(context, noticeId, expectedVersion, 'cancelled', reason);
  }

  private async transitionAdvanceShipmentNotice(context: ProcurementContext, noticeId: string, expectedVersion: number, status: 'arrived' | 'cancelled', reason?: string): Promise<IdempotentResult<AdvanceShipmentNotice>> {
    const cleanReason = reason?.trim().replace(/\s+/g, ' ') || null;
    return this.withIdempotency(context, `procurement.asn.${status}`, { noticeId, expectedVersion, ...(status === 'cancelled' ? { reason: cleanReason } : {}) }, async () => {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new DomainError('INVALID_ASN_VERSION', 'A positive ASN version is required.');
      if (status === 'cancelled' && cleanReason && cleanReason.length > 240) throw new DomainError('INVALID_ASN_REASON', 'Cancellation reason must be 240 characters or fewer.');
      const current = await this.readAdvanceShipmentNotice(context.tenantId, noticeId);
      if (current.status === status) return current;
      if (current.status !== 'announced') throw new DomainError('ASN_STATE_CONFLICT', 'Only an announced ASN can be arrived or cancelled.', 409);
      if (current.version !== expectedVersion) throw new DomainError('ASN_VERSION_CONFLICT', 'This ASN changed. Reload it before continuing.', 409);
      const changedAt = isoNow();
      const update = status === 'arrived'
        ? this.db.prepare(`UPDATE advance_shipment_notices SET status = 'arrived', arrived_by = ?, arrived_at = ?, version = version + 1
          WHERE tenant_id = ? AND id = ? AND status = 'announced' AND version = ?`).run(context.actorId, changedAt, context.tenantId, noticeId, expectedVersion)
        : this.db.prepare(`UPDATE advance_shipment_notices SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?, cancellation_reason = ?, version = version + 1
          WHERE tenant_id = ? AND id = ? AND status = 'announced' AND version = ?`).run(context.actorId, changedAt, cleanReason, context.tenantId, noticeId, expectedVersion);
      if (Number(update.changes) !== 1) throw new DomainError('ASN_VERSION_CONFLICT', 'This ASN changed. Reload it before continuing.', 409);
      await this.auditEvents.append({ tenantId: context.tenantId, actorId: context.actorId, action: `procurement.asn.${status}`,
        resourceType: 'advance_shipment_notice', resourceId: noticeId,
        details: { orderNumber: current.orderNumber, previousStatus: current.status, status, reason: status === 'cancelled' ? cleanReason : undefined }, occurredAt: changedAt });
      return this.readAdvanceShipmentNotice(context.tenantId, noticeId);
    });
  }

  private async readAdvanceShipmentNotice(tenantId: string, noticeId: string): Promise<AdvanceShipmentNotice> {
    const notice = (await this.listAdvanceShipmentNotices(tenantId)).find((item) => item.id === noticeId);
    if (!notice) throw new DomainError('ASN_NOT_FOUND', 'Advance shipment notice was not found.', 404);
    return notice;
  }

  private readPurchaseOrders(tenantId: string, purchaseOrderIds?: readonly string[]): PurchaseOrder[] {
    if (purchaseOrderIds && purchaseOrderIds.length === 0) return [];
    const orderFilter = purchaseOrderIds ? ` AND purchase_orders.id IN (${purchaseOrderIds.map(() => '?').join(',')})` : '';
    const rows = this.db.prepare(`SELECT purchase_orders.id, purchase_orders.order_number, purchase_orders.supplier_id,
        suppliers.name AS supplier_name, purchase_orders.warehouse_id, warehouses.code AS warehouse_code,
        purchase_orders.status, purchase_orders.cancelled_at, purchase_orders.expected_date,
        purchase_orders.version, purchase_orders.created_at, purchase_orders.updated_at,
        purchase_order_lines.id AS line_id, purchase_order_lines.line_number, purchase_order_lines.product_id,
        purchase_order_lines.sku_snapshot, purchase_order_lines.name_snapshot, purchase_order_lines.uom_snapshot,
        purchase_order_lines.ordered_milli, purchase_order_lines.received_milli
      FROM purchase_orders
      JOIN suppliers ON suppliers.tenant_id = purchase_orders.tenant_id AND suppliers.id = purchase_orders.supplier_id
      JOIN warehouses ON warehouses.tenant_id = purchase_orders.tenant_id AND warehouses.id = purchase_orders.warehouse_id
      LEFT JOIN purchase_order_lines ON purchase_order_lines.tenant_id = purchase_orders.tenant_id
        AND purchase_order_lines.purchase_order_id = purchase_orders.id
      WHERE purchase_orders.tenant_id = ?${orderFilter}
      ORDER BY purchase_orders.created_at DESC, purchase_orders.order_number, purchase_orders.id, purchase_order_lines.line_number`)
      .all(tenantId, ...(purchaseOrderIds ?? [])) as Row[];
    const orders = new Map<string, PurchaseOrder>();
    for (const row of rows) {
      const id = String(row.id);
      let order = orders.get(id);
      if (!order) {
        order = {
          id,
          orderNumber: String(row.order_number),
          supplierId: String(row.supplier_id),
          supplierName: String(row.supplier_name),
          warehouseId: String(row.warehouse_id),
          warehouseCode: String(row.warehouse_code),
          status: row.cancelled_at === null ? String(row.status) as PurchaseOrder['status'] : 'cancelled',
          expectedDate: row.expected_date === null ? null : String(row.expected_date),
          version: Number(row.version),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
          lines: [],
        };
        orders.set(id, order);
      }
      if (row.line_id !== null) {
        const ordered = Number(row.ordered_milli);
        const received = Number(row.received_milli);
        order.lines.push({
          id: String(row.line_id), lineNumber: Number(row.line_number), productId: String(row.product_id),
          sku: String(row.sku_snapshot), name: String(row.name_snapshot), uom: String(row.uom_snapshot),
          ordered: formatQuantity(ordered), received: formatQuantity(received), outstanding: formatQuantity(ordered - received),
        });
      }
    }
    return [...orders.values()];
  }

  async createPurchaseOrder(context: ProcurementContext, input: CreatePurchaseOrderInput): Promise<IdempotentResult<PurchaseOrder>> {
    return this.withIdempotency(context, 'procurement.purchase_order.create', input, async () => {
      if(input.reorderApproval) {
        if(!input.warehouseId || input.expectedDate!==undefined) throw new DomainError('REORDER_STALE','Review the scheduled order.',409);
        await decideReorder(sqliteReorderTx(this.db,context.tenantId),context.tenantId,input.warehouseId,
          context.actorId,input.reorderApproval,input);
      }
      if (input.expectedDate !== undefined && !validDate(input.expectedDate)) {
        throw new DomainError('INVALID_EXPECTED_DATE', 'Expected date must be a real calendar date in YYYY-MM-DD format.');
      }
      if (input.lines.length < 1 || input.lines.length > 50) {
        throw new DomainError('INVALID_PURCHASE_ORDER', 'A purchase order must contain between 1 and 50 lines.');
      }
      const supplier = this.db.prepare(`SELECT id, active FROM suppliers WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, input.supplierId) as Row | undefined;
      if (!supplier || Number(supplier.active) !== 1) {
        throw new DomainError('SUPPLIER_NOT_FOUND', 'An active supplier was not found.', 404);
      }
      const warehouse = input.warehouseId
        ? this.db.prepare('SELECT id, code FROM warehouses WHERE tenant_id = ? AND id = ?')
          .get(context.tenantId, input.warehouseId) as Row | undefined
        : this.db.prepare('SELECT id, code FROM warehouses WHERE tenant_id = ? ORDER BY code LIMIT 1')
          .get(context.tenantId) as Row | undefined;
      if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'The selected warehouse was not found.', 404);
      const receivingLocation = this.db.prepare(`SELECT id FROM locations
        WHERE tenant_id = ? AND warehouse_id = ? AND kind = 'receiving' AND active = 1
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        ORDER BY code LIMIT 1`).get(context.tenantId, String(warehouse.id));
      if (!receivingLocation) {
        throw new DomainError('WAREHOUSE_RECEIVING_LOCATION_REQUIRED', 'Add an active receiving leaf to this warehouse before creating purchase orders.', 409);
      }
      const resolved: Array<{ productId: string; sku: string; name: string; uom: string; quantity: number } & SupplierOfferSnapshot> = [];
      const seen = new Set<string>();
      for (const line of input.lines) {
        const sku = line.sku.trim().toUpperCase();
        const product = this.db.prepare(`SELECT id, sku, name, uom FROM products
          WHERE tenant_id = ? AND active = 1 AND sku = ?`).get(context.tenantId, sku) as Row | undefined;
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', `No active product matches “${sku}”.`, 404);
        const productId = String(product.id);
        if (seen.has(productId)) throw new DomainError('DUPLICATE_PURCHASE_ORDER_LINE', 'Add each product once and combine its quantity.', 400);
        seen.add(productId);
        const quantity = parseQuantity(line.quantity);
        const supplierOffer = resolveSupplierOffer(this.db, context.tenantId, productId, input.supplierId, quantity);
        resolved.push({ productId, sku: String(product.sku), name: String(product.name), uom: String(product.uom), quantity, ...supplierOffer });
      }
      const id = randomUUID();
      const orderNumber = `PO-${randomUUID().slice(0, 8).toUpperCase()}`;
      const createdAt = isoNow();
      this.db.prepare(`INSERT INTO purchase_orders
        (id, tenant_id, order_number, supplier_id, warehouse_id, status, expected_date, version, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, 1, ?, ?, ?)`)
        .run(id, context.tenantId, orderNumber, input.supplierId, String(warehouse.id), input.expectedDate ?? null, context.actorId, createdAt, createdAt);
      const insertLine = this.db.prepare(`INSERT INTO purchase_order_lines
        (id, tenant_id, purchase_order_id, line_number, product_id, sku_snapshot, name_snapshot, uom_snapshot,
          ordered_milli, received_milli, supplier_sku_snapshot, supplier_unit_cost_minor, supplier_currency_code)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`);
      for (const [index, line] of resolved.entries()) {
        insertLine.run(randomUUID(), context.tenantId, id, index + 1, line.productId, line.sku, line.name, line.uom,
          line.quantity, line.supplierSkuSnapshot, line.supplierUnitCostMinor, line.supplierCurrencyCode);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.purchase_order.create',
        resourceType: 'purchase_order', resourceId: id,
        details: {
          orderNumber, supplierId: input.supplierId, warehouseId: String(warehouse.id), warehouseCode: String(warehouse.code),
          ...(input.reorderApproval ? {reorderApproval:input.reorderApproval} : {}),
          lines: resolved.map(({ sku, quantity }) => ({ sku, quantity: formatQuantity(quantity) })),
        },
        occurredAt: createdAt,
      });
      const order = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === id);
      if (!order) throw new DomainError('PURCHASE_ORDER_CREATE_FAILED', 'The purchase order could not be loaded after creation.', 500);
      return order;
    });
  }

  async updatePurchaseOrder(
    context: ProcurementContext,
    purchaseOrderId: string,
    input: UpdatePurchaseOrderInput,
  ): Promise<IdempotentResult<PurchaseOrder>> {
    return this.withIdempotency(context, 'procurement.purchase_order.update', { purchaseOrderId, ...input }, async () => {
      const current = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === purchaseOrderId);
      if (!current) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
      if (current.status === 'cancelled') throw new DomainError('PURCHASE_ORDER_CANCELLED', 'A cancelled purchase order cannot be edited.', 409);
      if (current.status === 'received') throw new DomainError('PURCHASE_ORDER_RECEIVED', 'A fully received purchase order cannot be edited.', 409);
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw new DomainError('INVALID_PURCHASE_ORDER_VERSION', 'A positive purchase-order version is required.', 400);
      }
      if (input.expectedVersion !== current.version) {
        throw new DomainError('PURCHASE_ORDER_VERSION_CONFLICT', 'This purchase order changed. Reload it before saving your edits.', 409);
      }
      if (input.expectedDate !== undefined && input.expectedDate !== null && !validDate(input.expectedDate)) {
        throw new DomainError('INVALID_EXPECTED_DATE', 'Expected date must be a real calendar date in YYYY-MM-DD format.');
      }
      if (input.lines.length < 1 || input.lines.length > 50) {
        throw new DomainError('INVALID_PURCHASE_ORDER', 'A purchase order must contain between 1 and 50 lines.', 400);
      }
      const supplierId = input.supplierId ?? current.supplierId;
      const supplier = this.db.prepare(`SELECT id, active FROM suppliers WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, supplierId) as Row | undefined;
      if (!supplier || Number(supplier.active) !== 1) {
        throw new DomainError('SUPPLIER_NOT_FOUND', 'An active supplier was not found.', 404);
      }
      const warehouseId = input.warehouseId ?? current.warehouseId;
      const warehouse = this.db.prepare('SELECT id, code FROM warehouses WHERE tenant_id = ? AND id = ?')
        .get(context.tenantId, warehouseId) as Row | undefined;
      if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'The selected warehouse was not found.', 404);
      const receivingLocation = this.db.prepare(`SELECT id FROM locations
        WHERE tenant_id = ? AND warehouse_id = ? AND kind = 'receiving' AND active = 1
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        ORDER BY code LIMIT 1`).get(context.tenantId, warehouseId);
      if (!receivingLocation) {
        throw new DomainError('WAREHOUSE_RECEIVING_LOCATION_REQUIRED', 'Add an active receiving leaf to this warehouse before editing purchase orders.', 409);
      }

      const hasReceivedStock = current.lines.some((line) => parseStoredQuantity(line.received) > 0);
      if (hasReceivedStock && (supplierId !== current.supplierId || warehouseId !== current.warehouseId)) {
        throw new DomainError('PURCHASE_ORDER_HEADER_LOCKED', 'Supplier and warehouse cannot change after goods have been received.', 409);
      }
      const openDiscrepancyLineIds = new Set((this.db.prepare(`SELECT purchase_order_line_id
        FROM purchase_order_discrepancies
        WHERE tenant_id = ? AND purchase_order_id = ? AND status = 'open'`)
        .all(context.tenantId, purchaseOrderId) as Row[]).map((row) => String(row.purchase_order_line_id)));
      const hasOpenDiscrepancy = this.db.prepare(`SELECT id FROM purchase_order_discrepancies
        WHERE tenant_id = ? AND purchase_order_id = ? AND status = 'open' LIMIT 1`)
        .get(context.tenantId, purchaseOrderId);
      const activeAsnLines = this.db.prepare(`SELECT l.purchase_order_line_id, SUM(l.expected_milli) AS expected_milli
        FROM advance_shipment_notice_lines l JOIN advance_shipment_notices n
          ON n.tenant_id = l.tenant_id AND n.id = l.notice_id
        WHERE n.tenant_id = ? AND n.purchase_order_id = ? AND n.status <> 'cancelled'
        GROUP BY l.purchase_order_line_id`).all(context.tenantId, purchaseOrderId) as Row[];
      const asnQuantityByLine = new Map(activeAsnLines.map((row) => [String(row.purchase_order_line_id), Number(row.expected_milli)]));
      const historicalAsnLineIds = new Set((this.db.prepare(`SELECT DISTINCT l.purchase_order_line_id
        FROM advance_shipment_notice_lines l JOIN advance_shipment_notices n
          ON n.tenant_id = l.tenant_id AND n.id = l.notice_id
        WHERE n.tenant_id = ? AND n.purchase_order_id = ?`)
        .all(context.tenantId, purchaseOrderId) as Row[]).map((row) => String(row.purchase_order_line_id)));
      if (activeAsnLines.length && warehouseId !== current.warehouseId) {
        throw new DomainError('PURCHASE_ORDER_ASN_OPEN', 'Arrived or announced ASNs protect the purchase-order warehouse.', 409);
      }
      if (hasOpenDiscrepancy && (supplierId !== current.supplierId || warehouseId !== current.warehouseId)) {
        throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN', 'Resolve open receiving discrepancies before changing the purchase-order supplier or warehouse.', 409);
      }
      const currentLines = new Map(current.lines.map((line) => [line.id, line]));
      const seenLineIds = new Set<string>();
      const seenProductIds = new Set<string>();
      const resolved: Array<{
        lineId?: string; productId: string; sku: string; name: string; uom: string; quantity: number; received: number;
        supplierOffer: SupplierOfferSnapshot | null;
      }> = [];
      for (const line of input.lines) {
        let existing: PurchaseOrder['lines'][number] | undefined;
        if (line.lineId !== undefined) {
          existing = currentLines.get(line.lineId);
          if (!existing) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND', 'That line does not belong to this purchase order.', 404);
          if (seenLineIds.has(line.lineId)) throw new DomainError('DUPLICATE_PURCHASE_ORDER_LINE_ID', 'Each existing purchase-order line may appear only once.', 400);
          seenLineIds.add(line.lineId);
        }
        const sku = line.sku.trim().toUpperCase();
        const product = this.db.prepare(`SELECT id, sku, name, uom FROM products WHERE tenant_id = ? AND active = 1 AND sku = ?`)
          .get(context.tenantId, sku) as Row | undefined;
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', `No active product matches “${sku}”.`, 404);
        const productId = String(product.id);
        if (seenProductIds.has(productId)) {
          throw new DomainError('DUPLICATE_PURCHASE_ORDER_LINE', 'Add each product once and combine its quantity.', 400);
        }
        seenProductIds.add(productId);
        const quantity = parseQuantity(line.quantity);
        const received = existing ? parseStoredQuantity(existing.received) : 0;
        if (received > 0 && productId !== existing?.productId) {
          throw new DomainError('PURCHASE_ORDER_RECEIVED_LINE_LOCKED', 'The product on a line with received goods cannot change.', 409);
        }
        if (existing && openDiscrepancyLineIds.has(existing.id) && productId !== existing.productId) {
          throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN', 'Resolve open discrepancies before changing the product on that line.', 409);
        }
        if (existing && asnQuantityByLine.has(existing.id) && productId !== existing.productId) {
          throw new DomainError('PURCHASE_ORDER_ASN_OPEN', 'Arrived or announced ASNs protect the product identity of their lines.', 409);
        }
        if (quantity < received) {
          throw new DomainError('PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED', 'Ordered quantity cannot be lower than the quantity already received.', 409);
        }
        if (quantity < (asnQuantityByLine.get(existing?.id ?? '') ?? 0)) {
          throw new DomainError('PURCHASE_ORDER_ASN_QUANTITY_CONFLICT', 'Ordered quantity cannot be lower than the quantity committed by active ASNs.', 409);
        }
        const supplierOffer = received > 0
          ? null
          : resolveSupplierOffer(this.db, context.tenantId, productId, supplierId, quantity);
        resolved.push({
          ...(line.lineId ? { lineId: line.lineId } : {}), productId, sku: String(product.sku), name: String(product.name),
          uom: String(product.uom), quantity, received, supplierOffer,
        });
      }
      const removedLines = current.lines.filter((line) => !seenLineIds.has(line.id));
      if (removedLines.some((line) => openDiscrepancyLineIds.has(line.id))) {
        throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN', 'Resolve open discrepancies before removing their purchase-order lines.', 409);
      }
      if (removedLines.some((line) => historicalAsnLineIds.has(line.id))) {
        throw new DomainError('PURCHASE_ORDER_ASN_HISTORY', 'A purchase-order line referenced by an ASN cannot be removed; its shipment history is retained.', 409);
      }
      if (removedLines.some((line) => parseStoredQuantity(line.received) > 0)) {
        throw new DomainError('PURCHASE_ORDER_RECEIVED_LINE_REQUIRED', 'Lines with received goods must remain on the purchase order.', 409);
      }

      const expectedDate = input.expectedDate === undefined ? current.expectedDate : input.expectedDate;
      const allReceived = resolved.every((line) => line.quantity === line.received);
      const anyReceived = resolved.some((line) => line.received > 0);
      const nextStatus: PurchaseOrder['status'] = allReceived ? 'received' : anyReceived ? 'partially_received' : 'open';
      const updatedAt = isoNow();
      const headerUpdate = this.db.prepare(`UPDATE purchase_orders
        SET supplier_id = ?, warehouse_id = ?, expected_date = ?, status = ?, version = version + 1, updated_at = ?
        WHERE tenant_id = ? AND id = ? AND version = ? AND cancelled_at IS NULL`)
        .run(supplierId, warehouseId, expectedDate, nextStatus, updatedAt, context.tenantId, purchaseOrderId, input.expectedVersion);
      if (Number(headerUpdate.changes) !== 1) {
        throw new DomainError('PURCHASE_ORDER_VERSION_CONFLICT', 'This purchase order changed. Reload it before saving your edits.', 409);
      }

      for (const line of removedLines) {
        this.db.prepare(`DELETE FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
          .run(context.tenantId, purchaseOrderId, line.id);
      }
      const maxLineNumber = Number((this.db.prepare(`SELECT COALESCE(MAX(line_number), 0) AS line_number
        FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ?`)
        .get(context.tenantId, purchaseOrderId) as Row).line_number);
      const moveLineToTemporaryNumber = this.db.prepare(`UPDATE purchase_order_lines SET line_number = ?
        WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`);
      for (const [index, line] of resolved.entries()) {
        if (line.lineId) moveLineToTemporaryNumber.run(maxLineNumber + index + 1, context.tenantId, purchaseOrderId, line.lineId);
      }
      for (const [index, line] of resolved.entries()) {
        if (line.lineId) {
          if (line.supplierOffer) {
            this.db.prepare(`UPDATE purchase_order_lines SET line_number = ?, product_id = ?, sku_snapshot = ?,
                name_snapshot = ?, uom_snapshot = ?, ordered_milli = ?, supplier_sku_snapshot = ?,
                supplier_unit_cost_minor = ?, supplier_currency_code = ?
              WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
              .run(index + 1, line.productId, line.sku, line.name, line.uom, line.quantity,
                line.supplierOffer.supplierSkuSnapshot, line.supplierOffer.supplierUnitCostMinor,
                line.supplierOffer.supplierCurrencyCode, context.tenantId, purchaseOrderId, line.lineId);
          } else {
            this.db.prepare(`UPDATE purchase_order_lines SET line_number = ?, product_id = ?, sku_snapshot = ?,
                name_snapshot = ?, uom_snapshot = ?, ordered_milli = ?
              WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
              .run(index + 1, line.productId, line.sku, line.name, line.uom, line.quantity, context.tenantId, purchaseOrderId, line.lineId);
          }
        } else {
          this.db.prepare(`INSERT INTO purchase_order_lines
            (id, tenant_id, purchase_order_id, line_number, product_id, sku_snapshot, name_snapshot, uom_snapshot,
              ordered_milli, received_milli, supplier_sku_snapshot, supplier_unit_cost_minor, supplier_currency_code)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
            .run(randomUUID(), context.tenantId, purchaseOrderId, index + 1, line.productId, line.sku, line.name, line.uom,
              line.quantity, line.supplierOffer?.supplierSkuSnapshot ?? null, line.supplierOffer?.supplierUnitCostMinor ?? null,
              line.supplierOffer?.supplierCurrencyCode ?? null);
        }
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.purchase_order.update',
        resourceType: 'purchase_order', resourceId: purchaseOrderId,
        details: {
          orderNumber: current.orderNumber, previousVersion: current.version, version: current.version + 1,
          previousStatus: current.status, status: nextStatus,
          before: { supplierId: current.supplierId, warehouseId: current.warehouseId, expectedDate: current.expectedDate,
            lines: current.lines.map(({ id, sku, ordered, received }) => ({ lineId: id, sku, ordered, received })) },
          after: { supplierId, warehouseId, expectedDate,
            lines: resolved.map(({ lineId, sku, quantity, received }) => ({ ...(lineId ? { lineId } : {}), sku, ordered: formatQuantity(quantity), received: formatQuantity(received) })) },
        },
        occurredAt: updatedAt,
      });
      const updated = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === purchaseOrderId);
      if (!updated) throw new DomainError('PURCHASE_ORDER_UPDATE_FAILED', 'The purchase order could not be loaded after editing.', 500);
      return updated;
    });
  }

  async cancelPurchaseOrder(context: ProcurementContext, purchaseOrderId: string, expectedVersion: number): Promise<IdempotentResult<PurchaseOrder>> {
    return this.withIdempotency(context, 'procurement.purchase_order.cancel', { purchaseOrderId, expectedVersion }, async () => {
      const current = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === purchaseOrderId);
      if (!current) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
      if (current.status === 'cancelled') {
        throw new DomainError('PURCHASE_ORDER_CANCELLED', 'This purchase order is already cancelled.', 409);
      }
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || current.version !== expectedVersion) {
        throw new DomainError('PURCHASE_ORDER_VERSION_CONFLICT', 'This purchase order changed. Review its current status before cancelling.', 409);
      }
      if (current.status === 'received') {
        throw new DomainError('PURCHASE_ORDER_RECEIVED', 'A fully received purchase order cannot be cancelled.', 409);
      }
      const cancelledAt = isoNow();
      const update = this.db.prepare(`UPDATE purchase_orders SET cancelled_at = ?, version = version + 1, updated_at = ?
        WHERE tenant_id = ? AND id = ? AND cancelled_at IS NULL AND version = ? AND status IN ('open', 'partially_received')`)
        .run(cancelledAt, cancelledAt, context.tenantId, purchaseOrderId, expectedVersion);
      if (Number(update.changes) !== 1) {
        throw new DomainError('PURCHASE_ORDER_STATE_CHANGED', 'The purchase order changed before cancellation could be saved.', 409);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.purchase_order.cancel',
        resourceType: 'purchase_order', resourceId: purchaseOrderId,
        details: {
          orderNumber: current.orderNumber, previousStatus: current.status,
          preservedReceived: current.lines.filter((line) => Number(line.received) > 0)
            .map((line) => ({ sku: line.sku, quantity: line.received })),
          cancelledOutstanding: current.lines.filter((line) => Number(line.outstanding) > 0)
            .map((line) => ({ sku: line.sku, quantity: line.outstanding })),
        },
        occurredAt: cancelledAt,
      });
      const cancelled = this.readPurchaseOrders(context.tenantId).find((candidate) => candidate.id === purchaseOrderId);
      if (!cancelled) throw new DomainError('PURCHASE_ORDER_CANCEL_FAILED', 'The purchase order could not be loaded after cancellation.', 500);
      return cancelled;
    });
  }

  async listPurchaseOrderDiscrepancies(tenantId: string): Promise<PurchaseOrderDiscrepancy[]> {
    const rows = this.db.prepare(`SELECT id, purchase_order_line_id, purchase_order_id, order_number,
        line_number, sku_snapshot, warehouse_id, warehouse_code, kind, expected_milli, observed_milli,
        note, status, version, reported_by, reported_at, resolved_by, resolved_at, resolution_note, resolution_action
      FROM purchase_order_discrepancies WHERE tenant_id = ?
      ORDER BY reported_at DESC, id`).all(tenantId) as Row[];
    return rows.map(discrepancyFromRow);
  }

  async reportPurchaseOrderDiscrepancy(
    context: ProcurementContext,
    purchaseOrderId: string,
    lineId: string,
    input: ReportPurchaseOrderDiscrepancyInput,
  ): Promise<IdempotentResult<PurchaseOrderDiscrepancy>> {
    return this.withIdempotency(context, 'procurement.purchase_order.discrepancy.report', { purchaseOrderId, lineId, ...input }, async () => {
      const { observed, note } = validateDiscrepancy(input);
      const line = this.db.prepare(`SELECT purchase_orders.id AS purchase_order_id, purchase_orders.order_number,
          purchase_orders.warehouse_id, warehouses.code AS warehouse_code, purchase_orders.cancelled_at,
          purchase_order_lines.id AS line_id, purchase_order_lines.line_number, purchase_order_lines.sku_snapshot,
          purchase_order_lines.ordered_milli, purchase_order_lines.received_milli
        FROM purchase_order_lines
        JOIN purchase_orders ON purchase_orders.tenant_id = purchase_order_lines.tenant_id
          AND purchase_orders.id = purchase_order_lines.purchase_order_id
        JOIN warehouses ON warehouses.tenant_id = purchase_orders.tenant_id
          AND warehouses.id = purchase_orders.warehouse_id
        WHERE purchase_order_lines.tenant_id = ? AND purchase_orders.id = ? AND purchase_order_lines.id = ?`)
        .get(context.tenantId, purchaseOrderId, lineId) as Row | undefined;
      if (!line) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND', 'That line does not belong to this purchase order.', 404);
      if (line.cancelled_at !== null) {
        throw new DomainError('PURCHASE_ORDER_CANCELLED', 'A discrepancy cannot be reported against a cancelled purchase order.', 409);
      }
      const expected = Number(line.ordered_milli) - Number(line.received_milli);
      checkObserved(input, observed, expected);
      const id = randomUUID();
      const reportedAt = isoNow();
      this.db.prepare(`INSERT INTO purchase_order_discrepancies
        (id, tenant_id, purchase_order_id, purchase_order_line_id, order_number, line_number, sku_snapshot,
          warehouse_id, warehouse_code, kind, expected_milli, observed_milli, note,
          status, version, reported_by, reported_at, resolved_by, resolved_at, resolution_note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, NULL, NULL, NULL)`)
        .run(id, context.tenantId, purchaseOrderId, lineId, String(line.order_number), Number(line.line_number),
          String(line.sku_snapshot), String(line.warehouse_id), String(line.warehouse_code),
          input.kind, expected, observed, note, context.actorId, reportedAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.purchase_order.discrepancy.report',
        resourceType: 'purchase_order_discrepancy', resourceId: id,
        details: {
          orderNumber: String(line.order_number), lineNumber: Number(line.line_number), sku: String(line.sku_snapshot),
          kind: input.kind, expectedAtReport: formatQuantity(expected), observedQuantity: formatQuantity(observed), note,
        }, occurredAt: reportedAt,
      });
      return this.readPurchaseOrderDiscrepancy(context.tenantId, purchaseOrderId, id);
    });
  }

  async resolvePurchaseOrderDiscrepancy(
    context: ProcurementContext,
    purchaseOrderId: string,
    discrepancyId: string,
    input: ResolvePurchaseOrderDiscrepancyInput,
  ): Promise<IdempotentResult<PurchaseOrderDiscrepancy>> {
    return this.withIdempotency(context, 'procurement.purchase_order.discrepancy.resolve', { purchaseOrderId, discrepancyId, ...input }, async () => {
      const resolutionNote = validateResolution(input);
      const current = this.readPurchaseOrderDiscrepancy(context.tenantId, purchaseOrderId, discrepancyId);
      checkResolution(current, input);
      const resolvedAt = isoNow();
      const update = this.db.prepare(`UPDATE purchase_order_discrepancies
        SET status = 'resolved', version = version + 1, resolved_by = ?, resolved_at = ?, resolution_note = ?, resolution_action = ?
        WHERE tenant_id = ? AND id = ? AND status = 'open' AND version = ?`)
        .run(context.actorId, resolvedAt, resolutionNote, input.resolutionAction, context.tenantId, discrepancyId, input.expectedVersion);
      if (Number(update.changes) !== 1) {
        throw new DomainError('PURCHASE_ORDER_DISCREPANCY_VERSION_CONFLICT', 'This discrepancy changed. Reload it before resolving.', 409);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'procurement.purchase_order.discrepancy.resolve',
        resourceType: 'purchase_order_discrepancy', resourceId: discrepancyId,
        details: { orderNumber: current.orderNumber, lineNumber: current.lineNumber, sku: current.sku,
          previousStatus: current.status, resolutionNote, resolutionAction: input.resolutionAction }, occurredAt: resolvedAt,
      });
      return this.readPurchaseOrderDiscrepancy(context.tenantId, purchaseOrderId, discrepancyId);
    });
  }

  private readPurchaseOrderDiscrepancy(
    tenantId: string,
    purchaseOrderId: string,
    discrepancyId: string,
  ): PurchaseOrderDiscrepancy {
    const row = this.db.prepare(`SELECT id, purchase_order_id, purchase_order_line_id, order_number,
        line_number, sku_snapshot, warehouse_id, warehouse_code, kind, expected_milli, observed_milli,
        note, status, version, reported_by, reported_at, resolved_by, resolved_at, resolution_note, resolution_action
      FROM purchase_order_discrepancies
      WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
      .get(tenantId, purchaseOrderId, discrepancyId) as Row | undefined;
    if (!row) throw new DomainError('PURCHASE_ORDER_DISCREPANCY_NOT_FOUND', 'Purchase-order discrepancy was not found.', 404);
    return discrepancyFromRow(row);
  }

  private async withIdempotency<T>(
    context: ProcurementContext,
    action: string,
    input: unknown,
    operation: () => T | Promise<T>,
  ): Promise<IdempotentResult<T>> {
    const bodyHash = requestHash(input);
    return sqliteTransaction(this.db, async () => {
      const existing = this.db.prepare(`SELECT action, request_hash, response_json FROM idempotency_records
        WHERE tenant_id = ? AND idempotency_key = ?`).get(context.tenantId, context.idempotencyKey) as Row | undefined;
      if (existing) {
        if (existing.action !== action || existing.request_hash !== bodyHash) {
          throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different action.', 409);
        }
        if (typeof existing.response_json !== 'string') {
          throw new DomainError('IDEMPOTENCY_RESULT_MISSING', 'The original request result is unavailable. Contact an administrator.', 500);
        }
        const result = JSON.parse(existing.response_json) as T;
        return { result, replayed: true };
      }
      this.db.prepare(`INSERT INTO idempotency_records (tenant_id, idempotency_key, action, request_hash, response_json, created_at)
        VALUES (?, ?, ?, ?, NULL, ?)`).run(context.tenantId, context.idempotencyKey, action, bodyHash, isoNow());
      const result = await operation();
      this.db.prepare(`UPDATE idempotency_records SET response_json = ? WHERE tenant_id = ? AND idempotency_key = ?`)
        .run(JSON.stringify(result), context.tenantId, context.idempotencyKey);
      return { result, replayed: false };
    });
  }
}
