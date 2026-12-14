import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createDatabase, DEMO_ACTOR_ID, DEMO_TENANT_ID, SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { SqliteInventoryMutationRepository } from '../apps/api/src/inventory-mutation-repository.ts';

const script = fileURLToPath(new URL('../scripts/inventory-reconcile.mjs', import.meta.url));

function runReconciliation(databasePath) {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, SQUIRREL_DB_PATH: databasePath },
  });
}

test('inventory reconciliation confirms ledger and reservation projections without writing', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'squirrel-reconcile-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const databasePath = join(temp, 'demo.sqlite');
  createDatabase(databasePath).close();

  const clean = runReconciliation(databasePath);
  assert.equal(clean.status, 0, clean.stderr || clean.stdout);
  const report = JSON.parse(clean.stdout);
  assert.equal(report.readOnly, true);
  assert.equal(report.mismatchCount, 0);
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((check) => check.mismatches.length === 0));

  const db = new DatabaseSync(databasePath);
  try {
    db.prepare(`UPDATE stock_balances SET on_hand_milli = on_hand_milli + 1000
      WHERE tenant_id = 'demo-leafypaw' AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run();
  } finally {
    db.close();
  }
  const corrupt = runReconciliation(databasePath);
  assert.equal(corrupt.status, 1, corrupt.stderr || corrupt.stdout);
  const mismatchReport = JSON.parse(corrupt.stdout);
  assert.ok(mismatchReport.mismatchCount >= 2);
  assert.ok(mismatchReport.checks.find((check) => check.id === 'ledger_to_stock_balances').mismatches.length > 0);
  const verifyDb = new DatabaseSync(databasePath);
  try {
    const balance = verifyDb.prepare(`SELECT on_hand_milli FROM stock_balances
      WHERE tenant_id = 'demo-leafypaw' AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get();
    assert.equal(Number(balance.on_hand_milli), 35_000, 'diagnostic must not repair or change stock');
  } finally {
    verifyDb.close();
  }
});

test('inventory reconciliation refuses to create a missing database', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'squirrel-reconcile-missing-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const databasePath = join(temp, 'missing.sqlite');
  const result = runReconciliation(databasePath);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Inventory database not found/);
});

test('inventory reconciliation stays balanced after pick and partial shipment', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'squirrel-reconcile-fulfillment-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const databasePath = join(temp, 'fulfillment.sqlite');
  const db = createDatabase(databasePath);
  try {
    db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES (?, ?, 'reconcile-actor', 'reconcile-actor', 'Reconciliation Actor', 'test-hash', 'admin', 1, ?)`)
      .run(DEMO_ACTOR_ID, DEMO_TENANT_ID, '2026-12-04T00:00:00.000Z');
    const repository = new SqliteInventoryMutationRepository(db, new SqliteAuditEventRepository(db));
    const order = await repository.createOrder({
      tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, idempotencyKey: 'reconcile-order',
    }, { customerName: 'Reconciliation test', warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '1' }] });
    const lineId = String(db.prepare('SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?')
      .get(DEMO_TENANT_ID, order.result.orderId).id);
    const reservationLocations = db.prepare(`SELECT DISTINCT location_id FROM reservations
      WHERE tenant_id = ? AND order_line_id = ? AND status = 'active'`).all(DEMO_TENANT_ID, lineId).map((row) => String(row.location_id));
    const shippingLocation = db.prepare(`SELECT id FROM locations
      WHERE tenant_id = ? AND warehouse_id = 'warehouse-main' AND kind = 'shipping' AND active = 1 LIMIT 1`)
      .get(DEMO_TENANT_ID);
    const locationScans = [...new Set([...reservationLocations, String(shippingLocation.id)])].map((locationId) => ({
      locationId,
      locationScanCode: String(db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?')
        .get(DEMO_TENANT_ID, locationId).code),
    }));
    const picked = await repository.pickOrder({
      tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, idempotencyKey: 'reconcile-pick',
    }, { orderId: order.result.orderId, locationScans });
    assert.equal(picked.result.picks.length, 1);
    const packed = await repository.packOrder({
      tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, idempotencyKey: 'reconcile-pack',
    }, { orderId: order.result.orderId, packageCode: 'RECONCILE-P1', lines: [{ lineId, quantity: '0.4' }] });
    const shipped = await repository.shipOrder({
      tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, idempotencyKey: 'reconcile-partial-ship',
    }, { orderId: order.result.orderId, packageIds: [packed.result.id] });
    assert.equal(shipped.result.shipments.length, 1);
  } finally {
    db.close();
  }
  const report = runReconciliation(databasePath);
  assert.equal(report.status, 0, report.stderr || report.stdout);
  assert.equal(JSON.parse(report.stdout).mismatchCount, 0);
});
