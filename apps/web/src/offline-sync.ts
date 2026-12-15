export type OfflineCycleCountBody = {
  sku: string;
  locationId: string;
  locationScanCode: string;
  lotId: string;
  countedQuantity: string;
  reason: string;
  expectedBalanceVersion: number;
  serialNumbers?: string[];
};

export type OfflineCountStatus = 'queued' | 'needs_review' | 'submitted';

export type OfflineCountEntry = {
  id: string;
  tenantId: string;
  userId: string;
  idempotencyKey: string;
  body: OfflineCycleCountBody;
  status: OfflineCountStatus;
  createdAt: string;
  lastError: string | null;
};

export type OfflinePickBody = {
  orderId: string;
  lines: Array<{ lineId: string; quantity: string; serialNumbers?: string[] }>;
  locationScans: Array<{ locationId: string; locationScanCode: string }>;
};

export type OfflinePickStatus = OfflineCountStatus;

export type OfflinePickOrder = {
  id: string;
  orderNumber: string;
  warehouseId: string;
  warehouseCode: string;
  pickTaskStatus: 'open' | 'assigned' | 'in_progress' | 'completed' | 'cancelled';
  pickTaskVersion: number;
  pickDestinationId: string;
  pickDestinationCode: string;
  lines: Array<{
    id: string;
    sku: string;
    name: string;
    trackingMode: 'none' | 'lot' | 'serial';
    toPick: string;
    lotCodes?: string[];
    pickSources: Array<{ locationId: string; locationCode: string; remaining: string; serialNumbers: string[] }>;
  }>;
};

export type OfflinePickEntry = {
  id: string;
  tenantId: string;
  userId: string;
  idempotencyKey: string;
  orderNumber: string;
  warehouseCode: string;
  body: OfflinePickBody;
  status: OfflinePickStatus;
  createdAt: string;
  lastError: string | null;
};

export type OfflineReceiptBody = {
  orderId: string;
  lineId: string;
  locationId: string;
  locationScanCode: string;
  quantity: string;
  lotCode: string;
  expiryDate?: string;
  barcode?: string;
  serialNumbers?: string[];
};

export type OfflineReceiptOrder = {
  id: string;
  orderNumber: string;
  warehouseId: string;
  warehouseCode: string;
  receivingLocations: Array<{ id: string; code: string }>;
  lines: Array<{
    id: string;
    sku: string;
    name: string;
    uom: string;
    outstanding: string;
    barcode?: string | null;
    barcodes?: string[];
    trackingMode: 'none' | 'lot' | 'serial';
  }>;
};

export type OfflineReceiptStatus = OfflineCountStatus;

export type OfflineReceiptEntry = {
  id: string;
  tenantId: string;
  userId: string;
  idempotencyKey: string;
  orderNumber: string;
  warehouseCode: string;
  sku: string;
  body: OfflineReceiptBody;
  status: OfflineReceiptStatus;
  createdAt: string;
  lastError: string | null;
};

export type OfflinePutawayBody = {
  destinationLocationId: string;
  sourceLocationScanCode: string;
  locationScanCode: string;
  quantity: string;
  serialNumbers?: string[];
  reason?: string;
};

export type OfflinePutawayTask = {
  id: string; qualityInspectionId: string; sku: string; productName: string; lotCode: string;
  expiryDate: string | null; expired: boolean; sourceLocationId: string; sourceLocation: string; sourceLocationCode: string;
  warehouseId: string; warehouseCode: string; suggestedDestinationId: string | null;
  suggestedDestination: string | null; remaining: string; serialNumbers: string[];
  destinations: Array<{ id: string; warehouseCode: string; code: string; name: string; kind: 'storage' | 'pick-face' | 'quarantine' }>;
};

export type OfflinePutawayStatus = OfflineCountStatus;
export type OfflinePutawayEntry = {
  id: string; tenantId: string; userId: string; idempotencyKey: string;
  taskId: string; sku: string; lotCode: string; warehouseCode: string;
  body: OfflinePutawayBody; status: OfflinePutawayStatus; createdAt: string; lastError: string | null;
};

type OfflinePutawaySourceTask = {
  id: string; qualityInspectionId: string; sku: string; productName: string; lotCode: string;
  expiryDate: string | null; expired: boolean; sourceLocationId: string; sourceLocation: string;
  suggestedDestinationId: string | null; suggestedDestination: string | null;
  remaining: string; serialNumbers: string[]; status: string;
};

/** Cache open tasks only where the user can edit, with destinations confined to the source warehouse. */
export function toOfflinePutawayTasks(
  tasks: OfflinePutawaySourceTask[],
  locations: Array<{ id: string; code: string; name: string; kind: string; warehouseId: string }>,
  warehouses: Array<{ id: string; code?: string; accessLevel?: string }>,
): OfflinePutawayTask[] {
  const warehouseById = new Map(warehouses.filter((w) => w.accessLevel === 'edit').map((w) => [w.id, w]));
  const warehouseForSource = new Map(locations.map((location) => [location.id, location.warehouseId]));
  return tasks.flatMap((task) => {
    const sourceLocation = locations.find((location) => location.id === task.sourceLocationId);
    const warehouseId = warehouseForSource.get(task.sourceLocationId);
    const warehouse = warehouseId ? warehouseById.get(warehouseId) : undefined;
    if (task.status !== 'open' || !warehouseId || !warehouse) return [];
    const allowedKinds = task.expired ? ['quarantine'] : ['storage', 'pick-face'];
    const destinations = locations.filter((loc) => loc.warehouseId === warehouseId && allowedKinds.includes(loc.kind))
      .map((loc) => ({ id: loc.id, warehouseCode: warehouse.code ?? '', code: loc.code, name: loc.name, kind: loc.kind as OfflinePutawayTask['destinations'][number]['kind'] }));
    return [{ ...task, sourceLocationCode: sourceLocation?.code ?? '', warehouseId, warehouseCode: warehouse.code ?? '', serialNumbers: task.serialNumbers ?? [], destinations }];
  });
}

export function createOfflinePutawayEntry(input: {
  tenantId: string; userId: string; taskId: string; sku: string; lotCode: string; warehouseCode: string;
  body: OfflinePutawayBody; idempotencyKey: string; createdAt?: string;
}): OfflinePutawayEntry {
  return {
    id: `${encodeURIComponent(input.tenantId)}::${encodeURIComponent(input.userId)}::${input.idempotencyKey}`,
    tenantId: input.tenantId, userId: input.userId, idempotencyKey: input.idempotencyKey,
    taskId: input.taskId, sku: input.sku, lotCode: input.lotCode, warehouseCode: input.warehouseCode,
    body: input.body, status: 'queued', createdAt: input.createdAt ?? new Date().toISOString(), lastError: null,
  };
}

function quantityToMilli(value: string): number | null {
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
  return Number.isSafeInteger(milli) ? milli : null;
}

/** Subtract queued work from cached putaway tasks so multiple partial moves can be queued safely. */
export function availableOfflinePutawayTasks(
  tasks: OfflinePutawayTask[],
  entries: OfflinePutawayEntry[],
): OfflinePutawayTask[] {
  const pendingByTask = new Map<string, OfflinePutawayEntry[]>();
  for (const entry of entries) {
    if (entry.status === 'needs_review') continue;
    const pending = pendingByTask.get(entry.taskId) ?? [];
    pending.push(entry);
    pendingByTask.set(entry.taskId, pending);
  }

  return tasks.flatMap((task) => {
    const remaining = quantityToMilli(task.remaining);
    if (remaining === null) return [];
    const pending = pendingByTask.get(task.id) ?? [];
    const reservedQuantity = pending.reduce((total, entry) => {
      const quantity = quantityToMilli(entry.body.quantity);
      return quantity === null ? Number.POSITIVE_INFINITY : total + quantity;
    }, 0);
    let remainingMilli = remaining - reservedQuantity;
    if (!Number.isFinite(remainingMilli) || remainingMilli <= 0) return [];

    const reservedSerials = new Set(pending.flatMap((entry) => entry.body.serialNumbers ?? []));
    const serialNumbers = task.serialNumbers.filter((serial) => !reservedSerials.has(serial));
    if (task.serialNumbers.length > 0) {
      remainingMilli = Math.min(remainingMilli, serialNumbers.length * 1000);
      if (remainingMilli <= 0) return [];
    }

    return [{ ...task, remaining: (remainingMilli / 1000).toFixed(3), serialNumbers }];
  });
}

type OfflineReceiptSourceOrder = {
  id: string;
  orderNumber: string;
  warehouseId: string;
  warehouseCode: string;
  status: string;
  lines: Array<{ id: string; productId: string; sku: string; name: string; uom: string; outstanding: string }>;
};

/** Cache only outstanding lines for open POs in warehouses this user may edit. */
export function toOfflineReceiptOrders(
  orders: OfflineReceiptSourceOrder[],
  locations: Array<{ id: string; code: string; kind: string; warehouseId: string }>,
  warehouses: Array<{ id: string; accessLevel?: string }>,
  products: Array<{ id: string; sku: string; barcode: string | null; internalBarcode?: string | null; tracking_mode?: 'none' | 'lot' | 'serial' }>,
): OfflineReceiptOrder[] {
  const editableWarehouseIds = new Set(warehouses.filter((warehouse) => warehouse.accessLevel === 'edit').map((warehouse) => warehouse.id));
  const barcodesFor = (product: (typeof products)[number]) => [product.barcode, product.internalBarcode].filter((value): value is string => Boolean(value));
  const barcodesByProduct = new Map(products.map((product) => [product.id, barcodesFor(product)]));
  const barcodesBySku = new Map(products.map((product) => [product.sku, barcodesFor(product)]));
  const trackingModeByProduct = new Map(products.map((product) => [product.id, product.tracking_mode ?? 'lot']));
  return orders.flatMap((order) => {
    if (!editableWarehouseIds.has(order.warehouseId) || !['open', 'partially_received'].includes(order.status)) return [];
    const receivingLocations = locations.filter((location) => location.kind === 'receiving' && location.warehouseId === order.warehouseId)
      .map((location) => ({ id: location.id, code: location.code }));
    if (receivingLocations.length === 0) return [];
    const lines = order.lines.filter((line) => Number(line.outstanding) > 0).map((line) => ({
      id: line.id,
      sku: line.sku,
      name: line.name,
      uom: line.uom,
      outstanding: line.outstanding,
      barcodes: barcodesByProduct.get(line.productId) ?? barcodesBySku.get(line.sku) ?? [],
      barcode: (barcodesByProduct.get(line.productId) ?? barcodesBySku.get(line.sku) ?? [])[0] ?? null,
      trackingMode: trackingModeByProduct.get(line.productId) ?? 'lot',
    }));
    if (lines.length === 0) return [];
    return [{ id: order.id, orderNumber: order.orderNumber, warehouseId: order.warehouseId, warehouseCode: order.warehouseCode, receivingLocations, lines }];
  });
}

export function createOfflineReceiptEntry(input: {
  tenantId: string;
  userId: string;
  orderNumber: string;
  warehouseCode: string;
  sku: string;
  body: OfflineReceiptBody;
  idempotencyKey: string;
  createdAt?: string;
}): OfflineReceiptEntry {
  return {
    id: `${encodeURIComponent(input.tenantId)}::${encodeURIComponent(input.userId)}::${input.idempotencyKey}`,
    tenantId: input.tenantId,
    userId: input.userId,
    idempotencyKey: input.idempotencyKey,
    orderNumber: input.orderNumber,
    warehouseCode: input.warehouseCode,
    sku: input.sku,
    body: input.body,
    status: 'queued',
    createdAt: input.createdAt ?? new Date().toISOString(),
    lastError: null,
  };
}

type OfflinePickSourceOrder = {
  id: string;
  orderNumber: string;
  warehouseId: string;
  warehouseCode: string;
  status: string;
  pickDestinationId: string | null;
  pickDestinationCode: string | null;
  pickTask: { assignedUserId: string | null; status: string; version: number } | null;
  lines: Array<{
    id: string;
    sku: string;
    name: string;
    trackingMode: 'none' | 'lot' | 'serial';
    lots?: Array<{lotCode:string}>;
    reserved: string;
    picked: string;
    shipped: string;
    pickSources: Array<{ locationId: string; locationCode: string; remaining: string; serialNumbers: string[] }>;
  }>;
};

type SiteGrant={id:string;accessLevel?:string};

/** A warehouse grant cannot grant a stock mutation missing from the account role. */
export function stockWarehouses<T extends SiteGrant>(warehouses:T[],role:string|undefined){
  if(role==='admin'||role==='warehouse_manager'||role==='operator')return warehouses;
  return warehouses.map(site=>({...site,accessLevel:'view' as const}));
}

export function editableTasks<T extends {warehouseId:string}>(tasks:T[],warehouses:SiteGrant[]){
  const editable=new Set(warehouses.filter(site=>site.accessLevel==='edit').map(site=>site.id));
  return tasks.filter(task=>editable.has(task.warehouseId));
}

/** Only assigned, active tasks with current edit access belong in the cache. */
export function toOfflinePickOrders(orders: OfflinePickSourceOrder[], userId: string,warehouses:SiteGrant[]): OfflinePickOrder[] {
  return editableTasks(orders,warehouses).flatMap((order) => {
    const task = order.pickTask;
    if (!task || task.assignedUserId !== userId || ['completed', 'cancelled'].includes(task.status)
      || order.status !== 'reserved' || !order.pickDestinationId || !order.pickDestinationCode) return [];
    const lines = order.lines.map((line) => {
      const toPick = Math.max(0, Number(line.reserved) - Number(line.picked) + Number(line.shipped));
      return {
        id: line.id,
        sku: line.sku,
        name: line.name,
        trackingMode: line.trackingMode,
        toPick: toPick.toFixed(3),
        ...(line.lots?.length?{lotCodes:line.lots.map(l=>l.lotCode)}:{}),
        pickSources: line.pickSources.filter((source) => Number(source.remaining) > 0).map((source) => ({
          locationId:source.locationId,locationCode:source.locationCode,remaining:source.remaining,
          serialNumbers: source.serialNumbers ?? [],
        })),
      };
    }).filter((line) => Number(line.toPick) > 0 && line.pickSources.length > 0);
    if (lines.length === 0) return [];
    return [{
      id: order.id,
      orderNumber: order.orderNumber,
      warehouseId: order.warehouseId,
      warehouseCode: order.warehouseCode,
      pickTaskStatus: task.status as OfflinePickOrder['pickTaskStatus'],
      pickTaskVersion: task.version,
      pickDestinationId: order.pickDestinationId,
      pickDestinationCode: order.pickDestinationCode,
      lines,
    }];
  });
}

export function createOfflinePickEntry(input: {
  tenantId: string;
  userId: string;
  orderNumber: string;
  warehouseCode: string;
  body: OfflinePickBody;
  idempotencyKey: string;
  createdAt?: string;
}): OfflinePickEntry {
  return {
    id: `${encodeURIComponent(input.tenantId)}::${encodeURIComponent(input.userId)}::${input.idempotencyKey}`,
    tenantId: input.tenantId,
    userId: input.userId,
    idempotencyKey: input.idempotencyKey,
    orderNumber: input.orderNumber,
    warehouseCode: input.warehouseCode,
    body: input.body,
    status: 'queued',
    createdAt: input.createdAt ?? new Date().toISOString(),
    lastError: null,
  };
}

export function createOfflineCountEntry(input: {
  tenantId: string;
  userId: string;
  body: OfflineCycleCountBody;
  idempotencyKey: string;
  createdAt?: string;
}): OfflineCountEntry {
  return {
    id: `${encodeURIComponent(input.tenantId)}::${encodeURIComponent(input.userId)}::${input.idempotencyKey}`,
    tenantId: input.tenantId,
    userId: input.userId,
    idempotencyKey: input.idempotencyKey,
    body: input.body,
    status: 'queued',
    createdAt: input.createdAt ?? new Date().toISOString(),
    lastError: null,
  };
}

export async function syncOfflineCounts(
  entries: OfflineCountEntry[],
  send: (entry: OfflineCountEntry) => Promise<unknown>,
  save: (entry: OfflineCountEntry) => Promise<void>,
): Promise<{ submitted: number; needsReview: number; unauthorized: boolean; retryLater: boolean }> {
  let submitted = 0;
  let needsReview = 0;

  for (const entry of entries) {
    if (entry.status !== 'queued') continue;
    try {
      await send(entry);
      await save({ ...entry, status: 'submitted', lastError: null });
      submitted += 1;
    } catch (issue) {
      const error = issue as { status?: unknown; message?: unknown };
      const status = typeof error.status === 'number' ? error.status : null;
      if (status === 401) return { submitted, needsReview, unauthorized: true, retryLater: false };
      if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        await save({
          ...entry,
          status: 'needs_review',
          lastError: typeof error.message === 'string' ? error.message : 'The server needs this count reviewed.',
        });
        needsReview += 1;
        continue;
      }
      return { submitted, needsReview, unauthorized: false, retryLater: true };
    }
  }

  return { submitted, needsReview, unauthorized: false, retryLater: false };
}

export async function syncOfflinePicks(
  entries: OfflinePickEntry[],
  send: (entry: OfflinePickEntry) => Promise<unknown>,
  save: (entry: OfflinePickEntry) => Promise<void>,
): Promise<{ submitted: number; needsReview: number; unauthorized: boolean; retryLater: boolean }> {
  let submitted = 0;
  let needsReview = 0;

  for (const entry of entries) {
    if (entry.status !== 'queued') continue;
    try {
      await send(entry);
      await save({ ...entry, status: 'submitted', lastError: null });
      submitted += 1;
    } catch (issue) {
      const error = issue as { status?: unknown; message?: unknown };
      const status = typeof error.status === 'number' ? error.status : null;
      if (status === 401) return { submitted, needsReview, unauthorized: true, retryLater: false };
      if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        await save({
          ...entry,
          status: 'needs_review',
          lastError: typeof error.message === 'string' ? error.message : 'The server needs this pick reviewed.',
        });
        needsReview += 1;
        continue;
      }
      return { submitted, needsReview, unauthorized: false, retryLater: true };
    }
  }

  return { submitted, needsReview, unauthorized: false, retryLater: false };
}

export async function syncOfflineReceipts(
  entries: OfflineReceiptEntry[],
  send: (entry: OfflineReceiptEntry) => Promise<unknown>,
  save: (entry: OfflineReceiptEntry) => Promise<void>,
): Promise<{ submitted: number; needsReview: number; unauthorized: boolean; retryLater: boolean }> {
  let submitted = 0;
  let needsReview = 0;

  for (const entry of entries) {
    if (entry.status !== 'queued') continue;
    try {
      await send(entry);
      await save({ ...entry, status: 'submitted', lastError: null });
      submitted += 1;
    } catch (issue) {
      const error = issue as { status?: unknown; message?: unknown };
      const status = typeof error.status === 'number' ? error.status : null;
      if (status === 401) return { submitted, needsReview, unauthorized: true, retryLater: false };
      if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        await save({
          ...entry,
          status: 'needs_review',
          lastError: typeof error.message === 'string' ? error.message : 'The server needs this receipt reviewed.',
        });
        needsReview += 1;
        continue;
      }
      return { submitted, needsReview, unauthorized: false, retryLater: true };
    }
  }

  return { submitted, needsReview, unauthorized: false, retryLater: false };
}

export async function syncOfflinePutaways(
  entries: OfflinePutawayEntry[],
  send: (entry: OfflinePutawayEntry) => Promise<unknown>,
  save: (entry: OfflinePutawayEntry) => Promise<void>,
): Promise<{ submitted: number; needsReview: number; unauthorized: boolean; retryLater: boolean }> {
  let submitted = 0;
  let needsReview = 0;
  const orderedEntries = [...entries].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  for (const entry of orderedEntries) {
    if (entry.status !== 'queued') continue;
    try {
      await send(entry);
      await save({ ...entry, status: 'submitted', lastError: null });
      submitted += 1;
    } catch (issue) {
      const error = issue as { status?: unknown; message?: unknown };
      const status = typeof error.status === 'number' ? error.status : null;
      if (status === 401) return { submitted, needsReview, unauthorized: true, retryLater: false };
      if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        await save({ ...entry, status: 'needs_review', lastError: typeof error.message === 'string' ? error.message : 'The server needs this putaway reviewed.' });
        needsReview += 1;
        continue;
      }
      return { submitted, needsReview, unauthorized: false, retryLater: true };
    }
  }
  return { submitted, needsReview, unauthorized: false, retryLater: false };
}
