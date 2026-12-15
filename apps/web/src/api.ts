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

export type Dashboard = {
  productCount: number;
  onHand: string;
  reserved: string;
  lowStockCount: number;
  openOrderCount: number;
  customerCount: number;
  pendingQualityCount: number;
  openPurchaseOrderCount: number;
  warehouseCount: number;
  replenishmentSuggestionCount: number;
  replenishmentSuggestions: ReplenishmentSuggestion[];
  updatedAt: string;
  movements: Movement[];
  inventory: InventoryRow[];
};

export type Product = { id: string; sku: string; name: string; category: string; uom: string; barcode: string | null; internalBarcode?: string | null; tags: string[]; unit_volume_cm3: number | null; sale_price_minor: number | null; tax_rate_bps: number | null; tracking_mode: 'none' | 'lot' | 'serial'; rotation_policy: 'fefo' | 'fifo' | 'lifo'; reorder_point_milli: number };
export type Warehouse = { id: string; code: string; name: string; timezone: string; accessLevel?: 'view' | 'edit' };
export type WarehouseAccessRequest = {
  id: string;
  requesterId: string;
  requesterName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  requestedAccessLevel: 'view' | 'edit';
  status: 'pending' | 'approved' | 'denied';
  note: string | null;
  decisionByName: string | null;
  decisionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
};
export type WarehouseAccessRequestOption = {
  id: string;
  code: string;
  name: string;
  accessLevel: 'view' | 'edit' | null;
  pendingAccessLevel: 'view' | 'edit' | null;
};
export type Location = {
  id: string; code: string; name: string; kind: string; warehouseId: string; warehouseCode: string;
  parentId: string | null; path: string; depth: number; capacityCm3: number | null;
};
export type TaxProfile = { jurisdiction: string; source: string; version: string };
export type CatalogProduct = { id: string; sku: string; name: string; category: string; uom: string; barcode: string | null; internalBarcode: string | null; tags: string[]; unitVolumeCm3: number | null; salePriceMinor: number | null; taxRateBps: number | null; taxProfile: TaxProfile | null; trackingMode: 'none' | 'lot' | 'serial'; rotationPolicy: 'fefo' | 'fifo' | 'lifo'; reorderPoint: string; safetyStock: string; maxStock: string | null; active: boolean; version: number };
export type CatalogLocation = {
  id: string; code: string; name: string; kind: string; warehouseId: string; warehouseCode: string; parentId: string | null;
  path: string; depth: number; hasChildren: boolean; capacityCm3: number | null; active: boolean; version: number;
};
export type Catalog = { warehouses: Warehouse[]; products: CatalogProduct[]; locations: CatalogLocation[]; canManageSharedCatalog?: boolean;
  productNamePolicy?:import('../../../packages/domain/src/product-name.ts').ProductNamePolicy };
export type Supplier = { id: string; name: string; email: string | null; phone: string | null; active: boolean; version: number; createdAt: string };
export type ProductSupplierInput = {
  supplierId: string; supplierSku?: string | null; unitCost?: string | null; currencyCode?: string;
  orderMultiple?: string; minimumOrderQuantity?: string; leadTimeDays?: number | null; preferred?: boolean;
};
export type ProductSupplierOffer = ProductSupplierInput & {
  id: string; productId: string; sku: string; productName: string; supplierName: string; supplierActive: boolean;
  supplierSku: string | null; unitCost: string | null; currencyCode: string; orderMultiple: string; minimumOrderQuantity: string;
  leadTimeDays: number | null; preferred: boolean; version: number; updatedAt: string;
};
export type Customer = {
  id: string; name: string; email: string | null; phone: string | null; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; city: string | null; region: string | null; country: string | null;
  active: boolean; version: number; createdAt: string; updatedAt: string;
};
export type PurchaseOrder = {
  id: string; orderNumber: string; supplierId: string; supplierName: string; warehouseId: string; warehouseCode: string;
  status: 'open' | 'partially_received' | 'received' | 'cancelled'; expectedDate: string | null; version: number;
  createdAt: string; updatedAt: string;
  lines: Array<{ id: string; lineNumber: number; productId: string; sku: string; name: string; uom: string; ordered: string; received: string; outstanding: string }>;
};
export type AdvanceShipmentPackageType = 'pallet' | 'carton' | 'crate' | 'bag' | 'envelope' | 'other';
export type AdvanceShipmentNotice = {
  id: string; purchaseOrderId: string; orderNumber: string; warehouseId: string; warehouseCode: string;
  supplierId: string; supplierName: string; status: 'announced' | 'arrived' | 'cancelled';
  expectedArrival: string | null; trackingReference: string | null; version: number; createdBy: string; createdAt: string;
  arrivedBy: string | null; arrivedAt: string | null; cancelledBy: string | null; cancelledAt: string | null; cancellationReason: string | null;
  lines: Array<{ id: string; purchaseOrderLineId: string; lineNumber: number; sku: string; productName: string; uom: string; expectedQuantity: string }>;
  packages: Array<{ id: string; code: string; type: AdvanceShipmentPackageType; parentPackageCode: string | null;
    contents: Array<{ purchaseOrderLineId: string; lineNumber: number; sku: string; productName: string; uom: string; quantity: string }> }>;
};
export type PurchaseOrderDiscrepancyKind = 'shortage' | 'overage' | 'wrong_item' | 'damaged' | 'documentation' | 'other';
export type PurchaseOrderDiscrepancyResolutionAction = 'supplier_credit' | 'replacement' | 'refund' | 'no_action' | 'other';
export type PurchaseOrderDiscrepancy = {
  id: string; purchaseOrderId: string; orderNumber: string; lineId: string; lineNumber: number; sku: string;
  warehouseId: string; warehouseCode: string; kind: PurchaseOrderDiscrepancyKind; expectedAtReport: string;
  observedQuantity: string; note: string; status: 'open' | 'resolved'; version: number; reportedBy: string;
  reportedAt: string; resolvedBy: string | null; resolvedAt: string | null; resolutionAction: PurchaseOrderDiscrepancyResolutionAction | null; resolutionNote: string | null;
};
export type QualityInspection = {
  id: string; orderNumber: string | null; sku: string; productName: string; lotCode: string; expiryDate: string | null;
  receiptLocationId: string; receiptLocation: string; quarantineLocation: string | null;
  quantity: string; pending: string; accepted: string; held: string; rejected: string; disposed: string; rejectedRemaining: string;
  status: 'pending' | 'held' | 'accepted' | 'rejected' | 'mixed'; reason: string | null;
  serialUnits: Array<{ serialNumber: string; status: 'pending' | 'accepted' | 'held' | 'rejected' | 'disposed' }>;
  createdAt: string; updatedAt: string;
};
export type PutawayTask = {
  id: string; qualityInspectionId: string; sku: string; productName: string; lotCode: string;
  expiryDate: string | null; expired: boolean; sourceLocationId: string; sourceLocation: string;
  suggestedDestinationId: string | null; suggestedDestination: string | null;
  suggestionType: 'expired_quarantine' | 'same_sku' | 'least_mixed' | 'capacity_unavailable' | 'no_destination' | 'legacy'; suggestionReason: string; serialNumbers: string[];
  quantity: string; completed: string; remaining: string; status: 'open' | 'completed';
  createdAt: string; updatedAt: string;
};
import type {Handling} from '../../../packages/domain/src/handling.ts';
export type ContextNote = {text:string;author:string;updatedAt:string;version:number};
export type LotBalance = Handling & { note?:ContextNote; id: string; lotCode: string; expiryDate: string | null; onHand: string; reserved: string; version: number; pendingInspection: string; available: string; expired: boolean };
export type InventoryRow = Handling & {
  productNote?:ContextNote; locationNote?:ContextNote;
  productId: string; sku: string; productName: string; category: string; uom: string; reorderPoint: string; safetyStock: string; maxStock: string | null; stockTarget: string;
  locationId: string; locationCode: string; locationName: string; locationKind: string; warehouseId: string; warehouseCode: string;
  onHand: string; reserved: string; available: string; lots: LotBalance[];
};
export type Movement = {
  id: string; kind: string; quantity: string; reason: string; reference?: string | null; createdAt: string;
  sku: string; productName: string; lotCode?: string | null; expiryDate?: string | null;
  sourceWarehouseCode?: string | null; destinationWarehouseCode?: string | null;
  source: string; destination: string; actorName: string; direction: 'in' | 'out' | 'internal';
};
export type MovementReport = {
  from: string; to: string;
  daily: Array<{ date: string; kind: string; uom: string; movementCount: number; quantity: string }>;
  byKind: Array<{ kind: string; uom: string; movementCount: number; quantity: string }>;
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
export type CapacityReport = {
  warehouseId: string | null;
  summary: { locationCount: number; completeLocationCount: number; unknownVolumeLocationCount: number; overCapacityLocationCount: number };
  locations: Array<{
    locationId: string; warehouseId: string; warehouseCode: string; warehouseName: string;
    locationCode: string; locationName: string; kind: string; capacityCm3: string;
    knownOccupiedCm3: string; knownRemainingMaxCm3: string; knownUtilizationPercent: string;
    status: 'complete' | 'unknown_volume' | 'over_capacity';
    unknownItems: Array<{ sku: string; name: string; quantity: string; uom: string }>;
  }>;
};
export type CycleCountAdjustment = {
  id: string; sku: string; productName: string; lotId: string; lotCode: string; expiryDate: string | null;
  locationId: string; locationCode: string; warehouseId: string; warehouseCode: string;
  expectedQuantity: string; countedQuantity: string; variance: string; reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'no_change'; createdBy: string; createdAt: string;
  decidedBy: string | null; decidedAt: string | null; decisionReason: string | null; movementId: string | null; movementIds: string[];
  countedSerialNumbers: string[]; missingSerialNumbers: string[]; gainedSerialNumbers: string[];
};
export type PickTask = {
  id: string;
  status: 'open' | 'assigned' | 'in_progress' | 'completed' | 'cancelled';
  assignedUserId: string | null;
  assignedUserName: string | null;
  assignedByName: string | null;
  assignedAt: string | null;
  version: number;
  updatedAt: string;
};
export type PickAssignee = { id: string; displayName: string; role: 'admin' | 'warehouse_manager' | 'operator' };
export type OrderPackage = {
  id: string; code: string; status: 'packed' | 'shipped' | 'void'; createdAt: string;
  shippedAt: string | null; voidedAt: string | null; voidReason: string | null;
  lines: Array<{ lineId: string; sku: string; quantity: string; serialNumbers: string[] }>;
};
export type Order = {
  id: string; orderNumber: string; customerName: string; currencyCode: string; financialsConfigured: boolean; netMinor: number | null; taxMinor: number | null; grossMinor: number | null; warehouseId: string; warehouseCode: string; warehouseName: string;
  status: string; createdAt: string; shippedAt?: string | null; pickDestinationId: string | null; pickDestinationCode: string | null;
  pickTask: PickTask | null; packages?: OrderPackage[];
  lines: Array<{ id: string; productId: string; sku: string; name: string; uom: string; barcode: string | null; barcodes?: string[]; trackingMode: 'none' | 'lot' | 'serial'; unitPriceMinor: number | null; taxRateBps: number | null; taxProfile: TaxProfile | null; netMinor: number | null; taxMinor: number | null; grossMinor: number | null; requested: string; reserved: string; backordered: string; picked: string; shippable: string; packable?: string; shipped: string; packableSerialNumbers?: string[];
    pickSources: Array<{ locationId: string; locationCode: string; remaining: string; serialNumbers: string[] }>;
    lots: Array<{ lotCode: string; expiryDate: string | null }>;
    returnLots: Array<{ lotId: string; lotCode: string; expiryDate: string | null; shipped: string; returned: string; returnable: string; serialNumbers: string[] }> }>;
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken = '';
let workspaceGeneration = 0;
const SESSION_LOCK_NAME = 'squirrel.auth-transition.v1';

export function setCsrfToken(value: string, generation = workspaceGeneration): void {
  csrfToken = value;
  workspaceGeneration = value ? generation : 0;
}

async function fetchWithSessionLock(path: string, init: RequestInit): Promise<Response> {
  const route = path.split('?')[0] ?? path;
  const startsSession = init.method?.toUpperCase() === 'POST'
    && ['/auth/login', '/auth/qr/desktop', '/auth/bootstrap', '/auth/logout', '/auth/authenticator', '/auth/password', '/auth/recover'].includes(route);
  const send = () => fetch(`/api/v1${path}`, init);
  if (typeof navigator === 'undefined' || !navigator.locks?.request) return send();
  return navigator.locks.request(SESSION_LOCK_NAME, { mode: startsSession ? 'exclusive' : 'shared' }, send);
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchWithSessionLock(path, {
    ...(signal ? {signal} : {}),
    headers: { Accept: 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
    credentials: 'same-origin',
  });
  return parseResponse<T>(response);
}

export async function patch<T>(path: string, body: unknown): Promise<T> {
  const response = await fetchWithSessionLock(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return parseResponse<T>(response);
}

export async function patchWithIdempotency<T>(path: string, body: unknown, key = crypto.randomUUID()): Promise<T> {
  const response = await fetchWithSessionLock(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return parseResponse<T>(response);
}

export async function put<T>(path: string, body: unknown): Promise<T> {
  const response = await fetchWithSessionLock(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return parseResponse<T>(response);
}

export async function post<T>(path: string, body: unknown): Promise<T> {
  return postWithIdempotency(path, body, crypto.randomUUID());
}

export async function postWithIdempotency<T>(path: string, body: unknown, key: string): Promise<T> {
  const response = await fetchWithSessionLock(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...(workspaceGeneration ? {'X-Squirrel-Generation': String(workspaceGeneration)} : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return parseResponse<T>(response);
}

async function parseResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = data as { error?: { code?: string; message?: string } };
    throw new ApiError(error.error?.message ?? `Request failed (${response.status}).`, response.status, error.error?.code);
  }
  return data as T;
}
