import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteWorkflowDefinitionRepository } from '../apps/api/src/workflow-definition-repository.ts';
import { SqliteWorkflowQueueRepository } from '../apps/api/src/workflow-queue-repository.ts';

function definition(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'inventory.notify-count',
    name: 'Notify count',
    trigger: { eventType: 'inventory.count.post' },
    steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: 'Count posted', message: 'A count was posted.' }],
    ...overrides,
  };
}

function addAdmin(db, tenantId = DEMO_TENANT_ID, id = 'demo-admin') {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, ?, ?, 'Workflow Admin', 'test-hash', 'admin', 1, ?)`)
    .run(id, tenantId, id, id, '2026-12-03T00:00:00.000Z');
}

test('workflow definition repository stores immutable versions and scopes them by tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const otherTenant = 'workflow-definition-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    const repository = new SqliteWorkflowDefinitionRepository(db, { append: async () => {} }, new SqliteWorkflowQueueRepository(db));
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
    const created = await repository.create(context, { definition: definition(), active: false });
    const updated = await repository.update(context, definition().id, 1, {
      definition: definition({ name: 'Notify posted count' }), active: true,
    });

    assert.equal(created.version, 1);
    assert.equal(updated.version, 2);
    assert.equal(updated.active, true);
    assert.equal((await repository.list(otherTenant)).length, 0);
    assert.equal((await repository.list(DEMO_TENANT_ID))[0].name, 'Notify posted count');
    const versions = db.prepare(`SELECT version, definition_json FROM workflow_definition_versions
      WHERE tenant_id = ? AND workflow_id = ? ORDER BY version`).all(DEMO_TENANT_ID, definition().id);
    assert.equal(versions.length, 2);
    assert.equal(JSON.parse(versions[0].definition_json).name, 'Notify count');
    assert.equal(JSON.parse(versions[1].definition_json).name, 'Notify posted count');
    await assert.rejects(repository.update({ tenantId: otherTenant, actorId: 'other-admin' }, definition().id, 2, {
      definition: definition({ name: 'Cross-tenant edit' }), active: true,
    }), (error) => error?.code === 'WORKFLOW_NOT_FOUND');
  } finally {
    db.close();
  }
});

test('workflow definition repository rolls version writes back when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
    const writer = new SqliteWorkflowDefinitionRepository(db, { append: async () => {} }, new SqliteWorkflowQueueRepository(db));
    await writer.create(context, { definition: definition(), active: false });
    const auditFailure = new Error('audit writer unavailable');
    const failingRepository = new SqliteWorkflowDefinitionRepository(db, { append: async () => { throw auditFailure; } }, new SqliteWorkflowQueueRepository(db));

    await assert.rejects(failingRepository.update(context, definition().id, 1, {
      definition: definition({ name: 'Should roll back' }), active: true,
    }), (error) => error === auditFailure);

    assert.equal(Number(db.prepare('SELECT current_version FROM workflow_definitions WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, definition().id).current_version), 1);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM workflow_definition_versions
      WHERE tenant_id = ? AND workflow_id = ?`).get(DEMO_TENANT_ID, definition().id).count), 1);
    assert.equal((await failingRepository.list(DEMO_TENANT_ID))[0].name, 'Notify count');
  } finally {
    db.close();
  }
});

test('active interval definitions enqueue versioned ticks and updates cancel obsolete pending ticks', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const queue = new SqliteWorkflowQueueRepository(db);
    const repository = new SqliteWorkflowDefinitionRepository(db, { append: async () => {} }, queue);
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
    const intervalDefinition = definition({ id: 'inventory.hourly-summary', trigger: { type: 'interval', everyMinutes: 60 } });

    const created = await repository.create(context, { definition: intervalDefinition, active: true });
    const first = db.prepare(`SELECT id, job_type, payload_json, scheduled_at, status FROM background_jobs
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick'`).get(DEMO_TENANT_ID);
    assert.ok(first);
    assert.equal(first.status, 'pending');
    assert.equal(first.job_type, 'workflow.schedule.tick');
    assert.deepEqual(JSON.parse(first.payload_json).workflowId, intervalDefinition.id);
    assert.equal(JSON.parse(first.payload_json).workflowVersion, 1);
    assert.equal(Date.parse(first.scheduled_at) - Date.parse(created.createdAt), 60 * 60_000);

    const updated = await repository.update(context, intervalDefinition.id, 1, {
      definition: { ...intervalDefinition, name: 'Updated scheduled summary' }, active: true,
    });
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE id = ?').get(first.id).status, 'cancelled');
    const current = db.prepare(`SELECT payload_json, scheduled_at, status FROM background_jobs
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick' AND status = 'pending'`).get(DEMO_TENANT_ID);
    assert.equal(current.status, 'pending');
    assert.equal(JSON.parse(current.payload_json).workflowVersion, 2);
    assert.equal(Date.parse(current.scheduled_at) - Date.parse(updated.updatedAt), 60 * 60_000);

    await repository.update(context, intervalDefinition.id, 2, {
      definition: { ...intervalDefinition, name: 'Paused summary' }, active: false,
    });
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM background_jobs
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick' AND status = 'pending'`).get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});

test('failed scheduled definition audit rolls back the definition and its queued tick', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const repository = new SqliteWorkflowDefinitionRepository(db, {
      append: async () => { throw new Error('audit writer unavailable'); },
    }, new SqliteWorkflowQueueRepository(db));
    const scheduled = definition({ id: 'inventory.scheduled-summary', trigger: { type: 'interval', everyMinutes: 5 } });
    await assert.rejects(repository.create({ tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' }, {
      definition: scheduled, active: true,
    }), /audit writer unavailable/);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_definitions WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, scheduled.id).count), 0);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM background_jobs
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick'`).get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});
