import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqliteWarehouseAccessRepository } from '../apps/api/src/warehouse-access.ts';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';

const createdAt = '2026-12-12T12:00:00.000Z';

function addUser(db, id, role) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 'test-hash', ?, 1, ?)`)
    .run(id, DEMO_TENANT_ID, id, id, id, role, createdAt);
}

test('visible warehouse-code lookup is tenant-scoped and hides inaccessible and unknown warehouses equally', async () => {
  const db = createDatabase(':memory:');
  try {
    db.prepare('INSERT INTO warehouses (id, tenant_id, code, name, timezone) VALUES (?, ?, ?, ?, ?)')
      .run('warehouse-north', DEMO_TENANT_ID, 'WH-NORTH', 'North warehouse', 'Europe/Berlin');
    addUser(db, 'warehouse-viewer', 'operator');
    addUser(db, 'warehouse-unassigned', 'operator');
    addUser(db, 'warehouse-admin', 'admin');
    db.prepare(`INSERT INTO user_warehouse_access
      (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
      VALUES (?, 'warehouse-viewer', 'warehouse-main', 'view', ?, ?)`)
      .run(DEMO_TENANT_ID, createdAt, createdAt);

    const repository = new SqliteWarehouseAccessRepository(db);
    const viewer = { id: 'warehouse-viewer', tenantId: DEMO_TENANT_ID, role: 'operator' };
    assert.equal(await repository.visibleWarehouseIdByCode(viewer, 'wh-main'), 'warehouse-main');
    await assert.rejects(repository.visibleWarehouseIdByCode(viewer, 'WH-NORTH'),
      (error) => error?.code === 'WAREHOUSE_ACCESS_DENIED' && error?.statusCode === 403);
    await assert.rejects(repository.visibleWarehouseIdByCode(viewer, 'WH-UNKNOWN'),
      (error) => error?.code === 'WAREHOUSE_ACCESS_DENIED' && error?.statusCode === 403);

    await assert.rejects(repository.visibleWarehouseIdByCode({
      id: 'warehouse-unassigned', tenantId: DEMO_TENANT_ID, role: 'operator',
    }, 'WH-MAIN'), (error) => error?.code === 'WAREHOUSE_ACCESS_DENIED');
    assert.equal(await repository.visibleWarehouseIdByCode({
      id: 'warehouse-admin', tenantId: DEMO_TENANT_ID, role: 'admin',
    }, 'wh-north'), 'warehouse-north');
    await assert.rejects(repository.visibleWarehouseIdByCode({
      id: 'warehouse-admin', tenantId: 'other-tenant', role: 'admin',
    }, 'WH-MAIN'), (error) => error?.code === 'WAREHOUSE_ACCESS_DENIED');
  } finally {
    db.close();
  }
});
