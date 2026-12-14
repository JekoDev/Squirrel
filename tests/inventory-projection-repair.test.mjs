import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repairInventoryProjections } from '../apps/api/src/inventory-projection-repair.ts';
import { createDatabase, DEMO_ACTOR_ID, DEMO_TENANT_ID } from '../packages/db/src/index.ts';

test('projection repair previews, fixes only derived balances, audits atomically, and is repeat-safe', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-projection-repair-'));
  const databasePath = join(dir, 'demo.sqlite');
  const db = createDatabase(databasePath);
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

  const baselineMovementCount = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count);
  db.prepare(`UPDATE stock_balances SET on_hand_milli = on_hand_milli + 1000, reserved_milli = reserved_milli + 100
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);
  db.prepare(`UPDATE lot_balances SET on_hand_milli = on_hand_milli + 1000, reserved_milli = reserved_milli + 100
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);

  const preview = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: false });
  assert.equal(preview.safe, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.verified, false);
  assert.deepEqual(preview.mismatchesBefore, { aggregate: 1, lot: 1 });
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), 35_000);

  const applied = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true });
  assert.equal(applied.safe, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.verified, true);
  assert.deepEqual(applied.updates, { aggregate: 1, lot: 1 });
  assert.deepEqual(applied.mismatchesAfter, { aggregate: 0, lot: 0 });
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), 34_000);
  assert.equal(Number(db.prepare(`SELECT reserved_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).reserved_milli), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count), baselineMovementCount,
    'the authoritative movement ledger must remain untouched');
  assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
    WHERE tenant_id = ? AND actor_id = ? AND action = 'inventory.projections.rebuild'`).get(DEMO_TENANT_ID, DEMO_ACTOR_ID).count), 1);
  assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM event_outbox
    WHERE tenant_id = ? AND event_type = 'inventory.projections.rebuild'`).get(DEMO_TENANT_ID).count), 1);

  const repeat = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true });
  assert.equal(repeat.applied, false);
  assert.equal(repeat.verified, true);
  assert.deepEqual(repeat.updates, { aggregate: 0, lot: 0 });
  assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
    WHERE tenant_id = ? AND action = 'inventory.projections.rebuild'`).get(DEMO_TENANT_ID).count), 1);

  db.exec(`CREATE TRIGGER reject_projection_repair_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'inventory.projections.rebuild'
    BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END;`);
  db.prepare(`UPDATE stock_balances SET on_hand_milli = on_hand_milli + 1000
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);
  db.prepare(`UPDATE lot_balances SET on_hand_milli = on_hand_milli + 1000
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);
  assert.throws(() => repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true }), /forced audit failure/);
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), 35_000,
    'projection updates roll back when the audit append fails');
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM lot_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), 35_000);
});

test('projection repair refuses ambiguous movement history without changing any projection', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-projection-repair-unsafe-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const movement = db.prepare(`SELECT id FROM inventory_movements WHERE tenant_id = ? LIMIT 1`).get(DEMO_TENANT_ID);
  db.prepare('UPDATE inventory_movements SET lot_id = NULL WHERE tenant_id = ? AND id = ?').run(DEMO_TENANT_ID, movement.id);
  const original = Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli);

  const result = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true });
  assert.equal(result.safe, false);
  assert.equal(result.applied, false);
  assert.equal(result.verified, false);
  assert.ok(result.blockers.includes('MOVEMENT_IDENTITY_INVALID'));
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), original);
  assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
    WHERE tenant_id = ? AND action = 'inventory.projections.rebuild'`).get(DEMO_TENANT_ID).count), 0);
});

test('projection repair refuses movement kinds with impossible source/destination shapes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-projection-repair-shape-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const lotId = db.prepare(`SELECT id FROM lots WHERE tenant_id = ? AND product_id = 'product-moss' LIMIT 1`)
    .get(DEMO_TENANT_ID).id;
  const insertMovement = db.prepare(`INSERT INTO inventory_movements
    (id, tenant_id, kind, product_id, source_location_id, destination_location_id, quantity_milli,
      reason, reference, actor_id, idempotency_key, created_at, lot_id)
    VALUES (?, ?, ?, 'product-moss', ?, ?, 1000, 'Invalid movement-shape fixture', NULL, ?, ?, ?, ?)`);
  const createdAt = new Date().toISOString();
  insertMovement.run('invalid-transfer-shape', DEMO_TENANT_ID, 'transfer', null, 'loc-a01', DEMO_ACTOR_ID,
    'invalid-transfer-shape-key', createdAt, lotId);
  insertMovement.run('invalid-count-shape', DEMO_TENANT_ID, 'count_adjustment', 'loc-a01', 'loc-a02', DEMO_ACTOR_ID,
    'invalid-count-shape-key', createdAt, lotId);
  const original = Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli);

  const result = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true });
  assert.equal(result.safe, false);
  assert.equal(result.applied, false);
  assert.ok(result.blockers.includes('MOVEMENT_ENDPOINT_SHAPE_INVALID'));
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), original);
});

test('projection repair refuses movements assigned to a structural parent location', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-projection-repair-parent-location-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version)
    VALUES ('repair-zone', ?, 'warehouse-main', 'REPAIR-ZONE', 'Repair zone', 'zone', NULL, 1, 1)`).run(DEMO_TENANT_ID);
  db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version)
    VALUES ('repair-bin', ?, 'warehouse-main', 'REPAIR-BIN', 'Repair bin', 'storage', 'repair-zone', 1, 1)`).run(DEMO_TENANT_ID);
  const lotId = db.prepare(`SELECT id FROM lots WHERE tenant_id = ? AND product_id = 'product-moss' LIMIT 1`)
    .get(DEMO_TENANT_ID).id;
  db.prepare(`INSERT INTO inventory_movements
    (id, tenant_id, kind, product_id, source_location_id, destination_location_id, quantity_milli,
      reason, reference, actor_id, idempotency_key, created_at, lot_id)
    VALUES ('repair-parent-movement', ?, 'opening_balance', 'product-moss', NULL, 'repair-zone', 1000,
      'Invalid parent-location fixture', NULL, ?, 'repair-parent-movement-key', ?, ?)`)
    .run(DEMO_TENANT_ID, DEMO_ACTOR_ID, new Date().toISOString(), lotId);
  const original = Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli);

  const result = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: true });
  assert.equal(result.safe, false);
  assert.equal(result.applied, false);
  assert.ok(result.blockers.includes('MOVEMENT_LOCATION_NOT_LEAF'));
  assert.equal(Number(db.prepare(`SELECT on_hand_milli FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), original);
  assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM stock_balances
    WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'repair-zone'`).get(DEMO_TENANT_ID).count), 0);
});

test('projection repair accepts historical movements at inactive leaf locations', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-projection-repair-inactive-leaf-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  db.prepare(`UPDATE locations SET active = 0 WHERE tenant_id = ? AND id = 'loc-a01'`).run(DEMO_TENANT_ID);

  const result = repairInventoryProjections(db, { tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, apply: false });
  assert.equal(result.safe, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.mismatchesBefore, { aggregate: 0, lot: 0 });
});
