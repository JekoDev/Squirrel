import {receivingLimit,type ReceivingPage} from './receiving-page.ts';
import {receivingSql,queuePage,pageSize,type ReceivingRow} from './receiving-queue.ts';
import { sqliteTransaction } from '@squirrel/db';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { currencyMinorUnits, DomainError, formatQuantity, parseQuantity, planMovement } from '@squirrel/domain';

type Row = Record<string, unknown>;
export type InventoryMutationContext = {
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
};

export type ReceiptInput = {
  sku: string;
  barcode?: string;
  serialNumbers?: string[];
  locationId: string;
  locationScanCode?: string;
  quantity: string;
  lotCode: string;
  expiryDate?: string;
  reason?: string;
};

export type PurchaseOrderReceiptInput = {
  purchaseOrderId: string;
  lineId: string;
  barcode?: string;
  serialNumbers?: string[];
  locationId: string;
  locationScanCode?: string;
  quantity: string;
  lotCode: string;
  expiryDate?: string;
};

export type PurchaseOrderReceiptResult = {
  receiptLineId: string;
  movementId: string;
  qualityInspectionId: string;
  qualityStatus: 'pending';
  purchaseOrderId: string;
  orderNumber: string;
  lineId: string;
  sku: string;
  location: string;
  lotId: string;
  lotCode: string;
  expiryDate: string | null;
  quantity: string;
  received: string;
  outstanding: string;
  purchaseOrderStatus: 'open' | 'partially_received' | 'received';
};

export type TransferInput = {
  sku: string;
  sourceLocationId: string;
  sourceLocationScanCode?: string;
  destinationLocationId: string;
  locationScanCode?: string;
  quantity: string;
  serialNumbers?: string[];
  reason?: string;
};

export type CycleCountInput = {
  sku: string;
  locationId: string;
  locationScanCode?: string;
  lotId: string;
  countedQuantity: string;
  serialNumbers?: string[];
  reason: string;
  expectedBalanceVersion: number;
};

export type ReceiptResult = {
  movementId: string;
  qualityInspectionId: string;
  qualityStatus: 'pending';
  sku: string;
  location: string;
  lotId: string;
  lotCode: string;
  expiryDate: string | null;
  quantity: string;
  status: 'committed';
};

export type QualityInspectionStatus = 'pending' | 'held' | 'accepted' | 'rejected' | 'mixed';
export type QualityInspection = {
  id: string;
  orderNumber: string | null;
  sku: string;
  productName: string;
  lotCode: string;
  expiryDate: string | null;
  receiptLocationId: string;
  receiptLocation: string;
  quarantineLocation: string | null;
  quantity: string;
  pending: string;
  accepted: string;
  held: string;
  rejected: string;
  disposed: string;
  rejectedRemaining: string;
  status: QualityInspectionStatus;
  reason: string | null;
  serialUnits: Array<{ serialNumber: string; status: 'pending' | 'accepted' | 'held' | 'rejected' | 'disposed' }>;
  createdAt: string;
  updatedAt: string;
};
export type InspectQualityInput = {
  acceptedQuantity: string;
  heldQuantity: string;
  rejectedQuantity: string;
  acceptedSerialNumbers?: string[];
  heldSerialNumbers?: string[];
  rejectedSerialNumbers?: string[];
  reason: string;
  sourceLocationScanCode?: string;
  quarantineLocationId?: string;
  locationScanCode?: string;
};
export type ReleaseQualityHoldInput = {
  acceptedQuantity: string;
  rejectedQuantity: string;
  acceptedSerialNumbers?: string[];
  rejectedSerialNumbers?: string[];
  reason: string;
  sourceLocationScanCode?: string;
  receivingLocationId?: string;
  locationScanCode?: string;
};
export type DisposeRejectedQualityInput = {
  quantity: string;
  serialNumbers?: string[];
  reason: string;
  sourceLocationScanCode: string;
};
export type QualityInspectionResult = QualityInspection;

export type PutawayTask = {
  id: string;
  qualityInspectionId: string;
  sku: string;
  productName: string;
  lotCode: string;
  expiryDate: string | null;
  expired: boolean;
  sourceLocationId: string;
  sourceLocation: string;
  suggestedDestinationId: string | null;
  suggestedDestination: string | null;
  suggestionType: 'expired_quarantine' | 'same_sku' | 'least_mixed' | 'capacity_unavailable' | 'no_destination' | 'legacy';
  suggestionReason: string;
  serialNumbers: string[];
  quantity: string;
  completed: string;
  remaining: string;
  status: 'open' | 'completed';
  createdAt: string;
  updatedAt: string;
};
export type CompletePutawayInput = { destinationLocationId: string; sourceLocationScanCode?: string; locationScanCode?: string; quantity: string; serialNumbers?: string[]; reason?: string };
export type CompletePutawayResult = { movementId: string; task: PutawayTask; status: 'committed' };

export type TransferResult = {
  movementId: string;
  movementIds: string[];
  sku: string;
  source: string;
  sourceWarehouseCode: string;
  destination: string;
  destinationWarehouseCode: string;
  lots: Array<{ lotCode: string; expiryDate: string | null; quantity: string }>;
  serialNumbers?: string[];
  quantity: string;
  status: 'committed';
};

export type CycleCountAdjustment = {
  id: string;
  sku: string;
  productName: string;
  lotId: string;
  lotCode: string;
  expiryDate: string | null;
  locationId: string;
  locationCode: string;
  warehouseId: string;
  warehouseCode: string;
  expectedQuantity: string;
  countedQuantity: string;
  variance: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'no_change';
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  movementId: string | null;
  movementIds: string[];
  countedSerialNumbers: string[];
  missingSerialNumbers: string[];
  gainedSerialNumbers: string[];
};
export type CycleCountResult = {
  countId: string;
  sku: string;
  location: string;
  lotId: string;
  lotCode: string;
  expected: string;
  counted: string;
  variance: string;
  countedSerialNumbers: string[];
  missingSerialNumbers: string[];
  gainedSerialNumbers: string[];
  status: 'pending_review' | 'no_change';
};
export type CycleCountDecisionInput = { decision: 'approved' | 'rejected'; reason?: string };
export type CycleCountDecisionResult = CycleCountAdjustment;

export type OrderLineInput = { sku: string; quantity: string };
export type CreateOrderInput = { customerId?: string; customerName?: string; lines: OrderLineInput[]; warehouseId?: string; allowBackorder?: boolean };
export type FulfillmentLineInput = { lineId: string; quantity: string; serialNumbers?: string[] };
export type LocationScanInput = { locationId: string; locationScanCode: string };
export type FulfillmentInput = { orderId: string; lines?: FulfillmentLineInput[] | null; locationScans?: LocationScanInput[] };
export type PickTaskAssignmentContext = { tenantId: string; actorId: string };
export type PickTaskAssignee = { id: string; displayName: string; role: 'admin' | 'warehouse_manager' | 'operator' };
export type PickTaskAssignmentInput = { assignedUserId: string | null; expectedVersion: number };
export type PickTaskAssignmentResult = {
  id: string; status: string; assignedUserId: string | null; assignedUserName: string | null; version: number;
};
export type PackOrderLineInput = { lineId: string; quantity: string; serialNumbers?: string[] };
export type PackOrderInput = { orderId: string; packageCode: string; lines: PackOrderLineInput[] };
export type ShipPackagesInput = { orderId: string; packageIds: string[] };
export type VoidOrderPackageInput = { orderId: string; packageId: string; reason: string };
export type ReservationAllocation = {
  sku: string; location: string; lotCode: string; expiryDate: string | null; quantity: string;
};
export type OrderCreationResult = {
  orderId: string; orderNumber: string; customerName: string; warehouseId: string; warehouseCode: string; status: 'reserved' | 'backordered';
  reservations: ReservationAllocation[]; backorders: Array<{ lineId: string; sku: string; quantity: string }>;
  committed: true; requestKey: string;
};
export type BackorderReservationResult = {
  orderId: string; orderNumber: string; status: string;
  reservations: Array<ReservationAllocation & { lineId: string }>;
  backorders: Array<{ lineId: string; sku: string; quantity: string }>;
  newlyReserved: string; committed: true; requestKey: string;
};
export type PickResult = {
  orderId: string; orderNumber: string; status: string;
  picks: Array<{ lineId: string; sourceLocationId: string; locationId: string; lotCode: string; expiryDate: string | null; quantity: string }>;
  committed: true; requestKey: string;
};
export type ShipmentResult = {
  orderId: string; orderNumber: string; status: string; shippedAt: string | null; packageCodes: string[];
  shipments: Array<{ packageCode: string; lineId: string; sku: string; locationId: string; lotCode: string; expiryDate: string | null; quantity: string }>;
  committed: true;
};
export type OrderCancellationResult = {
  orderId: string; orderNumber: string; status: 'cancelled'; releasedReservationCount: number; committed: true;
};
export type CustomerReturnInput = {
  lineId: string; lotId: string; locationId: string; locationScanCode?: string; barcode?: string; quantity: string; reason: string; serialNumbers?: string[];
};
export type CustomerReturnResult = {
  returnId: string; movementId: string; qualityInspectionId: string; orderId: string; orderNumber: string;
  lineId: string; sku: string; lotId: string; lotCode: string; receivingLocationId: string;
  quantity: string; returnableRemaining: string; qualityStatus: 'pending'; committed: true;
};

export type IdempotentResult<T> = { result: T; replayed: boolean };

/** Async port for stock mutations; adapters own the tenant-scoped transaction and storage semantics. */
export interface InventoryMutationRepository {
  receive(context: InventoryMutationContext, input: ReceiptInput): Promise<IdempotentResult<ReceiptResult>>;
  receivePurchaseOrderLine(context: InventoryMutationContext, input: PurchaseOrderReceiptInput): Promise<IdempotentResult<PurchaseOrderReceiptResult>>;
  listQualityInspections(tenantId: string, warehouseIds?: readonly string[], page?:ReceivingPage): Promise<QualityInspection[]>;
  inspectQuality(context: InventoryMutationContext, inspectionId: string, input: InspectQualityInput): Promise<IdempotentResult<QualityInspectionResult>>;
  releaseQualityHold(context: InventoryMutationContext, inspectionId: string, input: ReleaseQualityHoldInput): Promise<IdempotentResult<QualityInspectionResult>>;
  disposeRejectedQuality(context: InventoryMutationContext, inspectionId: string, input: DisposeRejectedQualityInput): Promise<IdempotentResult<QualityInspectionResult>>;
  listPutawayTasks(tenantId: string, warehouseIds?: readonly string[], page?:ReceivingPage): Promise<PutawayTask[]>;
  completePutawayTask(context: InventoryMutationContext, taskId: string, input: CompletePutawayInput): Promise<IdempotentResult<CompletePutawayResult>>;
  transfer(context: InventoryMutationContext, input: TransferInput): Promise<IdempotentResult<TransferResult>>;
  count(context: InventoryMutationContext, input: CycleCountInput): Promise<IdempotentResult<CycleCountResult>>;
  listCycleCountAdjustments(tenantId: string, warehouseIds?: readonly string[]): Promise<CycleCountAdjustment[]>;
  decideCycleCountAdjustment(context: InventoryMutationContext, countId: string, input: CycleCountDecisionInput): Promise<IdempotentResult<CycleCountDecisionResult>>;
  createOrder(context: InventoryMutationContext, input: CreateOrderInput): Promise<IdempotentResult<OrderCreationResult>>;
  listPickAssignees(tenantId: string, warehouseId: string): Promise<PickTaskAssignee[]>;
  assignPickTask(context: PickTaskAssignmentContext, orderId: string, input: PickTaskAssignmentInput): Promise<PickTaskAssignmentResult>;
  reserveOrderBackorders(context: InventoryMutationContext, orderId: string): Promise<IdempotentResult<BackorderReservationResult>>;
  cancelOrder(context: InventoryMutationContext, orderId: string): Promise<IdempotentResult<OrderCancellationResult>>;
  receiveCustomerReturn(context: InventoryMutationContext, orderId: string, input: CustomerReturnInput): Promise<IdempotentResult<CustomerReturnResult>>;
  pickOrder(context: InventoryMutationContext, input: FulfillmentInput): Promise<IdempotentResult<PickResult>>;
  packOrder(context: InventoryMutationContext, input: PackOrderInput): Promise<IdempotentResult<OrderPackageResult>>;
  voidOrderPackage(context: InventoryMutationContext, input: VoidOrderPackageInput): Promise<IdempotentResult<OrderPackageVoidResult>>;
  shipOrder(context: InventoryMutationContext, input: ShipPackagesInput): Promise<IdempotentResult<ShipmentResult>>;
}

export type OrderPackageResult = {
  id: string; code: string; status: 'packed'; createdAt: string;
  lines: Array<{ lineId: string; sku: string; quantity: string; serialNumbers: string[] }>;
};
export type OrderPackageVoidResult = { id: string; code: string; status: 'void'; voidedAt: string; reason: string };

type Product = { id: string; sku: string; barcode: string | null; internalBarcode: string | null; trackingMode: 'none' | 'lot' | 'serial'; rotationPolicy: 'fefo' | 'fifo' | 'lifo'; salePriceMinor?: number | null; taxRateBps?: number | null; taxProfile?: string | null };
type Location = { id: string; code: string; kind: string; warehouseId: string; warehouseCode: string };
type Lot = { id: string; lot_code: string; expiry_date: string | null };

export function qualityStatus(pending: number, accepted: number, held: number, rejected: number): QualityInspectionStatus {
  if (pending > 0) return 'pending';
  if (held > 0) return 'held';
  if (accepted > 0 && rejected > 0) return 'mixed';
  if (rejected > 0) return 'rejected';
  return 'accepted';
}

export function lotRotationOrder(policy: Product['rotationPolicy'], includeLocationPriority = false): string {
  const locationPriority = includeLocationPriority ? ", locations.kind = 'pick-face' DESC, locations.code" : '';
  if (policy === 'fifo') return `lots.created_at${locationPriority}, lots.lot_code`;
  if (policy === 'lifo') return `lots.created_at DESC${locationPriority}, lots.lot_code`;
  return `lots.expiry_date IS NULL, lots.expiry_date${locationPriority}, lots.lot_code`;
}

export function requireReason(reason: string): string {
  const normalized = reason.trim();
  if (normalized.length < 3 || normalized.length > 240) {
    throw new DomainError('QUALITY_REASON_REQUIRED', 'Enter a quality decision reason between 3 and 240 characters.', 400);
  }
  return normalized;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function isoNow(): string {
  return new Date().toISOString();
}

export function businessDate(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isExpired(expiryDate: string | null): boolean {
  return expiryDate !== null && expiryDate < businessDate();
}

export function assertLotNotExpired(lot: Lot): void {
  if (isExpired(lot.expiry_date)) {
    throw new DomainError('LOT_EXPIRED', `Batch ${lot.lot_code} has expired and cannot be picked or shipped.`, 409);
  }
}

type PutawaySuggestion = { id: string | null; code: string | null; reason: string };

function putawaySuggestionType(reason: string): PutawayTask['suggestionType'] {
  const normalized = reason.toLowerCase();
  if (normalized.includes('expired')) return 'expired_quarantine';
  if (normalized.startsWith('keep this sku')) return 'same_sku';
  if (normalized.startsWith('fewest distinct skus')) return 'least_mixed';
  if (normalized.includes('enough capacity')) return 'capacity_unavailable';
  if (normalized.startsWith('no active storage')) return 'no_destination';
  return 'legacy';
}

function suggestPutawayLocation(
  db: DatabaseSync,
  tenantId: string,
  sourceLocationId: string,
  productId: string,
  lot: Lot,
  quantityMilli: number,
): PutawaySuggestion {
  if (isExpired(lot.expiry_date)) {
    const quarantines = db.prepare(`SELECT destination.id, destination.code FROM locations destination
      JOIN locations source ON source.tenant_id = destination.tenant_id AND source.id = ?
      WHERE destination.tenant_id = ? AND destination.warehouse_id = source.warehouse_id
        AND destination.kind = 'quarantine' AND destination.active = 1
        AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = destination.tenant_id AND child.parent_id = destination.id)
      ORDER BY destination.code`).all(sourceLocationId, tenantId) as Row[];
    if (quarantines.length === 0) return { id: null, code: null, reason: 'This batch is expired; add an active quarantine location before moving it.' };
    const quarantine = quarantines.find((candidate) => locationFitsCapacity(db, tenantId, productId, String(candidate.id), quantityMilli));
    return quarantine
      ? { id: String(quarantine.id), code: String(quarantine.code), reason: 'Expired batch; route to quarantine.' }
      : { id: null, code: null, reason: 'No quarantine location has enough capacity for this task in this warehouse.' };
  }
  const candidates = db.prepare(`SELECT destination.id, destination.code, destination.kind,
      COALESCE(same_sku.on_hand_milli, 0) AS same_sku_milli,
      (SELECT COUNT(DISTINCT occupied.product_id) FROM stock_balances occupied
        WHERE occupied.tenant_id = destination.tenant_id AND occupied.location_id = destination.id
          AND occupied.on_hand_milli > 0) AS sku_count
    FROM locations destination
    JOIN locations source ON source.tenant_id = destination.tenant_id AND source.id = ?
    LEFT JOIN stock_balances same_sku ON same_sku.tenant_id = destination.tenant_id
      AND same_sku.location_id = destination.id AND same_sku.product_id = ?
    WHERE destination.tenant_id = ? AND destination.warehouse_id = source.warehouse_id
      AND destination.id <> source.id AND destination.active = 1
      AND destination.kind IN ('storage', 'pick-face')
      AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = destination.tenant_id AND child.parent_id = destination.id)
    ORDER BY CASE WHEN same_sku.on_hand_milli > 0 THEN 0 ELSE 1 END,
      sku_count, CASE destination.kind WHEN 'storage' THEN 0 ELSE 1 END, destination.code`)
    .all(sourceLocationId, productId, tenantId) as Row[];
  const candidate = candidates.find((item) => locationFitsCapacity(db, tenantId, productId, String(item.id), quantityMilli));
  if (!candidate) {
    if (candidates.length > 0) {
      return { id: null, code: null, reason: 'No storage or pick-face location has enough capacity for this task in this warehouse.' };
    }
    return { id: null, code: null, reason: 'No active storage or pick-face location is available in this warehouse.' };
  }
  const code = String(candidate.code);
  return {
    id: String(candidate.id), code,
    reason: Number(candidate.same_sku_milli) > 0
      ? `Keep this SKU together in ${code}.`
      : `Fewest distinct SKUs; storage locations are preferred (${code}).`,
  };
}

function createPutawayTask(
  db: DatabaseSync,
  context: InventoryMutationContext,
  qualityInspectionId: string,
  productId: string,
  lotId: string,
  sourceLocationId: string,
  quantityMilli: number,
  serialUnitIds: string[] = [],
): string | null {
  if (quantityMilli <= 0) return null;
  const lot = requireLot(db, context.tenantId, productId, lotId);
  const suggestion = suggestPutawayLocation(db, context.tenantId, sourceLocationId, productId, lot, quantityMilli);
  const taskId = randomUUID();
  const createdAt = isoNow();
  db.prepare(`INSERT INTO putaway_tasks
    (id, tenant_id, quality_inspection_id, product_id, lot_id, source_location_id, suggested_destination_id,
     quantity_milli, completed_milli, status, suggestion_reason, created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?, ?, ?)`)
    .run(taskId, context.tenantId, qualityInspectionId, productId, lotId, sourceLocationId, suggestion.id,
      quantityMilli, suggestion.reason, context.actorId, context.actorId, createdAt, createdAt);
  for (const serialUnitId of serialUnitIds) {
    db.prepare(`INSERT INTO putaway_task_serial_units
      (tenant_id, putaway_task_id, serial_unit_id, status, created_at, updated_at)
      VALUES (?, ?, ?, 'open', ?, ?)`)
      .run(context.tenantId, taskId, serialUnitId, createdAt, createdAt);
  }
  return taskId;
}

function qualitySerialSplit(
  db: DatabaseSync,
  tenantId: string,
  inspectionId: string,
  priorStatus: 'pending' | 'held',
  quantities: { accepted: number; held?: number; rejected: number },
  serialNumbers: { accepted?: string[]; held?: string[]; rejected?: string[] },
): { accepted: string[]; held: string[]; rejected: string[] } {
  const inspection = db.prepare(`SELECT inspection.product_id, inspection.lot_id, product.tracking_mode
    FROM quality_inspections inspection JOIN products product
      ON product.tenant_id = inspection.tenant_id AND product.id = inspection.product_id
    WHERE inspection.tenant_id = ? AND inspection.id = ?`).get(tenantId, inspectionId) as Row | undefined;
  if (!inspection) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
  const trackingSerial = inspection.tracking_mode === 'serial';
  const acceptedInput = normalizedSerialNumbers(serialNumbers.accepted, quantities.accepted, trackingSerial);
  const heldInput = normalizedSerialNumbers(serialNumbers.held, quantities.held ?? 0, trackingSerial);
  const rejectedInput = normalizedSerialNumbers(serialNumbers.rejected, quantities.rejected, trackingSerial);
  if (!trackingSerial) return { accepted: [], held: [], rejected: [] };

  const availableRows = db.prepare(`SELECT serial.id, serial.serial_key FROM quality_inspection_serial_units inspection_serial
    JOIN serial_units serial ON serial.tenant_id = inspection_serial.tenant_id AND serial.id = inspection_serial.serial_unit_id
    WHERE inspection_serial.tenant_id = ? AND inspection_serial.quality_inspection_id = ? AND inspection_serial.status = ?`)
    .all(tenantId, inspectionId, priorStatus) as Row[];
  const available = new Map(availableRows.map((row) => [String(row.serial_key), String(row.id)]));
  const expectedTotal = (quantities.accepted + (quantities.held ?? 0) + quantities.rejected) / 1000;
  if (!Number.isInteger(expectedTotal) || available.size !== expectedTotal) {
    throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISSING', 'The recorded serial identities do not match the quantity awaiting quality review.', 409);
  }
  const resolve = (names: string[]) => names.map((name) => {
    const id = available.get(name.toUpperCase());
    if (!id) throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISMATCH', `Serial number ${name} is not awaiting this quality decision.`, 409);
    return id;
  });
  const split = { accepted: resolve(acceptedInput), held: resolve(heldInput), rejected: resolve(rejectedInput) };
  const allIds = [...split.accepted, ...split.held, ...split.rejected];
  if (new Set(allIds).size !== allIds.length || allIds.length !== available.size) {
    throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISMATCH', 'Each inspected serial must be assigned to exactly one quality outcome.', 409);
  }
  return split;
}

function rejectedQualitySerialIds(
  db: DatabaseSync,
  tenantId: string,
  inspectionId: string,
  quantityMilli: number,
  serialNumbers: string[] | undefined,
): string[] {
  const inspection = db.prepare(`SELECT inspection.product_id, inspection.lot_id, product.tracking_mode
    FROM quality_inspections inspection JOIN products product
      ON product.tenant_id = inspection.tenant_id AND product.id = inspection.product_id
    WHERE inspection.tenant_id = ? AND inspection.id = ?`).get(tenantId, inspectionId) as Row | undefined;
  if (!inspection) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
  const names = normalizedSerialNumbers(serialNumbers, quantityMilli, inspection.tracking_mode === 'serial');
  if (inspection.tracking_mode !== 'serial') return [];

  const availableRows = db.prepare(`SELECT serial.id, serial.serial_key
    FROM quality_inspection_serial_units inspection_serial
    JOIN serial_units serial ON serial.tenant_id = inspection_serial.tenant_id AND serial.id = inspection_serial.serial_unit_id
    WHERE inspection_serial.tenant_id = ? AND inspection_serial.quality_inspection_id = ?
      AND inspection_serial.status = 'rejected'
      AND NOT EXISTS (
        SELECT 1 FROM quality_rejection_dispositions disposition
        JOIN movement_serial_units disposed_serial ON disposed_serial.tenant_id = disposition.tenant_id
          AND disposed_serial.movement_id = disposition.inventory_movement_id
        WHERE disposition.tenant_id = inspection_serial.tenant_id
          AND disposition.quality_inspection_id = inspection_serial.quality_inspection_id
          AND disposed_serial.serial_unit_id = inspection_serial.serial_unit_id
      )`).all(tenantId, inspectionId) as Row[];
  const available = new Map(availableRows.map((row) => [String(row.serial_key), String(row.id)]));
  const ids = names.map((name) => {
    const id = available.get(name.toUpperCase());
    if (!id) throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISMATCH', `Serial number ${name} is not an undisposed rejection for this inspection.`, 409);
    return id;
  });
  return ids;
}

export function putawayTaskFromRow(row: Row, serialNumbers: string[] = []): PutawayTask {
  const quantity = Number(row.quantity_milli);
  const completed = Number(row.completed_milli);
  const expiryDate = row.expiry_date === null ? null : String(row.expiry_date);
  return {
    id: String(row.id), qualityInspectionId: String(row.quality_inspection_id),
    sku: String(row.sku), productName: String(row.product_name), lotCode: String(row.lot_code), expiryDate,
    expired: isExpired(expiryDate), sourceLocationId: String(row.source_location_id),
    sourceLocation: String(row.source_location),
    suggestedDestinationId: row.suggested_destination_id === null ? null : String(row.suggested_destination_id),
    suggestedDestination: row.suggested_destination === null ? null : String(row.suggested_destination),
    suggestionType: putawaySuggestionType(String(row.suggestion_reason)),
    suggestionReason: String(row.suggestion_reason), serialNumbers, quantity: formatQuantity(quantity),
    completed: formatQuantity(completed), remaining: formatQuantity(quantity - completed),
    status: String(row.status) as PutawayTask['status'], createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function advanceOpenPutawayTasks(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  lotId: string,
  sourceLocationId: string,
  quantityMilli: number,
  actorId: string,
): void {
  const rows = db.prepare(`SELECT id, quantity_milli, completed_milli FROM putaway_tasks
    WHERE tenant_id = ? AND product_id = ? AND lot_id = ? AND source_location_id = ? AND status = 'open'
    ORDER BY created_at, id`).all(tenantId, productId, lotId, sourceLocationId) as Row[];
  let remaining = quantityMilli;
  for (const row of rows) {
    if (remaining <= 0) break;
    const taskRemaining = Number(row.quantity_milli) - Number(row.completed_milli);
    const moved = Math.min(remaining, taskRemaining);
    if (moved <= 0) continue;
    const completed = Number(row.completed_milli) + moved;
    const quantity = Number(row.quantity_milli);
    db.prepare(`UPDATE putaway_tasks SET completed_milli = ?, status = ?, updated_by = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'open'`)
      .run(completed, completed === quantity ? 'completed' : 'open', actorId, isoNow(), tenantId, String(row.id));
    remaining -= moved;
  }
}

function advanceOpenPutawaySerialTasks(
  db: DatabaseSync,
  tenantId: string,
  serialUnitIds: string[],
  actorId: string,
): void {
  const taskMoves = new Map<string, { quantityMilli: number; serialUnitIds: string[] }>();
  for (const serialUnitId of serialUnitIds) {
    const task = db.prepare(`SELECT task.id FROM putaway_task_serial_units task_serial
      JOIN putaway_tasks task ON task.tenant_id = task_serial.tenant_id AND task.id = task_serial.putaway_task_id
      WHERE task_serial.tenant_id = ? AND task_serial.serial_unit_id = ?
        AND task_serial.status = 'open' AND task.status = 'open'`)
      .get(tenantId, serialUnitId) as Row | undefined;
    if (!task) {
      throw new DomainError('PUTAWAY_SERIAL_TASK_MISSING', 'A serial at receiving must be assigned to an open putaway task.', 409);
    }
    const taskId = String(task.id);
    const move = taskMoves.get(taskId) ?? { quantityMilli: 0, serialUnitIds: [] };
    move.quantityMilli += 1000;
    move.serialUnitIds.push(serialUnitId);
    taskMoves.set(taskId, move);
  }
  for (const [taskId, move] of taskMoves) {
    const task = db.prepare(`SELECT quantity_milli, completed_milli FROM putaway_tasks
      WHERE tenant_id = ? AND id = ? AND status = 'open'`).get(tenantId, taskId) as Row | undefined;
    if (!task || Number(task.completed_milli) + move.quantityMilli > Number(task.quantity_milli)) {
      throw new DomainError('PUTAWAY_SERIAL_TASK_MISMATCH', 'The selected serials exceed the remaining quantity on their putaway task.', 409);
    }
    const now = isoNow();
    for (const serialUnitId of move.serialUnitIds) {
      const changed = db.prepare(`UPDATE putaway_task_serial_units SET status = 'completed', updated_at = ?
        WHERE tenant_id = ? AND putaway_task_id = ? AND serial_unit_id = ? AND status = 'open'`)
        .run(now, tenantId, taskId, serialUnitId);
      if (Number(changed.changes) !== 1) {
        throw new DomainError('PUTAWAY_SERIAL_CHANGED', 'One of the selected serial numbers changed. Reload the task.', 409);
      }
    }
    const completed = Number(task.completed_milli) + move.quantityMilli;
    const quantity = Number(task.quantity_milli);
    db.prepare(`UPDATE putaway_tasks SET completed_milli = ?, status = ?, updated_by = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'open'`)
      .run(completed, completed === quantity ? 'completed' : 'open', actorId, now, tenantId, taskId);
  }
}

function currentSerialUnits(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  serialNumbers: string[],
): Array<{
  id: string; serialNumber: string; serialKey: string; lotId: string; lotCode: string;
  expiryDate: string | null; locationId: string | null; lastMovementKind: string | null; qualityStatus: string | null; activeReservation: boolean;
}> {
  const result: Array<{
    id: string; serialNumber: string; serialKey: string; lotId: string; lotCode: string;
    expiryDate: string | null; locationId: string | null; lastMovementKind: string | null; qualityStatus: string | null; activeReservation: boolean;
  }> = [];
  const keys = serialNumbers.map((serial) => serial.toUpperCase());
  for (let offset = 0; offset < keys.length; offset += 500) {
    const chunk = keys.slice(offset, offset + 500);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(`SELECT serial.id, serial.serial_number, serial.serial_key, serial.lot_id,
        lots.lot_code, lots.expiry_date,
        (SELECT movement.destination_location_id FROM movement_serial_units link
          JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
          WHERE link.tenant_id = serial.tenant_id AND link.serial_unit_id = serial.id
          ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) AS location_id,
        (SELECT CASE WHEN movement.kind = 'count_adjustment' AND COALESCE(movement.reference,'') <> 'CYCLE-COUNT'
            THEN 'other_adjustment' ELSE movement.kind END FROM movement_serial_units link
          JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
          WHERE link.tenant_id = serial.tenant_id AND link.serial_unit_id = serial.id
          ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) AS last_movement_kind,
        (SELECT inspection_serial.status FROM quality_inspection_serial_units inspection_serial
          WHERE inspection_serial.tenant_id = serial.tenant_id AND inspection_serial.serial_unit_id = serial.id
          ORDER BY inspection_serial.created_at DESC LIMIT 1) AS quality_status,
        EXISTS (SELECT 1 FROM reservation_serial_units reservation_serial
          WHERE reservation_serial.tenant_id = serial.tenant_id AND reservation_serial.serial_unit_id = serial.id
            AND reservation_serial.status = 'active') AS active_reservation
      FROM serial_units serial JOIN lots ON lots.tenant_id = serial.tenant_id AND lots.id = serial.lot_id
      WHERE serial.tenant_id = ? AND serial.product_id = ? AND serial.serial_key IN (${placeholders})`)
      .all(tenantId, productId, ...chunk) as Row[];
    for (const row of rows) {
      result.push({
        id: String(row.id), serialNumber: String(row.serial_number), serialKey: String(row.serial_key),
        lotId: String(row.lot_id), lotCode: String(row.lot_code),
        expiryDate: row.expiry_date === null ? null : String(row.expiry_date),
        locationId: row.location_id === null ? null : String(row.location_id),
        lastMovementKind: row.last_movement_kind === null ? null : String(row.last_movement_kind),
        qualityStatus: row.quality_status === null ? null : String(row.quality_status),
        activeReservation: Number(row.active_reservation) === 1,
      });
    }
  }
  return result;
}

function serialUnitsAtLocation(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  lotId: string,
  locationId: string,
): Array<{ id: string; serialNumber: string; serialKey: string }> {
  return (db.prepare(`SELECT serial.id, serial.serial_number, serial.serial_key
    FROM serial_units serial
    WHERE serial.tenant_id = ? AND serial.product_id = ? AND serial.lot_id = ?
      AND (SELECT movement.destination_location_id FROM movement_serial_units link
        JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
        WHERE link.tenant_id = serial.tenant_id AND link.serial_unit_id = serial.id
        ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) = ?
    ORDER BY serial.serial_key`).all(tenantId, productId, lotId, locationId) as Row[]).map((row) => ({
    id: String(row.id), serialNumber: String(row.serial_number), serialKey: String(row.serial_key),
  }));
}

function availableSerialUnitsAtLocation(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  lotId: string,
  locationId: string,
): Array<{ id: string; serialNumber: string; serialKey: string }> {
  return (db.prepare(`SELECT serial.id, serial.serial_number, serial.serial_key
    FROM serial_units serial
    WHERE serial.tenant_id = ? AND serial.product_id = ? AND serial.lot_id = ?
      AND (SELECT movement.destination_location_id FROM movement_serial_units link
        JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
        WHERE link.tenant_id = serial.tenant_id AND link.serial_unit_id = serial.id
        ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) = ?
      AND (SELECT inspection_serial.status FROM quality_inspection_serial_units inspection_serial
        WHERE inspection_serial.tenant_id = serial.tenant_id AND inspection_serial.serial_unit_id = serial.id
        ORDER BY inspection_serial.updated_at DESC, inspection_serial.quality_inspection_id DESC LIMIT 1) = 'accepted'
      AND NOT EXISTS (SELECT 1 FROM reservation_serial_units reservation_serial
        WHERE reservation_serial.tenant_id = serial.tenant_id AND reservation_serial.serial_unit_id = serial.id
          AND reservation_serial.status = 'active')
    ORDER BY serial.serial_key`).all(tenantId, productId, lotId, locationId) as Row[]).map((row) => ({
    id: String(row.id), serialNumber: String(row.serial_number), serialKey: String(row.serial_key),
  }));
}

function getProduct(db: DatabaseSync, tenantId: string, skuOrId: string): Product {
  const row = db.prepare(`SELECT id, sku, barcode, internal_barcode, tracking_mode, rotation_policy, sale_price_minor, tax_rate_bps, tax_profile FROM products
    WHERE tenant_id = ? AND active = 1 AND (sku = ? OR id = ?)`).get(tenantId, skuOrId, skuOrId) as Row | undefined;
  if (!row) throw new DomainError('PRODUCT_NOT_FOUND', `No active product matches “${skuOrId}”.`, 404);
  return {
    id: String(row.id), sku: String(row.sku), barcode: row.barcode === null ? null : String(row.barcode),
    internalBarcode: row.internal_barcode === null ? null : String(row.internal_barcode),
    trackingMode: String(row.tracking_mode) as Product['trackingMode'],
    rotationPolicy: String(row.rotation_policy) as Product['rotationPolicy'],
    salePriceMinor: row.sale_price_minor === null ? null : Number(row.sale_price_minor),
    taxProfile: row.tax_profile == null ? null : String(row.tax_profile),
    taxRateBps: row.tax_rate_bps === null ? null : Number(row.tax_rate_bps),
  };
}

export function normalizedSerialNumbers(serialNumbers: string[] | undefined, quantityMilli: number, trackingSerial: boolean): string[] {
  if (!trackingSerial) {
    if (serialNumbers !== undefined) throw new DomainError('SERIAL_NUMBERS_NOT_ALLOWED', 'This product is not configured for serial tracking.', 409);
    return [];
  }
  if (quantityMilli === 0 && serialNumbers === undefined) return [];
  if (quantityMilli % 1000 !== 0) {
    throw new DomainError('SERIAL_QUANTITY_MUST_BE_WHOLE', 'Serial-tracked quantities must be whole units.', 400);
  }
  if (!Array.isArray(serialNumbers)) {
    throw new DomainError('SERIAL_NUMBERS_REQUIRED', 'Provide one scanned serial number for each unit.', 400);
  }
  const expected = quantityMilli / 1000;
  if (expected > 1000 || serialNumbers.length !== expected) {
    throw new DomainError('SERIAL_NUMBER_COUNT_MISMATCH', `Provide exactly ${expected} serial numbers for this quantity.`, 400);
  }
  const normalized = serialNumbers.map((value) => {
    const serial = typeof value === 'string' ? value.trim() : '';
    if (!serial || serial.length > 120 || /[\u0000-\u001f\u007f]/.test(serial)) {
      throw new DomainError('SERIAL_NUMBER_INVALID', 'Each serial number must contain 1 to 120 printable characters.', 400);
    }
    return serial;
  });
  const keys = normalized.map((serial) => serial.toUpperCase());
  if (new Set(keys).size !== keys.length) {
    throw new DomainError('SERIAL_NUMBER_DUPLICATE', 'A serial number may appear only once in an operation.', 400);
  }
  return normalized;
}

function createReceiptSerialUnits(
  db: DatabaseSync,
  tenantId: string,
  product: Product,
  lotId: string,
  quantityMilli: number,
  serialNumbers: string[] | undefined,
): string[] {
  const normalized = normalizedSerialNumbers(serialNumbers, quantityMilli, product.trackingMode === 'serial');
  if (product.trackingMode !== 'serial') return [];
  const ids: string[] = [];
  for (const serialNumber of normalized) {
    const serialKey = serialNumber.toUpperCase();
    const prior = db.prepare(`SELECT id FROM serial_units
      WHERE tenant_id = ? AND product_id = ? AND serial_key = ?`).get(tenantId, product.id, serialKey);
    if (prior) throw new DomainError('SERIAL_ALREADY_REGISTERED', `Serial number ${serialNumber} is already registered for this product.`, 409);
    const id = randomUUID();
    db.prepare(`INSERT INTO serial_units (id, tenant_id, product_id, lot_id, serial_number, serial_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, tenantId, product.id, lotId, serialNumber, serialKey, isoNow());
    ids.push(id);
  }
  return ids;
}

export function validateReceiptBarcode(product: Pick<Product, 'barcode' | 'internalBarcode'>, scannedBarcode?: string): string | null {
  const scanned = scannedBarcode?.trim() ?? '';
  const configured = [product.barcode, product.internalBarcode].filter((value): value is string => value !== null);
  if (configured.length > 0) {
    if (!scanned) throw new DomainError('BARCODE_REQUIRED', 'Scan this product barcode before receiving it.', 400);
    if (!configured.includes(scanned)) throw new DomainError('BARCODE_MISMATCH', 'The scanned barcode does not match the selected product.', 409);
    return scanned;
  }
  if (scanned) throw new DomainError('BARCODE_NOT_CONFIGURED', 'This product has no barcode configured for validation.', 409);
  return null;
}

export function planOrderPicks(input: FulfillmentInput, orderLines: Row[], allocations: Row[],
  availableSerialsByReservation: Map<string, Array<{ id: string; serialNumber: string; serialKey: string }>>,
  staging: Pick<Location, "id" | "code" | "warehouseId">, warehouseId: string,
  source: (id: string) => Pick<Location, "id" | "code" | "warehouseId">) {
  const lineById = new Map(orderLines.map(line => [String(line.id), line]));
  const requestedByLine = new Map<string, number>();
  const inputLineById = new Map<string, FulfillmentLineInput>();
  if (input.lines) {
    for (const item of input.lines) {
      if (requestedByLine.has(item.lineId)) throw new DomainError('DUPLICATE_ORDER_LINE', 'A pick request may include each order line once.', 400);
      if (!lineById.has(item.lineId)) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
      const quantity = parseQuantity(item.quantity);
      if (quantity <= 0) throw new DomainError('INVALID_QUANTITY', 'Pick quantities must be positive.', 400);
      requestedByLine.set(item.lineId, quantity);
      inputLineById.set(item.lineId, item);
    }
  } else {
    for (const line of orderLines) {
      const quantity = allocations
        .filter((allocation) => String(allocation.order_line_id) === String(line.id))
        .reduce((sum, allocation) => sum + Number(allocation.quantity_milli) - Number(allocation.picked_milli), 0);
      if (quantity > 0) requestedByLine.set(String(line.id), quantity);
    }
  }
  if (requestedByLine.size === 0) throw new DomainError('NOTHING_TO_PICK', 'There is no reserved quantity left to pick.', 409);

  const plannedPicks: Array<{ lineId: string; allocation: Row; quantity: number; serialUnitIds: string[] }> = [];
  for (const [lineId, requested] of requestedByLine) {
    const lineAllocations = allocations.filter((allocation) => String(allocation.order_line_id) === lineId);
    const available = lineAllocations.reduce((sum, allocation) => sum + Number(allocation.quantity_milli) - Number(allocation.picked_milli), 0);
    if (requested > available) throw new DomainError('PICK_QUANTITY_EXCEEDED', 'Pick quantity exceeds the remaining reserved quantity.', 409);
    const line = lineById.get(lineId);
    if (!line) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
    const serialNumbers = normalizedSerialNumbers(
      inputLineById.get(lineId)?.serialNumbers,
      requested,
      line.tracking_mode === 'serial',
    );
    if (line.tracking_mode === 'serial') {
      const serialsByKey = new Map<string, { reservationId: string; allocation: Row; serialUnit: { id: string; serialNumber: string; serialKey: string } }>();
      for (const allocation of lineAllocations) {
        const reservationId = String(allocation.id);
        for (const serialUnit of availableSerialsByReservation.get(reservationId) ?? []) {
          serialsByKey.set(serialUnit.serialKey, { reservationId, allocation, serialUnit });
        }
      }
      const selectedByReservation = new Map<string, { allocation: Row; serialUnitIds: string[] }>();
      for (const serialNumber of serialNumbers) {
        const selected = serialsByKey.get(serialNumber.toUpperCase());
        if (!selected) {
          throw new DomainError('PICK_SERIAL_NOT_RESERVED', `Serial number ${serialNumber} is not available on this order line.`, 409);
        }
        const group = selectedByReservation.get(selected.reservationId) ?? { allocation: selected.allocation, serialUnitIds: [] };
        group.serialUnitIds.push(selected.serialUnit.id);
        selectedByReservation.set(selected.reservationId, group);
      }
      for (const group of selectedByReservation.values()) {
        plannedPicks.push({ lineId, allocation: group.allocation, quantity: group.serialUnitIds.length * 1000, serialUnitIds: group.serialUnitIds });
      }
      continue;
    }
    let remaining = requested;
    for (const allocation of lineAllocations) {
      if (remaining === 0) break;
      const unpicked = Number(allocation.quantity_milli) - Number(allocation.picked_milli);
      const quantity = Math.min(remaining, unpicked);
      if (quantity > 0) plannedPicks.push({ lineId, allocation, quantity, serialUnitIds: [] });
      remaining -= quantity;
    }
    if (remaining !== 0) throw new DomainError('PICK_QUANTITY_EXCEEDED', 'Pick quantity exceeds the remaining reserved quantity.', 409);
  }

  const scannedLocationCodes = new Map<string, string>();
  for (const scan of input.locationScans ?? []) {
    if (scannedLocationCodes.has(scan.locationId)) {
      throw new DomainError('DUPLICATE_LOCATION_SCAN', 'Scan each pick location only once.', 400);
    }
    scannedLocationCodes.set(scan.locationId, scan.locationScanCode);
  }
  const requiredLocationIds = new Set([staging.id, ...plannedPicks.map(({ allocation }) => String(allocation.location_id))]);
  for (const scannedLocationId of scannedLocationCodes.keys()) {
    if (!requiredLocationIds.has(scannedLocationId)) {
      throw new DomainError('UNEXPECTED_LOCATION_SCAN', 'A scanned location is not part of this pick.', 400);
    }
  }
  const verifiedLocationScans = new Map<string, string>();
  for (const locationId of requiredLocationIds) {
    const location = locationId === staging.id ? staging : source(locationId);
    if (location.warehouseId !== warehouseId) {
      throw new DomainError('PICK_WAREHOUSE_MISMATCH', 'Pick stock only within the order warehouse.', 409);
    }
    verifiedLocationScans.set(location.id, validateLocationScan(location, scannedLocationCodes.get(location.id)));
  }

  return { plannedPicks, verifiedLocationScans };
}

export function validateLocationScan(location: Pick<Location, 'code'>, scannedLocationCode?: string): string {
  const scanned = scannedLocationCode?.trim() ?? '';
  if (!scanned) {
    throw new DomainError('LOCATION_SCAN_REQUIRED', 'Scan the selected location code before moving stock.', 400);
  }
  if (scanned !== location.code) {
    throw new DomainError('LOCATION_SCAN_MISMATCH', 'The scanned code does not match the selected warehouse location.', 409);
  }
  return scanned;
}

function getLocation(db: DatabaseSync, tenantId: string, locationId: string, allowedKinds: string[]): Location {
  const row = db.prepare(`SELECT locations.id, locations.code, locations.kind, locations.warehouse_id,
      warehouses.code AS warehouse_code,
      EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id) AS has_children
    FROM locations
    JOIN warehouses ON warehouses.tenant_id = locations.tenant_id AND warehouses.id = locations.warehouse_id
    WHERE locations.tenant_id = ? AND locations.id = ? AND locations.active = 1`).get(tenantId, locationId) as Row | undefined;
  if (!row) throw new DomainError('LOCATION_NOT_FOUND', 'That warehouse location is not available.', 404);
  if (Number(row.has_children) > 0) {
    throw new DomainError('LOCATION_NOT_LEAF', 'Choose a leaf location; parent locations cannot hold or move stock.', 409);
  }
  const kind = String(row.kind);
  if (!allowedKinds.includes(kind)) {
    throw new DomainError('LOCATION_NOT_ALLOWED', `This operation cannot use a ${kind} location.`);
  }
  return {
    id: String(row.id), code: String(row.code), kind,
    warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code),
  };
}

function getBalance(db: DatabaseSync, tenantId: string, productId: string, locationId: string): { onHand: number; reserved: number } {
  const row = db.prepare(`SELECT on_hand_milli, reserved_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = ? AND location_id = ?`).get(tenantId, productId, locationId) as Row | undefined;
  return { onHand: Number(row?.on_hand_milli ?? 0), reserved: Number(row?.reserved_milli ?? 0) };
}

function getLotBalance(db: DatabaseSync, tenantId: string, productId: string, locationId: string, lotId: string): { onHand: number; reserved: number; version: number } {
  const row = db.prepare(`SELECT on_hand_milli, reserved_milli, version FROM lot_balances
    WHERE tenant_id = ? AND product_id = ? AND location_id = ? AND lot_id = ?`)
    .get(tenantId, productId, locationId, lotId) as Row | undefined;
  return { onHand: Number(row?.on_hand_milli ?? 0), reserved: Number(row?.reserved_milli ?? 0), version: Number(row?.version ?? 0) };
}

function assertLocationCapacity(db: DatabaseSync, tenantId: string, productId: string, locationId: string, incomingQuantityMilli: number): void {
  const location = db.prepare('SELECT capacity_cm3 FROM locations WHERE tenant_id = ? AND id = ?')
    .get(tenantId, locationId) as Row | undefined;
  if (!location || location.capacity_cm3 === null) return;
  const product = db.prepare('SELECT unit_volume_cm3 FROM products WHERE tenant_id = ? AND id = ?')
    .get(tenantId, productId) as Row | undefined;
  if (!product || product.unit_volume_cm3 === null) {
    throw new DomainError('PRODUCT_VOLUME_REQUIRED', 'Set this product’s unit volume before moving it into a capacity-controlled location.', 409);
  }
  const balances = db.prepare(`SELECT balances.on_hand_milli, products.unit_volume_cm3
    FROM stock_balances balances JOIN products ON products.tenant_id = balances.tenant_id AND products.id = balances.product_id
    WHERE balances.tenant_id = ? AND balances.location_id = ? AND balances.on_hand_milli > 0`)
    .all(tenantId, locationId) as Row[];
  let occupiedVolumeMilliCm3 = 0n;
  for (const balance of balances) {
    if (balance.unit_volume_cm3 === null) {
      throw new DomainError('LOCATION_CAPACITY_UNKNOWN_STOCK_VOLUME', 'The location contains stock with no configured unit volume.', 409);
    }
    occupiedVolumeMilliCm3 += BigInt(Number(balance.on_hand_milli)) * BigInt(Number(balance.unit_volume_cm3));
  }
  const projectedVolumeMilliCm3 = occupiedVolumeMilliCm3 + BigInt(incomingQuantityMilli) * BigInt(Number(product.unit_volume_cm3));
  if (projectedVolumeMilliCm3 > BigInt(Number(location.capacity_cm3)) * 1000n) {
    throw new DomainError('LOCATION_CAPACITY_EXCEEDED', 'The destination does not have enough remaining volume capacity.', 409);
  }
}

function locationFitsCapacity(db: DatabaseSync, tenantId: string, productId: string, locationId: string, incomingQuantityMilli: number): boolean {
  const location = db.prepare('SELECT capacity_cm3 FROM locations WHERE tenant_id = ? AND id = ?')
    .get(tenantId, locationId) as Row | undefined;
  if (!location || location.capacity_cm3 === null) return true;
  const product = db.prepare('SELECT unit_volume_cm3 FROM products WHERE tenant_id = ? AND id = ?')
    .get(tenantId, productId) as Row | undefined;
  if (!product || product.unit_volume_cm3 === null) return false;
  const balances = db.prepare(`SELECT balances.on_hand_milli, products.unit_volume_cm3
    FROM stock_balances balances JOIN products ON products.tenant_id = balances.tenant_id AND products.id = balances.product_id
    WHERE balances.tenant_id = ? AND balances.location_id = ? AND balances.on_hand_milli > 0`)
    .all(tenantId, locationId) as Row[];
  let occupiedVolumeMilliCm3 = 0n;
  for (const balance of balances) {
    if (balance.unit_volume_cm3 === null) return false;
    occupiedVolumeMilliCm3 += BigInt(Number(balance.on_hand_milli)) * BigInt(Number(balance.unit_volume_cm3));
  }
  const projectedVolumeMilliCm3 = occupiedVolumeMilliCm3 + BigInt(incomingQuantityMilli) * BigInt(Number(product.unit_volume_cm3));
  return projectedVolumeMilliCm3 <= BigInt(Number(location.capacity_cm3)) * 1000n;
}

function requireLot(db: DatabaseSync, tenantId: string, productId: string, lotId: string): Lot {
  const row = db.prepare(`SELECT id, lot_code, expiry_date FROM lots
    WHERE tenant_id = ? AND product_id = ? AND id = ?`).get(tenantId, productId, lotId) as Row | undefined;
  if (!row) throw new DomainError('LOT_NOT_FOUND', 'That batch does not belong to this product.', 404);
  return { id: String(row.id), lot_code: String(row.lot_code), expiry_date: row.expiry_date === null ? null : String(row.expiry_date) };
}

function getOrCreateLot(db: DatabaseSync, tenantId: string, productId: string, rawLotCode: string, expiryDate?: string): Lot {
  const lotCode = rawLotCode.trim().toUpperCase();
  if (!lotCode || lotCode.length > 64) throw new DomainError('INVALID_LOT_CODE', 'Enter a batch code up to 64 characters.');
  if (expiryDate !== undefined && !validDate(expiryDate)) {
    throw new DomainError('INVALID_EXPIRY_DATE', 'Expiry date must be a real calendar date in YYYY-MM-DD format.');
  }
  const existing = db.prepare(`SELECT id, lot_code, expiry_date FROM lots
    WHERE tenant_id = ? AND product_id = ? AND lot_code = ?`).get(tenantId, productId, lotCode) as Row | undefined;
  if (existing) {
    const storedExpiryDate = existing.expiry_date === null ? null : String(existing.expiry_date);
    if (storedExpiryDate !== (expiryDate ?? null)) {
      throw new DomainError('LOT_EXPIRY_CONFLICT', 'That batch code already exists with a different expiry date.', 409);
    }
    return { id: String(existing.id), lot_code: String(existing.lot_code), expiry_date: storedExpiryDate };
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO lots (id, tenant_id, product_id, lot_code, expiry_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, tenantId, productId, lotCode, expiryDate ?? null, isoNow());
  return { id, lot_code: lotCode, expiry_date: expiryDate ?? null };
}

function applyBalanceDelta(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  locationId: string,
  lotId: string,
  onHandDelta: number,
  reservedDelta: number,
): void {
  requireLot(db, tenantId, productId, lotId);
  const current = getBalance(db, tenantId, productId, locationId);
  const lotCurrent = getLotBalance(db, tenantId, productId, locationId, lotId);
  const onHand = current.onHand + onHandDelta;
  const reserved = current.reserved + reservedDelta;
  const lotOnHand = lotCurrent.onHand + onHandDelta;
  const lotReserved = lotCurrent.reserved + reservedDelta;
  if (!Number.isSafeInteger(onHand) || !Number.isSafeInteger(reserved) || onHand < 0 || reserved < 0 || reserved > onHand
      || !Number.isSafeInteger(lotOnHand) || !Number.isSafeInteger(lotReserved) || lotOnHand < 0 || lotReserved < 0 || lotReserved > lotOnHand) {
    throw new DomainError('BALANCE_CONFLICT', 'Stock changed or is reserved. Refresh and review the operation.', 409);
  }
  const updatedAt = isoNow();
  db.prepare(`INSERT INTO stock_balances (tenant_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT (tenant_id, product_id, location_id) DO UPDATE SET
      on_hand_milli = excluded.on_hand_milli, reserved_milli = excluded.reserved_milli,
      version = stock_balances.version + 1, updated_at = excluded.updated_at`)
    .run(tenantId, productId, locationId, onHand, reserved, updatedAt);
  db.prepare(`INSERT INTO lot_balances (tenant_id, lot_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT (tenant_id, lot_id, location_id) DO UPDATE SET
      on_hand_milli = excluded.on_hand_milli, reserved_milli = excluded.reserved_milli,
      version = lot_balances.version + 1, updated_at = excluded.updated_at`)
    .run(tenantId, lotId, productId, locationId, lotOnHand, lotReserved, updatedAt);
}

function postMovement(
  db: DatabaseSync,
  context: InventoryMutationContext,
  details: {
    kind: 'receipt' | 'transfer' | 'shipment' | 'count_adjustment';
    productId: string;
    lotId: string;
    sourceLocationId: string | null;
    destinationLocationId: string | null;
    quantityMilli: number;
    reason: string;
    reference?: string | null;
    idempotencyKey: string;
    consumesReservation?: boolean;
    transfersReservation?: boolean;
    serialUnitIds?: string[];
  },
): string {
  const product = db.prepare(`SELECT tracking_mode FROM products WHERE tenant_id = ? AND id = ?`)
    .get(context.tenantId, details.productId) as Row | undefined;
  if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
  const serialTracking = product.tracking_mode === 'serial';
  const serialUnitIds = details.serialUnitIds ?? [];
  if (serialTracking) {
    if (details.quantityMilli % 1000 !== 0 || serialUnitIds.length !== details.quantityMilli / 1000 || new Set(serialUnitIds).size !== serialUnitIds.length) {
      throw new DomainError('SERIAL_MOVEMENT_MISMATCH', 'Each whole unit in a serial-tracked movement must have one distinct serial identity.', 409);
    }
    for (const serialUnitId of serialUnitIds) {
      const serial = db.prepare(`SELECT product_id, lot_id FROM serial_units WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, serialUnitId) as Row | undefined;
      if (!serial || serial.product_id !== details.productId || serial.lot_id !== details.lotId) {
        throw new DomainError('SERIAL_MOVEMENT_MISMATCH', 'Serial identity does not belong to this product and batch.', 409);
      }
      const lastMovement = db.prepare(`SELECT movement.destination_location_id
        FROM movement_serial_units link JOIN inventory_movements movement
          ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
        WHERE link.tenant_id = ? AND link.serial_unit_id = ?
        ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1`)
        .get(context.tenantId, serialUnitId) as Row | undefined;
      if (details.sourceLocationId !== null) {
        if (!lastMovement || lastMovement.destination_location_id !== details.sourceLocationId) {
          throw new DomainError('SERIAL_LOCATION_CONFLICT', 'The serial number is not recorded at the selected source location.', 409);
        }
      } else if (lastMovement && lastMovement.destination_location_id !== null) {
        throw new DomainError('SERIAL_ALREADY_IN_STOCK', 'The serial number is already recorded at a stock location.', 409);
      }
    }
  } else if (serialUnitIds.length > 0) {
    throw new DomainError('SERIAL_NUMBERS_NOT_ALLOWED', 'Only serial-tracked products can carry serial identities.', 409);
  }
  const source = details.sourceLocationId
    ? getLotBalance(db, context.tenantId, details.productId, details.sourceLocationId, details.lotId)
    : { onHand: 0, reserved: 0 };
  const deltas = planMovement({
    kind: details.kind,
    quantityMilli: details.quantityMilli,
    sourceBalanceMilli: source.onHand,
    sourceReservedMilli: source.reserved,
    sourceLocationId: details.sourceLocationId,
    destinationLocationId: details.destinationLocationId,
    consumesReservation: details.consumesReservation ?? false,
    transfersReservation: details.transfersReservation ?? false,
  });
  for (const delta of deltas) {
    if (delta.onHandDeltaMilli > 0) {
      assertLocationCapacity(db, context.tenantId, details.productId, delta.locationId, delta.onHandDeltaMilli);
    }
  }
  for (const delta of deltas) {
    applyBalanceDelta(db, context.tenantId, details.productId, delta.locationId, details.lotId,
      delta.onHandDeltaMilli, delta.reservedDeltaMilli);
  }
  const id = randomUUID();
  const createdAt = isoNow();
  db.prepare(`INSERT INTO inventory_movements
    (id, tenant_id, kind, product_id, lot_id, source_location_id, destination_location_id, quantity_milli, reason, reference, actor_id, idempotency_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, context.tenantId, details.kind, details.productId, details.lotId, details.sourceLocationId,
      details.destinationLocationId, details.quantityMilli, details.reason, details.reference ?? null,
      context.actorId, details.idempotencyKey, createdAt);
  for (const serialUnitId of serialUnitIds) {
    db.prepare(`INSERT INTO movement_serial_units (tenant_id, movement_id, serial_unit_id, created_at)
      VALUES (?, ?, ?, ?)`)
      .run(context.tenantId, id, serialUnitId, createdAt);
  }
  return id;
}

function createPendingQualityInspection(
  db: DatabaseSync,
  context: InventoryMutationContext,
  movementId: string,
  productId: string,
  lotId: string,
  receiptLocationId: string,
  quantity: number,
  createdAt: string,
): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO quality_inspections
    (id, tenant_id, inventory_movement_id, product_id, lot_id, receipt_location_id, quantity_milli,
     pending_milli, accepted_milli, held_milli, rejected_milli, status, reason, quarantine_location_id,
     created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'pending', NULL, NULL, ?, ?, ?, ?)`)
    .run(id, context.tenantId, movementId, productId, lotId, receiptLocationId, quantity, quantity,
      context.actorId, context.actorId, createdAt, createdAt);
  return id;
}

export function qualityInspectionFromRow(
  row: Row,
  serialUnits: QualityInspection['serialUnits'] = [],
): QualityInspection {
  return {
    id: String(row.id),
    orderNumber: row.order_number === null ? null : String(row.order_number),
    sku: String(row.sku),
    productName: String(row.product_name),
    lotCode: String(row.lot_code),
    expiryDate: row.expiry_date === null ? null : String(row.expiry_date),
    receiptLocationId: String(row.receipt_location_id),
    receiptLocation: String(row.receipt_location),
    quarantineLocation: row.quarantine_location === null ? null : String(row.quarantine_location),
    quantity: formatQuantity(Number(row.quantity_milli)),
    pending: formatQuantity(Number(row.pending_milli)),
    accepted: formatQuantity(Number(row.accepted_milli)),
    held: formatQuantity(Number(row.held_milli)),
    rejected: formatQuantity(Number(row.rejected_milli)),
    disposed: formatQuantity(Number(row.disposed_milli ?? 0)),
    rejectedRemaining: formatQuantity(Math.max(0, Number(row.rejected_milli) - Number(row.disposed_milli ?? 0))),
    status: String(row.status) as QualityInspectionStatus,
    reason: row.reason === null ? null : String(row.reason),
    serialUnits,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function currentOrderStatus(db: DatabaseSync, tenantId: string, orderId: string): string {
  const order = db.prepare(`SELECT status FROM orders WHERE tenant_id = ? AND id = ?`).get(tenantId, orderId) as Row | undefined;
  if (!order) return 'reserved';
  if (order.status === 'shipped' || order.status === 'cancelled') return String(order.status);
  const lines = db.prepare(`SELECT ol.requested_milli, ol.shipped_milli,
      COALESCE(SUM(pc.quantity_milli), 0) AS picked_milli,
      COALESCE((SELECT SUM(r.quantity_milli - COALESCE((SELECT SUM(shipped_pick.shipped_milli)
        FROM pick_confirmations shipped_pick WHERE shipped_pick.tenant_id = r.tenant_id AND shipped_pick.reservation_id = r.id), 0))
        FROM reservations r WHERE r.tenant_id = ol.tenant_id AND r.order_line_id = ol.id AND r.status = 'active'), 0) AS reserved_milli
    FROM order_lines ol LEFT JOIN pick_confirmations pc
      ON pc.tenant_id = ol.tenant_id AND pc.order_line_id = ol.id
    WHERE ol.tenant_id = ? AND ol.order_id = ? GROUP BY ol.id`)
    .all(tenantId, orderId) as Row[];
  const hasShipped = lines.some((line) => Number(line.shipped_milli) > 0);
  const hasPicked = lines.some((line) => Number(line.picked_milli) > 0);
  const allPicked = lines.every((line) => Number(line.picked_milli) >= Number(line.requested_milli));
  const hasBackorder = lines.some((line) => Number(line.requested_milli) > Number(line.shipped_milli) + Number(line.reserved_milli));
  return hasShipped ? 'partially_shipped'
    : hasPicked ? (allPicked ? 'picked' : 'partially_picked')
      : hasBackorder ? 'backordered' : String(order.status);
}

function hasUnpickedPickableAllocation(db: DatabaseSync, tenantId: string, orderId: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM reservations reservations
    JOIN order_lines lines ON lines.tenant_id = reservations.tenant_id AND lines.id = reservations.order_line_id
    JOIN locations locations ON locations.tenant_id = reservations.tenant_id AND locations.id = reservations.location_id
    WHERE reservations.tenant_id = ? AND lines.order_id = ? AND reservations.status = 'active'
      AND locations.kind IN ('storage', 'pick-face')
      AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
      AND reservations.quantity_milli > COALESCE((SELECT SUM(picks.quantity_milli) FROM pick_confirmations picks
        WHERE picks.tenant_id = reservations.tenant_id AND picks.reservation_id = reservations.id), 0)
    LIMIT 1`).get(tenantId, orderId));
}

function ensurePickTaskForAvailableStock(db: DatabaseSync, tenantId: string, orderId: string): void {
  if (!hasUnpickedPickableAllocation(db, tenantId, orderId)) return;
  const task = db.prepare(`SELECT id, status, assigned_user_id FROM order_pick_tasks
    WHERE tenant_id = ? AND order_id = ?`).get(tenantId, orderId) as Row | undefined;
  if (!task) {
    const time = isoNow();
    db.prepare(`INSERT INTO order_pick_tasks (id, tenant_id, order_id, status, version, created_at, updated_at)
      VALUES (?, ?, ?, 'open', 1, ?, ?)`).run(randomUUID(), tenantId, orderId, time, time);
  } else if (task.status === 'completed') {
    db.prepare(`UPDATE order_pick_tasks SET status = ?, version = version + 1, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'completed'`)
      .run(task.assigned_user_id ? 'assigned' : 'open', isoNow(), tenantId, String(task.id));
  }
}

function refreshPickTaskAfterPicking(db: DatabaseSync, tenantId: string, orderId: string): void {
  const task = db.prepare(`SELECT id, status, assigned_user_id FROM order_pick_tasks
    WHERE tenant_id = ? AND order_id = ?`).get(tenantId, orderId) as Row | undefined;
  if (!task || task.status === 'cancelled') return;
  const available = hasUnpickedPickableAllocation(db, tenantId, orderId);
  const priorPicks = db.prepare(`SELECT 1 FROM pick_confirmations picks
    JOIN order_lines lines ON lines.tenant_id = picks.tenant_id AND lines.id = picks.order_line_id
    WHERE picks.tenant_id = ? AND lines.order_id = ? LIMIT 1`).get(tenantId, orderId);
  const nextStatus = available
    ? priorPicks ? 'in_progress' : task.assigned_user_id ? 'assigned' : 'open'
    : 'completed';
  db.prepare(`UPDATE order_pick_tasks SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`)
    .run(nextStatus, isoNow(), tenantId, String(task.id));
}

function reserveOrderLine(
  db: DatabaseSync,
  tenantId: string,
  productId: string,
  sku: string,
  lineId: string,
  warehouseId: string,
  requestedMilli: number,
  createdAt: string,
): { reservations: ReservationAllocation[]; reservedMilli: number } {
  const product = db.prepare('SELECT tracking_mode, rotation_policy FROM products WHERE tenant_id = ? AND id = ?')
    .get(tenantId, productId) as Row | undefined;
  const serialTracked = product?.tracking_mode === 'serial';
  const rotationPolicy = String(product?.rotation_policy ?? 'fefo') as Product['rotationPolicy'];
  if (serialTracked && requestedMilli % 1000 !== 0) {
    throw new DomainError('SERIAL_QUANTITY_MUST_BE_WHOLE', 'Serial-tracked order quantities must be whole units.', 400);
  }
  let remaining = requestedMilli;
  const reservations: ReservationAllocation[] = [];
  const candidates = db.prepare(`SELECT lb.location_id, locations.code, lb.lot_id, lots.lot_code, lots.expiry_date,
      lb.on_hand_milli, lb.reserved_milli, COALESCE(qi.pending_milli, 0) AS pending_milli
    FROM lot_balances lb
    JOIN locations ON locations.tenant_id = lb.tenant_id AND locations.id = lb.location_id
    JOIN lots ON lots.tenant_id = lb.tenant_id AND lots.id = lb.lot_id
    LEFT JOIN (
      SELECT tenant_id, product_id, lot_id, receipt_location_id, SUM(pending_milli) AS pending_milli
      FROM quality_inspections WHERE pending_milli > 0
      GROUP BY tenant_id, product_id, lot_id, receipt_location_id
    ) qi ON qi.tenant_id = lb.tenant_id AND qi.product_id = lb.product_id
      AND qi.lot_id = lb.lot_id AND qi.receipt_location_id = lb.location_id
    WHERE lb.tenant_id = ? AND lb.product_id = ? AND locations.warehouse_id = ?
      AND locations.active = 1 AND locations.kind IN ('storage', 'pick-face')
      AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
      AND lb.on_hand_milli > lb.reserved_milli + COALESCE(qi.pending_milli, 0)
      AND (lots.expiry_date IS NULL OR lots.expiry_date >= ?)
    ORDER BY ${lotRotationOrder(rotationPolicy, true)}`)
    .all(tenantId, productId, warehouseId, businessDate()) as Row[];
  for (const candidate of candidates) {
    if (remaining === 0) break;
    const available = Number(candidate.on_hand_milli) - Number(candidate.reserved_milli) - Number(candidate.pending_milli);
    const serialUnits = serialTracked
      ? availableSerialUnitsAtLocation(db, tenantId, productId, String(candidate.lot_id), String(candidate.location_id))
      : [];
    const reserve = serialTracked
      ? Math.min(Math.floor(available / 1000), Math.floor(remaining / 1000), serialUnits.length) * 1000
      : Math.min(available, remaining);
    if (reserve <= 0) continue;
    const locationId = String(candidate.location_id);
    const lotId = String(candidate.lot_id);
    const reservationId = randomUUID();
    applyBalanceDelta(db, tenantId, productId, locationId, lotId, 0, reserve);
    db.prepare(`INSERT INTO reservations (id, tenant_id, order_line_id, product_id, lot_id, location_id, quantity_milli, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
      .run(reservationId, tenantId, lineId, productId, lotId, locationId, reserve, createdAt);
    if (serialTracked) {
      for (const serial of serialUnits.slice(0, reserve / 1000)) {
        db.prepare(`INSERT INTO reservation_serial_units
          (id, tenant_id, reservation_id, serial_unit_id, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?)`)
          .run(randomUUID(), tenantId, reservationId, serial.id, createdAt, createdAt);
      }
    }
    reservations.push({
      sku, location: String(candidate.code), lotCode: String(candidate.lot_code),
      expiryDate: candidate.expiry_date === null ? null : String(candidate.expiry_date), quantity: formatQuantity(reserve),
    });
    remaining -= reserve;
  }
  return { reservations, reservedMilli: requestedMilli - remaining };
}

export class SqliteInventoryMutationRepository implements InventoryMutationRepository {
  async receivingQueue(tenantId:string,sites:string[],page:number){
    const start=(page-1)*pageSize+1;
    const rows=this.db.prepare(receivingSql('sqlite')).all({
      '$1':tenantId,'$2':JSON.stringify(sites),'$3':start,'$4':start+pageSize-1,
    }) as ReceivingRow[];
    return queuePage(rows,start);
  }
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  private readQualitySerialUnits(
    tenantId: string,
    inspectionId: string,
  ): QualityInspection['serialUnits'] {
    return (this.db.prepare(`SELECT serial.serial_number,
        CASE WHEN EXISTS (
          SELECT 1 FROM quality_rejection_dispositions disposition
          JOIN movement_serial_units disposed_serial ON disposed_serial.tenant_id = disposition.tenant_id
            AND disposed_serial.movement_id = disposition.inventory_movement_id
          WHERE disposition.tenant_id = inspection_serial.tenant_id
            AND disposition.quality_inspection_id = inspection_serial.quality_inspection_id
            AND disposed_serial.serial_unit_id = inspection_serial.serial_unit_id
        ) THEN 'disposed' ELSE inspection_serial.status END AS status
      FROM quality_inspection_serial_units inspection_serial
      JOIN serial_units serial ON serial.tenant_id = inspection_serial.tenant_id AND serial.id = inspection_serial.serial_unit_id
      WHERE inspection_serial.tenant_id = ? AND inspection_serial.quality_inspection_id = ?
      ORDER BY serial.serial_key`).all(tenantId, inspectionId) as Row[]).map((row) => ({
      serialNumber: String(row.serial_number),
      status: String(row.status) as QualityInspection['serialUnits'][number]['status'],
    }));
  }

  private readPutawaySerialNumbers(tenantId: string, taskId: string): string[] {
    return (this.db.prepare(`SELECT serial.serial_number FROM putaway_task_serial_units task_serial
      JOIN serial_units serial ON serial.tenant_id = task_serial.tenant_id AND serial.id = task_serial.serial_unit_id
      WHERE task_serial.tenant_id = ? AND task_serial.putaway_task_id = ? AND task_serial.status = 'open'
      ORDER BY serial.serial_key`).all(tenantId, taskId) as Row[]).map((row) => String(row.serial_number));
  }

  private readQualityInspection(tenantId: string, inspectionId: string): QualityInspection {
    const row = this.db.prepare(`SELECT qi.id, COALESCE(po.order_number, return_order.order_number) AS order_number, p.sku, p.name AS product_name,
        lots.lot_code, lots.expiry_date, qi.receipt_location_id, receipt_location.code AS receipt_location,
        quarantine_location.code AS quarantine_location, qi.quantity_milli, qi.pending_milli,
        qi.accepted_milli, qi.held_milli, qi.rejected_milli,
        COALESCE((SELECT SUM(disposition.quantity_milli) FROM quality_rejection_dispositions disposition
          WHERE disposition.tenant_id = qi.tenant_id AND disposition.quality_inspection_id = qi.id), 0) AS disposed_milli,
        qi.status, qi.reason, qi.created_at, qi.updated_at
      FROM quality_inspections qi
      JOIN products p ON p.tenant_id = qi.tenant_id AND p.id = qi.product_id
      JOIN lots ON lots.tenant_id = qi.tenant_id AND lots.id = qi.lot_id
      JOIN locations receipt_location ON receipt_location.tenant_id = qi.tenant_id AND receipt_location.id = qi.receipt_location_id
      LEFT JOIN locations quarantine_location ON quarantine_location.tenant_id = qi.tenant_id AND quarantine_location.id = qi.quarantine_location_id
      LEFT JOIN purchase_receipt_lines pr ON pr.tenant_id = qi.tenant_id AND pr.inventory_movement_id = qi.inventory_movement_id
      LEFT JOIN purchase_orders po ON po.tenant_id = pr.tenant_id AND po.id = pr.purchase_order_id
      LEFT JOIN customer_return_receipts customer_return ON customer_return.tenant_id = qi.tenant_id AND customer_return.quality_inspection_id = qi.id
      LEFT JOIN orders return_order ON return_order.tenant_id = customer_return.tenant_id AND return_order.id = customer_return.order_id
      WHERE qi.tenant_id = ? AND qi.id = ?`).get(tenantId, inspectionId) as Row | undefined;
    if (!row) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
    return qualityInspectionFromRow(row, this.readQualitySerialUnits(tenantId, inspectionId));
  }

  async listQualityInspections(tenantId: string, warehouseIds?: readonly string[], page?:ReceivingPage): Promise<QualityInspection[]> {
    if (warehouseIds?.length === 0) return [];
    const warehouseFilter = warehouseIds
      ? ` AND receipt_location.warehouse_id IN (${warehouseIds.map(() => '?').join(', ')})` : '';
    const rows = this.db.prepare(`SELECT qi.id, COALESCE(po.order_number, return_order.order_number) AS order_number, p.sku, p.name AS product_name,
        lots.lot_code, lots.expiry_date, qi.receipt_location_id, receipt_location.code AS receipt_location,
        quarantine_location.code AS quarantine_location, qi.quantity_milli, qi.pending_milli,
        qi.accepted_milli, qi.held_milli, qi.rejected_milli,
        COALESCE((SELECT SUM(disposition.quantity_milli) FROM quality_rejection_dispositions disposition
          WHERE disposition.tenant_id = qi.tenant_id AND disposition.quality_inspection_id = qi.id), 0) AS disposed_milli,
        qi.status, qi.reason, qi.created_at, qi.updated_at
      FROM quality_inspections qi
      JOIN products p ON p.tenant_id = qi.tenant_id AND p.id = qi.product_id
      JOIN lots ON lots.tenant_id = qi.tenant_id AND lots.id = qi.lot_id
      JOIN locations receipt_location ON receipt_location.tenant_id = qi.tenant_id AND receipt_location.id = qi.receipt_location_id
      LEFT JOIN locations quarantine_location ON quarantine_location.tenant_id = qi.tenant_id AND quarantine_location.id = qi.quarantine_location_id
      LEFT JOIN purchase_receipt_lines pr ON pr.tenant_id = qi.tenant_id AND pr.inventory_movement_id = qi.inventory_movement_id
      LEFT JOIN purchase_orders po ON po.tenant_id = pr.tenant_id AND po.id = pr.purchase_order_id
      LEFT JOIN customer_return_receipts customer_return ON customer_return.tenant_id = qi.tenant_id AND customer_return.quality_inspection_id = qi.id
      LEFT JOIN orders return_order ON return_order.tenant_id = customer_return.tenant_id AND return_order.id = customer_return.order_id
      WHERE qi.tenant_id = ?${warehouseFilter}
        AND (? IS NULL OR lots.lot_code = ?)
        AND (? = 0 OR qi.pending_milli>0 OR qi.held_milli>0 OR qi.rejected_milli>disposed_milli)
      ORDER BY qi.created_at DESC, qi.id DESC LIMIT ? OFFSET ?`).all(tenantId, ...(warehouseIds ?? []),
        page?.lotCode??null,page?.lotCode??null,Number(!!page?.openOnly),receivingLimit(page),page?.offset??0) as Row[];
    return rows.map((row) => qualityInspectionFromRow(row, this.readQualitySerialUnits(tenantId, String(row.id))));
  }

  private readPutawayTask(tenantId: string, taskId: string): PutawayTask {
    const row = this.db.prepare(`SELECT task.id, task.quality_inspection_id, task.source_location_id,
        task.suggested_destination_id, task.quantity_milli, task.completed_milli, task.status,
        task.suggestion_reason, task.created_at, task.updated_at, p.sku, p.name AS product_name,
        lots.lot_code, lots.expiry_date, source.code AS source_location, destination.code AS suggested_destination
      FROM putaway_tasks task
      JOIN products p ON p.tenant_id = task.tenant_id AND p.id = task.product_id
      JOIN lots ON lots.tenant_id = task.tenant_id AND lots.id = task.lot_id
      JOIN locations source ON source.tenant_id = task.tenant_id AND source.id = task.source_location_id
      LEFT JOIN locations destination ON destination.tenant_id = task.tenant_id AND destination.id = task.suggested_destination_id
      WHERE task.tenant_id = ? AND task.id = ?`).get(tenantId, taskId) as Row | undefined;
    if (!row) throw new DomainError('PUTAWAY_TASK_NOT_FOUND', 'Putaway task was not found.', 404);
    return putawayTaskFromRow(row, this.readPutawaySerialNumbers(tenantId, taskId));
  }

  async listPutawayTasks(tenantId: string, warehouseIds?: readonly string[], page?:ReceivingPage): Promise<PutawayTask[]> {
    if (warehouseIds?.length === 0) return [];
    const warehouseFilter = warehouseIds
      ? ` AND source.warehouse_id IN (${warehouseIds.map(() => '?').join(', ')})` : '';
    const rows = this.db.prepare(`SELECT task.id, task.quality_inspection_id, task.source_location_id,
        task.suggested_destination_id, task.quantity_milli, task.completed_milli, task.status,
        task.suggestion_reason, task.created_at, task.updated_at, p.sku, p.name AS product_name,
        lots.lot_code, lots.expiry_date, source.code AS source_location, destination.code AS suggested_destination
      FROM putaway_tasks task
      JOIN products p ON p.tenant_id = task.tenant_id AND p.id = task.product_id
      JOIN lots ON lots.tenant_id = task.tenant_id AND lots.id = task.lot_id
      JOIN locations source ON source.tenant_id = task.tenant_id AND source.id = task.source_location_id
      LEFT JOIN locations destination ON destination.tenant_id = task.tenant_id AND destination.id = task.suggested_destination_id
      WHERE task.tenant_id = ?${warehouseFilter}
        AND (? IS NULL OR lots.lot_code = ?) AND (? = 0 OR task.status='open')
      ORDER BY CASE task.status WHEN 'open' THEN 0 ELSE 1 END,
        task.created_at DESC, task.id DESC LIMIT ? OFFSET ?`).all(tenantId, ...(warehouseIds ?? []),
          page?.lotCode??null,page?.lotCode??null,Number(!!page?.openOnly),receivingLimit(page),page?.offset??0) as Row[];
    return rows.map((row) => putawayTaskFromRow(row, this.readPutawaySerialNumbers(tenantId, String(row.id))));
  }

  async completePutawayTask(
    context: InventoryMutationContext,
    taskId: string,
    input: CompletePutawayInput,
  ): Promise<IdempotentResult<CompletePutawayResult>> {
    return this.withIdempotency(context, 'inventory.putaway.complete', { taskId, ...input }, async (key) => {
      const row = this.db.prepare(`SELECT id, product_id, lot_id, source_location_id, quantity_milli,
          completed_milli, status FROM putaway_tasks WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, taskId) as Row | undefined;
      if (!row) throw new DomainError('PUTAWAY_TASK_NOT_FOUND', 'Putaway task was not found.', 404);
      if (row.status !== 'open') throw new DomainError('PUTAWAY_TASK_COMPLETE', 'This putaway task is already complete.', 409);
      const quantity = parseQuantity(input.quantity);
      const taskRemaining = Number(row.quantity_milli) - Number(row.completed_milli);
      if (quantity > taskRemaining) {
        throw new DomainError('PUTAWAY_QUANTITY_EXCEEDED', `Quantity exceeds the task remainder ${formatQuantity(taskRemaining)}.`, 409);
      }
      const productId = String(row.product_id);
      const lotId = String(row.lot_id);
      const product = getProduct(this.db, context.tenantId, productId);
      const normalizedSerials = normalizedSerialNumbers(input.serialNumbers, quantity, product.trackingMode === 'serial');
      const taskSerialRows = this.db.prepare(`SELECT serial.id, serial.serial_key FROM putaway_task_serial_units task_serial
        JOIN serial_units serial ON serial.tenant_id = task_serial.tenant_id AND serial.id = task_serial.serial_unit_id
        WHERE task_serial.tenant_id = ? AND task_serial.putaway_task_id = ? AND task_serial.status = 'open'`)
        .all(context.tenantId, taskId) as Row[];
      let serialUnitIds: string[] = [];
      if (product.trackingMode === 'serial') {
        const serialMap = new Map(taskSerialRows.map((serial) => [String(serial.serial_key), String(serial.id)]));
        serialUnitIds = normalizedSerials.map((serial) => {
          const id = serialMap.get(serial.toUpperCase());
          if (!id) throw new DomainError('PUTAWAY_SERIAL_NOT_IN_TASK', `Serial number ${serial} is not assigned to this open putaway task.`, 409);
          return id;
        });
        if (new Set(serialUnitIds).size !== serialUnitIds.length) {
          throw new DomainError('SERIAL_NUMBER_DUPLICATE', 'A serial number may appear only once in an operation.', 400);
        }
      }
      const source = getLocation(this.db, context.tenantId, String(row.source_location_id), ['receiving']);
      const sourceLocationScanCode = validateLocationScan(source, input.sourceLocationScanCode);
      const destination = getLocation(this.db, context.tenantId, input.destinationLocationId, ['storage', 'pick-face', 'quarantine']);
      const locationScanCode = validateLocationScan(destination, input.locationScanCode);
      if (source.warehouseId !== destination.warehouseId) {
        throw new DomainError('PUTAWAY_WAREHOUSE_MISMATCH', 'Putaway must stay within the receipt warehouse.', 409);
      }
      const lot = requireLot(this.db, context.tenantId, productId, lotId);
      if (isExpired(lot.expiry_date) && destination.kind !== 'quarantine') {
        throw new DomainError('EXPIRED_PUTAWAY_REQUIRES_QUARANTINE', 'Expired batches can only be moved to quarantine.', 409);
      }
      if (!isExpired(lot.expiry_date) && destination.kind === 'quarantine') {
        throw new DomainError('PUTAWAY_LOCATION_NOT_ALLOWED', 'Non-expired accepted stock must be moved to storage or a pick-face location.', 409);
      }
      const lotBalance = getLotBalance(this.db, context.tenantId, productId, source.id, lotId);
      const pendingRow = this.db.prepare(`SELECT COALESCE(SUM(pending_milli), 0) AS pending_milli FROM quality_inspections
        WHERE tenant_id = ? AND product_id = ? AND lot_id = ? AND receipt_location_id = ? AND pending_milli > 0`)
        .get(context.tenantId, productId, lotId, source.id) as Row;
      const available = lotBalance.onHand - lotBalance.reserved - Number(pendingRow.pending_milli);
      if (quantity > available) {
        throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', 'The receiving location no longer has enough eligible unreserved stock for this task.', 409);
      }
      const reason = input.reason?.trim() || 'Putaway task completed';
      if (reason.length > 240) throw new DomainError('INVALID_REASON', 'Reason must be no longer than 240 characters.', 400);
      const movementId = postMovement(this.db, context, {
        kind: 'transfer', productId, lotId, sourceLocationId: source.id,
        destinationLocationId: destination.id, quantityMilli: quantity,
        reason, reference: `putaway:${taskId}`, idempotencyKey: `${key}:movement`,
        serialUnitIds,
      });
      const completed = Number(row.completed_milli) + quantity;
      const taskQuantity = Number(row.quantity_milli);
      const updatedAt = isoNow();
      const update = this.db.prepare(`UPDATE putaway_tasks SET completed_milli = ?, status = ?,
          updated_by = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND status = 'open' AND completed_milli = ?`)
        .run(completed, completed === taskQuantity ? 'completed' : 'open', context.actorId, updatedAt,
          context.tenantId, taskId, Number(row.completed_milli));
      if (Number(update.changes) !== 1) {
        throw new DomainError('PUTAWAY_TASK_CHANGED', 'This putaway task changed. Reload it before completing the movement.', 409);
      }
      for (const serialUnitId of serialUnitIds) {
        const serialUpdate = this.db.prepare(`UPDATE putaway_task_serial_units SET status = 'completed', updated_at = ?
          WHERE tenant_id = ? AND putaway_task_id = ? AND serial_unit_id = ? AND status = 'open'`)
          .run(updatedAt, context.tenantId, taskId, serialUnitId);
        if (Number(serialUpdate.changes) !== 1) {
          throw new DomainError('PUTAWAY_SERIAL_CHANGED', 'One of the selected serial numbers changed. Reload the task.', 409);
        }
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.putaway.complete',
        resourceType: 'putaway_task', resourceId: taskId,
        details: {
          sku: product.sku, lotCode: lot.lot_code,
          source: source.code, destination: destination.code, quantity: formatQuantity(quantity),
          sourceLocationScanCode, locationScanCode,
          completed: formatQuantity(completed), remaining: formatQuantity(taskQuantity - completed),
        }, occurredAt: updatedAt,
      });
      return { movementId, task: this.readPutawayTask(context.tenantId, taskId), status: 'committed' };
    });
  }

  async inspectQuality(
    context: InventoryMutationContext,
    inspectionId: string,
    input: InspectQualityInput,
  ): Promise<IdempotentResult<QualityInspectionResult>> {
    return this.withIdempotency(context, 'inventory.quality.inspect', { inspectionId, ...input }, async (key) => {
      const row = this.db.prepare(`SELECT id, product_id, lot_id, receipt_location_id, quantity_milli,
          pending_milli, accepted_milli, held_milli, rejected_milli, status
        FROM quality_inspections WHERE tenant_id = ? AND id = ?`).get(context.tenantId, inspectionId) as Row | undefined;
      if (!row) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
      const pending = Number(row.pending_milli);
      if (row.status !== 'pending' || pending <= 0) {
        throw new DomainError('QUALITY_INSPECTION_CLOSED', 'This receipt has no quantity awaiting inspection.', 409);
      }
      const accepted = parseQuantity(input.acceptedQuantity, { allowZero: true });
      const held = parseQuantity(input.heldQuantity, { allowZero: true });
      const rejected = parseQuantity(input.rejectedQuantity, { allowZero: true });
      if (accepted + held + rejected !== pending) {
        throw new DomainError('QUALITY_QUANTITY_MISMATCH', `Accepted, held and rejected quantities must total ${formatQuantity(pending)}.`, 400);
      }
      const serialSplit = qualitySerialSplit(this.db, context.tenantId, inspectionId, 'pending',
        { accepted, held, rejected },
        {
          ...(input.acceptedSerialNumbers === undefined ? {} : { accepted: input.acceptedSerialNumbers }),
          ...(input.heldSerialNumbers === undefined ? {} : { held: input.heldSerialNumbers }),
          ...(input.rejectedSerialNumbers === undefined ? {} : { rejected: input.rejectedSerialNumbers }),
        });
      const reason = requireReason(input.reason);
      const quarantined = held + rejected;
      const source = getLocation(this.db, context.tenantId, String(row.receipt_location_id), ['receiving']);
      const sourceLocationScanCode = validateLocationScan(source, input.sourceLocationScanCode);
      let quarantineLocation: Location | null = null;
      let locationScanCode: string | null = null;
      if (quarantined > 0) {
        if (!input.quarantineLocationId) {
          throw new DomainError('QUARANTINE_LOCATION_REQUIRED', 'Choose an active quarantine location for held or rejected stock.', 400);
        }
        quarantineLocation = getLocation(this.db, context.tenantId, input.quarantineLocationId, ['quarantine']);
        locationScanCode = validateLocationScan(quarantineLocation, input.locationScanCode);
        if (source.warehouseId !== quarantineLocation.warehouseId) {
          throw new DomainError('QUALITY_QUARANTINE_WAREHOUSE_MISMATCH', 'Quarantine stock in a location in the receipt warehouse.', 409);
        }
        postMovement(this.db, context, {
          kind: 'transfer', productId: String(row.product_id), lotId: String(row.lot_id),
          sourceLocationId: source.id, destinationLocationId: quarantineLocation.id,
          quantityMilli: quarantined, reason: `Quality hold/rejection: ${reason}`,
          idempotencyKey: `${key}:quarantine`,
          serialUnitIds: [...serialSplit.held, ...serialSplit.rejected],
        });
      }
      const status = qualityStatus(0, accepted, held, rejected);
      const updatedAt = isoNow();
      const update = this.db.prepare(`UPDATE quality_inspections SET pending_milli = 0, accepted_milli = ?,
          held_milli = ?, rejected_milli = ?, status = ?, reason = ?, quarantine_location_id = ?,
          updated_by = ?, updated_at = ?
        WHERE tenant_id = ? AND id = ? AND status = 'pending' AND pending_milli = ?`)
        .run(accepted, held, rejected, status, reason, quarantineLocation?.id ?? null,
          context.actorId, updatedAt, context.tenantId, inspectionId, pending);
      if (Number(update.changes) !== 1) {
        throw new DomainError('QUALITY_INSPECTION_CHANGED', 'This inspection changed. Reload it before recording a decision.', 409);
      }
      for (const [status, serialUnitIds] of [
        ['accepted', serialSplit.accepted], ['held', serialSplit.held], ['rejected', serialSplit.rejected],
      ] as const) {
        for (const serialUnitId of serialUnitIds) {
          const serialUpdate = this.db.prepare(`UPDATE quality_inspection_serial_units SET status = ?, updated_at = ?
            WHERE tenant_id = ? AND quality_inspection_id = ? AND serial_unit_id = ? AND status = 'pending'`)
            .run(status, updatedAt, context.tenantId, inspectionId, serialUnitId);
          if (Number(serialUpdate.changes) !== 1) {
            throw new DomainError('QUALITY_SERIAL_CHANGED', 'One of the selected serial numbers changed. Reload the inspection.', 409);
          }
        }
      }
      const putawayTaskId = createPutawayTask(this.db, context, inspectionId, String(row.product_id),
        String(row.lot_id), String(row.receipt_location_id), accepted, serialSplit.accepted);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.quality.inspect',
        resourceType: 'quality_inspection', resourceId: inspectionId,
        details: {
          accepted: formatQuantity(accepted), held: formatQuantity(held), rejected: formatQuantity(rejected),
          reason, sourceLocationScanCode, quarantineLocation: quarantineLocation?.code ?? null,
          locationScanCode, putawayTaskId,
        }, occurredAt: updatedAt,
      });
      return this.readQualityInspection(context.tenantId, inspectionId);
    });
  }

  async releaseQualityHold(
    context: InventoryMutationContext,
    inspectionId: string,
    input: ReleaseQualityHoldInput,
  ): Promise<IdempotentResult<QualityInspectionResult>> {
    return this.withIdempotency(context, 'inventory.quality.release', { inspectionId, ...input }, async (key) => {
      const row = this.db.prepare(`SELECT id, product_id, lot_id, receipt_location_id, quantity_milli,
          pending_milli, accepted_milli, held_milli, rejected_milli, quarantine_location_id, status
        FROM quality_inspections WHERE tenant_id = ? AND id = ?`).get(context.tenantId, inspectionId) as Row | undefined;
      if (!row) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
      const held = Number(row.held_milli);
      if (held <= 0 || !row.quarantine_location_id) {
        throw new DomainError('QUALITY_HOLD_NOT_FOUND', 'This receipt has no held quantity to resolve.', 409);
      }
      const accepted = parseQuantity(input.acceptedQuantity, { allowZero: true });
      const rejected = parseQuantity(input.rejectedQuantity, { allowZero: true });
      if (accepted + rejected !== held) {
        throw new DomainError('QUALITY_QUANTITY_MISMATCH', `Accepted and rejected quantities must total the held quantity ${formatQuantity(held)}.`, 400);
      }
      const serialSplit = qualitySerialSplit(this.db, context.tenantId, inspectionId, 'held',
        { accepted, rejected },
        {
          ...(input.acceptedSerialNumbers === undefined ? {} : { accepted: input.acceptedSerialNumbers }),
          ...(input.rejectedSerialNumbers === undefined ? {} : { rejected: input.rejectedSerialNumbers }),
        });
      const reason = requireReason(input.reason);
      const quarantine = getLocation(this.db, context.tenantId, String(row.quarantine_location_id), ['quarantine']);
      const sourceLocationScanCode = validateLocationScan(quarantine, input.sourceLocationScanCode);
      let receivingLocation: Location | null = null;
      let locationScanCode: string | null = null;
      if (accepted > 0) {
        if (!input.receivingLocationId) {
          throw new DomainError('RECEIVING_LOCATION_REQUIRED', 'Choose an active receiving location for released stock.', 400);
        }
        receivingLocation = getLocation(this.db, context.tenantId, input.receivingLocationId, ['receiving']);
        locationScanCode = validateLocationScan(receivingLocation, input.locationScanCode);
        if (quarantine.warehouseId !== receivingLocation.warehouseId) {
          throw new DomainError('QUALITY_RELEASE_WAREHOUSE_MISMATCH', 'Release held stock to a receiving location in the same warehouse.', 409);
        }
        postMovement(this.db, context, {
          kind: 'transfer', productId: String(row.product_id), lotId: String(row.lot_id),
          sourceLocationId: quarantine.id, destinationLocationId: receivingLocation.id,
          quantityMilli: accepted, reason: `Quality hold released: ${reason}`,
          idempotencyKey: `${key}:release`,
          serialUnitIds: serialSplit.accepted,
        });
      }
      const nextAccepted = Number(row.accepted_milli) + accepted;
      const nextRejected = Number(row.rejected_milli) + rejected;
      const status = qualityStatus(Number(row.pending_milli), nextAccepted, 0, nextRejected);
      const updatedAt = isoNow();
      const update = this.db.prepare(`UPDATE quality_inspections SET accepted_milli = ?, held_milli = 0,
          rejected_milli = ?, status = ?, reason = ?, updated_by = ?, updated_at = ?
        WHERE tenant_id = ? AND id = ? AND held_milli = ?`)
        .run(nextAccepted, nextRejected, status, reason, context.actorId, updatedAt, context.tenantId, inspectionId, held);
      if (Number(update.changes) !== 1) {
        throw new DomainError('QUALITY_INSPECTION_CHANGED', 'This hold changed. Reload it before recording a decision.', 409);
      }
      for (const [status, serialUnitIds] of [
        ['accepted', serialSplit.accepted], ['rejected', serialSplit.rejected],
      ] as const) {
        for (const serialUnitId of serialUnitIds) {
          const serialUpdate = this.db.prepare(`UPDATE quality_inspection_serial_units SET status = ?, updated_at = ?
            WHERE tenant_id = ? AND quality_inspection_id = ? AND serial_unit_id = ? AND status = 'held'`)
            .run(status, updatedAt, context.tenantId, inspectionId, serialUnitId);
          if (Number(serialUpdate.changes) !== 1) {
            throw new DomainError('QUALITY_SERIAL_CHANGED', 'One of the selected serial numbers changed. Reload the inspection.', 409);
          }
        }
      }
      const putawayTaskId = accepted > 0 && receivingLocation
        ? createPutawayTask(this.db, context, inspectionId, String(row.product_id), String(row.lot_id), receivingLocation.id, accepted, serialSplit.accepted)
        : null;
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.quality.release',
        resourceType: 'quality_inspection', resourceId: inspectionId,
        details: {
          accepted: formatQuantity(accepted), rejected: formatQuantity(rejected), reason,
          sourceLocationScanCode, receivingLocation: receivingLocation?.code ?? null,
          locationScanCode, putawayTaskId,
        }, occurredAt: updatedAt,
      });
      return this.readQualityInspection(context.tenantId, inspectionId);
    });
  }

  async disposeRejectedQuality(
    context: InventoryMutationContext,
    inspectionId: string,
    input: DisposeRejectedQualityInput,
  ): Promise<IdempotentResult<QualityInspectionResult>> {
    return this.withIdempotency(context, 'inventory.quality.dispose_rejected', { inspectionId, ...input }, async (key) => {
      const row = this.db.prepare(`SELECT id, product_id, lot_id, rejected_milli, quarantine_location_id
        FROM quality_inspections WHERE tenant_id = ? AND id = ?`).get(context.tenantId, inspectionId) as Row | undefined;
      if (!row) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
      if (!row.quarantine_location_id) {
        throw new DomainError('QUALITY_QUARANTINE_NOT_FOUND', 'This inspection has no quarantine location for rejected stock.', 409);
      }
      const disposedRow = this.db.prepare(`SELECT COALESCE(SUM(quantity_milli), 0) AS disposed_milli
        FROM quality_rejection_dispositions WHERE tenant_id = ? AND quality_inspection_id = ?`)
        .get(context.tenantId, inspectionId) as Row;
      const rejectedMilli = Number(row.rejected_milli);
      const disposedMilli = Number(disposedRow.disposed_milli);
      const remainingMilli = rejectedMilli - disposedMilli;
      if (remainingMilli <= 0) {
        throw new DomainError('QUALITY_REJECTION_ALREADY_DISPOSED', 'There is no rejected quantity left to dispose.', 409);
      }
      const quantity = parseQuantity(input.quantity);
      if (quantity > remainingMilli) {
        throw new DomainError('QUALITY_DISPOSAL_EXCEEDS_REJECTED', `Only ${formatQuantity(remainingMilli)} rejected units remain to dispose.`, 409);
      }
      const serialUnitIds = rejectedQualitySerialIds(this.db, context.tenantId, inspectionId, quantity, input.serialNumbers);
      const reason = requireReason(input.reason);
      const quarantine = getLocation(this.db, context.tenantId, String(row.quarantine_location_id), ['quarantine']);
      const sourceLocationScanCode = validateLocationScan(quarantine, input.sourceLocationScanCode);
      const movementId = postMovement(this.db, context, {
        kind: 'count_adjustment', productId: String(row.product_id), lotId: String(row.lot_id),
        sourceLocationId: quarantine.id, destinationLocationId: null, quantityMilli: quantity,
        reason: `Scrap rejected quality stock: ${reason}`, reference: inspectionId,
        idempotencyKey: `${key}:scrap`, serialUnitIds,
      });
      const dispositionId = randomUUID();
      const createdAt = isoNow();
      this.db.prepare(`INSERT INTO quality_rejection_dispositions
        (id, tenant_id, quality_inspection_id, inventory_movement_id, quantity_milli, reason, actor_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(dispositionId, context.tenantId, inspectionId, movementId, quantity, reason, context.actorId, createdAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.quality.dispose_rejected',
        resourceType: 'quality_inspection', resourceId: inspectionId,
        details: {
          dispositionId, movementId, quantity: formatQuantity(quantity), reason,
          sourceLocation: quarantine.code, sourceLocationScanCode,
          serialNumbers: input.serialNumbers ?? [],
        }, occurredAt: createdAt,
      });
      return this.readQualityInspection(context.tenantId, inspectionId);
    });
  }

  async receive(context: InventoryMutationContext, input: ReceiptInput): Promise<IdempotentResult<ReceiptResult>> {
    return this.withIdempotency(context, 'inventory.receipt.post', input, async () => {
      const product = getProduct(this.db, context.tenantId, input.sku);
      const scannedBarcode = validateReceiptBarcode(product, input.barcode);
      const location = getLocation(this.db, context.tenantId, input.locationId, ['receiving']);
      const locationScanCode = validateLocationScan(location, input.locationScanCode);
      const quantity = parseQuantity(input.quantity);
      const lot = getOrCreateLot(this.db, context.tenantId, product.id, input.lotCode, input.expiryDate);
      const serialUnitIds = createReceiptSerialUnits(this.db, context.tenantId, product, lot.id, quantity, input.serialNumbers);
      const movementId = postMovement(this.db, context, {
        kind: 'receipt', productId: product.id, lotId: lot.id, sourceLocationId: null,
        destinationLocationId: location.id, quantityMilli: quantity, reason: input.reason ?? 'Supplier receipt',
        idempotencyKey: context.idempotencyKey, serialUnitIds,
      });
      const receivedAt = isoNow();
      const qualityInspectionId = createPendingQualityInspection(
        this.db, context, movementId, product.id, lot.id, location.id, quantity, receivedAt,
      );
      for (const serialUnitId of serialUnitIds) {
        this.db.prepare(`INSERT INTO quality_inspection_serial_units
          (tenant_id, quality_inspection_id, serial_unit_id, status, created_at, updated_at)
          VALUES (?, ?, ?, 'pending', ?, ?)`)
          .run(context.tenantId, qualityInspectionId, serialUnitId, receivedAt, receivedAt);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.receipt.post',
        resourceType: 'inventory_movement', resourceId: movementId,
        details: { sku: product.sku, location: location.code, locationScanCode, lotCode: lot.lot_code,
          expiryDate: lot.expiry_date, barcode: scannedBarcode, quantity: formatQuantity(quantity), qualityInspectionId, qualityStatus: 'pending' }, occurredAt: receivedAt,
      });
      return {
        movementId, qualityInspectionId, qualityStatus: 'pending', sku: product.sku, location: location.code, lotId: lot.id, lotCode: lot.lot_code,
        expiryDate: lot.expiry_date, quantity: formatQuantity(quantity), status: 'committed',
      };
    });
  }

  async receivePurchaseOrderLine(
    context: InventoryMutationContext,
    input: PurchaseOrderReceiptInput,
  ): Promise<IdempotentResult<PurchaseOrderReceiptResult>> {
    return this.withIdempotency(context, 'procurement.purchase_order.receive', input, async () => {
        const order = this.db.prepare(`SELECT id, order_number, status, warehouse_id, cancelled_at FROM purchase_orders
        WHERE tenant_id = ? AND id = ?`).get(context.tenantId, input.purchaseOrderId) as Row | undefined;
      if (!order) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
        if (order.cancelled_at !== null) throw new DomainError('PURCHASE_ORDER_CANCELLED', 'This purchase order is cancelled and cannot receive more stock.', 409);
      if (order.status === 'received') throw new DomainError('PURCHASE_ORDER_RECEIVED', 'This purchase order is already fully received.', 409);
      const line = this.db.prepare(`SELECT id, line_number, product_id, sku_snapshot, ordered_milli, received_milli
        FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
        .get(context.tenantId, input.purchaseOrderId, input.lineId) as Row | undefined;
      if (!line) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND', 'That line does not belong to this purchase order.', 404);
      const quantity = parseQuantity(input.quantity);
      const ordered = Number(line.ordered_milli);
      const previouslyReceived = Number(line.received_milli);
      const outstandingBefore = ordered - previouslyReceived;
      if (quantity > outstandingBefore) {
        throw new DomainError('RECEIPT_EXCEEDS_ORDERED', `Only ${formatQuantity(outstandingBefore)} remains on this purchase order line.`, 409);
      }
      const location = getLocation(this.db, context.tenantId, input.locationId, ['receiving']);
      const locationScanCode = validateLocationScan(location, input.locationScanCode);
      if (location.warehouseId !== String(order.warehouse_id)) {
        throw new DomainError('PURCHASE_ORDER_WAREHOUSE_MISMATCH', 'Receive this purchase order into a receiving location in its assigned warehouse.', 409);
      }
      const product = this.db.prepare(`SELECT id, sku, barcode, internal_barcode, tracking_mode, rotation_policy FROM products WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, String(line.product_id)) as Row | undefined;
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'The ordered product is no longer available.', 409);
      const selectedProduct: Product = {
        id: String(product.id), sku: String(product.sku), barcode: product.barcode === null ? null : String(product.barcode),
        internalBarcode: product.internal_barcode === null ? null : String(product.internal_barcode),
        trackingMode: String(product.tracking_mode) as Product['trackingMode'],
        rotationPolicy: String(product.rotation_policy) as Product['rotationPolicy'],
      };
      const scannedBarcode = validateReceiptBarcode(selectedProduct, input.barcode);
      const lot = getOrCreateLot(this.db, context.tenantId, String(product.id), input.lotCode, input.expiryDate);
      const serialUnitIds = createReceiptSerialUnits(this.db, context.tenantId, selectedProduct, lot.id, quantity, input.serialNumbers);
      const movementId = postMovement(this.db, context, {
        kind: 'receipt', productId: String(product.id), lotId: lot.id, sourceLocationId: null,
        destinationLocationId: location.id, quantityMilli: quantity,
        reason: `Purchase order receipt ${String(order.order_number)}`,
        reference: `${String(order.order_number)}/${Number(line.line_number)}`,
        idempotencyKey: context.idempotencyKey, serialUnitIds,
      });
      const receivedAt = isoNow();
      const qualityInspectionId = createPendingQualityInspection(
        this.db, context, movementId, String(product.id), lot.id, location.id, quantity, receivedAt,
      );
      for (const serialUnitId of serialUnitIds) {
        this.db.prepare(`INSERT INTO quality_inspection_serial_units
          (tenant_id, quality_inspection_id, serial_unit_id, status, created_at, updated_at)
          VALUES (?, ?, ?, 'pending', ?, ?)`)
          .run(context.tenantId, qualityInspectionId, serialUnitId, receivedAt, receivedAt);
      }
      const receiptLineId = randomUUID();
      this.db.prepare(`INSERT INTO purchase_receipt_lines
        (id, tenant_id, purchase_order_id, purchase_order_line_id, inventory_movement_id, lot_id, location_id, quantity_milli, actor_id, received_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(receiptLineId, context.tenantId, input.purchaseOrderId, input.lineId, movementId, lot.id,
          location.id, quantity, context.actorId, receivedAt);
      const received = previouslyReceived + quantity;
      const updatedLine = this.db.prepare(`UPDATE purchase_order_lines SET received_milli = ?
        WHERE tenant_id = ? AND purchase_order_id = ? AND id = ? AND received_milli = ? AND ordered_milli >= ?`)
        .run(received, context.tenantId, input.purchaseOrderId, input.lineId, previouslyReceived, received);
      if (Number(updatedLine.changes) !== 1) {
        throw new DomainError('PURCHASE_ORDER_LINE_CHANGED', 'This purchase order line changed. Reload it before receiving.', 409);
      }
      const totals = this.db.prepare(`SELECT SUM(ordered_milli) AS ordered, SUM(received_milli) AS received
        FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ?`)
        .get(context.tenantId, input.purchaseOrderId) as Row;
      const allReceived = Number(totals.received) === Number(totals.ordered);
      const purchaseOrderStatus: PurchaseOrderReceiptResult['purchaseOrderStatus'] = allReceived
        ? 'received' : Number(totals.received) > 0 ? 'partially_received' : 'open';
      this.db.prepare(`UPDATE purchase_orders SET status = ?, version = version + 1, updated_at = ?
        WHERE tenant_id = ? AND id = ?`).run(purchaseOrderStatus, receivedAt, context.tenantId, input.purchaseOrderId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.receipt.post',
        resourceType: 'purchase_order_receipt', resourceId: receiptLineId,
        details: {
          orderNumber: String(order.order_number), lineNumber: Number(line.line_number), sku: String(product.sku), barcode: scannedBarcode,
          location: location.code, locationScanCode, lotCode: lot.lot_code, expiryDate: lot.expiry_date,
          quantity: formatQuantity(quantity), qualityInspectionId, qualityStatus: 'pending',
        }, occurredAt: receivedAt,
      });
      return {
        receiptLineId, movementId, qualityInspectionId, qualityStatus: 'pending',
        purchaseOrderId: input.purchaseOrderId, orderNumber: String(order.order_number),
        lineId: input.lineId, sku: String(product.sku), location: location.code, lotId: lot.id,
        lotCode: lot.lot_code, expiryDate: lot.expiry_date, quantity: formatQuantity(quantity),
        received: formatQuantity(received), outstanding: formatQuantity(ordered - received), purchaseOrderStatus,
      };
    });
  }

  async transfer(context: InventoryMutationContext, input: TransferInput): Promise<IdempotentResult<TransferResult>> {
    return this.withIdempotency(context, 'inventory.transfer.post', input, async (key) => {
      const product = getProduct(this.db, context.tenantId, input.sku);
      const source = getLocation(this.db, context.tenantId, input.sourceLocationId, ['receiving', 'storage', 'pick-face']);
      const sourceLocationScanCode = validateLocationScan(source, input.sourceLocationScanCode);
      const destination = getLocation(this.db, context.tenantId, input.destinationLocationId, ['storage', 'pick-face', 'quarantine', 'shipping']);
      const locationScanCode = validateLocationScan(destination, input.locationScanCode);
      if (source.id === destination.id) {
        throw new DomainError('TRANSFER_SAME_LOCATION', 'Choose different source and destination locations.', 400);
      }
      const crossesWarehouses = source.warehouseId !== destination.warehouseId;
      if (crossesWarehouses && source.kind === 'receiving') {
        throw new DomainError('CROSS_WAREHOUSE_TRANSFER_FROM_RECEIVING', 'Put accepted stock away in its source warehouse before transferring it to another warehouse.', 409);
      }
      if (crossesWarehouses && !['storage', 'pick-face'].includes(destination.kind)) {
        throw new DomainError('CROSS_WAREHOUSE_DESTINATION_NOT_ALLOWED', 'An inter-warehouse transfer must arrive at a storage or pick-face location.', 409);
      }
      const quantity = parseQuantity(input.quantity);
      const requestedSerials = normalizedSerialNumbers(input.serialNumbers, quantity, product.trackingMode === 'serial');
      if (product.trackingMode === 'serial' && destination.kind === 'shipping') {
        throw new DomainError('SERIAL_SHIPPING_TRANSFER_BLOCKED', 'Move serial-tracked stock into shipping only through its order pick and shipment workflow.', 409);
      }
      const allocations: Array<{
        lotId: string; lotCode: string; expiryDate: string | null; quantity: number; serialUnitIds: string[];
      }> = [];
      if (product.trackingMode === 'serial') {
        const serialRows = currentSerialUnits(this.db, context.tenantId, product.id, requestedSerials);
        const serialByKey = new Map(serialRows.map((serial) => [serial.serialKey, serial]));
        if (serialByKey.size !== requestedSerials.length) {
          throw new DomainError('SERIAL_NOT_REGISTERED', 'Every scanned serial must belong to this product and have a recorded receipt.', 409);
        }
        const groups = new Map<string, {
          lotId: string; lotCode: string; expiryDate: string | null; serialUnitIds: string[];
        }>();
        for (const serialNumber of requestedSerials) {
          const serial = serialByKey.get(serialNumber.toUpperCase());
          if (!serial) throw new DomainError('SERIAL_NOT_REGISTERED', `Serial number ${serialNumber} is not registered for this product.`, 409);
          if (serial.locationId !== source.id) {
            throw new DomainError('SERIAL_LOCATION_CONFLICT', `Serial number ${serial.serialNumber} is not recorded at the selected source location.`, 409);
          }
          if (serial.qualityStatus !== 'accepted') {
            throw new DomainError('SERIAL_QUALITY_NOT_ACCEPTED', `Serial number ${serial.serialNumber} has not passed quality inspection.`, 409);
          }
          if (serial.activeReservation) {
            throw new DomainError('SERIAL_RESERVED', `Serial number ${serial.serialNumber} is reserved for an order.`, 409);
          }
          if (serial.expiryDate && serial.expiryDate < businessDate() && destination.kind !== 'quarantine') {
            throw new DomainError('EXPIRED_STOCK_TRANSFER_BLOCKED', `Expired serial ${serial.serialNumber} may only be moved to quarantine.`, 409);
          }
          const group = groups.get(serial.lotId) ?? {
            lotId: serial.lotId, lotCode: serial.lotCode, expiryDate: serial.expiryDate, serialUnitIds: [],
          };
          group.serialUnitIds.push(serial.id);
          groups.set(serial.lotId, group);
        }
        for (const group of groups.values()) {
          const balance = getLotBalance(this.db, context.tenantId, product.id, source.id, group.lotId);
          const pending = this.db.prepare(`SELECT COALESCE(SUM(pending_milli), 0) AS quantity
            FROM quality_inspections WHERE tenant_id = ? AND product_id = ? AND lot_id = ?
              AND receipt_location_id = ? AND pending_milli > 0`)
            .get(context.tenantId, product.id, group.lotId, source.id) as Row;
          const allocation = group.serialUnitIds.length * 1000;
          if (allocation > balance.onHand - balance.reserved - Number(pending.quantity)) {
            throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', 'The selected serials exceed eligible unreserved stock at the source.', 409);
          }
          allocations.push({ ...group, quantity: allocation });
        }
        allocations.sort((a, b) => (a.expiryDate ?? '9999-12-31').localeCompare(b.expiryDate ?? '9999-12-31')
          || a.lotCode.localeCompare(b.lotCode));
      } else {
        const candidates = this.db.prepare(`SELECT lb.lot_id, lb.on_hand_milli, lb.reserved_milli,
            COALESCE(qi.pending_milli, 0) AS pending_milli, lots.lot_code, lots.expiry_date
          FROM lot_balances lb JOIN lots ON lots.tenant_id = lb.tenant_id AND lots.id = lb.lot_id
          LEFT JOIN (
            SELECT tenant_id, product_id, lot_id, receipt_location_id, SUM(pending_milli) AS pending_milli
            FROM quality_inspections WHERE pending_milli > 0
            GROUP BY tenant_id, product_id, lot_id, receipt_location_id
          ) qi ON qi.tenant_id = lb.tenant_id AND qi.product_id = lb.product_id
            AND qi.lot_id = lb.lot_id AND qi.receipt_location_id = lb.location_id
          WHERE lb.tenant_id = ? AND lb.product_id = ? AND lb.location_id = ?
            AND lb.on_hand_milli > lb.reserved_milli + COALESCE(qi.pending_milli, 0)
            AND (? = 'quarantine' OR lots.expiry_date IS NULL OR lots.expiry_date >= ?)
          ORDER BY ${lotRotationOrder(product.rotationPolicy)}`)
          .all(context.tenantId, product.id, source.id, destination.kind, businessDate()) as Row[];
        const totalAvailable = candidates.reduce((sum, lot) => sum + Number(lot.on_hand_milli)
          - Number(lot.reserved_milli) - Number(lot.pending_milli), 0);
        if (quantity > totalAvailable) {
          throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', 'The source does not have enough eligible unreserved stock.', 409);
        }
        let remaining = quantity;
        for (const candidate of candidates) {
          if (remaining === 0) break;
          const allocation = Math.min(remaining, Number(candidate.on_hand_milli)
            - Number(candidate.reserved_milli) - Number(candidate.pending_milli));
          if (allocation <= 0) continue;
          allocations.push({
            lotId: String(candidate.lot_id), lotCode: String(candidate.lot_code),
            expiryDate: candidate.expiry_date === null ? null : String(candidate.expiry_date),
            quantity: allocation, serialUnitIds: [],
          });
          remaining -= allocation;
        }
      }
      const movements: Array<{ movementId: string; lotCode: string; expiryDate: string | null; quantity: number }> = [];
      for (const allocation of allocations) {
        const lotId = allocation.lotId;
        const movementId = postMovement(this.db, context, {
          kind: 'transfer', productId: product.id, lotId, sourceLocationId: source.id,
          destinationLocationId: destination.id, quantityMilli: allocation.quantity,
          reason: input.reason ?? 'Internal putaway / transfer', idempotencyKey: `${key}:${lotId}`,
          serialUnitIds: allocation.serialUnitIds,
        });
        if (source.kind === 'receiving') {
          if (product.trackingMode === 'serial') {
            advanceOpenPutawaySerialTasks(this.db, context.tenantId, allocation.serialUnitIds, context.actorId);
          } else {
            advanceOpenPutawayTasks(this.db, context.tenantId, product.id, lotId, source.id, allocation.quantity, context.actorId);
          }
        }
        movements.push({
          movementId, lotCode: allocation.lotCode, expiryDate: allocation.expiryDate, quantity: allocation.quantity,
        });
      }
      const movementId = movements[0]?.movementId;
      if (!movementId) {
        throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', 'The source does not have enough eligible unreserved stock.', 409);
      }
      const auditLots = movements.map(({ lotCode, expiryDate, quantity: amount }) => ({
        lotCode, expiryDate, quantity: formatQuantity(amount),
      }));
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.transfer.post',
        resourceType: 'inventory_movement', resourceId: movementId,
        details: { sku: product.sku, source: source.code, destination: destination.code,
          sourceWarehouseId: source.warehouseId, sourceWarehouseCode: source.warehouseCode,
          destinationWarehouseId: destination.warehouseId, destinationWarehouseCode: destination.warehouseCode,
          transferScope: crossesWarehouses ? 'between_warehouses' : 'within_warehouse',
          sourceLocationScanCode, locationScanCode, lots: auditLots }, occurredAt: isoNow(),
      });
      return {
        movementId, movementIds: movements.map((movement) => movement.movementId), sku: product.sku,
        source: source.code, sourceWarehouseCode: source.warehouseCode,
        destination: destination.code, destinationWarehouseCode: destination.warehouseCode, lots: auditLots,
        ...(product.trackingMode === 'serial' ? { serialNumbers: requestedSerials } : {}),
        quantity: formatQuantity(quantity), status: 'committed',
      };
    });
  }

  async count(context: InventoryMutationContext, input: CycleCountInput): Promise<IdempotentResult<CycleCountResult>> {
    return this.withIdempotency(context, 'inventory.count.post', input, async (key) => {
      const product = getProduct(this.db, context.tenantId, input.sku);
      const location = getLocation(this.db, context.tenantId, input.locationId, ['storage', 'pick-face', 'quarantine']);
      const locationScanCode = validateLocationScan(location, input.locationScanCode);
      const lot = requireLot(this.db, context.tenantId, product.id, input.lotId);
      const counted = parseQuantity(input.countedQuantity, { allowZero: true });
      const countReason = input.reason.trim();
      if (countReason.length < 3 || countReason.length > 240) {
        throw new DomainError('COUNT_REASON_REQUIRED', 'Enter a count reason between 3 and 240 characters.', 400);
      }
      const current = getLotBalance(this.db, context.tenantId, product.id, location.id, lot.id);
      if (!Number.isSafeInteger(input.expectedBalanceVersion) || input.expectedBalanceVersion < 1) {
        throw new DomainError('COUNT_BALANCE_VERSION_REQUIRED', 'Refresh inventory and submit the balance version you counted.', 400);
      }
      if (current.version !== input.expectedBalanceVersion) {
        throw new DomainError('CYCLE_COUNT_STALE', 'Stock changed after this count was opened. Refresh the inventory and count again.', 409);
      }
      let countedSerialNumbers: string[] = [];
      let missingSerialNumbers: string[] = [];
      const gainedSerialCandidates: Array<{ serialNumber: string; serialKey: string; serialUnitId: string | null }> = [];
      let gainedSerialNumbers: string[] = [];
      let expectedSerialUnits: Array<{ id: string; serialNumber: string; serialKey: string }> = [];
      if (product.trackingMode === 'serial') {
        if (input.serialNumbers === undefined) {
          throw new DomainError('SERIAL_NUMBERS_REQUIRED', 'Scan the serial number for every unit counted.', 400);
        }
        countedSerialNumbers = normalizedSerialNumbers(input.serialNumbers, counted, true);
        const foundSerials = currentSerialUnits(this.db, context.tenantId, product.id, countedSerialNumbers);
        const foundByKey = new Map(foundSerials.map((serial) => [serial.serialKey, serial]));
        expectedSerialUnits = serialUnitsAtLocation(this.db, context.tenantId, product.id, lot.id, location.id);
        if (expectedSerialUnits.length * 1000 !== current.onHand) {
          throw new DomainError('SERIAL_BALANCE_MISMATCH', 'The recorded serial identities do not match this stock balance. Resolve the discrepancy before counting.', 409);
        }
        const expectedIds = new Set(expectedSerialUnits.map((serial) => serial.id));
        const countedIds = new Set<string>();
        for (const serialNumber of countedSerialNumbers) {
          const serial = foundByKey.get(serialNumber.toUpperCase());
          if (!serial) {
            gainedSerialCandidates.push({ serialNumber, serialKey: serialNumber.toUpperCase(), serialUnitId: null });
            continue;
          }
          if (serial.lotId !== lot.id) {
            throw new DomainError('SERIAL_LOT_MISMATCH', `Serial number ${serial.serialNumber} does not belong to the selected batch.`, 409);
          }
          if (serial.locationId === location.id && expectedIds.has(serial.id)) {
            countedIds.add(serial.id);
            continue;
          }
          if (serial.locationId === null && serial.lastMovementKind === 'count_adjustment' && !serial.activeReservation) {
            gainedSerialCandidates.push({ serialNumber: serial.serialNumber, serialKey: serial.serialKey, serialUnitId: serial.id });
            continue;
          }
          throw new DomainError('SERIAL_LOCATION_CONFLICT', `Serial number ${serial.serialNumber} is not recorded at the counted location and cannot be added by this count.`, 409);
        }
        missingSerialNumbers = expectedSerialUnits.filter((serial) => !countedIds.has(serial.id))
          .map((serial) => serial.serialNumber);
        if (missingSerialNumbers.length && current.reserved > 0) {
          const reserved = currentSerialUnits(this.db, context.tenantId, product.id, missingSerialNumbers);
          if (reserved.some(unit => unit.activeReservation)) {
            throw new DomainError('SERIAL_RESERVED', 'Resolve the serial reservation before counting this unit as missing.', 409);
          }
        }
        gainedSerialNumbers = gainedSerialCandidates.map((serial) => serial.serialNumber);
      } else {
        normalizedSerialNumbers(input.serialNumbers, counted, false);
      }
      const variance = counted - current.onHand;
      if ((variance !== 0 || missingSerialNumbers.length || gainedSerialNumbers.length) && location.kind === 'quarantine') {
        const qualityDisposition = this.db.prepare(`SELECT 1 FROM quality_inspections inspection
          WHERE inspection.tenant_id = ? AND inspection.product_id = ? AND inspection.lot_id = ?
            AND inspection.quarantine_location_id = ?
            AND (inspection.held_milli > 0 OR inspection.rejected_milli > COALESCE((
              SELECT SUM(disposition.quantity_milli) FROM quality_rejection_dispositions disposition
              WHERE disposition.tenant_id = inspection.tenant_id
                AND disposition.quality_inspection_id = inspection.id
            ), 0)) LIMIT 1`)
          .get(context.tenantId, product.id, lot.id, location.id);
        if (qualityDisposition) {
          throw new DomainError('QUALITY_QUARANTINE_LOCKED',
            'Resolve or dispose of the quality hold before changing quarantined stock with a cycle count.', 409);
        }
      }
      if (variance !== 0 && counted < current.reserved) {
        throw new DomainError('COUNT_BELOW_RESERVED', 'The count is below stock reserved for orders. Resolve those orders first.', 409);
      }
      const countId = randomUUID();
      const serialIdentityChanged = product.trackingMode === 'serial'
        && (missingSerialNumbers.length > 0 || gainedSerialNumbers.length > 0);
      const status = variance === 0 && !serialIdentityChanged ? 'no_change' : 'pending';
      const createdAt = isoNow();
      this.db.prepare(`INSERT INTO cycle_count_adjustments
        (id, tenant_id, product_id, lot_id, location_id, expected_on_hand_milli, expected_balance_version,
          counted_milli, variance_milli, reason, location_scan_code, status, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(countId, context.tenantId, product.id, lot.id, location.id, current.onHand, current.version,
          counted, variance, countReason, locationScanCode, status, context.actorId, createdAt);
      if (product.trackingMode === 'serial') {
        const countedIds = new Set(countedSerialNumbers.map((serialNumber) => serialNumber.toUpperCase()));
        for (const serial of expectedSerialUnits) {
          this.db.prepare(`INSERT INTO cycle_count_serial_units
            (tenant_id, cycle_count_adjustment_id, serial_unit_id, observed, created_at)
            VALUES (?, ?, ?, ?, ?)`)
            .run(context.tenantId, countId, serial.id, countedIds.has(serial.serialKey) ? 1 : 0, createdAt);
        }
        for (const serial of gainedSerialCandidates) {
          this.db.prepare(`INSERT INTO cycle_count_serial_additions
            (tenant_id, cycle_count_adjustment_id, serial_key, serial_number, serial_unit_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`)
            .run(context.tenantId, countId, serial.serialKey, serial.serialNumber, serial.serialUnitId, createdAt);
        }
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.count.submit',
        resourceType: 'cycle_count_adjustment', resourceId: countId,
        details: { sku: product.sku, location: location.code, lotCode: lot.lot_code,
          locationScanCode, expected: formatQuantity(current.onHand), counted: formatQuantity(counted),
          variance: formatQuantity(variance), reason: countReason, status,
          countedSerialNumbers, missingSerialNumbers, gainedSerialNumbers }, occurredAt: createdAt,
      });
      return {
        countId, sku: product.sku, location: location.code, lotId: lot.id, lotCode: lot.lot_code,
        expected: formatQuantity(current.onHand), counted: formatQuantity(counted), variance: formatQuantity(variance),
        countedSerialNumbers, missingSerialNumbers, gainedSerialNumbers,
        status: status === 'no_change' ? 'no_change' : 'pending_review',
      };
    });
  }

  async listCycleCountAdjustments(tenantId: string, warehouseIds?: readonly string[]): Promise<CycleCountAdjustment[]> {
    return this.readCycleCounts(tenantId, warehouseIds);
  }

  private readCycleCounts(tenantId: string, warehouseIds?: readonly string[], countId?: string): CycleCountAdjustment[] {
    if (warehouseIds?.length === 0) return [];
    const warehouseFilter = warehouseIds
      ? ` AND warehouses.id IN (${warehouseIds.map(() => '?').join(', ')})` : '';
    const rows = this.db.prepare(`SELECT adjustment.id, p.sku, p.name AS product_name, adjustment.lot_id,
        lots.lot_code, lots.expiry_date, adjustment.location_id, locations.code AS location_code,
        warehouses.id AS warehouse_id, warehouses.code AS warehouse_code,
        adjustment.expected_on_hand_milli, adjustment.counted_milli, adjustment.variance_milli,
        adjustment.reason, adjustment.status, creator.display_name AS created_by, adjustment.created_at,
        decider.display_name AS decided_by, adjustment.decided_at, adjustment.decision_reason, adjustment.movement_id
      FROM cycle_count_adjustments adjustment
      JOIN products p ON p.tenant_id = adjustment.tenant_id AND p.id = adjustment.product_id
      JOIN lots ON lots.tenant_id = adjustment.tenant_id AND lots.id = adjustment.lot_id
      JOIN locations ON locations.tenant_id = adjustment.tenant_id AND locations.id = adjustment.location_id
      JOIN warehouses ON warehouses.tenant_id = locations.tenant_id AND warehouses.id = locations.warehouse_id
      JOIN user_accounts creator ON creator.tenant_id = adjustment.tenant_id AND creator.id = adjustment.created_by
      LEFT JOIN user_accounts decider ON decider.tenant_id = adjustment.tenant_id AND decider.id = adjustment.decided_by
      WHERE adjustment.tenant_id = ?${warehouseFilter}${countId ? ' AND adjustment.id = ?' : ''}
      ORDER BY CASE adjustment.status WHEN 'pending' THEN 0 ELSE 1 END,
        adjustment.created_at DESC, adjustment.id DESC LIMIT 200`).all(tenantId, ...(warehouseIds ?? []), ...(countId ? [countId] : [])) as Row[];
    return rows.map((row) => {
      const evidence = this.db.prepare(`SELECT serial.serial_number, evidence.observed
        FROM cycle_count_serial_units evidence
        JOIN serial_units serial ON serial.tenant_id = evidence.tenant_id AND serial.id = evidence.serial_unit_id
        WHERE evidence.tenant_id = ? AND evidence.cycle_count_adjustment_id = ?
        ORDER BY serial.serial_key`).all(tenantId, String(row.id)) as Row[];
      const gainedSerialNumbers = (this.db.prepare(`SELECT serial_number FROM cycle_count_serial_additions
        WHERE tenant_id = ? AND cycle_count_adjustment_id = ? ORDER BY serial_key`)
        .all(tenantId, String(row.id)) as Row[]).map((serial) => String(serial.serial_number));
      const movementIds = (this.db.prepare(`SELECT movement_id FROM cycle_count_adjustment_movements
        WHERE tenant_id = ? AND cycle_count_adjustment_id = ?
        ORDER BY CASE movement_role WHEN 'loss' THEN 0 WHEN 'gain' THEN 1 ELSE 2 END, created_at, movement_id`)
        .all(tenantId, String(row.id)) as Row[]).map((movement) => String(movement.movement_id));
      return {
        id: String(row.id), sku: String(row.sku), productName: String(row.product_name), lotId: String(row.lot_id),
        lotCode: String(row.lot_code), expiryDate: row.expiry_date === null ? null : String(row.expiry_date),
        locationId: String(row.location_id), locationCode: String(row.location_code),
        warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code),
        expectedQuantity: formatQuantity(Number(row.expected_on_hand_milli)),
        countedQuantity: formatQuantity(Number(row.counted_milli)), variance: formatQuantity(Number(row.variance_milli)),
        reason: String(row.reason), status: String(row.status) as CycleCountAdjustment['status'],
        createdBy: String(row.created_by), createdAt: String(row.created_at),
        decidedBy: row.decided_by === null ? null : String(row.decided_by),
        decidedAt: row.decided_at === null ? null : String(row.decided_at),
        decisionReason: row.decision_reason === null ? null : String(row.decision_reason),
        movementId: row.movement_id === null ? null : String(row.movement_id),
        movementIds,
        countedSerialNumbers: evidence.filter((serial) => Number(serial.observed) === 1).map((serial) => String(serial.serial_number)),
        missingSerialNumbers: evidence.filter((serial) => Number(serial.observed) === 0).map((serial) => String(serial.serial_number)),
        gainedSerialNumbers,
      };
    });
  }

  async decideCycleCountAdjustment(
    context: InventoryMutationContext,
    countId: string,
    input: CycleCountDecisionInput,
  ): Promise<IdempotentResult<CycleCountDecisionResult>> {
    return this.withIdempotency(context, 'inventory.count.decide', { countId, ...input }, async (key) => {
      const adjustment = this.db.prepare(`SELECT id, product_id, lot_id, location_id, expected_on_hand_milli,
          expected_balance_version, counted_milli, variance_milli, reason, location_scan_code, status
        FROM cycle_count_adjustments WHERE tenant_id = ? AND id = ?`).get(context.tenantId, countId) as Row | undefined;
      if (!adjustment) throw new DomainError('CYCLE_COUNT_NOT_FOUND', 'Cycle count was not found.', 404);
      if (adjustment.status !== 'pending') {
        throw new DomainError('CYCLE_COUNT_ALREADY_DECIDED', 'This cycle count has already been decided.', 409);
      }
      if (input.decision !== 'approved' && input.decision !== 'rejected') {
        throw new DomainError('CYCLE_COUNT_DECISION_INVALID', 'Choose approve or reject for this count.', 400);
      }
      const decisionReason = input.reason?.trim() ?? '';
      if (input.decision === 'rejected' && (decisionReason.length < 3 || decisionReason.length > 240)) {
        throw new DomainError('CYCLE_COUNT_REJECTION_REASON_REQUIRED', 'Enter a rejection reason between 3 and 240 characters.', 400);
      }
      if (input.decision === 'approved' && decisionReason.length > 240) {
        throw new DomainError('CYCLE_COUNT_DECISION_REASON_INVALID', 'The decision reason must be 240 characters or fewer.', 400);
      }
      const productId = String(adjustment.product_id);
      const lotId = String(adjustment.lot_id);
      const locationId = String(adjustment.location_id);
      const product = getProduct(this.db, context.tenantId, productId);
      const location = getLocation(this.db, context.tenantId, locationId, ['storage', 'pick-face', 'quarantine']);
      const lot = requireLot(this.db, context.tenantId, productId, lotId);
      const variance = Number(adjustment.variance_milli);
      const postedMovements: Array<{ movementId: string; role: 'loss' | 'gain' | 'net' }> = [];
      if (input.decision === 'approved') {
        const current = getLotBalance(this.db, context.tenantId, productId, locationId, lotId);
        if (current.version !== Number(adjustment.expected_balance_version)
            || current.onHand !== Number(adjustment.expected_on_hand_milli)) {
          throw new DomainError('CYCLE_COUNT_STALE', 'Stock changed while this count awaited approval. The request remains pending; review a new count.', 409);
        }
        if (Number(adjustment.counted_milli) < current.reserved) {
          throw new DomainError('COUNT_BELOW_RESERVED', 'The count is below stock reserved for orders. Resolve those orders first.', 409);
        }
        if (location.kind === 'quarantine') {
          const qualityDisposition = this.db.prepare(`SELECT 1 FROM quality_inspections inspection
            WHERE inspection.tenant_id = ? AND inspection.product_id = ? AND inspection.lot_id = ?
              AND inspection.quarantine_location_id = ?
              AND (inspection.held_milli > 0 OR inspection.rejected_milli > COALESCE((
                SELECT SUM(disposition.quantity_milli) FROM quality_rejection_dispositions disposition
                WHERE disposition.tenant_id = inspection.tenant_id
                  AND disposition.quality_inspection_id = inspection.id
              ), 0)) LIMIT 1`)
            .get(context.tenantId, productId, lotId, locationId);
          if (qualityDisposition) {
            throw new DomainError('QUALITY_QUARANTINE_LOCKED',
              'Resolve or dispose of the quality hold before changing quarantined stock with a cycle count.', 409);
          }
        }
        if (product.trackingMode === 'serial') {
          const serialEvidence = this.db.prepare(`SELECT serial_unit_id, observed FROM cycle_count_serial_units
            WHERE tenant_id = ? AND cycle_count_adjustment_id = ? ORDER BY serial_unit_id`)
            .all(context.tenantId, countId) as Row[];
          const gainedEvidence = this.db.prepare(`SELECT serial_number, serial_key, serial_unit_id FROM cycle_count_serial_additions
            WHERE tenant_id = ? AND cycle_count_adjustment_id = ? ORDER BY serial_key`)
            .all(context.tenantId, countId) as Row[];
          const observedCount = serialEvidence.filter((serial) => Number(serial.observed) === 1).length;
          const missingSerialUnitIds = serialEvidence.filter((serial) => Number(serial.observed) === 0)
            .map((serial) => String(serial.serial_unit_id));
          if (observedCount * 1000 + gainedEvidence.length * 1000 !== Number(adjustment.counted_milli)
              || serialEvidence.length * 1000 !== Number(adjustment.expected_on_hand_milli)) {
            throw new DomainError('SERIAL_COUNT_EVIDENCE_MISMATCH', 'The recorded serial scan evidence does not match the count variance.', 409);
          }
          if ((gainedEvidence.length - missingSerialUnitIds.length) * 1000 !== variance) {
            throw new DomainError('SERIAL_COUNT_EVIDENCE_MISMATCH', 'The gained and missing serial identities do not match the approved count variance.', 409);
          }
          const gainedSerialUnitIds: string[] = [];
          for (const gained of gainedEvidence) {
            const serialNumber = String(gained.serial_number);
            const serialKey = String(gained.serial_key);
            if (gained.serial_unit_id !== null) {
              const prior = currentSerialUnits(this.db, context.tenantId, productId, [serialNumber])
                .find((serial) => serial.id === String(gained.serial_unit_id));
              if (!prior || prior.lotId !== lotId || prior.locationId !== null
                  || prior.lastMovementKind !== 'count_adjustment' || prior.activeReservation) {
                throw new DomainError('CYCLE_COUNT_SERIAL_CHANGED', `Serial number ${serialNumber} changed after the count was submitted. Refresh and count again.`, 409);
              }
              gainedSerialUnitIds.push(prior.id);
              continue;
            }
            const prior = this.db.prepare(`SELECT id FROM serial_units
              WHERE tenant_id = ? AND product_id = ? AND serial_key = ?`)
              .get(context.tenantId, productId, serialKey) as Row | undefined;
            if (prior) {
              throw new DomainError('CYCLE_COUNT_SERIAL_CHANGED', `Serial number ${serialNumber} was registered after the count was submitted. Refresh and count again.`, 409);
            }
            const serialUnitId = randomUUID();
            this.db.prepare(`INSERT INTO serial_units
              (id, tenant_id, product_id, lot_id, serial_number, serial_key, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
              .run(serialUnitId, context.tenantId, productId, lotId, serialNumber, serialKey, isoNow());
            gainedSerialUnitIds.push(serialUnitId);
          }
          if (missingSerialUnitIds.length > 0) {
            const movementId = postMovement(this.db, context, {
              kind: 'count_adjustment', productId, lotId, sourceLocationId: locationId,
              destinationLocationId: null, quantityMilli: missingSerialUnitIds.length * 1000,
              reason: String(adjustment.reason), reference: 'CYCLE-COUNT',
              idempotencyKey: `${key}:loss`, serialUnitIds: missingSerialUnitIds,
            });
            postedMovements.push({ movementId, role: 'loss' });
          }
          if (gainedSerialUnitIds.length > 0) {
            const movementId = postMovement(this.db, context, {
              kind: 'count_adjustment', productId, lotId, sourceLocationId: null,
              destinationLocationId: locationId, quantityMilli: gainedSerialUnitIds.length * 1000,
              reason: String(adjustment.reason), reference: 'CYCLE-COUNT',
              idempotencyKey: `${key}:gain`, serialUnitIds: gainedSerialUnitIds,
            });
            postedMovements.push({ movementId, role: 'gain' });
            const qualityInspectionId = randomUUID();
            const qualityRecordedAt = isoNow();
            const gainedQuantity = gainedSerialUnitIds.length * 1000;
            this.db.prepare(`INSERT INTO quality_inspections
              (id, tenant_id, inventory_movement_id, product_id, lot_id, receipt_location_id, quantity_milli,
               pending_milli, accepted_milli, held_milli, rejected_milli, status, reason, quarantine_location_id,
               created_by, updated_by, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 'accepted', ?, NULL, ?, ?, ?, ?)`)
              .run(qualityInspectionId, context.tenantId, movementId, productId, lotId, locationId, gainedQuantity,
                gainedQuantity, 'Accepted through approved physical cycle count', context.actorId, context.actorId,
                qualityRecordedAt, qualityRecordedAt);
            for (const serialUnitId of gainedSerialUnitIds) {
              this.db.prepare(`INSERT INTO quality_inspection_serial_units
                (tenant_id, quality_inspection_id, serial_unit_id, status, created_at, updated_at)
                VALUES (?, ?, ?, 'accepted', ?, ?)`)
                .run(context.tenantId, qualityInspectionId, serialUnitId, qualityRecordedAt, qualityRecordedAt);
            }
          }
        } else {
          if (variance > 0) assertLocationCapacity(this.db, context.tenantId, productId, locationId, variance);
          const movementId = randomUUID();
          applyBalanceDelta(this.db, context.tenantId, productId, locationId, lotId, variance, 0);
          this.db.prepare(`INSERT INTO inventory_movements
            (id, tenant_id, kind, product_id, lot_id, source_location_id, destination_location_id, quantity_milli, reason, reference, actor_id, idempotency_key, created_at)
            VALUES (?, ?, 'count_adjustment', ?, ?, ?, ?, ?, ?, 'CYCLE-COUNT', ?, ?, ?)`)
            .run(movementId, context.tenantId, productId, lotId,
              variance < 0 ? locationId : null, variance > 0 ? locationId : null,
              Math.abs(variance), String(adjustment.reason), context.actorId, key, isoNow());
          postedMovements.push({ movementId, role: 'net' });
        }
      }
      const movementId = postedMovements[0]?.movementId ?? null;
      const decidedAt = isoNow();
      for (const movement of postedMovements) {
        this.db.prepare(`INSERT INTO cycle_count_adjustment_movements
          (tenant_id, cycle_count_adjustment_id, movement_id, movement_role, created_at)
          VALUES (?, ?, ?, ?, ?)`)
          .run(context.tenantId, countId, movement.movementId, movement.role, decidedAt);
      }
      const changed = this.db.prepare(`UPDATE cycle_count_adjustments SET status = ?, decided_by = ?, decided_at = ?,
          decision_reason = ?, movement_id = ? WHERE tenant_id = ? AND id = ? AND status = 'pending'
            AND expected_balance_version = ?`)
        .run(input.decision, context.actorId, decidedAt, decisionReason || null, movementId,
          context.tenantId, countId, Number(adjustment.expected_balance_version));
      if (Number(changed.changes) !== 1) {
        throw new DomainError('CYCLE_COUNT_ALREADY_DECIDED', 'This cycle count has already been decided.', 409);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId,
        action: input.decision === 'approved' ? 'inventory.count.approve' : 'inventory.count.reject',
        resourceType: 'cycle_count_adjustment', resourceId: countId,
        details: { sku: product.sku, location: location.code, lotCode: lot.lot_code,
          expected: formatQuantity(Number(adjustment.expected_on_hand_milli)),
          counted: formatQuantity(Number(adjustment.counted_milli)), variance: formatQuantity(variance),
          reason: decisionReason || null, movementId, movementIds: postedMovements.map((movement) => movement.movementId) }, occurredAt: decidedAt,
      });
      for (const movement of postedMovements) {
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.count.post',
          resourceType: 'inventory_movement', resourceId: movement.movementId,
          details: { sku: product.sku, location: location.code, lotCode: lot.lot_code,
            counted: formatQuantity(Number(adjustment.counted_milli)), variance: formatQuantity(variance),
            reason: String(adjustment.reason), locationScanCode: String(adjustment.location_scan_code), countId,
            movementRole: movement.role }, occurredAt: decidedAt,
        });
      }
      const [saved] = this.readCycleCounts(context.tenantId, undefined, countId);
      if (!saved) throw new DomainError('CYCLE_COUNT_RESULT_MISSING', 'The saved count could not be loaded.', 500);
      return saved;
    });
  }

  async createOrder(context: InventoryMutationContext, input: CreateOrderInput): Promise<IdempotentResult<OrderCreationResult>> {
    return this.withIdempotency(context, 'orders.create_and_reserve', input, async (key) => {
      const orderId = randomUUID();
      const orderNumber = `SO-${randomUUID().slice(0, 8).toUpperCase()}`;
      const createdAt = isoNow();
      let customer: Row | undefined;
      if (input.customerId) {
        customer = this.db.prepare(`SELECT id, name FROM customers WHERE tenant_id = ? AND id = ? AND active = 1`)
          .get(context.tenantId, input.customerId) as Row | undefined;
        if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'Select an active customer from the customer directory.', 404);
        if (input.customerName !== undefined) {
          const canonical = (value: string) => value.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('en');
          if (canonical(input.customerName) !== canonical(String(customer.name))) {
            throw new DomainError('CUSTOMER_CHANGED', 'The customer changed after this order preview. Reload the customer and review the order again.', 409);
          }
        }
      } else {
        const customerName = input.customerName?.trim().replace(/\s+/g, ' ') ?? '';
        if (customerName.length < 2 || customerName.length > 160) {
          throw new DomainError('CUSTOMER_REQUIRED', 'Select a customer or provide a customer name.', 400);
        }
        const nameKey = customerName.normalize('NFKC').toLocaleLowerCase('en');
        customer = this.db.prepare(`SELECT id, name, active FROM customers WHERE tenant_id = ? AND name_key = ?`)
          .get(context.tenantId, nameKey) as Row | undefined;
        if (customer && Number(customer.active) !== 1) {
          throw new DomainError('CUSTOMER_INACTIVE', 'This customer is inactive and cannot receive new orders.', 409);
        }
        if (!customer) {
          const customerId = randomUUID();
          this.db.prepare(`INSERT INTO customers
            (id, tenant_id, name, name_key, active, version, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?)`)
            .run(customerId, context.tenantId, customerName, nameKey, context.actorId, createdAt, createdAt);
          await this.auditEvents.append({
            tenantId: context.tenantId, actorId: context.actorId, action: 'customers.create_from_order',
            resourceType: 'customer', resourceId: customerId, details: { source: 'order_creation' }, occurredAt: createdAt,
          });
          customer = { id: customerId, name: customerName };
        }
      }
      const customerName = String(customer.name);
      const tenant = this.db.prepare('SELECT base_currency FROM tenants WHERE id = ?').get(context.tenantId) as Row | undefined;
      const currencyCode = String(tenant?.base_currency ?? 'EUR');
      currencyMinorUnits(currencyCode);
      const warehouse = input.warehouseId
        ? this.db.prepare('SELECT id, code FROM warehouses WHERE tenant_id = ? AND id = ?').get(context.tenantId, input.warehouseId) as Row | undefined
        : this.db.prepare('SELECT id, code FROM warehouses WHERE tenant_id = ? ORDER BY code LIMIT 1').get(context.tenantId) as Row | undefined;
      if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'Select a warehouse that belongs to this tenant.', 404);
      const shippingLocation = this.db.prepare(`SELECT id FROM locations WHERE tenant_id = ? AND warehouse_id = ?
          AND kind = 'shipping' AND active = 1
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        ORDER BY code LIMIT 1`).get(context.tenantId, String(warehouse.id));
      if (!shippingLocation) {
        throw new DomainError('WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'Add an active shipping leaf location to this warehouse before creating orders.', 409);
      }
      this.db.prepare(`INSERT INTO orders (id, tenant_id, order_number, customer_id, customer_name, currency_code, status, created_at, warehouse_id)
        VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`)
        .run(orderId, context.tenantId, orderNumber, String(customer.id), customerName, currencyCode, createdAt, String(warehouse.id));

      const reservations: ReservationAllocation[] = [];
      const backorders: Array<{ lineId: string; sku: string; quantity: string }> = [];
      for (const line of input.lines) {
        const product = getProduct(this.db, context.tenantId, line.sku);
        const requested = parseQuantity(line.quantity);
        const lineId = randomUUID();
        this.db.prepare(`INSERT INTO order_lines (id, tenant_id, order_id, product_id, requested_milli, shipped_milli, unit_price_minor, tax_rate_bps, tax_profile)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`)
          .run(lineId, context.tenantId, orderId, product.id, requested, product.salePriceMinor ?? null, product.taxRateBps ?? null, product.taxProfile ?? null);
        const allocation = reserveOrderLine(this.db, context.tenantId, product.id, product.sku,
          lineId, String(warehouse.id), requested, createdAt);
        reservations.push(...allocation.reservations);
        const remaining = requested - allocation.reservedMilli;
        if (remaining > 0 && !input.allowBackorder) {
          throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', `${product.sku} is short by ${formatQuantity(remaining)}. No order was created.`, 409);
        }
        if (remaining > 0) backorders.push({ lineId, sku: product.sku, quantity: formatQuantity(remaining) });
      }
      ensurePickTaskForAvailableStock(this.db, context.tenantId, orderId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.create_and_reserve',
        resourceType: 'order', resourceId: orderId,
        details: { orderNumber, warehouseCode: String(warehouse.code), reservationCount: reservations.length,
          backorderLineCount: backorders.length, backorderedQuantity: formatQuantity(backorders.reduce((sum, line) => sum + parseQuantity(line.quantity), 0)) }, occurredAt: createdAt,
      });
      return {
        orderId, orderNumber, customerName, warehouseId: String(warehouse.id), warehouseCode: String(warehouse.code),
        status: backorders.length > 0 ? 'backordered' : 'reserved', reservations, backorders, committed: true, requestKey: key,
      };
    });
  }

  async listPickAssignees(tenantId: string, warehouseId: string): Promise<PickTaskAssignee[]> {
    const rows = this.db.prepare(`SELECT users.id, users.display_name AS displayName, users.role
      FROM user_accounts users
      LEFT JOIN user_warehouse_access grants ON grants.tenant_id = users.tenant_id
        AND grants.user_id = users.id AND grants.warehouse_id = ?
      WHERE users.tenant_id = ? AND users.active = 1 AND users.role IN ('admin', 'warehouse_manager', 'operator')
        AND (users.role = 'admin' OR grants.access_level = 'edit')
      ORDER BY CASE users.role WHEN 'warehouse_manager' THEN 0 WHEN 'operator' THEN 1 ELSE 2 END,
        users.display_name, users.id`).all(warehouseId, tenantId) as Row[];
    return rows.map((row) => ({
      id: String(row.id), displayName: String(row.displayName),
      role: String(row.role) as PickTaskAssignee['role'],
    }));
  }

  async assignPickTask(
    context: PickTaskAssignmentContext,
    orderId: string,
    input: PickTaskAssignmentInput,
  ): Promise<PickTaskAssignmentResult> {
    return sqliteTransaction(this.db, async () => {
      const order = this.db.prepare(`SELECT id, warehouse_id FROM orders
        WHERE tenant_id = ? AND id = ?`).get(context.tenantId, orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      const warehouseId = String(order.warehouse_id);
      const actor = this.db.prepare(`SELECT users.role, grants.access_level FROM user_accounts users
        LEFT JOIN user_warehouse_access grants ON grants.tenant_id = users.tenant_id
          AND grants.user_id = users.id AND grants.warehouse_id = ?
        WHERE users.tenant_id = ? AND users.id = ? AND users.active = 1`)
        .get(warehouseId, context.tenantId, context.actorId) as Row | undefined;
      if (!actor || !['admin', 'warehouse_manager'].includes(String(actor.role))) {
        throw new DomainError('FORBIDDEN', 'You do not have permission to assign pick tasks.', 403);
      }
      if (actor.role !== 'admin' && actor.access_level !== 'edit') {
        throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have edit access to this warehouse.', 403);
      }

      const task = this.db.prepare(`SELECT id, status, assigned_user_id, version FROM order_pick_tasks
        WHERE tenant_id = ? AND order_id = ?`).get(context.tenantId, orderId) as Row | undefined;
      if (!task) throw new DomainError('PICK_TASK_NOT_FOUND', 'This order has no open picking task.', 404);
      if (Number(task.version) !== input.expectedVersion) {
        throw new DomainError('PICK_TASK_VERSION_CONFLICT', 'The pick task changed. Reload the order before assigning it.', 409);
      }
      if (task.status === 'completed' || task.status === 'cancelled') {
        throw new DomainError('PICK_TASK_CLOSED', 'A completed or cancelled pick task cannot be assigned.', 409);
      }

      let assignedUserName: string | null = null;
      if (input.assignedUserId) {
        const assignee = this.db.prepare(`SELECT users.id, users.display_name FROM user_accounts users
          LEFT JOIN user_warehouse_access grants ON grants.tenant_id = users.tenant_id
            AND grants.user_id = users.id AND grants.warehouse_id = ?
          WHERE users.tenant_id = ? AND users.id = ? AND users.active = 1
            AND users.role IN ('admin', 'warehouse_manager', 'operator')
            AND (users.role = 'admin' OR grants.access_level = 'edit')`)
          .get(warehouseId, context.tenantId, input.assignedUserId) as Row | undefined;
        if (!assignee) {
          throw new DomainError('PICK_ASSIGNEE_NOT_ELIGIBLE', 'Choose an active picker with edit access to this warehouse.', 400);
        }
        assignedUserName = String(assignee.display_name);
      }

      if ((task.assigned_user_id ?? null) === input.assignedUserId) {
        return {
          id: String(task.id), status: String(task.status), assignedUserId: input.assignedUserId,
          assignedUserName, version: Number(task.version),
        };
      }

      const picked = this.db.prepare(`SELECT 1 FROM pick_confirmations picks
        JOIN order_lines lines ON lines.tenant_id = picks.tenant_id AND lines.id = picks.order_line_id
        WHERE picks.tenant_id = ? AND lines.order_id = ? LIMIT 1`)
        .get(context.tenantId, orderId);
      const status = picked ? 'in_progress' : input.assignedUserId ? 'assigned' : 'open';
      const assignedAt = input.assignedUserId ? isoNow() : null;
      const updatedAt = isoNow();
      const changed = this.db.prepare(`UPDATE order_pick_tasks SET assigned_user_id = ?, assigned_by = ?, assigned_at = ?,
          status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ? AND version = ?`)
        .run(input.assignedUserId, input.assignedUserId ? context.actorId : null, assignedAt,
          status, updatedAt, context.tenantId, String(task.id), input.expectedVersion);
      if (Number(changed.changes) !== 1) {
        throw new DomainError('PICK_TASK_VERSION_CONFLICT', 'The pick task changed. Reload the order before assigning it.', 409);
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.pick_task.assign',
        resourceType: 'order_pick_task', resourceId: String(task.id),
        details: { orderId, previousAssignedUserId: task.assigned_user_id ?? null,
          assignedUserId: input.assignedUserId, assignedUserName, status }, occurredAt: updatedAt,
      });
      return {
        id: String(task.id), status, assignedUserId: input.assignedUserId, assignedUserName,
        version: Number(task.version) + 1,
      };
    });
  }

  async reserveOrderBackorders(
    context: InventoryMutationContext,
    orderId: string,
  ): Promise<IdempotentResult<BackorderReservationResult>> {
    return this.withIdempotency(context, 'orders.backorders.reserve', { orderId }, async (key) => {
      const order = this.db.prepare(`SELECT id, order_number, status, warehouse_id FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('BACKORDER_ORDER_CLOSED', 'This order is no longer open for backorder allocation.', 409);
      const lines = this.db.prepare(`SELECT ol.id, ol.product_id, p.sku, ol.requested_milli, ol.shipped_milli,
          COALESCE((SELECT SUM(r.quantity_milli - COALESCE((SELECT SUM(pc.shipped_milli) FROM pick_confirmations pc
            WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0))
            FROM reservations r WHERE r.tenant_id = ol.tenant_id AND r.order_line_id = ol.id AND r.status = 'active'), 0) AS reserved_milli
        FROM order_lines ol JOIN products p ON p.tenant_id = ol.tenant_id AND p.id = ol.product_id
        WHERE ol.tenant_id = ? AND ol.order_id = ? ORDER BY ol.id`)
        .all(context.tenantId, orderId) as Row[];
      const reservations: Array<ReservationAllocation & { lineId: string }> = [];
      const backorders: Array<{ lineId: string; sku: string; quantity: string }> = [];
      let totalReserved = 0;
      const createdAt = isoNow();
      for (const line of lines) {
        const remainingDemand = Math.max(0, Number(line.requested_milli) - Number(line.shipped_milli) - Number(line.reserved_milli));
        if (remainingDemand === 0) continue;
        const allocation = reserveOrderLine(this.db, context.tenantId, String(line.product_id), String(line.sku),
          String(line.id), String(order.warehouse_id), remainingDemand, createdAt);
        totalReserved += allocation.reservedMilli;
        reservations.push(...allocation.reservations.map((reservation) => ({ lineId: String(line.id), ...reservation })));
        const stillBackordered = remainingDemand - allocation.reservedMilli;
        if (stillBackordered > 0) backorders.push({ lineId: String(line.id), sku: String(line.sku), quantity: formatQuantity(stillBackordered) });
      }
      if (totalReserved > 0) ensurePickTaskForAvailableStock(this.db, context.tenantId, orderId);
      if (lines.every((line) => Number(line.requested_milli) <= Number(line.shipped_milli) + Number(line.reserved_milli))) {
        throw new DomainError('NO_BACKORDER_QUANTITY', 'This order has no unreserved quantity to allocate.', 409);
      }
      const status = currentOrderStatus(this.db, context.tenantId, orderId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.backorders.reserve',
        resourceType: 'order', resourceId: orderId,
        details: { orderNumber: String(order.order_number), newlyReserved: formatQuantity(totalReserved),
          reservationCount: reservations.length, remainingBackorderLineCount: backorders.length }, occurredAt: createdAt,
      });
      return {
        orderId, orderNumber: String(order.order_number), status, reservations, backorders,
        newlyReserved: formatQuantity(totalReserved), committed: true, requestKey: key,
      };
    });
  }

  async cancelOrder(context: InventoryMutationContext, orderId: string): Promise<IdempotentResult<OrderCancellationResult>> {
    return this.withIdempotency(context, 'orders.cancel', { orderId }, async () => {
      const order = this.db.prepare(`SELECT id, order_number, status FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('ORDER_NOT_CANCELLABLE', 'Only an open, unfulfilled order can be cancelled.', 409);
      const activity = this.db.prepare(`SELECT
          COALESCE(SUM(lines.shipped_milli), 0) AS shipped_milli,
          COALESCE((SELECT SUM(picks.quantity_milli) FROM pick_confirmations picks
            JOIN order_lines picked_lines ON picked_lines.tenant_id = picks.tenant_id AND picked_lines.id = picks.order_line_id
            WHERE picks.tenant_id = ? AND picked_lines.order_id = ?), 0) AS picked_milli
        FROM order_lines lines WHERE lines.tenant_id = ? AND lines.order_id = ?`)
        .get(context.tenantId, orderId, context.tenantId, orderId) as Row;
      if (Number(activity.shipped_milli) > 0) {
        throw new DomainError('ORDER_HAS_SHIPPED_STOCK', 'An order with shipped goods needs a return or compensation workflow.', 409);
      }
      if (Number(activity.picked_milli) > 0) {
        throw new DomainError('ORDER_HAS_PICKED_STOCK', 'Picked stock must be shipped or returned to storage before this order can be cancelled.', 409);
      }
      const reservations = this.db.prepare(`SELECT id, product_id, lot_id, location_id, quantity_milli
        FROM reservations WHERE tenant_id = ? AND status = 'active'
          AND order_line_id IN (SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?)
        ORDER BY id`).all(context.tenantId, context.tenantId, orderId) as Row[];
      for (const reservation of reservations) {
        const quantity = Number(reservation.quantity_milli);
        applyBalanceDelta(this.db, context.tenantId, String(reservation.product_id), String(reservation.location_id),
          String(reservation.lot_id), 0, -quantity);
        this.db.prepare(`UPDATE reservation_serial_units SET status = 'released', updated_at = ?
          WHERE tenant_id = ? AND reservation_id = ? AND status = 'active'`)
          .run(isoNow(), context.tenantId, String(reservation.id));
        this.db.prepare(`UPDATE reservations SET status = 'released' WHERE tenant_id = ? AND id = ? AND status = 'active'`)
          .run(context.tenantId, String(reservation.id));
      }
      const changed = this.db.prepare(`UPDATE orders SET status = 'cancelled'
        WHERE tenant_id = ? AND id = ? AND status = 'reserved'`).run(context.tenantId, orderId);
      if (Number(changed.changes) !== 1) throw new DomainError('ORDER_NOT_CANCELLABLE', 'The order changed while it was being cancelled. Reload and review it.', 409);
      this.db.prepare(`UPDATE order_pick_tasks SET status = 'cancelled', assigned_user_id = NULL, assigned_by = NULL,
          assigned_at = NULL, version = version + 1, updated_at = ? WHERE tenant_id = ? AND order_id = ?
          AND status NOT IN ('completed', 'cancelled')`).run(isoNow(), context.tenantId, orderId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.cancel',
        resourceType: 'order', resourceId: orderId,
        details: { orderNumber: String(order.order_number), releasedReservationCount: reservations.length },
        occurredAt: isoNow(),
      });
      return {
        orderId, orderNumber: String(order.order_number), status: 'cancelled',
        releasedReservationCount: reservations.length, committed: true,
      };
    });
  }

  async receiveCustomerReturn(
    context: InventoryMutationContext,
    orderId: string,
    input: CustomerReturnInput,
  ): Promise<IdempotentResult<CustomerReturnResult>> {
    return this.withIdempotency(context, 'orders.return.receive', { orderId, ...input }, async (key) => {
      const order = this.db.prepare(`SELECT id, order_number, warehouse_id FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      const line = this.db.prepare(`SELECT ol.id, ol.product_id, p.sku, p.barcode, p.internal_barcode, p.tracking_mode, p.rotation_policy
        FROM order_lines ol JOIN products p ON p.tenant_id = ol.tenant_id AND p.id = ol.product_id
        WHERE ol.tenant_id = ? AND ol.order_id = ? AND ol.id = ?`)
        .get(context.tenantId, orderId, input.lineId) as Row | undefined;
      if (!line) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
      const product: Product = {
        id: String(line.product_id), sku: String(line.sku), barcode: line.barcode === null ? null : String(line.barcode),
        internalBarcode: line.internal_barcode === null ? null : String(line.internal_barcode),
        trackingMode: String(line.tracking_mode) as Product['trackingMode'],
        rotationPolicy: String(line.rotation_policy) as Product['rotationPolicy'],
      };
      validateReceiptBarcode(product, input.barcode);
      const lot = requireLot(this.db, context.tenantId, product.id, input.lotId);
      const destination = getLocation(this.db, context.tenantId, input.locationId, ['receiving']);
      if (destination.warehouseId !== String(order.warehouse_id)) {
        throw new DomainError('RETURN_WAREHOUSE_MISMATCH', 'Customer returns must be received into the order warehouse.', 409);
      }
      validateLocationScan(destination, input.locationScanCode);
      const reason = input.reason.trim();
      if (reason.length < 3 || reason.length > 240) {
        throw new DomainError('RETURN_REASON_REQUIRED', 'Enter a return reason between 3 and 240 characters.', 400);
      }
      const quantity = parseQuantity(input.quantity);
      const serialNumbers = normalizedSerialNumbers(input.serialNumbers, quantity, product.trackingMode === 'serial');
      const shipment = this.db.prepare(`SELECT COALESCE(SUM(pc.shipped_milli), 0) AS shipped_milli,
          COALESCE((SELECT SUM(receipt.quantity_milli) FROM customer_return_receipts receipt
            WHERE receipt.tenant_id = ? AND receipt.order_line_id = ? AND receipt.lot_id = ?), 0) AS returned_milli
        FROM pick_confirmations pc
        JOIN reservations reservation ON reservation.tenant_id = pc.tenant_id AND reservation.id = pc.reservation_id
        WHERE pc.tenant_id = ? AND pc.order_line_id = ? AND reservation.lot_id = ? AND pc.shipped_milli > 0`)
        .get(context.tenantId, input.lineId, input.lotId, context.tenantId, input.lineId, input.lotId) as Row;
      const shippedMilli = Number(shipment.shipped_milli);
      const remainingMilli = shippedMilli - Number(shipment.returned_milli);
      if (remainingMilli <= 0) {
        throw new DomainError('NO_RETURNABLE_SHIPMENT', 'There is no unreturned shipped quantity for this item and batch.', 409);
      }
      if (quantity > remainingMilli) {
        throw new DomainError('RETURN_QUANTITY_EXCEEDED', `Only ${formatQuantity(remainingMilli)} remains returnable for this item and batch.`, 409);
      }
      let serialUnitIds: string[] = [];
      if (product.trackingMode === 'serial') {
        const serialKeys = serialNumbers.map((serial) => serial.toUpperCase());
        const eligibleSerials = this.db.prepare(`SELECT serial.id, serial.serial_key
          FROM serial_units serial
          WHERE serial.tenant_id = ? AND serial.product_id = ? AND serial.lot_id = ?
            AND serial.serial_key IN (${serialKeys.map(() => '?').join(', ')})
            AND EXISTS (
              SELECT 1 FROM pick_confirmation_serial_units picked_serial
              JOIN pick_confirmations picked ON picked.tenant_id = picked_serial.tenant_id AND picked.id = picked_serial.pick_confirmation_id
              JOIN reservations reservation ON reservation.tenant_id = picked.tenant_id AND reservation.id = picked.reservation_id
              WHERE picked_serial.tenant_id = serial.tenant_id AND picked_serial.serial_unit_id = serial.id
                AND picked.order_line_id = ? AND reservation.lot_id = ?
            )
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
            )`)
          .all(context.tenantId, product.id, lot.id, ...serialKeys, input.lineId, lot.id, String(order.order_number), input.lineId) as Row[];
        const eligibleByKey = new Map(eligibleSerials.map((serial) => [String(serial.serial_key), String(serial.id)]));
        if (eligibleByKey.size !== serialKeys.length || serialKeys.some((serialKey) => !eligibleByKey.has(serialKey))) {
          throw new DomainError('SERIAL_NOT_RETURNABLE', 'Each scanned serial number must belong to this shipped order line and must not have been returned already.', 409);
        }
        serialUnitIds = serialKeys.map((serialKey) => eligibleByKey.get(serialKey)!);
      }
      const createdAt = isoNow();
      const movementId = postMovement(this.db, context, {
        kind: 'receipt', productId: product.id, lotId: lot.id, sourceLocationId: null,
        destinationLocationId: destination.id, quantityMilli: quantity,
        reason: `Customer return: ${reason}`, reference: String(order.order_number),
        idempotencyKey: `${key}:return`, serialUnitIds,
      });
      const qualityInspectionId = createPendingQualityInspection(
        this.db, context, movementId, product.id, lot.id, destination.id, quantity, createdAt,
      );
      for (const serialUnitId of serialUnitIds) {
        this.db.prepare(`INSERT INTO quality_inspection_serial_units
          (tenant_id, quality_inspection_id, serial_unit_id, status, created_at, updated_at)
          VALUES (?, ?, ?, 'pending', ?, ?)`)
          .run(context.tenantId, qualityInspectionId, serialUnitId, createdAt, createdAt);
      }
      const returnId = randomUUID();
      this.db.prepare(`INSERT INTO customer_return_receipts
        (id, tenant_id, order_id, order_line_id, lot_id, inventory_movement_id, quality_inspection_id,
         receiving_location_id, quantity_milli, reason, actor_id, received_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(returnId, context.tenantId, orderId, input.lineId, lot.id, movementId, qualityInspectionId,
          destination.id, quantity, reason, context.actorId, createdAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.return.receive',
        resourceType: 'customer_return', resourceId: returnId,
        details: {
          orderNumber: String(order.order_number), sku: product.sku, lotCode: lot.lot_code,
          quantity: formatQuantity(quantity), receivingLocation: destination.code, qualityInspectionId,
          serialNumbers,
        }, occurredAt: createdAt,
      });
      return {
        returnId, movementId, qualityInspectionId, orderId, orderNumber: String(order.order_number),
        lineId: input.lineId, sku: product.sku, lotId: lot.id, lotCode: lot.lot_code,
        receivingLocationId: destination.id, quantity: formatQuantity(quantity),
        returnableRemaining: formatQuantity(remainingMilli - quantity), qualityStatus: 'pending', committed: true,
      };
    });
  }

  async pickOrder(context: InventoryMutationContext, input: FulfillmentInput): Promise<IdempotentResult<PickResult>> {
    return this.withIdempotency(context, 'orders.pick', input, async (key) => {
      const order = this.db.prepare(`SELECT id, order_number, status, warehouse_id FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, input.orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('ORDER_NOT_PICKABLE', 'This order is not open for picking.', 409);
      const pickTask = this.db.prepare(`SELECT id, status, assigned_user_id FROM order_pick_tasks
        WHERE tenant_id = ? AND order_id = ?`).get(context.tenantId, input.orderId) as Row | undefined;
      if (pickTask?.assigned_user_id && String(pickTask.assigned_user_id) !== context.actorId) {
        throw new DomainError('PICK_TASK_ASSIGNED_TO_OTHER', 'This pick task is assigned to another warehouse user.', 403);
      }
      if (pickTask && !pickTask.assigned_user_id) {
        const claimedAt = isoNow();
        this.db.prepare(`UPDATE order_pick_tasks SET assigned_user_id = ?, assigned_by = ?, assigned_at = ?,
            status = 'in_progress', version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`)
          .run(context.actorId, context.actorId, claimedAt, claimedAt, context.tenantId, String(pickTask.id));
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'orders.pick_task.claim',
          resourceType: 'order_pick_task', resourceId: String(pickTask.id),
          details: { orderId: input.orderId, assignedUserId: context.actorId }, occurredAt: claimedAt,
        });
      }
      const stagingRow = this.db.prepare(`SELECT id FROM locations WHERE tenant_id = ? AND warehouse_id = ?
          AND kind = 'shipping' AND active = 1
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        ORDER BY code LIMIT 1`).get(context.tenantId, String(order.warehouse_id)) as Row | undefined;
      if (!stagingRow) throw new DomainError('WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'The order warehouse has no active shipping leaf location.', 409);
      const staging = getLocation(this.db, context.tenantId, String(stagingRow.id), ['shipping']);
      const orderLines = this.db.prepare(`SELECT lines.id, lines.product_id, lines.requested_milli, lines.shipped_milli,
          products.tracking_mode
        FROM order_lines lines JOIN products ON products.tenant_id = lines.tenant_id AND products.id = lines.product_id
        WHERE lines.tenant_id = ? AND lines.order_id = ? ORDER BY lines.id`)
        .all(context.tenantId, String(order.id)) as Row[];
      const allocations = this.db.prepare(`SELECT r.id, r.order_line_id, r.product_id, r.lot_id, lots.lot_code, lots.expiry_date, r.location_id, r.quantity_milli,
          COALESCE((SELECT SUM(pc.quantity_milli) FROM pick_confirmations pc
            WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0) AS picked_milli
        FROM reservations r JOIN locations l ON l.tenant_id = r.tenant_id AND l.id = r.location_id
        JOIN lots ON lots.tenant_id = r.tenant_id AND lots.id = r.lot_id
        WHERE r.tenant_id = ? AND r.status = 'active' AND l.kind IN ('storage', 'pick-face')
          AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = l.tenant_id AND child.parent_id = l.id)
          AND r.order_line_id IN (SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?)
        ORDER BY r.order_line_id, r.created_at, r.rowid`)
        .all(context.tenantId, context.tenantId, String(order.id)) as Row[];
      const availableSerialsByReservation = new Map<string, Array<{ id: string; serialNumber: string; serialKey: string }>>();
      const allocationIds = allocations.map((allocation) => String(allocation.id));
      for (let offset = 0; offset < allocationIds.length; offset += 500) {
        const allocationChunk = allocationIds.slice(offset, offset + 500);
        const serialRows = this.db.prepare(`SELECT reservation_serial.reservation_id, serial.id, serial.serial_number, serial.serial_key
          FROM reservation_serial_units reservation_serial
          JOIN serial_units serial ON serial.tenant_id = reservation_serial.tenant_id AND serial.id = reservation_serial.serial_unit_id
          WHERE reservation_serial.tenant_id = ? AND reservation_serial.status = 'active'
            AND reservation_serial.reservation_id IN (${allocationChunk.map(() => '?').join(',')})
            AND NOT EXISTS (SELECT 1 FROM pick_confirmation_serial_units picked_serial
              JOIN pick_confirmations prior ON prior.tenant_id = picked_serial.tenant_id AND prior.id = picked_serial.pick_confirmation_id
              WHERE prior.reservation_id = reservation_serial.reservation_id
                AND picked_serial.tenant_id = reservation_serial.tenant_id
                AND picked_serial.serial_unit_id = reservation_serial.serial_unit_id)
          ORDER BY reservation_serial.reservation_id, serial.serial_key`)
          .all(context.tenantId, ...allocationChunk) as Row[];
        for (const serial of serialRows) {
          const reservationId = String(serial.reservation_id);
          const available = availableSerialsByReservation.get(reservationId) ?? [];
          available.push({ id: String(serial.id), serialNumber: String(serial.serial_number), serialKey: String(serial.serial_key) });
          availableSerialsByReservation.set(reservationId, available);
        }
      }
      const { plannedPicks, verifiedLocationScans } = planOrderPicks(input, orderLines, allocations, availableSerialsByReservation,
        staging, String(order.warehouse_id), id => getLocation(this.db, context.tenantId, id, ['storage', 'pick-face']));

      const picks: PickResult['picks'] = [];
      for (const { lineId, allocation, quantity, serialUnitIds } of plannedPicks) {
        const productId = String(allocation.product_id);
        const lotId = String(allocation.lot_id);
        const lot = requireLot(this.db, context.tenantId, productId, lotId);
        assertLotNotExpired(lot);
        const reservationId = String(allocation.id);
        const sourceLocationId = String(allocation.location_id);
        const sourceQuantity = Number(allocation.quantity_milli);
        const movementId = postMovement(this.db, context, {
          kind: 'transfer', productId, lotId, sourceLocationId,
          destinationLocationId: staging.id, quantityMilli: quantity,
          reason: `Pick for order ${String(order.order_number)}`, reference: String(order.order_number),
          idempotencyKey: `${key}:${reservationId}`, consumesReservation: true, transfersReservation: true, serialUnitIds,
        });
        let pickedReservationId = reservationId;
        if (quantity === sourceQuantity) {
          this.db.prepare(`UPDATE reservations SET location_id = ? WHERE tenant_id = ? AND id = ? AND status = 'active'`)
            .run(staging.id, context.tenantId, reservationId);
        } else {
          this.db.prepare(`UPDATE reservations SET quantity_milli = quantity_milli - ? WHERE tenant_id = ? AND id = ? AND status = 'active'`)
            .run(quantity, context.tenantId, reservationId);
          pickedReservationId = randomUUID();
          this.db.prepare(`INSERT INTO reservations (id, tenant_id, order_line_id, product_id, lot_id, location_id, quantity_milli, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
            .run(pickedReservationId, context.tenantId, lineId, productId, lotId, staging.id, quantity, isoNow());
        }
        if (pickedReservationId !== reservationId) {
          for (const serialUnitId of serialUnitIds) {
            const moved = this.db.prepare(`UPDATE reservation_serial_units SET reservation_id = ?, updated_at = ?
              WHERE tenant_id = ? AND reservation_id = ? AND serial_unit_id = ? AND status = 'active'`)
              .run(pickedReservationId, isoNow(), context.tenantId, reservationId, serialUnitId);
            if (Number(moved.changes) !== 1) {
              throw new DomainError('PICK_SERIAL_CHANGED', 'One of the selected serial numbers changed. Reload the order and scan again.', 409);
            }
          }
        }
        const pickId = randomUUID();
        const pickedAt = isoNow();
        this.db.prepare(`INSERT INTO pick_confirmations
          (id, tenant_id, order_line_id, reservation_id, product_id, lot_id, location_id, quantity_milli, shipped_milli, actor_id, picked_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
          .run(pickId, context.tenantId, lineId, pickedReservationId, productId, lotId,
            staging.id, quantity, context.actorId, pickedAt);
        for (const serialUnitId of serialUnitIds) {
          this.db.prepare(`INSERT INTO pick_confirmation_serial_units
            (tenant_id, pick_confirmation_id, serial_unit_id, created_at) VALUES (?, ?, ?, ?)`)
            .run(context.tenantId, pickId, serialUnitId, pickedAt);
        }
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.pick.post',
          resourceType: 'inventory_movement', resourceId: movementId,
          details: { orderNumber: order.order_number, from: sourceLocationId, to: staging.code,
            sourceLocationScanCode: verifiedLocationScans.get(sourceLocationId),
            locationScanCode: verifiedLocationScans.get(staging.id),
            lotCode: lot.lot_code, quantity: formatQuantity(quantity) }, occurredAt: isoNow(),
        });
        picks.push({
          lineId, sourceLocationId, locationId: staging.id,
          lotCode: lot.lot_code, expiryDate: lot.expiry_date, quantity: formatQuantity(quantity),
        });
      }
      const totalPicked = picks.reduce((sum, pick) => sum + parseQuantity(pick.quantity), 0);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.pick.confirm',
        resourceType: 'order', resourceId: String(order.id),
        details: { orderNumber: order.order_number, pickLineCount: picks.length, quantity: formatQuantity(totalPicked),
          locationScans: [...verifiedLocationScans].map(([locationId, locationScanCode]) => ({ locationId, locationScanCode })) }, occurredAt: isoNow(),
      });
      refreshPickTaskAfterPicking(this.db, context.tenantId, String(order.id));
      return {
        orderId: String(order.id), orderNumber: String(order.order_number),
        status: currentOrderStatus(this.db, context.tenantId, String(order.id)), picks,
        committed: true, requestKey: key,
      };
    });
  }

  async packOrder(context: InventoryMutationContext, input: PackOrderInput): Promise<IdempotentResult<OrderPackageResult>> {
    return this.withIdempotency(context, 'orders.pack', input, async () => {
      const order = this.db.prepare(`SELECT id, order_number, status FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, input.orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('ORDER_NOT_PACKABLE', 'Only an open, fully reserved order can be packed.', 409);
      const packageCode = input.packageCode.trim();
      if (!packageCode || packageCode.length > 120 || /[\u0000-\u001f\u007f]/.test(packageCode)) {
        throw new DomainError('PACKAGE_CODE_INVALID', 'Enter a package code with 1 to 120 printable characters.', 400);
      }
      if (this.db.prepare(`SELECT 1 FROM order_packages WHERE tenant_id = ? AND order_id = ? AND package_code = ? COLLATE NOCASE`)
        .get(context.tenantId, input.orderId, packageCode)) {
        throw new DomainError('PACKAGE_CODE_TAKEN', 'That package code is already used on this order.', 409);
      }
      if (input.lines.length === 0) throw new DomainError('PACKAGE_CONTENT_REQUIRED', 'Add at least one picked order line to the package.', 400);

      const packageId = randomUUID();
      const createdAt = isoNow();
      this.db.prepare(`INSERT INTO order_packages
        (id, tenant_id, order_id, package_code, status, created_by, created_at, shipped_at)
        VALUES (?, ?, ?, ?, 'packed', ?, ?, NULL)`)
        .run(packageId, context.tenantId, input.orderId, packageCode, context.actorId, createdAt);

      const seenLines = new Set<string>();
      const packedLines: OrderPackageResult['lines'] = [];
      for (const item of input.lines) {
        if (seenLines.has(item.lineId)) throw new DomainError('DUPLICATE_ORDER_LINE', 'A package may include each order line once.', 400);
        seenLines.add(item.lineId);
        const quantity = parseQuantity(item.quantity);
        if (quantity <= 0) throw new DomainError('INVALID_QUANTITY', 'Package quantities must be positive.', 400);
        const line = this.db.prepare(`SELECT line.id, line.product_id, product.sku, product.tracking_mode
          FROM order_lines line JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          WHERE line.tenant_id = ? AND line.order_id = ? AND line.id = ?`)
          .get(context.tenantId, input.orderId, item.lineId) as Row | undefined;
        if (!line) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
        const serialNumbers = normalizedSerialNumbers(item.serialNumbers, quantity, line.tracking_mode === 'serial');
        const picks = this.db.prepare(`SELECT pc.id, pc.quantity_milli, pc.shipped_milli, pc.location_id,
            pc.quantity_milli - pc.shipped_milli - COALESCE((
              SELECT SUM(allocation.quantity_milli) FROM order_package_allocations allocation
              JOIN order_packages package ON package.tenant_id = allocation.tenant_id AND package.id = allocation.package_id
              WHERE allocation.tenant_id = pc.tenant_id AND allocation.pick_confirmation_id = pc.id
                AND package.status = 'packed'
            ), 0) AS packable_milli
          FROM pick_confirmations pc JOIN lots ON lots.tenant_id = pc.tenant_id AND lots.id = pc.lot_id
          WHERE pc.tenant_id = ? AND pc.order_line_id = ? AND pc.quantity_milli > pc.shipped_milli
          ORDER BY pc.picked_at, pc.rowid, pc.id`)
          .all(context.tenantId, item.lineId) as Row[];
        const available = picks.reduce((sum, pick) => sum + Math.max(0, Number(pick.packable_milli)), 0);
        if (quantity > available) {
          throw new DomainError('PACKED_QUANTITY_EXCEEDED', `Package quantity exceeds the picked quantity available for ${String(line.sku)}.`, 409);
        }
        const insertAllocation = this.db.prepare(`INSERT INTO order_package_allocations
          (id, tenant_id, package_id, order_line_id, pick_confirmation_id, quantity_milli, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`);
        const insertSerial = this.db.prepare(`INSERT INTO order_package_serial_units
          (tenant_id, package_allocation_id, serial_unit_id, status, created_at) VALUES (?, ?, ?, 'assigned', ?)`);
        if (line.tracking_mode === 'serial') {
          const serialRows = this.db.prepare(`SELECT pc.id AS pick_id, serial.id AS serial_unit_id, serial.serial_key
            FROM pick_confirmation_serial_units picked
            JOIN pick_confirmations pc ON pc.tenant_id = picked.tenant_id AND pc.id = picked.pick_confirmation_id
            JOIN serial_units serial ON serial.tenant_id = picked.tenant_id AND serial.id = picked.serial_unit_id
            WHERE picked.tenant_id = ? AND pc.order_line_id = ?
              AND EXISTS (SELECT 1 FROM reservation_serial_units active
                WHERE active.tenant_id = pc.tenant_id AND active.reservation_id = pc.reservation_id
                  AND active.serial_unit_id = picked.serial_unit_id AND active.status = 'active')              AND (SELECT movement.destination_location_id FROM movement_serial_units link
                JOIN inventory_movements movement ON movement.tenant_id = link.tenant_id AND movement.id = link.movement_id
                WHERE link.tenant_id = picked.tenant_id AND link.serial_unit_id = picked.serial_unit_id
                ORDER BY movement.created_at DESC, movement.id DESC LIMIT 1) = pc.location_id
              AND NOT EXISTS (
                SELECT 1 FROM order_package_serial_units assigned
                JOIN order_package_allocations a ON a.tenant_id = assigned.tenant_id AND a.id = assigned.package_allocation_id
                JOIN order_packages pkg ON pkg.tenant_id = a.tenant_id AND pkg.id = a.package_id
                WHERE pkg.status = 'packed' AND assigned.tenant_id = picked.tenant_id AND assigned.serial_unit_id = picked.serial_unit_id AND assigned.status = 'assigned'
              )
            ORDER BY serial.serial_key`).all(context.tenantId, item.lineId) as Row[];
          const availableSerials = new Map(serialRows.map((row) => [String(row.serial_key), { pickId: String(row.pick_id), serialUnitId: String(row.serial_unit_id) }]));
          const byPick = new Map<string, string[]>();
          for (const serialNumber of serialNumbers) {
            const selected = availableSerials.get(serialNumber.toUpperCase());
            if (!selected) throw new DomainError('PACKAGE_SERIAL_NOT_AVAILABLE', `Serial number ${serialNumber} is not available from an unshipped pick on this order line.`, 409);
            const selectedForPick = byPick.get(selected.pickId) ?? [];
            selectedForPick.push(selected.serialUnitId);
            byPick.set(selected.pickId, selectedForPick);
          }
          for (const [pickId, serialUnitIds] of byPick) {
            const allocationId = randomUUID();
            insertAllocation.run(allocationId, context.tenantId, packageId, item.lineId, pickId, serialUnitIds.length * 1000, createdAt);
            for (const serialUnitId of serialUnitIds) insertSerial.run(context.tenantId, allocationId, serialUnitId, createdAt);
          }
        } else {
          let remaining = quantity;
          for (const pick of picks) {
            if (remaining === 0) break;
            const allocationQuantity = Math.min(remaining, Math.max(0, Number(pick.packable_milli)));
            if (allocationQuantity === 0) continue;
            insertAllocation.run(randomUUID(), context.tenantId, packageId, item.lineId, String(pick.id), allocationQuantity, createdAt);
            remaining -= allocationQuantity;
          }
          if (remaining !== 0) throw new DomainError('PACKED_QUANTITY_EXCEEDED', 'The picked quantity changed while creating this package.', 409);
        }
        packedLines.push({ lineId: item.lineId, sku: String(line.sku), quantity: formatQuantity(quantity), serialNumbers });
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.package.create',
        resourceType: 'order_package', resourceId: packageId,
        details: { orderId: input.orderId, orderNumber: order.order_number, packageCode, lineCount: packedLines.length,
          lines: packedLines.map((line) => ({ lineId: line.lineId, sku: line.sku, quantity: line.quantity, serialCount: line.serialNumbers.length })) },
        occurredAt: createdAt,
      });
      return { id: packageId, code: packageCode, status: 'packed', createdAt, lines: packedLines };
    });
  }

  async voidOrderPackage(context: InventoryMutationContext, input: VoidOrderPackageInput): Promise<IdempotentResult<OrderPackageVoidResult>> {
    return this.withIdempotency(context, 'orders.package.void', input, async () => {
      const reason = input.reason.trim();
      if (reason.length < 3 || reason.length > 240) {
        throw new DomainError('PACKAGE_VOID_REASON_REQUIRED', 'Enter a package cancellation reason between 3 and 240 characters.', 400);
      }
      const order = this.db.prepare(`SELECT id, order_number, status FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, input.orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('ORDER_NOT_PACKABLE', 'Packages can only be cancelled while the order remains open.', 409);
      const packageRow = this.db.prepare(`SELECT id, package_code, status FROM order_packages
        WHERE tenant_id = ? AND order_id = ? AND id = ?`).get(context.tenantId, input.orderId, input.packageId) as Row | undefined;
      if (!packageRow) throw new DomainError('ORDER_PACKAGE_NOT_FOUND', 'Package was not found on this order.', 404);
      if (packageRow.status !== 'packed') throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'Only a packed, unshipped package can be cancelled.', 409);
      const voidedAt = isoNow();
      const updated = this.db.prepare(`UPDATE order_packages
        SET status = 'void', voided_by = ?, voided_at = ?, void_reason = ?
        WHERE tenant_id = ? AND order_id = ? AND id = ? AND status = 'packed'`)
        .run(context.actorId, voidedAt, reason, context.tenantId, input.orderId, input.packageId);
      if (Number(updated.changes) !== 1) throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'The package changed before it could be cancelled.', 409);
      this.db.prepare(`UPDATE order_package_serial_units SET status = 'released'
        WHERE tenant_id = ? AND status = 'assigned' AND package_allocation_id IN (
          SELECT id FROM order_package_allocations WHERE tenant_id = ? AND package_id = ?
        )`).run(context.tenantId, context.tenantId, input.packageId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.package.void',
        resourceType: 'order_package', resourceId: input.packageId,
        details: { orderId: input.orderId, orderNumber: order.order_number, packageCode: packageRow.package_code, reason },
        occurredAt: voidedAt,
      });
      return { id: input.packageId, code: String(packageRow.package_code), status: 'void', voidedAt, reason };
    });
  }

  async shipOrder(context: InventoryMutationContext, input: ShipPackagesInput): Promise<IdempotentResult<ShipmentResult>> {
    return this.withIdempotency(context, 'orders.ship', input, async (key) => {
      const order = this.db.prepare(`SELECT id, order_number, status FROM orders WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, input.orderId) as Row | undefined;
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (order.status !== 'reserved') throw new DomainError('ORDER_NOT_SHIPPABLE', 'Only a fully reserved order can be shipped.', 409);
      if (input.packageIds.length === 0 || new Set(input.packageIds).size !== input.packageIds.length) {
        throw new DomainError('PACKAGE_SELECTION_INVALID', 'Select one or more distinct packed packages to ship.', 400);
      }
      const placeholders = input.packageIds.map(() => '?').join(',');
      const packageRows = this.db.prepare(`SELECT id, package_code, status FROM order_packages
        WHERE tenant_id = ? AND order_id = ? AND id IN (${placeholders})`)
        .all(context.tenantId, input.orderId, ...input.packageIds) as Row[];
      if (packageRows.length !== input.packageIds.length) throw new DomainError('ORDER_PACKAGE_NOT_FOUND', 'One or more selected packages do not belong to this order.', 404);
      if (packageRows.some((row) => row.status !== 'packed')) throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'Only packed packages can be shipped.', 409);
      const packagesById = new Map(packageRows.map((row) => [String(row.id), row]));
      const shipments: ShipmentResult['shipments'] = [];
      for (const packageId of input.packageIds) {
        const packageRow = packagesById.get(packageId);
        if (!packageRow) throw new DomainError('ORDER_PACKAGE_NOT_FOUND', 'A selected package was not found.', 404);
        const allocations = this.db.prepare(`SELECT allocation.id AS allocation_id, allocation.order_line_id, allocation.pick_confirmation_id,
            allocation.quantity_milli, pc.reservation_id, pc.product_id, pc.lot_id, pc.location_id, pc.quantity_milli AS picked_milli,
            pc.shipped_milli, product.sku, product.tracking_mode, lots.lot_code, lots.expiry_date
          FROM order_package_allocations allocation
          JOIN pick_confirmations pc ON pc.tenant_id = allocation.tenant_id AND pc.id = allocation.pick_confirmation_id
          JOIN order_lines line ON line.tenant_id = allocation.tenant_id AND line.id = allocation.order_line_id
          JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          JOIN lots ON lots.tenant_id = pc.tenant_id AND lots.id = pc.lot_id
          WHERE allocation.tenant_id = ? AND allocation.package_id = ?
          ORDER BY allocation.order_line_id, allocation.created_at, allocation.rowid`)
          .all(context.tenantId, packageId) as Row[];
        if (allocations.length === 0) throw new DomainError('EMPTY_ORDER_PACKAGE', 'A package without contents cannot be shipped.', 409);
        for (const allocation of allocations) {
          const quantity = Number(allocation.quantity_milli);
          if (quantity > Number(allocation.picked_milli) - Number(allocation.shipped_milli)) {
            throw new DomainError('PACKAGE_PICK_QUANTITY_CHANGED', 'A packed pick quantity no longer matches the order. Reload and review the package.', 409);
          }
          const lot = requireLot(this.db, context.tenantId, String(allocation.product_id), String(allocation.lot_id));
          assertLotNotExpired(lot);
          const serialRows = this.db.prepare(`SELECT package_serial.serial_unit_id
            FROM order_package_serial_units package_serial
            WHERE package_serial.tenant_id = ? AND package_serial.package_allocation_id = ?
            ORDER BY package_serial.serial_unit_id`)
            .all(context.tenantId, String(allocation.allocation_id)) as Row[];
          const serialUnitIds = serialRows.map((row) => String(row.serial_unit_id));
          if (allocation.tracking_mode === 'serial') {
            if (quantity % 1000 !== 0 || serialUnitIds.length !== quantity / 1000) {
              throw new DomainError('PACKAGE_SERIAL_MISMATCH', 'The package must retain one exact picked serial number for each whole unit.', 409);
            }
          } else if (serialUnitIds.length > 0) {
            throw new DomainError('PACKAGE_SERIAL_MISMATCH', 'A non-serial product cannot carry package serial identities.', 409);
          }
          const movementId = postMovement(this.db, context, {
            kind: 'shipment', productId: String(allocation.product_id), lotId: String(allocation.lot_id),
            sourceLocationId: String(allocation.location_id), destinationLocationId: null,
            quantityMilli: quantity, reason: `Customer shipment ${String(order.order_number)} · ${String(packageRow.package_code)}`,
            reference: String(order.order_number), idempotencyKey: `${key}:${packageId}:${String(allocation.allocation_id)}`,
            consumesReservation: true, serialUnitIds,
          });
          this.db.prepare(`UPDATE pick_confirmations SET shipped_milli = shipped_milli + ?
            WHERE tenant_id = ? AND id = ? AND shipped_milli + ? <= quantity_milli`)
            .run(quantity, context.tenantId, String(allocation.pick_confirmation_id), quantity);
          for (const serialUnitId of serialUnitIds) {
            const fulfilled = this.db.prepare(`UPDATE reservation_serial_units SET status = 'fulfilled', updated_at = ?
              WHERE tenant_id = ? AND serial_unit_id = ? AND reservation_id = ? AND status = 'active'`)
              .run(isoNow(), context.tenantId, serialUnitId, String(allocation.reservation_id));
            if (Number(fulfilled.changes) !== 1) {
              throw new DomainError('SHIPMENT_SERIAL_RESERVATION_CHANGED', 'A shipped serial number is no longer actively reserved for this order.', 409);
            }
          }
          const consumed = this.db.prepare(`SELECT COALESCE(SUM(shipped_milli), 0) AS quantity FROM pick_confirmations
            WHERE tenant_id = ? AND reservation_id = ?`).get(context.tenantId, String(allocation.reservation_id)) as Row;
          this.db.prepare(`UPDATE reservations SET status = 'fulfilled' WHERE tenant_id = ? AND id = ?
              AND status = 'active' AND quantity_milli <= ?`)
            .run(context.tenantId, String(allocation.reservation_id), Number(consumed.quantity));
          this.db.prepare(`UPDATE order_lines SET shipped_milli = shipped_milli + ? WHERE tenant_id = ? AND id = ?`)
            .run(quantity, context.tenantId, String(allocation.order_line_id));
          await this.auditEvents.append({
            tenantId: context.tenantId, actorId: context.actorId, action: 'inventory.shipment.post',
            resourceType: 'inventory_movement', resourceId: movementId,
            details: { sku: allocation.sku, orderNumber: order.order_number, packageId, packageCode: packageRow.package_code,
              pickConfirmationId: allocation.pick_confirmation_id, lotCode: lot.lot_code, expiryDate: lot.expiry_date },
            occurredAt: isoNow(),
          });
          shipments.push({
            packageCode: String(packageRow.package_code), lineId: String(allocation.order_line_id), sku: String(allocation.sku),
            locationId: String(allocation.location_id), lotCode: lot.lot_code, expiryDate: lot.expiry_date,
            quantity: formatQuantity(quantity),
          });
        }
        const shippedAtForPackage = isoNow();
        const transitioned = this.db.prepare(`UPDATE order_packages SET status = 'shipped', shipped_at = ?
          WHERE tenant_id = ? AND order_id = ? AND id = ? AND status = 'packed'`)
          .run(shippedAtForPackage, context.tenantId, input.orderId, packageId);
        if (Number(transitioned.changes) !== 1) throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'A selected package has already been shipped.', 409);
      }

      const unshipped = this.db.prepare(`SELECT COUNT(*) AS count FROM order_lines
        WHERE tenant_id = ? AND order_id = ? AND shipped_milli < requested_milli`)
        .get(context.tenantId, String(order.id)) as Row;
      const complete = Number(unshipped.count) === 0;
      const shippedAt = complete ? isoNow() : null;
      if (complete) {
        this.db.prepare(`UPDATE orders SET status = 'shipped', shipped_at = ? WHERE tenant_id = ? AND id = ? AND status = 'reserved'`)
          .run(shippedAt, context.tenantId, String(order.id));
      }
      const hadShippedBefore = this.db.prepare(`SELECT 1 FROM inventory_movements
        WHERE tenant_id = ? AND kind = 'shipment' AND reference = ? LIMIT 1`)
        .get(context.tenantId, String(order.order_number));
      const status = complete ? 'shipped' : hadShippedBefore ? 'partially_shipped' : 'reserved';
      const packageCodes = input.packageIds.map((id) => String(packagesById.get(id)?.package_code));
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'orders.ship',
        resourceType: 'order', resourceId: String(order.id),
        details: { orderNumber: order.order_number, packageCount: packageCodes.length, packageCodes, shipmentCount: shipments.length, complete },
        occurredAt: isoNow(),
      });
      return {
        orderId: String(order.id), orderNumber: String(order.order_number), status, shippedAt, packageCodes, shipments, committed: true,
      };
    });
  }

  private async withIdempotency<T>(
    context: InventoryMutationContext,
    action: string,
    input: unknown,
    operation: (key: string) => T | Promise<T>,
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
      const result = await operation(context.idempotencyKey);
      this.db.prepare(`UPDATE idempotency_records SET response_json = ? WHERE tenant_id = ? AND idempotency_key = ?`)
        .run(JSON.stringify(result), context.tenantId, context.idempotencyKey);
      return { result, replayed: false };
    });
  }
}
