import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteModuleLifecycleRepository } from '../apps/api/src/module-lifecycle-repository.ts';

function descriptor(moduleId, kind = 'logic', dependencies = []) {
  return {
    moduleId,
    publisher: 'leafypaw', trustTier:'core',
    version: '1.0.0',
    kind,
    name: { en: moduleId, de: moduleId },
    description: { en: 'Test module', de: 'Testmodul' },
    permissions: [],
    dependencies,
    actions: [],
    ...(kind === 'visual' ? { renderer: { component: 'metric-card', config: {} } } : {}),
  };
}

function addAdmin(db, tenantId = DEMO_TENANT_ID) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('module-admin', ?, 'module.admin', 'module.admin', 'Module Admin', 'test-hash', 'admin', 1, ?)`)
    .run(tenantId, new Date().toISOString());
}

test('module activation is tenant-scoped, versioned and respects required dependencies', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const audit = [];
    const repository = new SqliteModuleLifecycleRepository(db, { append: async (event) => { audit.push(event); } });
    const data = descriptor('leafypaw.inventory.stock-data');
    const visual = descriptor('leafypaw.inventory.stock-overview', 'visual', [
      { moduleId: data.moduleId, version: '^1.0.0', optional: false },
    ]);
    repository.initializeTenant(DEMO_TENANT_ID, [data, visual]);
    repository.initializeTenant(DEMO_TENANT_ID, [data, visual]);
    assert.deepEqual(repository.list(DEMO_TENANT_ID, [data, visual]).map((item) => item.enabled), [true, true]);

    const otherTenantId = 'module-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenantId, 'Other tenant', 'en', 'Europe/Berlin', new Date().toISOString());
    const otherState = repository.list(otherTenantId, [data])[0];
    assert.equal(otherState.enabled, false);
    assert.equal(otherState.lifecycleState, 'not_enabled');

    await assert.rejects(repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], data.moduleId, false, 1),
      (error) => error?.code === 'MODULE_REQUIRED_BY_ENABLED_MODULE');
    const visualOff = await repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], visual.moduleId, false, 1);
    assert.equal(visualOff.enabled, false);
    assert.equal(visualOff.stateVersion, 2);
    const dataOff = await repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], data.moduleId, false, 1);
    assert.equal(dataOff.stateVersion, 2);
    await assert.rejects(repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], visual.moduleId, true, 1),
      (error) => error?.code === 'MODULE_STATE_CONFLICT');
    await assert.rejects(repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], visual.moduleId, true, 2),
      (error) => error?.code === 'MODULE_DEPENDENCY_DISABLED');

    const dataOn = await repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], data.moduleId, true, 2);
    assert.equal(dataOn.enabled, true);
    const visualOn = await repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [data, visual], visual.moduleId, true, 2);
    assert.equal(visualOn.enabled, true);
    assert.deepEqual(audit.map((event) => event.action), ['module.disable', 'module.disable', 'module.enable', 'module.enable']);
  } finally {
    db.close();
  }
});

test('module activation rolls back when its audit append fails and new packages stay disabled', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const module = descriptor('leafypaw.test.new-module');
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteModuleLifecycleRepository(db, { append: async () => { throw auditFailure; } });
    repository.initializeTenant(DEMO_TENANT_ID, []);
    assert.equal(repository.list(DEMO_TENANT_ID, [module])[0].lifecycleState, 'not_enabled');
    await assert.rejects(repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [module], module.moduleId, true, 0),
      (error) => error === auditFailure);
    assert.equal(repository.list(DEMO_TENANT_ID, [module])[0].lifecycleState, 'not_enabled');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tenant_modules WHERE tenant_id = ? AND module_id = ?')
      .get(DEMO_TENANT_ID, module.moduleId).count, 0);
  } finally {
    db.close();
  }
});

test('disabling a changed package cannot bypass the required version migration', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const original = descriptor('leafypaw.inventory.stock-data');
    const repository = new SqliteModuleLifecycleRepository(db, { append: async () => {} });
    repository.initializeTenant(DEMO_TENANT_ID, [original]);
    const updated = { ...original, version: '2.0.0' };
    const current = repository.list(DEMO_TENANT_ID, [updated])[0];
    assert.equal(current.enabled, false);
    assert.equal(current.lifecycleState, 'version_changed');
    assert.equal(current.recordedVersion, '1.0.0');

    const inactive = await repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [updated], updated.moduleId, false, 1);
    assert.deepEqual(inactive, current);
    await assert.rejects(repository.setEnabled({ tenantId: DEMO_TENANT_ID, actorId: 'module-admin' }, [updated], updated.moduleId, true, 1),
      (error) => error?.code === 'MODULE_VERSION_MIGRATION_REQUIRED');
    assert.equal(repository.list(DEMO_TENANT_ID, [updated])[0].lifecycleState, 'version_changed');
  } finally {
    db.close();
  }
});
