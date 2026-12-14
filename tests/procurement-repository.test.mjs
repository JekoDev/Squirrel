import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID, migrateAdvanceShipmentNotices, migratePurchaseOrderDiscrepancies, migratePurchaseOrderDiscrepancyResolutionAction, SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { SqliteProcurementRepository } from '../apps/api/src/procurement-repository.ts';
import { SqliteProductSupplierRepository } from '../apps/api/src/product-supplier-repository.ts';

function addUser(db, tenantId, id) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 'test-hash', 'admin', 1, ?)`)
    .run(id, tenantId, id, id, id, '2026-12-03T00:00:00.000Z');
}

test('procurement repository creates idempotent suppliers and tenant-scoped multi-line purchase orders', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-admin', idempotencyKey });
    const supplierInput = { name: '  Fern & Finch Supply  ', email: 'BUYING@EXAMPLE.TEST', phone: '555-0101' };
    const supplier = await repository.createSupplier(context('supplier-create-0001'), supplierInput);
    assert.equal(supplier.replayed, false);
    assert.equal(supplier.result.name, 'Fern & Finch Supply');
    assert.equal(supplier.result.email, 'buying@example.test');
    const supplierReplay = await repository.createSupplier(context('supplier-create-0001'), supplierInput);
    assert.equal(supplierReplay.replayed, true);
    assert.deepEqual(supplierReplay.result, supplier.result);

    const orderInput = {
      supplierId: supplier.result.id,
      expectedDate: '2026-12-20',
      lines: [{ sku: 'MOSS-001', quantity: '4.5' }, { sku: 'SPROUT-024', quantity: '2' }],
    };
    const order = await repository.createPurchaseOrder(context('purchase-create-0001'), orderInput);
    assert.equal(order.result.status, 'open');
    assert.equal(order.result.supplierName, 'Fern & Finch Supply');
    assert.equal(order.result.expectedDate, '2026-12-20');
    assert.deepEqual(order.result.lines.map(({ sku, ordered, received, outstanding }) => ({ sku, ordered, received, outstanding })), [
      { sku: 'MOSS-001', ordered: '4.5', received: '0', outstanding: '4.5' },
      { sku: 'SPROUT-024', ordered: '2', received: '0', outstanding: '2' },
    ]);
    const orderReplay = await repository.createPurchaseOrder(context('purchase-create-0001'), orderInput);
    assert.equal(orderReplay.replayed, true);
    assert.deepEqual(orderReplay.result, order.result);

    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('other-procurement-tenant', 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    addUser(db, 'other-procurement-tenant', 'other-procurement-admin');
    assert.deepEqual(await repository.listSuppliers('other-procurement-tenant'), []);
    assert.deepEqual(await repository.listPurchaseOrders('other-procurement-tenant'), []);
    await assert.rejects(repository.createPurchaseOrder({
      tenantId: 'other-procurement-tenant', actorId: 'other-procurement-admin', idempotencyKey: 'cross-tenant-po-0001',
    }, orderInput), (error) => error?.code === 'SUPPLIER_NOT_FOUND');
  } finally {
    db.close();
  }
});

test('product supplier offers are versioned, audited and enforced on purchase orders with immutable line snapshots', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'supplier-offer-admin');
    const audit = new SqliteAuditEventRepository(db);
    const procurement = new SqliteProcurementRepository(db, audit);
    const suppliers = new SqliteProductSupplierRepository(db, audit);
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'supplier-offer-admin', idempotencyKey });
    const firstSupplier = await procurement.createSupplier(context('offer-supplier-create-1'), { name: 'Preferred Moss Supply' });
    const secondSupplier = await procurement.createSupplier(context('offer-supplier-create-2'), { name: 'Alternate Moss Supply' });
    const unrelatedSupplier = await procurement.createSupplier(context('offer-supplier-create-3'), { name: 'Unlinked Moss Supply' });
    const product = db.prepare('SELECT id, version FROM products WHERE tenant_id = ? AND sku = ?').get(DEMO_TENANT_ID, 'MOSS-001');
    const offers = await suppliers.replace({ tenantId: DEMO_TENANT_ID, actorId: 'supplier-offer-admin' }, product.id, product.version, [
      { supplierId: firstSupplier.result.id, supplierSku: 'MOSS-BOX', unitCost: '2.25', currencyCode: 'EUR', orderMultiple: '3', minimumOrderQuantity: '5', leadTimeDays: 4, preferred: true },
      { supplierId: secondSupplier.result.id, supplierSku: 'MOSS-EACH', unitCost: '2.10', currencyCode: 'EUR', orderMultiple: '1', minimumOrderQuantity: '1' },
    ]);
    assert.equal(offers.productVersion, product.version + 1);
    assert.equal(offers.suppliers.length, 2);
    assert.equal(offers.suppliers.find((offer) => offer.preferred).supplierName, 'Preferred Moss Supply');
    assert.equal((await suppliers.listForProduct(DEMO_TENANT_ID, product.id)).length, 2);
    await assert.rejects(suppliers.replace({ tenantId: DEMO_TENANT_ID, actorId: 'supplier-offer-admin' }, product.id, product.version, []),
      (error) => error?.code === 'PRODUCT_VERSION_CONFLICT');

    await assert.rejects(procurement.createPurchaseOrder(context('offer-po-below-minimum'), {
      supplierId: firstSupplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '3' }],
    }), (error) => error?.code === 'SUPPLIER_ORDER_QUANTITY_INVALID');
    await assert.rejects(procurement.createPurchaseOrder(context('offer-po-not-multiple'), {
      supplierId: firstSupplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '5' }],
    }), (error) => error?.code === 'SUPPLIER_ORDER_QUANTITY_INVALID');
    await assert.rejects(procurement.createPurchaseOrder(context('offer-po-wrong-supplier'), {
      supplierId: unrelatedSupplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '6' }],
    }), (error) => error?.code === 'PRODUCT_SUPPLIER_REQUIRED');

    const order = await procurement.createPurchaseOrder(context('offer-po-valid-0001'), {
      supplierId: firstSupplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '6' }],
    });
    const originalSnapshot = db.prepare(`SELECT supplier_sku_snapshot, supplier_unit_cost_minor, supplier_currency_code
      FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ?`).get(DEMO_TENANT_ID, order.result.id);
    assert.deepEqual({ ...originalSnapshot }, {
      supplier_sku_snapshot: 'MOSS-BOX', supplier_unit_cost_minor: 225, supplier_currency_code: 'EUR',
    });

    const changedOffers = await suppliers.replace({ tenantId: DEMO_TENANT_ID, actorId: 'supplier-offer-admin' }, product.id, offers.productVersion, [
      { supplierId: firstSupplier.result.id, supplierSku: 'MOSS-BOX-V2', unitCost: '3.75', currencyCode: 'EUR', orderMultiple: '3', minimumOrderQuantity: '5', preferred: true },
      { supplierId: secondSupplier.result.id, supplierSku: 'MOSS-EACH', unitCost: '2.10', currencyCode: 'EUR', orderMultiple: '1', minimumOrderQuantity: '1' },
    ]);
    const orderLine = order.result.lines[0];
    db.prepare(`UPDATE purchase_order_lines SET received_milli = 1000 WHERE tenant_id = ? AND purchase_order_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, order.result.id, orderLine.id);
    db.prepare(`UPDATE purchase_orders SET status = 'partially_received' WHERE tenant_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, order.result.id);
    await procurement.updatePurchaseOrder(context('offer-po-edit-partial'), order.result.id, {
      expectedVersion: 1, lines: [{ lineId: orderLine.id, sku: 'MOSS-001', quantity: '9' }],
    });
    const preservedSnapshot = db.prepare(`SELECT supplier_sku_snapshot, supplier_unit_cost_minor, supplier_currency_code
      FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ?`).get(DEMO_TENANT_ID, order.result.id);
    assert.deepEqual({ ...preservedSnapshot }, { ...originalSnapshot }, 'received PO lines preserve the supplier terms captured at creation');

    const nextOrder = await procurement.createPurchaseOrder(context('offer-po-valid-0002'), {
      supplierId: firstSupplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '6' }],
    });
    const nextSnapshot = db.prepare(`SELECT supplier_sku_snapshot, supplier_unit_cost_minor, supplier_currency_code
      FROM purchase_order_lines WHERE tenant_id = ? AND purchase_order_id = ?`).get(DEMO_TENANT_ID, nextOrder.result.id);
    assert.deepEqual({ ...nextSnapshot }, {
      supplier_sku_snapshot: 'MOSS-BOX-V2', supplier_unit_cost_minor: 375, supplier_currency_code: 'EUR',
    });
    assert.equal(changedOffers.productVersion, offers.productVersion + 1);
    const auditRecord = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'catalog.product.suppliers.update' AND resource_id = ?`)
      .get(DEMO_TENANT_ID, product.id);
    assert.ok(auditRecord);
    assert.equal(JSON.parse(auditRecord.details_json).after.length, 2);
  } finally {
    db.close();
  }
});

test('procurement repository rolls supplier creation back when asynchronous audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-audit-admin');
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteProcurementRepository(db, { append: async () => { throw auditFailure; } });
    await assert.rejects(repository.createSupplier({
      tenantId: DEMO_TENANT_ID, actorId: 'procurement-audit-admin', idempotencyKey: 'supplier-audit-0001',
    }, { name: 'Rollback supplier' }), (error) => error === auditFailure);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM suppliers WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, 'supplier-audit-0001').count), 0);
  } finally {
    db.close();
  }
});

test('purchase-order edits replace unreceived lines atomically, version-check and replay idempotently', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-edit-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-edit-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('edit-supplier-create'), { name: 'Original Edit Supplier' });
    const replacementSupplier = await repository.createSupplier(context('edit-supplier-create-2'), { name: 'Replacement Edit Supplier' });
    const order = await repository.createPurchaseOrder(context('edit-po-create'), {
      supplierId: supplier.result.id, expectedDate: '2026-12-20',
      lines: [{ sku: 'MOSS-001', quantity: '4' }, { sku: 'SPROUT-024', quantity: '2' }],
    });
    const [originalLine] = order.result.lines;
    const input = {
      expectedVersion: 1, supplierId: replacementSupplier.result.id, expectedDate: null,
      lines: [{ lineId: originalLine.id, sku: 'MOSS-001', quantity: '5' }, { sku: 'SPROUT-024', quantity: '3' }],
    };
    const updated = await repository.updatePurchaseOrder(context('edit-po-command'), order.result.id, input);
    assert.equal(updated.replayed, false);
    assert.equal(updated.result.version, 2);
    assert.equal(updated.result.status, 'open');
    assert.equal(updated.result.supplierId, replacementSupplier.result.id);
    assert.equal(updated.result.expectedDate, null);
    assert.deepEqual(updated.result.lines.map(({ sku, ordered, received, outstanding }) => ({ sku, ordered, received, outstanding })), [
      { sku: 'MOSS-001', ordered: '5', received: '0', outstanding: '5' },
      { sku: 'SPROUT-024', ordered: '3', received: '0', outstanding: '3' },
    ]);
    const replay = await repository.updatePurchaseOrder(context('edit-po-command'), order.result.id, input);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.result, updated.result);
    await assert.rejects(repository.updatePurchaseOrder(context('edit-po-stale'), order.result.id, input),
      (error) => error?.code === 'PURCHASE_ORDER_VERSION_CONFLICT');
    const audit = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action = 'procurement.purchase_order.update'`).get(DEMO_TENANT_ID, order.result.id);
    assert.deepEqual(JSON.parse(audit.details_json).before.lines.map(({ sku }) => sku), ['MOSS-001', 'SPROUT-024']);
    assert.deepEqual(JSON.parse(audit.details_json).after.lines.map(({ sku }) => sku), ['MOSS-001', 'SPROUT-024']);
  } finally {
    db.close();
  }
});

test('purchase-order edits preserve received lines and prevent reducing or reassigning received quantities', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-edit-partial-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-edit-partial-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('partial-edit-supplier'), { name: 'Partial Edit Supplier' });
    const order = await repository.createPurchaseOrder(context('partial-edit-po-create'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '4' }, { sku: 'SPROUT-024', quantity: '2' }],
    });
    const [receivedLine, unusedLine] = order.result.lines;
    db.prepare('UPDATE purchase_order_lines SET received_milli = 1500 WHERE tenant_id = ? AND id = ?')
      .run(DEMO_TENANT_ID, receivedLine.id);
    db.prepare(`UPDATE purchase_orders SET status = 'partially_received' WHERE tenant_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, order.result.id);

    const updated = await repository.updatePurchaseOrder(context('partial-edit-command'), order.result.id, {
      expectedVersion: 1,
      lines: [{ lineId: receivedLine.id, sku: 'MOSS-001', quantity: '2' }, { sku: 'SPROUT-024', quantity: '1' }],
    });
    assert.equal(updated.result.status, 'partially_received');
    assert.equal(updated.result.lines[0].id, receivedLine.id);
    assert.deepEqual(updated.result.lines.map(({ sku, ordered, received, outstanding }) => ({ sku, ordered, received, outstanding })), [
      { sku: 'MOSS-001', ordered: '2', received: '1.5', outstanding: '0.5' },
      { sku: 'SPROUT-024', ordered: '1', received: '0', outstanding: '1' },
    ]);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM purchase_order_lines WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, unusedLine.id).count), 0);

    await assert.rejects(repository.updatePurchaseOrder(context('partial-edit-sku-change'), order.result.id, {
      expectedVersion: 2, lines: [{ lineId: receivedLine.id, sku: 'SPROUT-024', quantity: '2' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_RECEIVED_LINE_LOCKED');
    await assert.rejects(repository.updatePurchaseOrder(context('partial-edit-reduce'), order.result.id, {
      expectedVersion: 2, lines: [{ lineId: receivedLine.id, sku: 'MOSS-001', quantity: '1' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED');
    await assert.rejects(repository.updatePurchaseOrder(context('partial-edit-remove'), order.result.id, {
      expectedVersion: 2, lines: [{ sku: 'SPROUT-024', quantity: '1' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_RECEIVED_LINE_REQUIRED');
  } finally {
    db.close();
  }
});

test('purchase-order edits roll back header, line and idempotency changes when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-edit-audit-admin');
    const working = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-edit-audit-admin', idempotencyKey });
    const supplier = await working.createSupplier(context('edit-audit-supplier'), { name: 'Edit Audit Supplier' });
    const order = await working.createPurchaseOrder(context('edit-audit-po-create'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '2' }],
    });
    const auditFailure = new Error('audit writer unavailable');
    const failing = new SqliteProcurementRepository(db, { append: async () => { throw auditFailure; } });
    await assert.rejects(failing.updatePurchaseOrder(context('edit-audit-po-update'), order.result.id, {
      expectedVersion: 1, lines: [{ lineId: order.result.lines[0].id, sku: 'MOSS-001', quantity: '5' }],
    }), (error) => error === auditFailure);
    const storedOrder = db.prepare('SELECT version FROM purchase_orders WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, order.result.id);
    const storedLine = db.prepare('SELECT ordered_milli FROM purchase_order_lines WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, order.result.lines[0].id);
    assert.equal(Number(storedOrder.version), 1);
    assert.equal(Number(storedLine.ordered_milli), 2000);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM idempotency_records
      WHERE tenant_id = ? AND idempotency_key = 'edit-audit-po-update'`).get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});

test('purchase-order cancellation is idempotent, audited and preserves received quantities', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-cancel-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-cancel-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('cancel-supplier-create'), { name: 'Cancellation Supply' });
    const order = await repository.createPurchaseOrder(context('cancel-po-create'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '4' }],
    });
    const line = order.result.lines[0];
    db.prepare(`UPDATE purchase_order_lines SET received_milli = 1500 WHERE tenant_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, line.id);
    db.prepare(`UPDATE purchase_orders SET status = 'partially_received' WHERE tenant_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, order.result.id);

    const cancelled = await repository.cancelPurchaseOrder(context('cancel-po-command'), order.result.id, order.result.version);
    assert.equal(cancelled.replayed, false);
    assert.equal(cancelled.result.status, 'cancelled');
    assert.deepEqual(cancelled.result.lines.map(({ ordered, received, outstanding }) => ({ ordered, received, outstanding })), [
      { ordered: '4', received: '1.5', outstanding: '2.5' },
    ]);
    const replay = await repository.cancelPurchaseOrder(context('cancel-po-command'), order.result.id, order.result.version);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.result, cancelled.result);
    await assert.rejects(repository.cancelPurchaseOrder(context('cancel-po-another-key'), order.result.id, order.result.version),
      (error) => error?.code === 'PURCHASE_ORDER_CANCELLED');

    const stored = db.prepare(`SELECT status, cancelled_at, version FROM purchase_orders WHERE tenant_id = ? AND id = ?`)
      .get(DEMO_TENANT_ID, order.result.id);
    assert.equal(stored.status, 'partially_received', 'cancellation is recorded separately from physical receipt status');
    assert.ok(stored.cancelled_at);
    assert.equal(Number(stored.version), 2);
    const audit = db.prepare(`SELECT action, details_json FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action = 'procurement.purchase_order.cancel'`).get(DEMO_TENANT_ID, order.result.id);
    assert.equal(audit.action, 'procurement.purchase_order.cancel');
    assert.deepEqual(JSON.parse(audit.details_json).preservedReceived, [{ sku: 'MOSS-001', quantity: '1.5' }]);
    assert.deepEqual(JSON.parse(audit.details_json).cancelledOutstanding, [{ sku: 'MOSS-001', quantity: '2.5' }]);
  } finally {
    db.close();
  }
});

test('purchase-order cancellation rolls back if audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'procurement-cancel-audit-admin');
    const working = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'procurement-cancel-audit-admin', idempotencyKey });
    const supplier = await working.createSupplier(context('cancel-audit-supplier'), { name: 'Audit Rollback Supply' });
    const order = await working.createPurchaseOrder(context('cancel-audit-po-create'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
    });
    const auditFailure = new Error('audit writer unavailable');
    const failing = new SqliteProcurementRepository(db, { append: async () => { throw auditFailure; } });
    await assert.rejects(failing.cancelPurchaseOrder(context('cancel-audit-po-cancel'), order.result.id, order.result.version),
      (error) => error === auditFailure);
    const stored = db.prepare(`SELECT cancelled_at FROM purchase_orders WHERE tenant_id = ? AND id = ?`)
      .get(DEMO_TENANT_ID, order.result.id);
    assert.equal(stored.cancelled_at, null);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM idempotency_records
      WHERE tenant_id = ? AND idempotency_key = 'cancel-audit-po-cancel'`).get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});

test('purchase-order discrepancies snapshot receipt variance without changing inventory and resolve with an audited version guard', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'discrepancy-admin');
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('other-discrepancy-tenant', 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    addUser(db, 'other-discrepancy-tenant', 'other-discrepancy-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'discrepancy-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('discrepancy-supplier'), { name: 'Discrepancy Supply' });
    const order = await repository.createPurchaseOrder(context('discrepancy-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '4' }],
    });
    const line = order.result.lines[0];
    db.prepare('UPDATE purchase_order_lines SET received_milli = 1500 WHERE tenant_id = ? AND id = ?')
      .run(DEMO_TENANT_ID, line.id);
    db.prepare(`UPDATE purchase_orders SET status = 'partially_received' WHERE tenant_id = ? AND id = ?`)
      .run(DEMO_TENANT_ID, order.result.id);

    const beforeBalances = db.prepare(`SELECT product_id, location_id, on_hand_milli FROM stock_balances
      WHERE tenant_id = ? ORDER BY product_id, location_id`).all(DEMO_TENANT_ID);
    const beforeMovements = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count);
    const beforeReceiptLines = Number(db.prepare('SELECT COUNT(*) AS count FROM purchase_receipt_lines WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count);
    const beforeOrder = db.prepare(`SELECT status, version FROM purchase_orders WHERE tenant_id = ? AND id = ?`)
      .get(DEMO_TENANT_ID, order.result.id);
    const beforeOrderLines = db.prepare(`SELECT id, ordered_milli, received_milli FROM purchase_order_lines
      WHERE tenant_id = ? AND purchase_order_id = ? ORDER BY id`).all(DEMO_TENANT_ID, order.result.id);

    const reportInput = { kind: 'shortage', observedQuantity: '0', note: 'Supplier confirms missing units' };
    const report = await repository.reportPurchaseOrderDiscrepancy(context('discrepancy-report'), order.result.id, line.id, reportInput);
    assert.equal(report.replayed, false);
    assert.equal(report.result.kind, 'shortage');
    assert.equal(report.result.expectedAtReport, '2.5');
    assert.equal(report.result.observedQuantity, '0');
    assert.equal(report.result.status, 'open');
    assert.equal(report.result.resolutionAction, null);
    assert.equal(report.result.version, 1);
    assert.deepEqual(await repository.listPurchaseOrderDiscrepancies('other-discrepancy-tenant'), []);
    const replay = await repository.reportPurchaseOrderDiscrepancy(context('discrepancy-report'), order.result.id, line.id, reportInput);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.result, report.result);

    await assert.rejects(repository.reportPurchaseOrderDiscrepancy(context('discrepancy-shortage-boundary'), order.result.id, line.id,
      { kind: 'shortage', observedQuantity: '2.5', note: 'Boundary shortage should fail' }),
    (error) => error?.code === 'DISCREPANCY_QUANTITY_INVALID');
    await assert.rejects(repository.reportPurchaseOrderDiscrepancy(context('discrepancy-overage-boundary'), order.result.id, line.id,
      { kind: 'overage', observedQuantity: '2.5', note: 'Boundary overage should fail' }),
    (error) => error?.code === 'DISCREPANCY_QUANTITY_INVALID');
    await assert.rejects(repository.reportPurchaseOrderDiscrepancy({ ...context('discrepancy-cross-tenant'), tenantId: 'other-discrepancy-tenant', actorId: 'other-discrepancy-admin' }, order.result.id, line.id,
      { kind: 'damaged', observedQuantity: '1', note: 'Cross-tenant lookup' }),
    (error) => error?.code === 'PURCHASE_ORDER_LINE_NOT_FOUND');

    const resolved = await repository.resolvePurchaseOrderDiscrepancy(context('discrepancy-resolve'), order.result.id, report.result.id,
      { expectedVersion: 1, resolutionNote: 'Supplier issued a credit note', resolutionAction: 'supplier_credit' });
    assert.equal(resolved.replayed, false);
    assert.equal(resolved.result.status, 'resolved');
    assert.equal(resolved.result.version, 2);
    assert.equal(resolved.result.resolutionNote, 'Supplier issued a credit note');
    assert.equal(resolved.result.resolutionAction, 'supplier_credit');
    const resolveReplay = await repository.resolvePurchaseOrderDiscrepancy(context('discrepancy-resolve'), order.result.id, report.result.id,
      { expectedVersion: 1, resolutionNote: 'Supplier issued a credit note', resolutionAction: 'supplier_credit' });
    assert.equal(resolveReplay.replayed, true);
    assert.deepEqual(resolveReplay.result, resolved.result);
    await assert.rejects(repository.resolvePurchaseOrderDiscrepancy(context('discrepancy-stale-resolve'), order.result.id, report.result.id,
      { expectedVersion: 1, resolutionNote: 'Try resolving with stale version', resolutionAction: 'no_action' }),
    (error) => error?.code === 'PURCHASE_ORDER_DISCREPANCY_RESOLVED');

    assert.deepEqual(db.prepare(`SELECT product_id, location_id, on_hand_milli FROM stock_balances
      WHERE tenant_id = ? ORDER BY product_id, location_id`).all(DEMO_TENANT_ID), beforeBalances);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), beforeMovements);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM purchase_receipt_lines WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), beforeReceiptLines);
    assert.deepEqual(db.prepare(`SELECT status, version FROM purchase_orders WHERE tenant_id = ? AND id = ?`)
      .get(DEMO_TENANT_ID, order.result.id), beforeOrder);
    assert.deepEqual(db.prepare(`SELECT id, ordered_milli, received_milli FROM purchase_order_lines
      WHERE tenant_id = ? AND purchase_order_id = ? ORDER BY id`).all(DEMO_TENANT_ID, order.result.id), beforeOrderLines);
    const auditRows = db.prepare(`SELECT action FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action LIKE 'procurement.purchase_order.discrepancy.%' ORDER BY action`)
      .all(DEMO_TENANT_ID, report.result.id).map((row) => row.action);
    assert.deepEqual(auditRows, [
      'procurement.purchase_order.discrepancy.report',
      'procurement.purchase_order.discrepancy.resolve',
    ]);
    const resolveAudit = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action = 'procurement.purchase_order.discrepancy.resolve'`).get(DEMO_TENANT_ID, report.result.id);
    assert.equal(JSON.parse(resolveAudit.details_json).resolutionAction, 'supplier_credit');
  } finally {
    db.close();
  }
});

test('purchase-order discrepancy report and resolution roll back when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'discrepancy-audit-admin');
    const working = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'discrepancy-audit-admin', idempotencyKey });
    const supplier = await working.createSupplier(context('discrepancy-audit-supplier'), { name: 'Audit Discrepancy Supply' });
    const order = await working.createPurchaseOrder(context('discrepancy-audit-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '2' }],
    });
    const auditFailure = new Error('audit writer unavailable');
    const failing = new SqliteProcurementRepository(db, { append: async () => { throw auditFailure; } });
    const reportInput = { kind: 'damaged', observedQuantity: '1', note: 'Damaged outer package' };
    await assert.rejects(failing.reportPurchaseOrderDiscrepancy(context('discrepancy-audit-report'), order.result.id,
      order.result.lines[0].id, reportInput), (error) => error === auditFailure);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM purchase_order_discrepancies WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), 0);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM idempotency_records
      WHERE tenant_id = ? AND idempotency_key = 'discrepancy-audit-report'`).get(DEMO_TENANT_ID).count), 0);

    const report = await working.reportPurchaseOrderDiscrepancy(context('discrepancy-working-report'), order.result.id,
      order.result.lines[0].id, reportInput);
    await assert.rejects(failing.resolvePurchaseOrderDiscrepancy(context('discrepancy-audit-resolve'), order.result.id,
      report.result.id, { expectedVersion: 1, resolutionNote: 'Supplier replacement approved', resolutionAction: 'replacement' }),
    (error) => error === auditFailure);
    const stored = db.prepare(`SELECT status, version, resolved_by, resolved_at, resolution_note, resolution_action
      FROM purchase_order_discrepancies WHERE tenant_id = ? AND id = ?`).get(DEMO_TENANT_ID, report.result.id);
    assert.equal(stored.status, 'open');
    assert.equal(Number(stored.version), 1);
    assert.equal(stored.resolved_by, null);
    assert.equal(stored.resolved_at, null);
    assert.equal(stored.resolution_note, null);
    assert.equal(stored.resolution_action, null);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM idempotency_records
      WHERE tenant_id = ? AND idempotency_key = 'discrepancy-audit-resolve'`).get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});

test('purchase-order edits block product reassignment or line removal while a discrepancy is open', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'discrepancy-edit-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'discrepancy-edit-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('discrepancy-edit-supplier'), { name: 'Discrepancy Edit Supply' });
    const order = await repository.createPurchaseOrder(context('discrepancy-edit-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '2' }, { sku: 'SPROUT-024', quantity: '1' }],
    });
    const [discrepantLine, retainedLine] = order.result.lines;
    await repository.reportPurchaseOrderDiscrepancy(context('discrepancy-edit-report'), order.result.id, discrepantLine.id,
      { kind: 'wrong_item', observedQuantity: '1', note: 'Wrong item arrived on this line' });

    await assert.rejects(repository.updatePurchaseOrder(context('discrepancy-edit-change-sku'), order.result.id, {
      expectedVersion: 1,
      lines: [{ lineId: discrepantLine.id, sku: 'SPROUT-024', quantity: '2' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_DISCREPANCY_OPEN');
    await assert.rejects(repository.updatePurchaseOrder(context('discrepancy-edit-remove-line'), order.result.id, {
      expectedVersion: 1,
      lines: [{ lineId: retainedLine.id, sku: 'SPROUT-024', quantity: '1' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_DISCREPANCY_OPEN');
    assert.equal((await repository.listPurchaseOrders(DEMO_TENANT_ID))[0].lines.length, 2);
  } finally {
    db.close();
  }
});

test('discrepancy snapshots survive line reordering, product reassignment and a later warehouse change', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'discrepancy-snapshot-admin');
    db.prepare('INSERT INTO warehouses (id, tenant_id, code, name, timezone) VALUES (?, ?, ?, ?, ?)')
      .run('warehouse-second', DEMO_TENANT_ID, 'WH-SECOND', 'Second Distribution Center', 'Europe/Berlin');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, 'receiving', NULL)`)
      .run('location-second-receiving', DEMO_TENANT_ID, 'warehouse-second', 'WH-SECOND-REC', 'Receiving',);
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'discrepancy-snapshot-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('discrepancy-snapshot-supplier'), { name: 'Snapshot Supply' });
    const order = await repository.createPurchaseOrder(context('discrepancy-snapshot-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '2' }, { sku: 'SPROUT-024', quantity: '1' }],
    });
    const [originalLine, secondLine] = order.result.lines;
    const report = await repository.reportPurchaseOrderDiscrepancy(context('discrepancy-snapshot-report'), order.result.id,
      originalLine.id, { kind: 'wrong_item', observedQuantity: '1', note: 'Wrong product arrived' });

    const reorderInput = {
      expectedVersion: 1, warehouseId: 'warehouse-second',
      lines: [
        { lineId: secondLine.id, sku: 'SPROUT-024', quantity: '1' },
        { lineId: originalLine.id, sku: 'MOSS-001', quantity: '2' },
      ],
    };
    await assert.rejects(repository.updatePurchaseOrder(context('discrepancy-snapshot-open-warehouse'), order.result.id, reorderInput),
      (error) => error?.code === 'PURCHASE_ORDER_DISCREPANCY_OPEN');
    const reassignmentInput = { ...reorderInput, warehouseId: undefined, lines: [
      { lineId: originalLine.id, sku: 'SPROUT-024', quantity: '2' },
      { lineId: secondLine.id, sku: 'MOSS-001', quantity: '1' },
    ] };
    await assert.rejects(repository.updatePurchaseOrder(context('discrepancy-snapshot-open-reassign'), order.result.id, reassignmentInput),
      (error) => error?.code === 'PURCHASE_ORDER_DISCREPANCY_OPEN');

    await repository.resolvePurchaseOrderDiscrepancy(context('discrepancy-snapshot-resolve'), order.result.id, report.result.id,
      { expectedVersion: 1, resolutionNote: 'Supplier will replace the wrong item', resolutionAction: 'replacement' });
    const updated = await repository.updatePurchaseOrder(context('discrepancy-snapshot-edit'), order.result.id, {
      expectedVersion: 1, warehouseId: 'warehouse-second',
      lines: [
        { lineId: secondLine.id, sku: 'MOSS-001', quantity: '1' },
        { lineId: originalLine.id, sku: 'SPROUT-024', quantity: '2' },
      ],
    });
    assert.equal(updated.result.warehouseId, 'warehouse-second');

    const [snapshot] = await repository.listPurchaseOrderDiscrepancies(DEMO_TENANT_ID);
    assert.equal(snapshot.id, report.result.id);
    assert.equal(snapshot.purchaseOrderId, order.result.id);
    assert.equal(snapshot.orderNumber, order.result.orderNumber);
    assert.equal(snapshot.lineId, originalLine.id);
    assert.equal(snapshot.lineNumber, 1);
    assert.equal(snapshot.sku, 'MOSS-001');
    assert.equal(snapshot.warehouseId, 'warehouse-main');
    assert.equal(snapshot.warehouseCode, 'WH-MAIN');
    assert.equal(snapshot.status, 'resolved');
    assert.equal(snapshot.resolutionAction, 'replacement');
  } finally {
    db.close();
  }
});

test('discrepancy migration snapshots identity from the previous tenant-scoped schema', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'discrepancy-migration-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'discrepancy-migration-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('discrepancy-migration-supplier'), { name: 'Migration Supply' });
    const order = await repository.createPurchaseOrder(context('discrepancy-migration-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '2' }],
    });
    const line = order.result.lines[0];
    db.exec(`DROP TABLE purchase_order_discrepancies;
      CREATE TABLE purchase_order_discrepancies (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), purchase_order_line_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other')),
        expected_milli INTEGER NOT NULL CHECK (expected_milli >= 0), observed_milli INTEGER NOT NULL CHECK (observed_milli >= 0),
        note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 3 AND 240),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')), version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        reported_by TEXT NOT NULL, reported_at TEXT NOT NULL, resolved_by TEXT, resolved_at TEXT, resolution_note TEXT,
        UNIQUE (tenant_id, id), FOREIGN KEY (tenant_id, purchase_order_line_id) REFERENCES purchase_order_lines(tenant_id, id),
        FOREIGN KEY (tenant_id, reported_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, resolved_by) REFERENCES user_accounts(tenant_id, id),
        CHECK ((status = 'open' AND resolved_by IS NULL AND resolved_at IS NULL AND resolution_note IS NULL)
          OR (status = 'resolved' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL))
      ) STRICT;
      DELETE FROM app_migrations WHERE version = '2026-12-10-purchase-order-discrepancies-v2';`);
    db.prepare(`INSERT INTO purchase_order_discrepancies
      (id, tenant_id, purchase_order_line_id, kind, expected_milli, observed_milli, note, status, version, reported_by, reported_at)
      VALUES (?, ?, ?, 'shortage', 2000, 1000, 'Legacy report', 'open', 1, ?, ?)`)
      .run('legacy-discrepancy', DEMO_TENANT_ID, line.id, 'discrepancy-migration-admin', '2026-12-10T10:00:00.000Z');
    db.prepare(`INSERT INTO purchase_order_discrepancies
      (id, tenant_id, purchase_order_line_id, kind, expected_milli, observed_milli, note, status, version,
       reported_by, reported_at, resolved_by, resolved_at, resolution_note)
      VALUES (?, ?, ?, 'damaged', 2000, 1000, 'Legacy resolved report', 'resolved', 2, ?, ?, ?, ?, ?)`)
      .run('legacy-resolved-discrepancy', DEMO_TENANT_ID, line.id, 'discrepancy-migration-admin',
        '2026-12-10T09:00:00.000Z', 'discrepancy-migration-admin', '2026-12-10T09:30:00.000Z', 'Supplier replaced goods');

    migratePurchaseOrderDiscrepancies(db);
    migratePurchaseOrderDiscrepancyResolutionAction(db);
    migratePurchaseOrderDiscrepancyResolutionAction(db);
    const snapshots = await repository.listPurchaseOrderDiscrepancies(DEMO_TENANT_ID);
    const snapshot = snapshots.find(({ id }) => id === 'legacy-discrepancy');
    assert.equal(snapshot.id, 'legacy-discrepancy');
    assert.equal(snapshot.orderNumber, order.result.orderNumber);
    assert.equal(snapshot.lineNumber, line.lineNumber);
    assert.equal(snapshot.sku, 'MOSS-001');
    assert.equal(snapshot.warehouseId, 'warehouse-main');
    assert.equal(snapshot.warehouseCode, 'WH-MAIN');
    assert.equal(snapshot.status, 'open');
    assert.equal(snapshot.resolutionAction, null);
    const legacyResolved = snapshots.find(({ id }) => id === 'legacy-resolved-discrepancy');
    assert.equal(legacyResolved.status, 'resolved');
    assert.equal(legacyResolved.resolutionNote, 'Supplier replaced goods');
    assert.equal(legacyResolved.resolutionAction, null);
  } finally {
    db.close();
  }
});

test('ASN migration is repeat safe and leaves existing purchase orders untouched', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'asn-migration-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'asn-migration-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('asn-migration-supplier'), { name: 'ASN Migration Supply' });
    const order = await repository.createPurchaseOrder(context('asn-migration-order'), { supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '3' }] });
    assert.deepEqual(await repository.listAdvanceShipmentNotices(DEMO_TENANT_ID), []);
    migrateAdvanceShipmentNotices(db);
    migrateAdvanceShipmentNotices(db);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-10-advance-shipment-notices-v1'").get().count), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM advance_shipment_notices').get().count, 0);
    assert.equal((await repository.listPurchaseOrders(DEMO_TENANT_ID))[0].id, order.result.id);
  } finally { db.close(); }
});

test('ASN snapshots, cumulative quantities, transitions and purchase-order protection are informational and idempotent', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'asn-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'asn-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('asn-supplier'), { name: 'ASN Supply' });
    const order = await repository.createPurchaseOrder(context('asn-order'), { supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '5' }] });
    const line = order.result.lines[0];
    const input = { expectedArrival: '2026-12-22', trackingReference: '  TRACK-77 ', lines: [{ purchaseOrderLineId: line.id, expectedQuantity: '3' }] };
    const created = await repository.createAdvanceShipmentNotice(context('asn-create'), order.result.id, input);
    assert.equal(created.result.status, 'announced');
    assert.equal(created.result.lines[0].sku, 'MOSS-001');
    assert.equal(created.result.lines[0].productName, 'Forest Moss Planter');
    assert.equal(created.result.lines[0].expectedQuantity, '3');
    assert.equal(created.result.trackingReference, 'TRACK-77');
    assert.equal((await repository.createAdvanceShipmentNotice(context('asn-create'), order.result.id, input)).replayed, true);
    await assert.rejects(repository.createAdvanceShipmentNotice(context('asn-overbook'), order.result.id, {
      lines: [{ purchaseOrderLineId: line.id, expectedQuantity: '2.001' }],
    }), (error) => error?.code === 'ASN_QUANTITY_EXCEEDS_ORDERED');
    await assert.rejects(repository.updatePurchaseOrder(context('asn-protect-qty'), order.result.id, {
      expectedVersion: order.result.version, lines: [{ lineId: line.id, sku: line.sku, quantity: '2' }],
    }), (error) => error?.code === 'PURCHASE_ORDER_ASN_QUANTITY_CONFLICT');
    await assert.rejects(repository.arriveAdvanceShipmentNotice(context('asn-arrive-stale'), created.result.id, 2),
      (error) => error?.code === 'ASN_VERSION_CONFLICT');
    const arrived = await repository.arriveAdvanceShipmentNotice(context('asn-arrive'), created.result.id, 1);
    assert.equal(arrived.result.status, 'arrived');
    assert.equal(arrived.result.version, 2);
    assert.equal((await repository.arriveAdvanceShipmentNotice(context('asn-arrive'), created.result.id, 1)).replayed, true);
    await assert.rejects(repository.cancelAdvanceShipmentNotice(context('asn-cancel-arrived'), created.result.id, 2),
      (error) => error?.code === 'ASN_STATE_CONFLICT');
    const stockEffects = db.prepare(`SELECT COUNT(*) AS count FROM purchase_receipt_lines WHERE tenant_id = ? AND purchase_order_id = ?`)
      .get(DEMO_TENANT_ID, order.result.id).count;
    assert.equal(stockEffects, 0);
    assert.equal(Number(db.prepare('SELECT received_milli FROM purchase_order_lines WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, line.id).received_milli), 0);
    assert.equal((await repository.listAdvanceShipmentNotices(DEMO_TENANT_ID))[0].status, 'arrived');
    assert.ok(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND resource_type = 'advance_shipment_notice'")
      .get(DEMO_TENANT_ID).count >= 2);
  } finally { db.close(); }
});

test('ASN creation and arrival roll back notice and idempotency writes if audit append fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'asn-audit-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'asn-audit-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('asn-audit-supplier'), { name: 'ASN Audit Supply' });
    const order = await repository.createPurchaseOrder(context('asn-audit-order'), {
      supplierId: supplier.result.id, lines: [{ sku: 'MOSS-001', quantity: '3' }],
    });
    const auditFailure = new Error('audit writer unavailable');
    const failing = new SqliteProcurementRepository(db, { append: async () => { throw auditFailure; } });
    const createInput = { lines: [{ purchaseOrderLineId: order.result.lines[0].id, expectedQuantity: '2' }] };
    await assert.rejects(failing.createAdvanceShipmentNotice(context('asn-audit-create'), order.result.id, createInput), auditFailure);
    assert.deepEqual(await repository.listAdvanceShipmentNotices(DEMO_TENANT_ID), []);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, 'asn-audit-create').count), 0);

    const created = await repository.createAdvanceShipmentNotice(context('asn-audit-create'), order.result.id, createInput);
    await assert.rejects(failing.arriveAdvanceShipmentNotice(context('asn-audit-arrive'), created.result.id, 1), auditFailure);
    const stillAnnounced = (await repository.listAdvanceShipmentNotices(DEMO_TENANT_ID))[0];
    assert.equal(stillAnnounced.status, 'announced');
    assert.equal(stillAnnounced.version, 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, 'asn-audit-arrive').count), 0);

    const arrived = await repository.arriveAdvanceShipmentNotice(context('asn-audit-arrive'), created.result.id, 1);
    assert.equal(arrived.result.status, 'arrived');
  } finally { db.close(); }
});

test('cancelled ASN history prevents removing its referenced purchase-order line', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db, DEMO_TENANT_ID, 'asn-history-admin');
    const repository = new SqliteProcurementRepository(db, new SqliteAuditEventRepository(db));
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'asn-history-admin', idempotencyKey });
    const supplier = await repository.createSupplier(context('asn-history-supplier'), { name: 'ASN History Supply' });
    const order = await repository.createPurchaseOrder(context('asn-history-order'), {
      supplierId: supplier.result.id,
      lines: [{ sku: 'MOSS-001', quantity: '3' }, { sku: 'SPROUT-024', quantity: '2' }],
    });
    const [referencedLine, retainedLine] = order.result.lines;
    const notice = await repository.createAdvanceShipmentNotice(context('asn-history-create'), order.result.id, {
      lines: [{ purchaseOrderLineId: referencedLine.id, expectedQuantity: '1' }],
    });
    await repository.cancelAdvanceShipmentNotice(context('asn-history-cancel'), notice.result.id, 1, 'Supplier cancelled shipment');

    await assert.rejects(repository.updatePurchaseOrder(context('asn-history-remove-line'), order.result.id, {
      expectedVersion: order.result.version,
      lines: [{ lineId: retainedLine.id, sku: retainedLine.sku, quantity: retainedLine.ordered }],
    }), (error) => error?.code === 'PURCHASE_ORDER_ASN_HISTORY');
    assert.equal((await repository.listAdvanceShipmentNotices(DEMO_TENANT_ID))[0].lines[0].sku, referencedLine.sku);
    assert.equal((await repository.listPurchaseOrders(DEMO_TENANT_ID))[0].lines.length, 2);
  } finally { db.close(); }
});
