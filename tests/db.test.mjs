import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  acknowledgeOutboxEvent,
  appendAuditEvent,
  cancelPendingBackgroundJob,
  claimBackgroundJobs,
  claimOutboxEvents,
  completeBackgroundJob,
  createDatabase,
  DEMO_TENANT_ID,
  enqueueBackgroundJob,
  migrateBackgroundJobs,
  migrateCatalogManagement,
  migrateCycleCountAdjustments,
  migrateDashboardLayouts,
  migrateEventOutbox,
  migrateFinancialSnapshots,
  migrateLoginRateLimits,
  migrateLotTracking,
  migrateOrderPickTasks,
  migrateProductBarcodes,
  migrateProductSafetyStock,
  migrateProductRotationPolicy,
  migrateProductMaxStock,
  migrateProductTags,
  migratePhysicalCapacity,
  migrateProcurement,
  migratePurchaseOrderWarehouses,
  migratePutawayTasks,
  migrateQualityInspections,
  migrateStructuralLocationKinds,
  migrateTenantModuleLifecycle,
  migrateWarehouseOrders,
  migrateWorkflowRuntime,
  migrateWorkflowScheduleJobs,
  replayDeadLetterEvent,
  retryOutboxEvent,
  retryBackgroundJob,
} from '../packages/db/src/index.ts';
import { SqliteInventoryMutationRepository } from '../apps/api/src/inventory-mutation-repository.ts';

test('product tag migration preserves existing catalog rows and rejects invalid stored JSON', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL) STRICT;
      INSERT INTO products VALUES ('legacy-product', 'legacy-tenant', 'LEGACY-01');
    `);
    migrateProductTags(db);
    migrateProductTags(db);
    assert.equal(db.prepare('SELECT tags_json FROM products WHERE id = ?').get('legacy-product').tags_json, '[]');
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-12-product-tags-v1'").get().count), 1);
    assert.throws(() => db.prepare('UPDATE products SET tags_json = ? WHERE id = ?').run('{"bad":true}', 'legacy-product'));
  } finally {
    db.close();
  }
});

test('product safety stock migration preserves legacy products and is repeat safe', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT; CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL) STRICT; INSERT INTO products VALUES ('legacy-product', 'legacy-tenant', 'LEGACY-01');");
    migrateProductSafetyStock(db);
    migrateProductSafetyStock(db);
    assert.equal(db.prepare('SELECT safety_stock_milli FROM products WHERE id = ?').get('legacy-product').safety_stock_milli, 0);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-12-product-safety-stock-v1'").get().count), 1);
    assert.throws(() => db.prepare('UPDATE products SET safety_stock_milli = ? WHERE id = ?').run(-1, 'legacy-product'));
  } finally {
    db.close();
  }
});

test('product rotation policy migration defaults legacy rows to FEFO and rejects unsupported values', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT; CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL) STRICT; INSERT INTO products VALUES ('legacy-product', 'legacy-tenant', 'LEGACY-01');");
    migrateProductRotationPolicy(db);
    migrateProductRotationPolicy(db);
    assert.equal(db.prepare('SELECT rotation_policy FROM products WHERE id = ?').get('legacy-product').rotation_policy, 'fefo');
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-12-product-rotation-policy-v1'").get().count), 1);
    assert.throws(() => db.prepare('UPDATE products SET rotation_policy = ? WHERE id = ?').run('random', 'legacy-product'));
  } finally {
    db.close();
  }
});

test('product maximum stock migration defaults legacy rows to no ceiling and rejects negative values', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT; CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL) STRICT; INSERT INTO products VALUES ('legacy-product', 'legacy-tenant', 'LEGACY-01');");
    migrateProductMaxStock(db);
    migrateProductMaxStock(db);
    assert.equal(db.prepare('SELECT max_stock_milli FROM products WHERE id = ?').get('legacy-product').max_stock_milli, null);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-13-product-max-stock-v1'").get().count), 1);
    assert.throws(() => db.prepare('UPDATE products SET max_stock_milli = ? WHERE id = ?').run(-1, 'legacy-product'));
  } finally {
    db.close();
  }
});

test('financial snapshot migration adds defaults for legacy rows and is repeat safe', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT NOT NULL) STRICT;
      CREATE TABLE orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_number TEXT NOT NULL) STRICT;
      CREATE TABLE order_lines (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, order_id TEXT NOT NULL, product_id TEXT NOT NULL) STRICT;
      INSERT INTO tenants VALUES ('legacy-tenant', 'Legacy', '2026-12-01T00:00:00.000Z');
      INSERT INTO products VALUES ('legacy-product', 'legacy-tenant', 'LEGACY');
      INSERT INTO orders VALUES ('legacy-order', 'legacy-tenant', 'SO-LEGACY');
      INSERT INTO order_lines VALUES ('legacy-line', 'legacy-tenant', 'legacy-order', 'legacy-product');
    `);
    migrateFinancialSnapshots(db);
    migrateFinancialSnapshots(db);
    assert.equal(db.prepare('SELECT base_currency FROM tenants WHERE id = ?').get('legacy-tenant').base_currency, 'EUR');
    assert.equal(db.prepare('SELECT currency_code FROM orders WHERE id = ?').get('legacy-order').currency_code, 'EUR');
    assert.equal(db.prepare('SELECT unit_price_minor, tax_rate_bps FROM order_lines WHERE id = ?').get('legacy-line').unit_price_minor, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-10-financial-snapshots-v1'").get().count, 1);
  } finally {
    db.close();
  }
});

test('warehouse-order and structural-location migrations preserve tenant references and are repeat safe', () => {
  const db = createDatabase(':memory:');
  try {
    assert.equal(db.prepare("SELECT warehouse_id FROM orders WHERE tenant_id = ? AND id = 'order-demo-001'")
      .get(DEMO_TENANT_ID).warehouse_id, 'warehouse-main');
    migratePurchaseOrderWarehouses(db);
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`).run('location-zone-test', DEMO_TENANT_ID, 'warehouse-main', 'ZONE-TEST', 'Test zone', 'zone');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('location-aisle-test', DEMO_TENANT_ID, 'warehouse-main', 'AISLE-TEST', 'Test aisle', 'aisle', 'location-zone-test');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('location-rack-test', DEMO_TENANT_ID, 'warehouse-main', 'RACK-TEST', 'Test rack', 'rack', 'location-aisle-test');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('location-bin-test', DEMO_TENANT_ID, 'warehouse-main', 'BIN-TEST', 'Test bin', 'storage', 'location-rack-test');

    assert.equal(db.prepare('SELECT kind FROM locations WHERE id = ?').get('location-zone-test').kind, 'zone');
    assert.equal(db.prepare('SELECT parent_id FROM locations WHERE id = ?').get('location-bin-test').parent_id, 'location-rack-test');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);

    db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES ('warehouse-migration-admin', ?, 'warehouse-migration-admin', 'warehouse-migration-admin', 'Migration Admin', 'test-hash', 'admin', 1, ?)`)
      .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z');
    db.prepare(`INSERT INTO suppliers
      (id, tenant_id, name, name_key, active, version, created_by, created_at, updated_at)
      VALUES ('warehouse-migration-supplier', ?, 'Migration Supplier', 'migration supplier', 1, 1, 'warehouse-migration-admin', ?, ?)`)
      .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z');
    db.exec(`PRAGMA foreign_keys = OFF;
      DROP TRIGGER trg_purchase_orders_warehouse_insert;
      DROP TRIGGER trg_purchase_orders_warehouse_update;
      DROP INDEX idx_purchase_orders_warehouse_status;
      DELETE FROM app_migrations WHERE version = '2026-12-03-purchase-order-warehouse-v1';
      ALTER TABLE purchase_orders DROP COLUMN warehouse_id;
      PRAGMA foreign_keys = ON;`);
    db.prepare(`INSERT INTO purchase_orders
      (id, tenant_id, order_number, supplier_id, status, expected_date, version, created_by, created_at, updated_at)
      VALUES ('legacy-purchase-order', ?, 'PO-LEGACY', 'warehouse-migration-supplier', 'open', NULL, 1,
        'warehouse-migration-admin', ?, ?)`)
      .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z');
    migratePurchaseOrderWarehouses(db);
    assert.equal(db.prepare('SELECT warehouse_id FROM purchase_orders WHERE id = ?').get('legacy-purchase-order').warehouse_id, 'warehouse-main');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    migrateWarehouseOrders(db);
    migrateStructuralLocationKinds(db);

    const tenantId = 'warehouse-trigger-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenantId, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    assert.throws(() => db.prepare(`INSERT INTO orders (id, tenant_id, order_number, customer_name, status, created_at, warehouse_id)
      VALUES (?, ?, ?, ?, 'reserved', ?, ?)`)
      .run('cross-tenant-order', tenantId, 'SO-CROSS', 'Invalid warehouse order', '2026-12-03T00:00:00.000Z', 'warehouse-main'),
    /order warehouse must belong to its tenant/);
    assert.throws(() => db.prepare(`INSERT INTO purchase_orders
      (id, tenant_id, order_number, supplier_id, status, version, created_by, created_at, updated_at, warehouse_id)
      VALUES (?, ?, ?, ?, 'open', 1, ?, ?, ?, ?)`)
      .run('cross-tenant-purchase-order', tenantId, 'PO-CROSS', 'missing-supplier', 'missing-user',
        '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z', 'warehouse-main'),
    /purchase order warehouse must belong to its tenant/);
  } finally {
    db.close();
  }
});

test('order pick task migration backfills remaining reservations and is safe to repeat', () => {
  const db = createDatabase(':memory:');
  try {
    const expected = Number(db.prepare(`SELECT COUNT(DISTINCT orders.id) AS count FROM orders
      JOIN order_lines lines ON lines.tenant_id = orders.tenant_id AND lines.order_id = orders.id
      JOIN reservations reservations ON reservations.tenant_id = lines.tenant_id AND reservations.order_line_id = lines.id
      JOIN locations locations ON locations.tenant_id = reservations.tenant_id AND locations.id = reservations.location_id
      WHERE orders.tenant_id = ? AND orders.status NOT IN ('cancelled', 'shipped')
        AND reservations.status = 'active' AND locations.kind IN ('storage', 'pick-face')
        AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
        AND reservations.quantity_milli > COALESCE((SELECT SUM(picks.quantity_milli) FROM pick_confirmations picks
          WHERE picks.tenant_id = reservations.tenant_id AND picks.reservation_id = reservations.id), 0)`)
      .get(DEMO_TENANT_ID).count);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'order_pick_tasks'").get());
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM order_pick_tasks WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), expected);
    const task = db.prepare(`SELECT id, version, status FROM order_pick_tasks WHERE tenant_id = ? ORDER BY id LIMIT 1`)
      .get(DEMO_TENANT_ID);
    migrateOrderPickTasks(db);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM order_pick_tasks WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), expected);
    if (task) assert.deepEqual({ ...db.prepare('SELECT id, version, status FROM order_pick_tasks WHERE id = ?').get(task.id) }, { ...task });
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-04-order-pick-tasks-v1'").get().count), 1);
  } finally {
    db.close();
  }
});

test('dashboard layout lifecycle migration creates revision/state tables and is safe to repeat', () => {
  const db = createDatabase(':memory:');
  try {
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_layout_revisions'").get());
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_layout_state'").get());
    const columns = db.prepare('PRAGMA table_info(dashboard_layout_revisions)').all().map((column) => column.name);
    assert.ok(columns.includes('status'));
    assert.deepEqual({ ...db.prepare('SELECT current_version, published_revision_id, draft_revision_id FROM dashboard_layout_state WHERE tenant_id = ?').get('demo-leafypaw') }, {
      current_version: 0, published_revision_id: null, draft_revision_id: null,
    });
    migrateDashboardLayouts(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-dashboard-layout-v1'").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-dashboard-layout-v2-lifecycle-breakpoints'").get().count, 1);
  } finally {
    db.close();
  }
});

test('dashboard layout lifecycle migration upgrades V1 revisions and publishes the latest one', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE tenants (id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE user_accounts (tenant_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (tenant_id, id), FOREIGN KEY (tenant_id) REFERENCES tenants(id)) STRICT;
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE dashboard_layout_revisions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), version INTEGER NOT NULL CHECK (version > 0),
        layout_json TEXT NOT NULL, content_hash TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE (tenant_id, id), UNIQUE (tenant_id, version),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      INSERT INTO tenants VALUES ('tenant-old');
      INSERT INTO user_accounts VALUES ('tenant-old', 'admin-old');
      INSERT INTO app_migrations VALUES ('2026-12-03-dashboard-layout-v1', '2026-12-03T00:00:00.000Z');
      INSERT INTO dashboard_layout_revisions VALUES (
        'layout-v1', 'tenant-old', 7, '{"schemaVersion":1,"pageId":"overview","widgets":[]}',
        'legacy-content-hash', 'admin-old', '2026-12-03T00:00:00.000Z'
      );
    `);

    migrateDashboardLayouts(db);

    const revision = db.prepare(`SELECT id, status, layout_json, content_hash FROM dashboard_layout_revisions WHERE id = 'layout-v1'`).get();
    assert.equal(revision.status, 'published');
    assert.equal(JSON.parse(revision.layout_json).schemaVersion, 2);
    assert.equal(revision.content_hash, createHash('sha256').update('{"pageId":"overview","schemaVersion":2,"widgets":[]}').digest('hex'));
    const state = db.prepare(`SELECT current_version, published_revision_id, draft_revision_id FROM dashboard_layout_state WHERE tenant_id = 'tenant-old'`).get();
    assert.deepEqual({ ...state }, { current_version: 7, published_revision_id: 'layout-v1', draft_revision_id: null });
  } finally {
    db.close();
  }
});

test('catalog migration adds optimistic versions and is safe to repeat', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE products (id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE locations (id TEXT PRIMARY KEY) STRICT;
    `);
    migrateCatalogManagement(db);
    migrateCatalogManagement(db);
    assert.ok(db.prepare('PRAGMA table_info(products)').all().some((column) => column.name === 'version'));
    assert.ok(db.prepare('PRAGMA table_info(locations)').all().some((column) => column.name === 'version'));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-catalog-management-v1'").get().count, 1);
  } finally {
    db.close();
  }
});

test('product barcode migration upgrades a legacy catalog and enforces tenant-scoped uniqueness', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL) STRICT;
    `);
    migrateProductBarcodes(db);
    migrateProductBarcodes(db);
    assert.ok(db.prepare('PRAGMA table_info(products)').all().some((column) => column.name === 'barcode'));
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-04-product-barcodes-v1'").get().count), 1);
    db.prepare('INSERT INTO products (id, tenant_id, barcode) VALUES (?, ?, ?)').run('barcode-one', 'tenant-one', '000123');
    db.prepare('INSERT INTO products (id, tenant_id, barcode) VALUES (?, ?, ?)').run('barcode-two', 'tenant-two', '000123');
    assert.throws(() => db.prepare('INSERT INTO products (id, tenant_id, barcode) VALUES (?, ?, ?)')
      .run('barcode-duplicate', 'tenant-one', '000123'), /UNIQUE constraint failed/);
  } finally {
    db.close();
  }
});

test('physical-capacity migration adds repeat-safe product volume and location capacity fields', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE app_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      CREATE TABLE products (id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE locations (id TEXT PRIMARY KEY) STRICT;
    `);
    migratePhysicalCapacity(db);
    migratePhysicalCapacity(db);
    assert.ok(db.prepare('PRAGMA table_info(products)').all().some((column) => column.name === 'unit_volume_cm3'));
    assert.ok(db.prepare('PRAGMA table_info(locations)').all().some((column) => column.name === 'capacity_cm3'));
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-04-physical-capacity-v1'").get().count), 1);
  } finally {
    db.close();
  }
});

test('cycle-count adjustment migration is repeat-safe and stores approval state', () => {
  const db = createDatabase(':memory:');
  try {
    migrateCycleCountAdjustments(db);
    migrateCycleCountAdjustments(db);
    const columns = db.prepare('PRAGMA table_info(cycle_count_adjustments)').all().map((column) => column.name);
    assert.ok(columns.includes('expected_balance_version'));
    assert.ok(columns.includes('decision_reason'));
    assert.ok(columns.includes('movement_id'));
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-04-cycle-count-adjustments-v1'").get().count), 1);
  } finally {
    db.close();
  }
});

test('procurement migration creates repeat-safe supplier, purchase-order and receipt tables', () => {
  const db = createDatabase(':memory:');
  try {
    migrateProcurement(db);
    migrateProcurement(db);
    for (const table of ['suppliers', 'purchase_orders', 'purchase_order_lines', 'purchase_receipt_lines']) {
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
    }
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-procurement-v1'").get().count), 1);
  } finally {
    db.close();
  }
});

test('quality inspection migration backfills earlier receipts as accepted and is safe to repeat', async () => {
  const db = createDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES ('qc-migration-actor', ?, 'qc-migration-actor', 'qc-migration-actor', 'QC Migration Actor', 'test-hash', 'operator', 1, ?)`)
      .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z');
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const receipt = await repository.receive({
      tenantId: DEMO_TENANT_ID, actorId: 'qc-migration-actor', idempotencyKey: 'qc-migration-legacy-receipt',
    }, { sku: 'MOSS-001', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'QC-MIGRATION-LEGACY' });

    db.exec(`DROP TABLE quality_inspections;
      DELETE FROM app_migrations WHERE version = '2026-12-03-quality-inspections-v1';`);
    migrateQualityInspections(db);
    const migrated = db.prepare(`SELECT id, quantity_milli, pending_milli, accepted_milli, held_milli, rejected_milli, status, reason
      FROM quality_inspections WHERE inventory_movement_id = ?`).get(receipt.result.movementId);
    assert.ok(migrated);
    assert.deepEqual({
      quantity: migrated.quantity_milli, pending: migrated.pending_milli, accepted: migrated.accepted_milli,
      held: migrated.held_milli, rejected: migrated.rejected_milli, status: migrated.status,
    }, { quantity: 2000, pending: 0, accepted: 2000, held: 0, rejected: 0, status: 'accepted' });
    assert.match(migrated.reason, /before quality inspection workflow/);
    const inspectionId = migrated.id;

    db.prepare("DELETE FROM app_migrations WHERE version = '2026-12-03-managed-putaway-v1'").run();
    migratePutawayTasks(db);
    const task = db.prepare(`SELECT quality_inspection_id, source_location_id, quantity_milli, completed_milli, status, suggested_destination_id
      FROM putaway_tasks WHERE quality_inspection_id = ?`).get(inspectionId);
    assert.deepEqual({
      inspectionId: task.quality_inspection_id, source: task.source_location_id, quantity: task.quantity_milli,
      completed: task.completed_milli, status: task.status, suggestion: task.suggested_destination_id,
    }, { inspectionId, source: 'loc-receiving', quantity: 2000, completed: 0, status: 'open', suggestion: null });

    migrateQualityInspections(db);
    migratePutawayTasks(db);
    assert.equal(db.prepare(`SELECT id FROM quality_inspections WHERE inventory_movement_id = ?`).get(receipt.result.movementId).id, inspectionId);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-quality-inspections-v1'`).get().count), 1);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM putaway_tasks WHERE quality_inspection_id = ?`).get(inspectionId).count), 1);
  } finally {
    db.close();
  }
});

test('putaway migration backfills an accepted hold release at its actual receiving location', async () => {
  const db = createDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES ('putaway-migration-actor', ?, 'putaway-migration-actor', 'putaway-migration-actor', 'Putaway Migration Actor', 'test-hash', 'operator', 1, ?)`)
      .run(DEMO_TENANT_ID, '2026-12-03T00:00:00.000Z');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES ('loc-receiving-alt', ?, 'warehouse-main', 'RCV-02', 'Secondary Receiving', 'receiving', NULL)`)
      .run(DEMO_TENANT_ID);
    const repository = new SqliteInventoryMutationRepository(db, { append: async () => {} });
    const context = (idempotencyKey) => ({ tenantId: DEMO_TENANT_ID, actorId: 'putaway-migration-actor', idempotencyKey });
    const receipt = await repository.receive(context('putaway-migration-receipt'), {
      sku: 'MOSS-001', locationId: 'loc-receiving', locationScanCode: 'RCV-01', quantity: '2', lotCode: 'PUTAWAY-MIGRATION-RELEASE',
    });
    await repository.inspectQuality(context('putaway-migration-inspect'), receipt.result.qualityInspectionId, {
      acceptedQuantity: '0', heldQuantity: '2', rejectedQuantity: '0', reason: 'Hold for follow-up',
      sourceLocationScanCode: 'RCV-01', quarantineLocationId: 'loc-quarantine', locationScanCode: 'QA-01',
    });
    await repository.releaseQualityHold(context('putaway-migration-release'), receipt.result.qualityInspectionId, {
      acceptedQuantity: '1', rejectedQuantity: '1', reason: 'Release one verified unit',
      sourceLocationScanCode: 'QA-01', receivingLocationId: 'loc-receiving-alt', locationScanCode: 'RCV-02',
    });

    db.prepare('DELETE FROM putaway_tasks WHERE tenant_id = ?').run(DEMO_TENANT_ID);
    db.prepare("DELETE FROM app_migrations WHERE version = '2026-12-03-managed-putaway-v1'").run();
    migratePutawayTasks(db);
    const task = db.prepare(`SELECT quality_inspection_id, source_location_id, quantity_milli, status
      FROM putaway_tasks WHERE tenant_id = ? AND lot_id = (SELECT id FROM lots WHERE lot_code = 'PUTAWAY-MIGRATION-RELEASE')`)
      .get(DEMO_TENANT_ID);
    assert.deepEqual({ ...task }, {
      quality_inspection_id: receipt.result.qualityInspectionId, source_location_id: 'loc-receiving-alt',
      quantity_milli: 1000, status: 'open',
    });
    migratePutawayTasks(db);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM putaway_tasks WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), 1);
  } finally {
    db.close();
  }
});

test('event outbox migration archives earlier audit rows instead of replaying them', () => {
  const db = createDatabase(':memory:');
  try {
    migrateEventOutbox(db);
    const auditCount = Number(db.prepare('SELECT COUNT(*) AS count FROM audit_log').get().count);
    const outboxCount = Number(db.prepare('SELECT COUNT(*) AS count FROM event_outbox').get().count);
    assert.equal(outboxCount, auditCount);
    assert.equal(db.prepare("SELECT status FROM event_outbox WHERE event_type = 'demo.seed'").get().status, 'skipped');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-event-outbox-v1'").get().count, 1);
  } finally {
    db.close();
  }
});

test('login rate limit migration creates a repeat-safe pseudonymous bucket table', () => {
  const db = createDatabase(':memory:');
  try {
    migrateLoginRateLimits(db);
    const columns = db.prepare('PRAGMA table_info(login_rate_limits)').all().map((column) => column.name);
    assert.deepEqual(columns, ['tenant_id', 'scope', 'key_hash', 'failures', 'window_started_at_ms', 'updated_at_ms']);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-login-rate-limits-v1'").get().count, 1);
  } finally {
    db.close();
  }
});

test('audit events are transactionally queued and worker leases retry, reclaim and dead-letter safely', () => {
  const db = createDatabase(':memory:');
  const occurredAt = '2026-12-03T10:00:00.000Z';
  try {
    db.exec('BEGIN IMMEDIATE');
    const retriedId = appendAuditEvent(db, {
      tenantId: 'demo-leafypaw', actorId: 'user-test', action: 'test.retry',
      resourceType: 'order', resourceId: 'order-retry', details: { before: 'draft', after: 'reserved' }, occurredAt,
    });
    db.exec('COMMIT');

    const firstClaim = claimOutboxEvents(db, 'worker-a', { now: occurredAt, leaseMs: 1_000, maxAttempts: 2 });
    const first = firstClaim.find((event) => event.id === retriedId);
    assert.ok(first);
    assert.equal(first.status, 'processing');
    assert.equal(first.attempts, 1);
    assert.deepEqual(first.payload, { actorId: 'user-test', details: { before: 'draft', after: 'reserved' } });
    assert.deepEqual(claimOutboxEvents(db, 'worker-b', { now: occurredAt, maxAttempts: 2 }), []);
    assert.equal(acknowledgeOutboxEvent(db, retriedId, 'worker-b', occurredAt), false);
    assert.equal(acknowledgeOutboxEvent(db, retriedId, 'worker-a', '2026-12-03T10:00:01.000Z'), false);

    assert.equal(retryOutboxEvent(db, retriedId, 'worker-b', 'wrong owner', occurredAt, 2), null);
    assert.equal(retryOutboxEvent(db, retriedId, 'worker-a', 'temporary failure', '2026-12-03T10:00:02.000Z', 2, '2026-12-03T10:00:00.500Z'), 'pending');
    assert.deepEqual(claimOutboxEvents(db, 'worker-b', { now: '2026-12-03T10:00:01.999Z', maxAttempts: 2 }), []);
    const secondClaim = claimOutboxEvents(db, 'worker-b', { now: '2026-12-03T10:00:02.000Z', leaseMs: 1_000, maxAttempts: 2 })
      .find((event) => event.id === retriedId);
    assert.equal(secondClaim.attempts, 2);
    assert.equal(retryOutboxEvent(db, retriedId, 'worker-b', 'attempt limit reached', '2026-12-03T10:00:03.000Z', 2, '2026-12-03T10:00:02.500Z'), 'dead_lettered');

    const reclaimedId = appendAuditEvent(db, {
      tenantId: 'demo-leafypaw', actorId: 'user-test', action: 'test.reclaim',
      resourceType: 'order', resourceId: 'order-reclaim', occurredAt,
    });
    assert.ok(claimOutboxEvents(db, 'worker-old', { now: occurredAt, leaseMs: 1_000, maxAttempts: 2 })
      .some((event) => event.id === reclaimedId));
    assert.equal(acknowledgeOutboxEvent(db, reclaimedId, 'worker-old', '2026-12-03T10:00:01.000Z'), false);
    const reclaimed = claimOutboxEvents(db, 'worker-new', { now: '2026-12-03T10:00:01.000Z', leaseMs: 1_000, maxAttempts: 2 })
      .find((event) => event.id === reclaimedId);
    assert.equal(reclaimed.attempts, 2);
    assert.equal(reclaimed.leaseOwner, 'worker-new');
    assert.equal(acknowledgeOutboxEvent(db, reclaimedId, 'worker-old', occurredAt), false);
    assert.equal(acknowledgeOutboxEvent(db, reclaimedId, 'worker-new', '2026-12-03T10:00:01.100Z'), true);

    db.exec('BEGIN IMMEDIATE');
    const rolledBackId = appendAuditEvent(db, {
      tenantId: 'demo-leafypaw', actorId: 'user-test', action: 'test.rollback',
      resourceType: 'order', resourceId: 'order-rollback', occurredAt,
    });
    db.exec('ROLLBACK');
    assert.equal(db.prepare('SELECT id FROM audit_log WHERE id = ?').get(rolledBackId), undefined);
    assert.equal(db.prepare('SELECT id FROM event_outbox WHERE id = ?').get(rolledBackId), undefined);

    const retried = db.prepare('SELECT status, attempts, last_error FROM event_outbox WHERE id = ?').get(retriedId);
    assert.deepEqual({ ...retried }, { status: 'dead_lettered', attempts: 2, last_error: 'attempt limit reached' });
  } finally {
    db.close();
  }
});

test('dead-letter replay resets delivery state once and audits the operator reason', () => {
  const db = createDatabase(':memory:');
  const occurredAt = '2026-12-03T10:00:00.000Z';
  try {
    const eventId = appendAuditEvent(db, {
      tenantId: 'demo-leafypaw', actorId: 'user-test', action: 'test.dead-letter',
      resourceType: 'order', resourceId: 'order-dead-letter', occurredAt,
    });
    assert.ok(claimOutboxEvents(db, 'worker-test', { now: occurredAt, maxAttempts: 1 }).some((event) => event.id === eventId));
    assert.equal(retryOutboxEvent(db, eventId, 'worker-test', 'handler failed', '2026-12-03T10:00:02.000Z', 1,
      '2026-12-03T10:00:00.500Z'), 'dead_lettered');

    const replay = replayDeadLetterEvent(db, {
      tenantId: 'demo-leafypaw', eventId, actorId: 'admin-test', reason: 'Corrected source data',
      replayedAt: '2026-12-03T10:00:03.000Z',
    });
    assert.deepEqual(replay, {
      status: 'replayed', eventId, previousAttempts: 1, previousError: 'handler failed',
      replayedAt: '2026-12-03T10:00:03.000Z',
    });
    const event = db.prepare('SELECT status, attempts, available_at, last_error FROM event_outbox WHERE id = ?').get(eventId);
    assert.deepEqual({ ...event }, { status: 'pending', attempts: 0, available_at: '2026-12-03T10:00:03.000Z', last_error: null });
    const audit = db.prepare(`SELECT action, actor_id, details_json FROM audit_log WHERE action = 'system.outbox.dead_letter.replay'`).get();
    assert.equal(audit.actor_id, 'admin-test');
    assert.deepEqual(JSON.parse(audit.details_json), {
      reason: 'Corrected source data', previousAttempts: 1, previousError: 'handler failed',
    });
    assert.equal(replayDeadLetterEvent(db, {
      tenantId: 'demo-leafypaw', eventId, actorId: 'admin-test', reason: 'Retry the same event',
      replayedAt: '2026-12-03T10:00:04.000Z',
    }).status, 'not_dead_lettered');
    assert.equal(replayDeadLetterEvent(db, {
      tenantId: 'another-tenant', eventId, actorId: 'admin-test', reason: 'Tenant boundary check',
      replayedAt: '2026-12-03T10:00:04.000Z',
    }).status, 'not_found');
  } finally {
    db.close();
  }
});

test('durable background jobs respect schedules, idempotency, leases, retries, completion and cancellation', () => {
  const db = createDatabase(':memory:');
  try {
    migrateBackgroundJobs(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-background-jobs-v1'").get().count, 1);
    const firstInput = {
      tenantId: 'demo-leafypaw', jobType: 'workflow.approval.expire',
      payload: { approvalId: 'approval-job-1' }, idempotencyKey: 'workflow.approval.expire:approval-job-1',
      scheduledAt: '2026-12-03T10:00:00.000Z', maxAttempts: 2, createdAt: '2026-12-03T09:00:00.000Z',
    };
    db.exec('BEGIN IMMEDIATE');
    const first = enqueueBackgroundJob(db, firstInput);
    db.exec('COMMIT');
    assert.equal(first.inserted, true);
    assert.deepEqual(enqueueBackgroundJob(db, firstInput), { jobId: first.jobId, inserted: false });
    assert.throws(() => enqueueBackgroundJob(db, { ...firstInput, scheduledAt: '2026-12-03T10:01:00.000Z' }), /BACKGROUND_JOB_IDEMPOTENCY_CONFLICT/);
    assert.deepEqual(claimBackgroundJobs(db, 'worker-a', { now: '2026-12-03T09:59:59.999Z' }), []);

    const firstClaim = claimBackgroundJobs(db, 'worker-a', {
      now: '2026-12-03T10:00:00.000Z', leaseMs: 1_000,
    });
    assert.equal(firstClaim.length, 1);
    assert.equal(firstClaim[0].id, first.jobId);
    assert.equal(firstClaim[0].attempts, 1);
    assert.equal(completeBackgroundJob(db, first.jobId, 'worker-other', '2026-12-03T10:00:00.500Z'), false);
    assert.equal(completeBackgroundJob(db, first.jobId, 'worker-a', '2026-12-03T10:00:01.000Z'), false);
    const reclaimed = claimBackgroundJobs(db, 'worker-b', { now: '2026-12-03T10:00:01.000Z', leaseMs: 1_000 });
    assert.equal(reclaimed.length, 1);
    assert.equal(reclaimed[0].attempts, 2);
    assert.equal(retryBackgroundJob(db, first.jobId, 'worker-a', 'wrong worker', '2026-12-03T10:00:02.000Z', '2026-12-03T10:00:01.500Z'), null);
    assert.equal(retryBackgroundJob(db, first.jobId, 'worker-b', 'attempts exhausted', '2026-12-03T10:00:02.000Z', '2026-12-03T10:00:01.500Z'), 'dead_lettered');
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE id = ?').get(first.jobId).status, 'dead_lettered');

    const cancellable = enqueueBackgroundJob(db, {
      ...firstInput, payload: { approvalId: 'approval-job-2' },
      idempotencyKey: 'workflow.approval.expire:approval-job-2', scheduledAt: '2026-12-03T10:05:00.000Z',
    });
    assert.equal(cancelPendingBackgroundJob(db, 'demo-leafypaw', 'workflow.approval.expire:approval-job-2', '2026-12-03T10:00:03.000Z'), true);
    assert.equal(cancelPendingBackgroundJob(db, 'demo-leafypaw', 'workflow.approval.expire:approval-job-2', '2026-12-03T10:00:04.000Z'), false);
    assert.equal(claimBackgroundJobs(db, 'worker-c', { now: '2026-12-03T10:10:00.000Z' }).some((job) => job.id === cancellable.jobId), false);

    const completable = enqueueBackgroundJob(db, {
      ...firstInput, payload: { approvalId: 'approval-job-3' },
      idempotencyKey: 'workflow.approval.expire:approval-job-3', scheduledAt: '2026-12-03T10:00:05.000Z',
    });
    const claimed = claimBackgroundJobs(db, 'worker-c', { now: '2026-12-03T10:00:05.000Z' });
    assert.ok(claimed.some((job) => job.id === completable.jobId));
    assert.equal(completeBackgroundJob(db, completable.jobId, 'worker-c', '2026-12-03T10:00:06.000Z'), true);
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE id = ?').get(completable.jobId).status, 'completed');
  } finally {
    db.close();
  }
});

test('workflow schedule job migration preserves queued work and is repeat safe', () => {
  const db = createDatabase(':memory:');
  try {
    const approval = enqueueBackgroundJob(db, {
      tenantId: DEMO_TENANT_ID, jobType: 'workflow.approval.expire', payload: { approvalId: 'schedule-migration-approval' },
      idempotencyKey: 'workflow.approval.expire:schedule-migration-approval',
      scheduledAt: '2026-12-03T11:00:00.000Z', createdAt: '2026-12-03T10:00:00.000Z',
    });
    db.exec(`
      ALTER TABLE background_jobs RENAME TO background_jobs_with_schedule;
      CREATE TABLE background_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        job_type TEXT NOT NULL CHECK (job_type IN ('workflow.approval.expire')),
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'cancelled', 'dead_lettered')),
        scheduled_at TEXT NOT NULL,
        available_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
        lease_owner TEXT,
        lease_expires_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, idempotency_key),
        CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
        CHECK ((status IN ('completed', 'cancelled') AND completed_at IS NOT NULL)
          OR (status NOT IN ('completed', 'cancelled') AND completed_at IS NULL))
      ) STRICT;
      INSERT INTO background_jobs SELECT * FROM background_jobs_with_schedule;
      DROP TABLE background_jobs_with_schedule;
      CREATE INDEX idx_background_jobs_ready ON background_jobs(status, available_at, created_at);
      CREATE INDEX idx_background_jobs_lease ON background_jobs(status, lease_expires_at);
    `);
    db.prepare("DELETE FROM app_migrations WHERE version = '2026-12-04-workflow-schedule-jobs-v1'").run();
    migrateWorkflowScheduleJobs(db);
    migrateWorkflowScheduleJobs(db);
    assert.equal(db.prepare('SELECT status, job_type FROM background_jobs WHERE id = ?').get(approval.jobId).status, 'pending');
    assert.equal(db.prepare('SELECT job_type FROM background_jobs WHERE id = ?').get(approval.jobId).job_type, 'workflow.approval.expire');

    const tick = enqueueBackgroundJob(db, {
      tenantId: DEMO_TENANT_ID, jobType: 'workflow.schedule.tick',
      payload: { workflowId: 'inventory.scheduled-summary', workflowVersion: 3, eventId: 'schedule-migration-event' },
      idempotencyKey: 'workflow.schedule.tick:27:inventory.scheduled-summary:3:2026-12-03T11:05:00.000Z',
      scheduledAt: '2026-12-03T11:05:00.000Z', createdAt: '2026-12-03T10:00:00.000Z',
    });
    const claimed = claimBackgroundJobs(db, 'schedule-migration-worker', { now: '2026-12-03T11:05:00.000Z' });
    assert.deepEqual(claimed.find((job) => job.id === tick.jobId)?.payload, {
      workflowId: 'inventory.scheduled-summary', workflowVersion: 3, eventId: 'schedule-migration-event',
    });
  } finally {
    db.close();
  }
});

test('workflow runtime migration creates version, run, approval and notification tables idempotently', () => {
  const db = createDatabase(':memory:');
  try {
    migrateWorkflowRuntime(db);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    for (const table of ['workflow_definitions', 'workflow_definition_versions', 'workflow_runs', 'workflow_step_runs', 'workflow_approvals', 'workflow_notifications']) {
      assert.ok(tables.has(table), `missing ${table}`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-03-workflow-runtime-v1'").get().count, 1);
  } finally {
    db.close();
  }
});

test('lot migration backfills existing aggregate stock and is safe to repeat', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE tenants (id TEXT PRIMARY KEY);
      CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE locations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE stock_balances (
        tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, location_id TEXT NOT NULL,
        on_hand_milli INTEGER NOT NULL, reserved_milli INTEGER NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE reservations (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, location_id TEXT NOT NULL
      );
      CREATE TABLE pick_confirmations (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL
      );
      CREATE TABLE inventory_movements (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL
      );
      INSERT INTO tenants VALUES ('tenant-old');
      INSERT INTO products VALUES ('product-old', 'tenant-old');
      INSERT INTO locations VALUES ('location-old', 'tenant-old');
      INSERT INTO stock_balances VALUES ('tenant-old', 'product-old', 'location-old', 12000, 3000, '2026-01-01T00:00:00.000Z');
      INSERT INTO reservations VALUES ('reservation-old', 'tenant-old', 'product-old', 'location-old');
      INSERT INTO pick_confirmations VALUES ('pick-old', 'tenant-old', 'product-old');
      INSERT INTO inventory_movements VALUES ('movement-old', 'tenant-old', 'product-old');
    `);

    migrateLotTracking(db);
    const balanceBeforeRepeat = db.prepare(`SELECT on_hand_milli, reserved_milli FROM lot_balances
      WHERE tenant_id = 'tenant-old' AND product_id = 'product-old' AND location_id = 'location-old'`).get();
    assert.deepEqual({ ...balanceBeforeRepeat }, { on_hand_milli: 12000, reserved_milli: 3000 });
    const lot = db.prepare(`SELECT id, lot_code, expiry_date FROM lots WHERE tenant_id = 'tenant-old' AND product_id = 'product-old'`).get();
    assert.equal(lot.lot_code, 'LEGACY-UNTRACKED');
    assert.equal(lot.expiry_date, null);
    assert.equal(db.prepare("SELECT lot_id FROM reservations WHERE id = 'reservation-old'").get().lot_id, lot.id);
    assert.equal(db.prepare("SELECT lot_id FROM pick_confirmations WHERE id = 'pick-old'").get().lot_id, lot.id);
    assert.equal(db.prepare("SELECT lot_id FROM inventory_movements WHERE id = 'movement-old'").get().lot_id, lot.id);

    migrateLotTracking(db);
    const afterRepeat = db.prepare(`SELECT SUM(on_hand_milli) AS on_hand, SUM(reserved_milli) AS reserved
      FROM lot_balances WHERE tenant_id = 'tenant-old' AND product_id = 'product-old' AND location_id = 'location-old'`).get();
    assert.deepEqual({ ...afterRepeat }, { on_hand: 12000, reserved: 3000 });
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM lots WHERE tenant_id = 'tenant-old'").get().count, 1);
  } finally {
    db.close();
  }
});

test('tenant module lifecycle migration creates repeat-safe activation tables', () => {
  const db = createDatabase(':memory:');
  try {
    migrateTenantModuleLifecycle(db);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    assert.ok(tables.has('module_registry_tenants'));
    assert.ok(tables.has('tenant_modules'));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version = '2026-12-04-tenant-module-lifecycle-v1'").get().count, 1);
  } finally {
    db.close();
  }
});
