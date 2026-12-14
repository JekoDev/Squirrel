import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID, SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { SqliteInventoryMutationRepository } from '../apps/api/src/inventory-mutation-repository.ts';
import { SqliteCatalogRepository } from '../apps/api/src/catalog-repository.ts';

function demoReceivingTarget(db) {
  const product = db.prepare('SELECT id, sku FROM products WHERE tenant_id = ? AND sku = ?')
    .get(DEMO_TENANT_ID, 'MOSS-001');
  const location = db.prepare('SELECT id, code FROM locations WHERE tenant_id = ? AND code = ?')
    .get(DEMO_TENANT_ID, 'RCV-01');
  assert.ok(product);
  assert.ok(location);
  return { product, location };
}

function ensureQualityActor(db) {
  db.prepare(`INSERT OR IGNORE INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('qc-test-actor', ?, 'qc-test-actor', 'qc-test-actor', 'QC Test Actor', 'test-hash', 'operator', 1, ?)`)
    .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z');
}

function ensureOrderActor(db) {
  db.prepare(`INSERT OR IGNORE INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('demo-admin', ?, 'repo-admin', 'repo-admin', 'Repository Admin', 'test-hash', 'admin', 1, ?)`)
    .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z');
}

function addPicker(db, id, role, accessLevel = 'edit', active = 1) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 'test-hash', ?, ?, ?)`)
    .run(id, DEMO_TENANT_ID, id, id, `Picker ${id}`, role, active, '2026-12-03T00:00:00.000Z');
  db.prepare(`INSERT INTO user_warehouse_access
    (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
    VALUES (?, ?, 'warehouse-main', ?, ?, ?)`)
    .run(DEMO_TENANT_ID, id, accessLevel, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z');
}

test('pick assignment repository enforces warehouse eligibility, versions and audited state changes', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureOrderActor(db);
    addPicker(db, 'picker-operator', 'operator');
    addPicker(db, 'picker-manager', 'warehouse_manager');
    addPicker(db, 'picker-manager-view-only', 'warehouse_manager', 'view');
    addPicker(db, 'picker-view-only', 'operator', 'view');
    addPicker(db, 'picker-inactive', 'operator', 'edit', 0);
    const repository = new SqliteInventoryMutationRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey });
    const order = await repository.createOrder(context('pick-repository-order-create'), {
      customerName: 'Pick repository test', warehouseId: 'warehouse-main',
      lines: [{ sku: 'MOSS-001', quantity: '1' }],
    });
    const candidates = await repository.listPickAssignees(DEMO_TENANT_ID, 'warehouse-main');
    assert.deepEqual(candidates.map((candidate) => candidate.id), ['picker-manager', 'picker-operator', 'demo-admin']);
    assert.equal((await repository.listPickAssignees('another-tenant', 'warehouse-main')).length, 0);

    const task = db.prepare('SELECT id, version FROM order_pick_tasks WHERE tenant_id = ? AND order_id = ?')
      .get(DEMO_TENANT_ID, order.result.orderId);
    const assigned = await repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, order.result.orderId, {
      assignedUserId: 'picker-operator', expectedVersion: Number(task.version),
    });
    assert.equal(assigned.status, 'assigned');
    assert.equal(assigned.assignedUserId, 'picker-operator');
    assert.equal(assigned.assignedUserName, 'Picker picker-operator');
    assert.equal(assigned.version, Number(task.version) + 1);

    const noChange = await repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, order.result.orderId, {
      assignedUserId: 'picker-operator', expectedVersion: assigned.version,
    });
    assert.equal(noChange.version, assigned.version);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'orders.pick_task.assign'")
      .get(DEMO_TENANT_ID).count), 1);

    await assert.rejects(repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, order.result.orderId, {
      assignedUserId: null, expectedVersion: Number(task.version),
    }), (error) => error?.code === 'PICK_TASK_VERSION_CONFLICT');
    await assert.rejects(repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, order.result.orderId, {
      assignedUserId: 'picker-view-only', expectedVersion: assigned.version,
    }), (error) => error?.code === 'PICK_ASSIGNEE_NOT_ELIGIBLE');
    await assert.rejects(repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'picker-operator' }, order.result.orderId, {
      assignedUserId: null, expectedVersion: assigned.version,
    }), (error) => error?.code === 'FORBIDDEN');
    await assert.rejects(repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'picker-manager-view-only' }, order.result.orderId, {
      assignedUserId: null, expectedVersion: assigned.version,
    }), (error) => error?.code === 'WAREHOUSE_ACCESS_DENIED');
    await assert.rejects(repository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, 'missing-order', {
      assignedUserId: null, expectedVersion: assigned.version,
    }), (error) => error?.code === 'ORDER_NOT_FOUND');
  } finally {
    db.close();
  }
});

test('pick assignment rolls back task changes when the audit append fails', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureOrderActor(db);
    addPicker(db, 'picker-audit-test', 'operator');
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey });
    const normalRepository = new SqliteInventoryMutationRepository(db, new SqliteAuditEventRepository(db));
    const order = await normalRepository.createOrder(context('pick-audit-order-create'), {
      customerName: 'Pick audit rollback test', warehouseId: 'warehouse-main',
      lines: [{ sku: 'MOSS-001', quantity: '1' }],
    });
    const before = db.prepare('SELECT id, assigned_user_id, status, version FROM order_pick_tasks WHERE tenant_id = ? AND order_id = ?')
      .get(DEMO_TENANT_ID, order.result.orderId);
    const priorAuditCount = Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'orders.pick_task.assign'")
      .get(DEMO_TENANT_ID).count);
    const auditFailure = new Error('audit writer unavailable');
    const failingRepository = new SqliteInventoryMutationRepository(db, { append: async () => { throw auditFailure; } });

    await assert.rejects(failingRepository.assignPickTask({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, order.result.orderId, {
      assignedUserId: 'picker-audit-test', expectedVersion: Number(before.version),
    }), (error) => error === auditFailure);

    assert.deepEqual(db.prepare('SELECT id, assigned_user_id, status, version FROM order_pick_tasks WHERE tenant_id = ? AND order_id = ?')
      .get(DEMO_TENANT_ID, order.result.orderId), before);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'orders.pick_task.assign'")
      .get(DEMO_TENANT_ID).count), priorAuditCount);
  } finally {
    db.close();
  }
});

test('inventory movements cannot use a parent location that contains child locations', async () => {
  const db = createDatabase(':memory:');
  try {
    const catalog = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
    const parent = await catalog.createLocation(context, { code: 'MOVE-PARENT', name: 'Movement parent', kind: 'storage' });
    await catalog.createLocation(context, { code: 'MOVE-CHILD', name: 'Movement child', kind: 'storage', parentId: parent.id });
    const inventory = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    await assert.rejects(inventory.transfer({
      tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey: 'parent-location-transfer',
    }, {
      sku: 'MOSS-001', sourceLocationId: 'loc-receiving', sourceLocationScanCode: 'RCV-01', destinationLocationId: parent.id, quantity: '1',
    }), (error) => error?.code === 'LOCATION_NOT_LEAF');
  } finally {
    db.close();
  }
});

test('inventory mutation rolls back movement, lot, balance and idempotency when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureQualityActor(db);
    const { product, location } = demoReceivingTarget(db);
    const before = db.prepare(`SELECT on_hand_milli, reserved_milli FROM stock_balances
      WHERE tenant_id = ? AND product_id = ? AND location_id = ?`)
      .get(DEMO_TENANT_ID, product.id, location.id);
    const key = 'inventory-audit-failure-test';
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => { throw auditFailure; } });

    await assert.rejects(repository.receive({
      tenantId: DEMO_TENANT_ID, actorId: 'qc-test-actor', idempotencyKey: key,
    }, {
      sku: 'MOSS-001', locationId: location.id, locationScanCode: location.code, quantity: '1', lotCode: 'ROLLBACK-AUDIT',
    }), (error) => error === auditFailure);

    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM lots WHERE tenant_id = ? AND lot_code = ?')
      .get(DEMO_TENANT_ID, 'ROLLBACK-AUDIT').count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, key).count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM quality_inspections WHERE tenant_id = ? AND inventory_movement_id IN (SELECT id FROM inventory_movements WHERE idempotency_key = ?)')
      .get(DEMO_TENANT_ID, key).count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, key).count), 0);
    assert.deepEqual(db.prepare(`SELECT on_hand_milli, reserved_milli FROM stock_balances
      WHERE tenant_id = ? AND product_id = ? AND location_id = ?`)
      .get(DEMO_TENANT_ID, product.id, location.id), before);
  } finally {
    db.close();
  }
});

test('pending receipt stock cannot be transferred or reserved until quality accepts it', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureQualityActor(db);
    db.prepare(`INSERT INTO products (id, tenant_id, sku, name, category, uom, reorder_point_milli, active, version)
      VALUES ('product-qc-only', ?, 'QC-ONLY', 'QC-only item', 'Test', 'each', 0, 1, 1)`).run(DEMO_TENANT_ID);
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'qc-test-actor', idempotencyKey });
    const receipt = await repository.receive(context('repo-qc-receipt'), {
      sku: 'QC-ONLY', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'QC-ONLY-LOT',
    });
    assert.equal(receipt.result.qualityStatus, 'pending');

    await assert.rejects(repository.transfer(context('repo-qc-pending-transfer'), {
      sku: 'QC-ONLY', sourceLocationId: 'loc-receiving', sourceLocationScanCode: 'RCV-01', destinationLocationId: 'loc-a01', locationScanCode: 'A-01-01', quantity: '1',
    }), (error) => error?.code === 'INSUFFICIENT_AVAILABLE_STOCK');
    await assert.rejects(repository.createOrder(context('repo-qc-pending-order'), {
      customerName: 'QC Pending Shop', lines: [{ sku: 'QC-ONLY', quantity: '1' }],
    }), (error) => error?.code === 'INSUFFICIENT_AVAILABLE_STOCK');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM orders WHERE tenant_id = ? AND customer_name = ?')
      .get(DEMO_TENANT_ID, 'QC Pending Shop').count), 0);

    const accepted = await repository.inspectQuality(context('repo-qc-inspect'), receipt.result.qualityInspectionId, {
      acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Batch passed incoming checks', sourceLocationScanCode: 'RCV-01',
    });
    assert.equal(accepted.result.status, 'accepted');
    const putaway = await repository.transfer(context('repo-qc-putaway'), {
      sku: 'QC-ONLY', sourceLocationId: 'loc-receiving', sourceLocationScanCode: 'RCV-01', destinationLocationId: 'loc-a01', locationScanCode: 'A-01-01', quantity: '2',
    });
    assert.equal(putaway.result.quantity, '2');
    const order = await repository.createOrder(context('repo-qc-order-after-release'), {
      customerName: 'QC Accepted Shop', lines: [{ sku: 'QC-ONLY', quantity: '1' }],
    });
    assert.equal(order.result.reservations[0].quantity, '1');
  } finally {
    db.close();
  }
});

test('quality inspection decision and quarantine movement roll back together when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureQualityActor(db);
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'qc-test-actor', idempotencyKey });
    const normalRepository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const receipt = await normalRepository.receive(context('repo-qc-audit-receipt'), {
      sku: 'MOSS-001', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'QC-AUDIT-ROLLBACK',
    });
    const before = db.prepare(`SELECT on_hand_milli FROM stock_balances
      WHERE tenant_id = ? AND product_id = ? AND location_id = ?`)
      .get(DEMO_TENANT_ID, 'product-moss', 'loc-receiving');
    const auditFailure = new Error('audit writer unavailable');
    const failingRepository = new SqliteInventoryMutationRepository(db, { append: async () => { throw auditFailure; } });

    await assert.rejects(failingRepository.inspectQuality(context('repo-qc-audit-decision'), receipt.result.qualityInspectionId, {
      acceptedQuantity: '1', heldQuantity: '1', rejectedQuantity: '0',
      reason: 'One unit needs a second review', sourceLocationScanCode: 'RCV-01',
      quarantineLocationId: 'loc-quarantine', locationScanCode: 'QA-01',
    }), (error) => error === auditFailure);

    const inspection = db.prepare('SELECT status, pending_milli, accepted_milli, held_milli FROM quality_inspections WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, receipt.result.qualityInspectionId);
    assert.deepEqual({ ...inspection }, { status: 'pending', pending_milli: 2000, accepted_milli: 0, held_milli: 0 });
    assert.deepEqual(db.prepare(`SELECT on_hand_milli FROM stock_balances
      WHERE tenant_id = ? AND product_id = ? AND location_id = ?`).get(DEMO_TENANT_ID, 'product-moss', 'loc-receiving'), before);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(DEMO_TENANT_ID, 'repo-qc-audit-decision:quarantine').count), 0);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(DEMO_TENANT_ID, 'repo-qc-audit-decision').count), 0);
  } finally {
    db.close();
  }
});

test('putaway movement, task progress and idempotency roll back together when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureQualityActor(db);
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'qc-test-actor', idempotencyKey });
    const normalRepository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const receipt = await normalRepository.receive(context('repo-putaway-audit-receipt'), {
      sku: 'MOSS-001', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'PUTAWAY-AUDIT-ROLLBACK',
    });
    await normalRepository.inspectQuality(context('repo-putaway-audit-inspect'), receipt.result.qualityInspectionId, {
      acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Batch passed incoming checks', sourceLocationScanCode: 'RCV-01',
    });
    const task = (await normalRepository.listPutawayTasks(DEMO_TENANT_ID))[0];
    const auditFailure = new Error('audit writer unavailable');
    const failingRepository = new SqliteInventoryMutationRepository(db, { append: async () => { throw auditFailure; } });
    const beforeMovementCount = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count);

    await assert.rejects(failingRepository.completePutawayTask(context('repo-putaway-audit-complete'), task.id, {
      destinationLocationId: 'loc-a01', sourceLocationScanCode: 'RCV-01', locationScanCode: 'A-01-01', quantity: '1',
    }), (error) => error === auditFailure);

    const unchangedTask = (await normalRepository.listPutawayTasks(DEMO_TENANT_ID)).find((item) => item.id === task.id);
    assert.equal(unchangedTask.completed, '0');
    assert.equal(unchangedTask.remaining, '2');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), beforeMovementCount);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, 'repo-putaway-audit-complete').count), 0);
  } finally {
    db.close();
  }
});

test('putaway suggestions skip full capacity bins and movement commands reject over-capacity stock', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureQualityActor(db);
    const catalog = new SqliteCatalogRepository(db, { append: async () => {} });
    const actor = { tenantId: DEMO_TENANT_ID, actorId: 'qc-test-actor' };
    await catalog.createProduct(actor, {
      sku: 'CAPACITY-SKU', name: 'Capacity test item', category: 'Test', uom: 'each', reorderPoint: '0', unitVolumeCm3: 400,
    });
    const fullBin = await catalog.createLocation(actor, {
      code: 'CAP-FULL', name: 'Full capacity bin', kind: 'storage', capacityCm3: 800,
    });
    const roomBin = await catalog.createLocation(actor, {
      code: 'CAP-ROOM', name: 'Room capacity bin', kind: 'storage', capacityCm3: 1_200,
    });
    const inventory = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const context = (idempotencyKey) => ({ ...actor, idempotencyKey });

    const firstReceipt = await inventory.receive(context('capacity-receipt-one'), {
      sku: 'CAPACITY-SKU', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'CAPACITY-LOT-1',
    });
    await inventory.inspectQuality(context('capacity-inspect-one'), firstReceipt.result.qualityInspectionId, {
      acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Volume test passed', sourceLocationScanCode: 'RCV-01',
    });
    const firstTask = (await inventory.listPutawayTasks(DEMO_TENANT_ID))
      .find((task) => task.qualityInspectionId === firstReceipt.result.qualityInspectionId);
    assert.equal(firstTask.suggestedDestinationId, fullBin.id);
    await inventory.completePutawayTask(context('capacity-putaway-one'), firstTask.id, {
      destinationLocationId: fullBin.id, sourceLocationScanCode: 'RCV-01', locationScanCode: 'CAP-FULL', quantity: '2',
    });

    const secondReceipt = await inventory.receive(context('capacity-receipt-two'), {
      sku: 'CAPACITY-SKU', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '1', lotCode: 'CAPACITY-LOT-2',
    });
    await inventory.inspectQuality(context('capacity-inspect-two'), secondReceipt.result.qualityInspectionId, {
      acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Volume test passed', sourceLocationScanCode: 'RCV-01',
    });
    const secondTask = (await inventory.listPutawayTasks(DEMO_TENANT_ID))
      .find((task) => task.qualityInspectionId === secondReceipt.result.qualityInspectionId);
    assert.equal(secondTask.suggestedDestinationId, roomBin.id);
    await assert.rejects(inventory.completePutawayTask(context('capacity-putaway-overflow'), secondTask.id, {
      destinationLocationId: fullBin.id, sourceLocationScanCode: 'RCV-01', locationScanCode: 'CAP-FULL', quantity: '1',
    }), (error) => error?.code === 'LOCATION_CAPACITY_EXCEEDED');
    const completed = await inventory.completePutawayTask(context('capacity-putaway-two'), secondTask.id, {
      destinationLocationId: roomBin.id, sourceLocationScanCode: 'RCV-01', locationScanCode: 'CAP-ROOM', quantity: '1',
    });
    assert.equal(completed.result.task.status, 'completed');
  } finally {
    db.close();
  }
});

test('inventory mutation scopes product lookup and writes to the supplied tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    const tenantId = 'inventory-repository-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenantId, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    const { location } = demoReceivingTarget(db);
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });

    await assert.rejects(repository.receive({
      tenantId, actorId: 'other-tenant-admin', idempotencyKey: 'other-tenant-receipt',
    }, {
      sku: 'MOSS-001', locationId: location.id, locationScanCode: location.code, quantity: '1', lotCode: 'TENANT-ISOLATION',
    }), (error) => error?.code === 'PRODUCT_NOT_FOUND');

    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ? AND lot_id IN (SELECT id FROM lots WHERE lot_code = ?)')
      .get(DEMO_TENANT_ID, 'TENANT-ISOLATION').count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(tenantId, 'other-tenant-receipt').count), 0);
  } finally {
    db.close();
  }
});

test('order, pick and shipment commands replay without duplicating reservations or movements', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureOrderActor(db);
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const context = (key) => ({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey: key });
    const orderInput = { customerName: 'Repository Retry Shop', lines: [{ sku: 'MOSS-001', quantity: '1' }] };
    const created = await repository.createOrder(context('repo-order-create'), orderInput);
    const movementCount = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count);
    const orderReplay = await repository.createOrder(context('repo-order-create'), orderInput);
    assert.equal(orderReplay.replayed, true);
    assert.deepEqual(orderReplay.result, created.result);

    const sourceLocations = db.prepare(`SELECT DISTINCT locations.id, locations.code FROM reservations
      JOIN locations ON locations.tenant_id = reservations.tenant_id AND locations.id = reservations.location_id
      WHERE reservations.tenant_id = ? AND reservations.status = 'active'
        AND reservations.order_line_id IN (SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?)
        AND locations.kind IN ('storage', 'pick-face')`)
      .all(DEMO_TENANT_ID, DEMO_TENANT_ID, created.result.orderId);
    const destinationLocation = db.prepare(`SELECT id, code FROM locations WHERE tenant_id = ? AND warehouse_id = ?
      AND kind = 'shipping' AND active = 1 ORDER BY code LIMIT 1`)
      .get(DEMO_TENANT_ID, created.result.warehouseId);
    const pickInput = { orderId: created.result.orderId, lines: null, locationScans: [...sourceLocations, destinationLocation]
      .map((location) => ({ locationId: String(location.id), locationScanCode: String(location.code) })) };
    const picked = await repository.pickOrder(context('repo-order-pick'), pickInput);
    const pickedMovementCount = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count);
    const pickReplay = await repository.pickOrder(context('repo-order-pick'), pickInput);
    assert.equal(pickReplay.replayed, true);
    assert.deepEqual(pickReplay.result, picked.result);

    const lineId = String(db.prepare('SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?')
      .get(DEMO_TENANT_ID, created.result.orderId).id);
    const packed = await repository.packOrder(context('repo-order-pack'), {
      orderId: created.result.orderId, packageCode: 'REPOSITORY-P1', lines: [{ lineId, quantity: '1' }],
    });
    const packReplay = await repository.packOrder(context('repo-order-pack'), {
      orderId: created.result.orderId, packageCode: 'REPOSITORY-P1', lines: [{ lineId, quantity: '1' }],
    });
    assert.equal(packReplay.replayed, true);
    assert.deepEqual(packReplay.result, packed.result);

    const shipInput = { orderId: created.result.orderId, packageIds: [packed.result.id] };
    const shipped = await repository.shipOrder(context('repo-order-ship'), shipInput);
    const shipReplay = await repository.shipOrder(context('repo-order-ship'), shipInput);
    assert.equal(shipReplay.replayed, true);
    assert.deepEqual(shipReplay.result, shipped.result);
    assert.equal(shipped.result.status, 'shipped');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), pickedMovementCount + shipped.result.shipments.length);
    assert.ok(pickedMovementCount > movementCount);
  } finally {
    db.close();
  }
});

test('order reservation rolls back with its audit event when the audit writer fails', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureOrderActor(db);
    const reservedBefore = Number(db.prepare('SELECT COALESCE(SUM(reserved_milli), 0) AS quantity FROM stock_balances WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).quantity);
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => { throw auditFailure; } });

    await assert.rejects(repository.createOrder({
      tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey: 'repo-order-audit-failure',
    }, { customerName: 'Audit Rollback Shop', lines: [{ sku: 'MOSS-001', quantity: '1' }] }),
    (error) => error === auditFailure);

    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM orders WHERE tenant_id = ? AND customer_name = ?')
      .get(DEMO_TENANT_ID, 'Audit Rollback Shop').count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, 'repo-order-audit-failure').count), 0);
    assert.equal(Number(db.prepare('SELECT COALESCE(SUM(reserved_milli), 0) AS quantity FROM stock_balances WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).quantity), reservedBefore);
  } finally {
    db.close();
  }
});

test('fulfillment commands cannot pick or ship an order from another tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    ensureOrderActor(db);
    const tenantId = 'fulfillment-repository-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenantId, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const order = await repository.createOrder({
      tenantId: DEMO_TENANT_ID, actorId: 'demo-admin', idempotencyKey: 'repo-tenant-order-create',
    }, { customerName: 'Tenant Boundary Shop', lines: [{ sku: 'MOSS-001', quantity: '1' }] });

    await assert.rejects(repository.pickOrder({ tenantId, actorId: 'other-admin', idempotencyKey: 'repo-cross-tenant-pick' }, {
      orderId: order.result.orderId, lines: null,
    }), (error) => error?.code === 'ORDER_NOT_FOUND');
    await assert.rejects(repository.shipOrder({ tenantId, actorId: 'other-admin', idempotencyKey: 'repo-cross-tenant-ship' }, {
      orderId: order.result.orderId, packageIds: ['foreign-package-id'],
    }), (error) => error?.code === 'ORDER_NOT_FOUND');

    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM pick_confirmations pc
      JOIN order_lines ol ON ol.tenant_id = pc.tenant_id AND ol.id = pc.order_line_id
      WHERE ol.tenant_id = ? AND ol.order_id = ?`).get(DEMO_TENANT_ID, order.result.orderId).count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ?')
      .get(tenantId).count), 0);
  } finally {
    db.close();
  }
});
