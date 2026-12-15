import {editableTasks,stockWarehouses} from '../apps/web/src/offline-sync.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableOfflinePutawayTasks, createOfflineCountEntry, createOfflinePickEntry, createOfflinePutawayEntry, createOfflineReceiptEntry, syncOfflineCounts, syncOfflinePicks, syncOfflinePutaways, syncOfflineReceipts, toOfflinePickOrders, toOfflinePutawayTasks, toOfflineReceiptOrders } from '../apps/web/src/offline-sync.ts';
import { belongsToOfflineScope, hasUnsyncedOfflineActions, matchesOfflineScope } from '../apps/web/src/offline-scope.ts';

test('offline access requires the tab identity to match the origin-wide active scope', () => {
  const active = { tenantId: 'tenant-a', userId: 'user-a' };
  assert.equal(matchesOfflineScope(active, { tenantId: 'tenant-a', userId: 'user-a' }), true);
  assert.equal(matchesOfflineScope(active, { tenantId: 'tenant-a', userId: 'user-b' }), false);
  assert.equal(matchesOfflineScope(active, { tenantId: 'tenant-b', userId: 'user-a' }), false);
  assert.equal(matchesOfflineScope(null, active), false);
  assert.equal(matchesOfflineScope(active, undefined), false);
});

test('shared-device logout warning only covers unsynced actions and scopes queues by tenant/user', () => {
  const entries = [
    { tenantId: 'tenant-a', userId: 'user-a', status: 'submitted' },
    { tenantId: 'tenant-a', userId: 'user-a', status: 'queued' },
    { tenantId: 'tenant-b', userId: 'user-b', status: 'queued' },
  ];
  assert.equal(hasUnsyncedOfflineActions(entries), true);
  assert.equal(belongsToOfflineScope(entries[1], 'tenant-a', 'user-a'), true);
  assert.equal(belongsToOfflineScope(entries[2], 'tenant-a', 'user-a'), false);
  assert.equal(hasUnsyncedOfflineActions(entries.filter((entry) => belongsToOfflineScope(entry, 'tenant-a', 'user-a') && entry.status !== 'submitted')), true);
  assert.equal(hasUnsyncedOfflineActions(entries.filter((entry) => belongsToOfflineScope(entry, 'tenant-a', 'user-a') && entry.status === 'submitted')), false);
});

const count = {
  sku: 'MOSS-001', locationId: 'loc-a02', locationScanCode: 'A-02-01', lotId: 'lot-1',
  countedQuantity: '8', reason: 'Offline count', expectedBalanceVersion: 4,
};

const pickBody = {
  orderId: 'order-1',
  lines: [{ lineId: 'line-1', quantity: '2.000' }],
  locationScans: [{ locationId: 'bin-1', locationScanCode: 'A-01' }, { locationId: 'ship-1', locationScanCode: 'SHIP' }],
};

const pickOrder = (overrides = {}) => ({
  id: 'order-1', orderNumber: 'SO-1001', warehouseId: 'warehouse-1', warehouseCode: 'WH-A', status: 'reserved',
  customerName: 'Private Customer', pickDestinationId: 'ship-1', pickDestinationCode: 'SHIP',
  pickTask: { assignedUserId: 'user-1', status: 'assigned', version: 3 },
  lines: [{ id: 'line-1', sku: 'MOSS-001', name: 'Moss', reserved: '2.000', picked: '0.000', shipped: '0.000', pickSources: [{ locationId: 'bin-1', locationCode: 'A-01', remaining: '2.000' }] }],
  ...overrides,
});

test('offline cycle counts keep a stable tenant/user scoped idempotency identity', () => {
  const entry = createOfflineCountEntry({ tenantId: 'tenant a', userId: 'user-1', body: count, idempotencyKey: 'stable-key', createdAt: '2026-12-10T10:00:00.000Z' });
  assert.equal(entry.id, 'tenant%20a::user-1::stable-key');
  assert.equal(entry.body, count);
  assert.equal(entry.status, 'queued');
});

test('offline sync preserves conflicts for review and continues with later counts', async () => {
  const entries = [
    createOfflineCountEntry({ tenantId: 't', userId: 'u', body: count, idempotencyKey: 'stale' }),
    createOfflineCountEntry({ tenantId: 't', userId: 'u', body: count, idempotencyKey: 'valid' }),
  ];
  const saved = new Map();
  const attempted = [];
  const result = await syncOfflineCounts(entries, async (entry) => {
    attempted.push(entry.idempotencyKey);
    if (entry.idempotencyKey === 'stale') throw Object.assign(new Error('Balance changed.'), { status: 409 });
  }, async (entry) => saved.set(entry.idempotencyKey, entry));

  assert.equal(result.needsReview, 1);
  assert.equal(result.submitted, 1);
  assert.deepEqual(attempted, ['stale', 'valid']);
  assert.equal(saved.get('stale').status, 'needs_review');
  assert.equal(saved.get('valid').status, 'submitted');
});

test('offline sync keeps unconfirmed outcomes queued and stops after a network error', async () => {
  const entry = createOfflineCountEntry({ tenantId: 't', userId: 'u', body: count, idempotencyKey: 'pending' });
  const saved = [];
  const result = await syncOfflineCounts([entry], async () => { throw new TypeError('Failed to fetch'); }, async (value) => saved.push(value));
  assert.equal(result.retryLater, true);
  assert.equal(saved.length, 0);
  assert.equal(entry.status, 'queued');
});

test('offline sync leaves the queue intact when the server asks for sign-in', async () => {
  const entry = createOfflineCountEntry({ tenantId: 't', userId: 'u', body: count, idempotencyKey: 'auth' });
  const saved = [];
  const result = await syncOfflineCounts([entry], async () => { throw Object.assign(new Error('Sign in.'), { status: 401 }); }, async (value) => saved.push(value));
  assert.equal(result.unauthorized, true);
  assert.equal(saved.length, 0);
});

test('offline pick cache includes only open tasks assigned to this user and omits customer data', () => {
  const cached = toOfflinePickOrders([
    pickOrder(),
    pickOrder({ id: 'other-user', pickTask: { assignedUserId: 'user-2', status: 'assigned', version: 1 } }),
    pickOrder({ id: 'closed', pickTask: { assignedUserId: 'user-1', status: 'completed', version: 5 } }),
    pickOrder({id:'read-only',warehouseId:'warehouse-2'}),
    pickOrder({id:'removed',warehouseId:'warehouse-3'}),
  ], 'user-1',[{id:'warehouse-1',accessLevel:'edit'},{id:'warehouse-2',accessLevel:'view'}]);

  assert.equal(cached.length, 1);
  assert.equal(cached[0].id, 'order-1');
  assert.equal(cached[0].lines[0].toPick, '2.000');
  assert.equal('customerName' in cached[0], false);
});

test('cached warehouse work needs both current role and warehouse edit access',()=>{
  const sites=[{id:'warehouse-1',accessLevel:'edit'},{id:'warehouse-2',accessLevel:'view'}];
  for(const role of ['viewer',undefined,'unknown']){
    const effective=stockWarehouses(sites,role);
    assert.deepEqual(effective.map(w=>w.accessLevel),['view','view']);
    assert.deepEqual(toOfflinePickOrders([pickOrder()],'user-1',effective),[]);
    assert.deepEqual(editableTasks([{warehouseId:'warehouse-1'}],effective),[]);
  }
  for(const role of ['admin','operator','warehouse_manager']){
    const grants=stockWarehouses(sites,role);
    assert.deepEqual(editableTasks([{warehouseId:'warehouse-1'},{warehouseId:'warehouse-2'}],grants),[{warehouseId:'warehouse-1'}]);
  }
});

test('offline picks keep stable tenant/user scoped idempotency identity', () => {
  const entry = createOfflinePickEntry({ tenantId: 'tenant a', userId: 'user-1', orderNumber: 'SO-1001', warehouseCode: 'WH-A', body: pickBody, idempotencyKey: 'stable-pick', createdAt: '2026-12-10T10:00:00.000Z' });
  assert.equal(entry.id, 'tenant%20a::user-1::stable-pick');
  assert.equal(entry.body, pickBody);
  assert.equal(entry.status, 'queued');
});

test('offline pick sync marks stale picks for review and continues with later picks', async () => {
  const entryOptions = { tenantId: 't', userId: 'u', orderNumber: 'SO-1001', warehouseCode: 'WH-A', body: pickBody };
  const entries = [
    createOfflinePickEntry({ ...entryOptions, idempotencyKey: 'stale' }),
    createOfflinePickEntry({ ...entryOptions, idempotencyKey: 'valid' }),
  ];
  const saved = new Map();
  const attempted = [];
  const result = await syncOfflinePicks(entries, async (entry) => {
    attempted.push(entry.idempotencyKey);
    if (entry.idempotencyKey === 'stale') throw Object.assign(new Error('Pick sources changed.'), { status: 409 });
  }, async (entry) => saved.set(entry.idempotencyKey, entry));

  assert.equal(result.needsReview, 1);
  assert.equal(result.submitted, 1);
  assert.deepEqual(attempted, ['stale', 'valid']);
  assert.equal(saved.get('stale').status, 'needs_review');
  assert.equal(saved.get('valid').status, 'submitted');
});

test('offline pick sync preserves queued work after network errors and expired sessions', async () => {
  const create = (key) => createOfflinePickEntry({ tenantId: 't', userId: 'u', orderNumber: 'SO-1001', warehouseCode: 'WH-A', body: pickBody, idempotencyKey: key });
  const saved = [];
  const network = await syncOfflinePicks([create('network')], async () => { throw new TypeError('Failed to fetch'); }, async (entry) => saved.push(entry));
  const unauthorized = await syncOfflinePicks([create('auth')], async () => { throw Object.assign(new Error('Sign in.'), { status: 401 }); }, async (entry) => saved.push(entry));

  assert.equal(network.retryLater, true);
  assert.equal(unauthorized.unauthorized, true);
  assert.equal(saved.length, 0);
});

const receiptBody = {
  orderId: 'po-1', lineId: 'po-line-1', locationId: 'receiving-1', locationScanCode: 'RECV-01',
  quantity: '2.000', lotCode: 'LOT-42', barcode: '0123456789',
};

test('offline receipt cache includes only open lines in editable warehouses and omits supplier data', () => {
  const cached = toOfflineReceiptOrders([
    { id: 'po-1', orderNumber: 'PO-1001', warehouseId: 'warehouse-1', warehouseCode: 'WH-A', status: 'open', supplierName: 'Private Supplier', lines: [
      { id: 'po-line-1', productId: 'product-1', sku: 'MOSS-001', name: 'Moss', uom: 'ea', outstanding: '4.000' },
      { id: 'received-line', productId: 'product-1', sku: 'MOSS-001', name: 'Moss', uom: 'ea', outstanding: '0.000' },
    ] },
    { id: 'view-only', orderNumber: 'PO-1002', warehouseId: 'warehouse-2', warehouseCode: 'WH-B', status: 'open', lines: [{ id: 'line-2', productId: 'product-1', sku: 'MOSS-001', name: 'Moss', uom: 'ea', outstanding: '1.000' }] },
    { id: 'cancelled', orderNumber: 'PO-1003', warehouseId: 'warehouse-1', warehouseCode: 'WH-A', status: 'cancelled', lines: [{ id: 'line-3', productId: 'product-1', sku: 'MOSS-001', name: 'Moss', uom: 'ea', outstanding: '1.000' }] },
  ], [
    { id: 'receiving-1', code: 'RECV-01', kind: 'receiving', warehouseId: 'warehouse-1' },
    { id: 'storage-1', code: 'A-01', kind: 'storage', warehouseId: 'warehouse-1' },
  ], [{ id: 'warehouse-1', accessLevel: 'edit' }, { id: 'warehouse-2', accessLevel: 'view' }], [
    { id: 'product-1', sku: 'MOSS-001', barcode: '0123456789' },
  ]);

  assert.equal(cached.length, 1);
  assert.equal(cached[0].lines.length, 1);
  assert.equal(cached[0].lines[0].barcode, '0123456789');
  assert.deepEqual(cached[0].receivingLocations, [{ id: 'receiving-1', code: 'RECV-01' }]);
  assert.equal('supplierName' in cached[0], false);
});

test('offline receipts keep stable tenant/user scoped idempotency identity', () => {
  const entry = createOfflineReceiptEntry({ tenantId: 'tenant a', userId: 'user-1', orderNumber: 'PO-1001', warehouseCode: 'WH-A', sku: 'MOSS-001', body: receiptBody, idempotencyKey: 'stable-receipt', createdAt: '2026-12-10T10:00:00.000Z' });
  assert.equal(entry.id, 'tenant%20a::user-1::stable-receipt');
  assert.equal(entry.body, receiptBody);
  assert.equal(entry.status, 'queued');
});

test('offline receipt sync keeps conflicts for review and retries network failures', async () => {
  const create = (key) => createOfflineReceiptEntry({ tenantId: 't', userId: 'u', orderNumber: 'PO-1001', warehouseCode: 'WH-A', sku: 'MOSS-001', body: receiptBody, idempotencyKey: key });
  const saved = new Map();
  const result = await syncOfflineReceipts([create('stale'), create('valid')], async (entry) => {
    if (entry.idempotencyKey === 'stale') throw Object.assign(new Error('Purchase order quantity changed.'), { status: 409 });
  }, async (entry) => saved.set(entry.idempotencyKey, entry));

  assert.equal(result.needsReview, 1);
  assert.equal(result.submitted, 1);
  assert.equal(saved.get('stale').status, 'needs_review');
  assert.equal(saved.get('valid').status, 'submitted');

  const network = await syncOfflineReceipts([create('network')], async () => { throw new TypeError('Failed to fetch'); }, async () => {});
  const unauthorized = await syncOfflineReceipts([create('auth')], async () => { throw Object.assign(new Error('Sign in.'), { status: 401 }); }, async () => {});
  assert.equal(network.retryLater, true);
  assert.equal(unauthorized.unauthorized, true);
});

const putawayTask = (overrides = {}) => ({
  id: 'putaway-1', qualityInspectionId: 'inspection-1', sku: 'MOSS-001', productName: 'Moss', lotCode: 'LOT-42',
  expiryDate: null, expired: false, sourceLocationId: 'receiving-1', sourceLocation: 'Receiving · RECV-01',
  suggestedDestinationId: 'storage-1', suggestedDestination: 'A-01', remaining: '2.000', serialNumbers: [], status: 'open',
  ...overrides,
});

const putawayLocations = [
  { id: 'receiving-1', code: 'RECV-01', name: 'Receiving', kind: 'receiving', warehouseId: 'warehouse-1' },
  { id: 'storage-1', code: 'A-01', name: 'Storage A-01', kind: 'storage', warehouseId: 'warehouse-1' },
  { id: 'pick-face-1', code: 'P-01', name: 'Pick face P-01', kind: 'pick-face', warehouseId: 'warehouse-1' },
  { id: 'quarantine-1', code: 'Q-01', name: 'Quarantine', kind: 'quarantine', warehouseId: 'warehouse-1' },
  { id: 'storage-2', code: 'B-01', name: 'Other warehouse', kind: 'storage', warehouseId: 'warehouse-2' },
];

test('offline putaway cache keeps only open editable tasks and same-warehouse allowed destinations', () => {
  const cached = toOfflinePutawayTasks([
    putawayTask(),
    putawayTask({ id: 'completed', status: 'completed' }),
    putawayTask({ id: 'view-only', sourceLocationId: 'receiving-2' }),
    putawayTask({ id: 'expired', expired: true }),
  ], [
    ...putawayLocations,
    { id: 'receiving-2', code: 'RECV-B', name: 'Receiving B', kind: 'receiving', warehouseId: 'warehouse-2' },
  ], [
    { id: 'warehouse-1', code: 'WH-A', accessLevel: 'edit' },
    { id: 'warehouse-2', code: 'WH-B', accessLevel: 'view' },
  ]);

  assert.deepEqual(cached.map((task) => task.id), ['putaway-1', 'expired']);
  assert.equal(cached[0].warehouseCode, 'WH-A');
  assert.equal(cached[0].sourceLocationCode, 'RECV-01');
  assert.deepEqual(cached[0].destinations.map((destination) => destination.id), ['storage-1', 'pick-face-1']);
  assert.deepEqual(cached[1].destinations.map((destination) => destination.id), ['quarantine-1']);
});

const putawayBody = {
  destinationLocationId: 'storage-1', sourceLocationScanCode: 'RECV-01', locationScanCode: 'A-01', quantity: '2.000',
};

test('offline putaway entries keep a stable tenant/user scoped idempotency identity', () => {
  const entry = createOfflinePutawayEntry({ tenantId: 'tenant a', userId: 'user-1', taskId: 'putaway-1', sku: 'MOSS-001', lotCode: 'LOT-42', warehouseCode: 'WH-A', body: putawayBody, idempotencyKey: 'stable-putaway', createdAt: '2026-12-10T10:00:00.000Z' });
  assert.equal(entry.id, 'tenant%20a::user-1::stable-putaway');
  assert.equal(entry.taskId, 'putaway-1');
  assert.equal(entry.body, putawayBody);
  assert.equal(entry.status, 'queued');
});

test('offline putaway availability subtracts queued partial quantities and serial identities', () => {
  const task = toOfflinePutawayTasks([
    putawayTask({ remaining: '5.000' }),
    putawayTask({ id: 'serial-putaway', remaining: '3.000', serialNumbers: ['SN-1', 'SN-2', 'SN-3'] }),
  ], putawayLocations, [{ id: 'warehouse-1', code: 'WH-A', accessLevel: 'edit' }]);
  const entry = (taskId, quantity, idempotencyKey, serialNumbers, status = 'queued') => ({
    ...createOfflinePutawayEntry({ tenantId: 't', userId: 'u', taskId, sku: 'MOSS-001', lotCode: 'LOT-42', warehouseCode: 'WH-A', body: { ...putawayBody, quantity, ...(serialNumbers ? { serialNumbers } : {}) }, idempotencyKey }),
    status,
  });

  const available = availableOfflinePutawayTasks(task, [
    entry('putaway-1', '1.250', 'partial-a'),
    entry('putaway-1', '0.750', 'partial-b', undefined, 'submitted'),
    entry('serial-putaway', '1.000', 'serial-a', ['SN-1']),
    entry('serial-putaway', '1.000', 'needs-review', ['SN-2'], 'needs_review'),
  ]);

  assert.equal(available.find((item) => item.id === 'putaway-1').remaining, '3.000');
  assert.equal(available.find((item) => item.id === 'serial-putaway').remaining, '2.000');
  assert.deepEqual(available.find((item) => item.id === 'serial-putaway').serialNumbers, ['SN-2', 'SN-3']);
  assert.equal(availableOfflinePutawayTasks(task, [entry('putaway-1', '5.000', 'complete')]).some((item) => item.id === 'putaway-1'), false);
});

test('offline putaway sync sends multiple partials in creation order', async () => {
  const create = (key, quantity, createdAt) => createOfflinePutawayEntry({ tenantId: 't', userId: 'u', taskId: 'putaway-1', sku: 'MOSS-001', lotCode: 'LOT-42', warehouseCode: 'WH-A', body: { ...putawayBody, quantity }, idempotencyKey: key, createdAt });
  const sent = [];
  await syncOfflinePutaways([
    create('later', '0.750', '2026-12-11T10:01:00.000Z'),
    create('earlier', '1.250', '2026-12-11T10:00:00.000Z'),
  ], async (entry) => sent.push(entry.idempotencyKey), async () => {});
  assert.deepEqual(sent, ['earlier', 'later']);
});

test('offline putaway sync keeps conflicts for review and leaves network/auth outcomes queued', async () => {
  const create = (key) => createOfflinePutawayEntry({ tenantId: 't', userId: 'u', taskId: 'putaway-1', sku: 'MOSS-001', lotCode: 'LOT-42', warehouseCode: 'WH-A', body: putawayBody, idempotencyKey: key });
  const saved = new Map();
  const attempted = [];
  const result = await syncOfflinePutaways([create('stale'), create('valid')], async (entry) => {
    attempted.push(entry.idempotencyKey);
    if (entry.idempotencyKey === 'stale') throw Object.assign(new Error('Task or quantity changed.'), { status: 409 });
  }, async (entry) => saved.set(entry.idempotencyKey, entry));

  assert.equal(result.needsReview, 1);
  assert.equal(result.submitted, 1);
  assert.deepEqual(attempted, ['stale', 'valid']);
  assert.equal(saved.get('stale').status, 'needs_review');
  assert.equal(saved.get('valid').status, 'submitted');

  const network = await syncOfflinePutaways([create('network')], async () => { throw new TypeError('Failed to fetch'); }, async () => {});
  const unauthorized = await syncOfflinePutaways([create('auth')], async () => { throw Object.assign(new Error('Sign in.'), { status: 401 }); }, async () => {});
  assert.equal(network.retryLater, true);
  assert.equal(unauthorized.unauthorized, true);
});
