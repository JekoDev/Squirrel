import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { appendAuditEvent, createDatabase, DEMO_TENANT_ID, SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { decideWorkflowApproval } from '../apps/api/src/workflow-worker.ts';
import { SqliteWorkflowRuntimeRepository } from '../apps/api/src/workflow-runtime-repository.ts';
import { SqliteWorkflowQueueRepository } from '../apps/api/src/workflow-queue-repository.ts';
import { SqliteWorkflowDefinitionRepository } from '../apps/api/src/workflow-definition-repository.ts';
import { planWorkflow } from '../packages/domain/src/workflows.ts';

const createdAt = '2026-12-03T10:00:00.000Z';

function addAdmin(db) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('runtime-repository-admin', ?, 'runtime-admin', 'runtime-admin', 'Runtime Admin', 'test-hash', 'admin', 1, ?)`)
    .run(DEMO_TENANT_ID, createdAt);
}

function workflowDefinition() {
  return {
    schemaVersion: 1,
    id: 'inventory.repository-approval',
    name: 'Repository approval',
    trigger: { eventType: 'inventory.count.post' },
    steps: [
      { id: 'approval', kind: 'approval', message: 'Review the count.', expiresAfterMinutes: 60 },
      { id: 'notify', kind: 'notification', severity: 'notice', title: 'Count reviewed', message: 'The count was reviewed.' },
    ],
  };
}

function registerWorkflow(db, definition) {
  const definitionJson = JSON.stringify(definition);
  const contentHash = createHash('sha256').update(definitionJson).digest('hex');
  db.prepare(`INSERT INTO workflow_definitions
    (id, tenant_id, name, trigger_event_type, current_version, active, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1, 'runtime-repository-admin', ?, ?)`)
    .run(definition.id, DEMO_TENANT_ID, definition.name, definition.trigger.eventType, createdAt, createdAt);
  db.prepare(`INSERT INTO workflow_definition_versions
    (tenant_id, workflow_id, version, definition_json, content_hash, created_by, created_at)
    VALUES (?, ?, 1, ?, ?, 'runtime-repository-admin', ?)`)
    .run(DEMO_TENANT_ID, definition.id, definitionJson, contentHash, createdAt);
}

function recordEvent(db) {
  const id = appendAuditEvent(db, {
    tenantId: DEMO_TENANT_ID, actorId: 'runtime-repository-admin', action: 'inventory.count.post',
    resourceType: 'inventory_movement', resourceId: 'movement-runtime-repository',
    details: { variance: '-1' }, occurredAt: createdAt,
  });
  return {
    id, tenantId: DEMO_TENANT_ID, eventType: 'inventory.count.post', aggregateType: 'inventory_movement',
    aggregateId: 'movement-runtime-repository',
    payload: { actorId: 'runtime-repository-admin', details: { variance: '-1' } }, occurredAt: createdAt,
  };
}

async function seedPendingApproval(db, repository) {
  const definition = workflowDefinition();
  registerWorkflow(db, definition);
  const event = recordEvent(db);
  await repository.createRun({ id: definition.id, tenantId: DEMO_TENANT_ID, currentVersion: 1, definition }, event,
    planWorkflow(definition,event), createdAt);
  const approval = db.prepare(`SELECT id, action_digest FROM workflow_approvals
    WHERE tenant_id = ? AND run_id = (SELECT id FROM workflow_runs WHERE tenant_id = ? AND event_id = ?)`)
    .get(DEMO_TENANT_ID, DEMO_TENANT_ID, event.id);
  const run = db.prepare('SELECT id FROM workflow_runs WHERE tenant_id = ? AND event_id = ?').get(DEMO_TENANT_ID, event.id);
  return { definition, event, approval, run };
}

test('a worker holding a stale workflow cannot start it after archive, and a failed archive rolls back',async t=>{
  const db=createDatabase(':memory:');
  t.after(()=>db.close());
  addAdmin(db);
  const queue=new SqliteWorkflowQueueRepository(db);
  const audit=new SqliteAuditEventRepository(db);
  const runtime=new SqliteWorkflowRuntimeRepository(db,audit,queue);
  const definitions=new SqliteWorkflowDefinitionRepository(db,audit,queue);
  const context={tenantId:DEMO_TENANT_ID,actorId:'runtime-repository-admin'};
  const definition=workflowDefinition();
  await definitions.create(context,{definition,active:true});
  const event=recordEvent(db);
  const [snapshot]=await runtime.listActiveDefinitions(context.tenantId,event.eventType);
  const plan=planWorkflow(definition,event);
  await assert.rejects(runtime.createRun(snapshot,event,{...plan,steps:[]},createdAt),{code:'WORKFLOW_DEFINITION_MISMATCH'});
  const failing=new SqliteWorkflowDefinitionRepository(db,{async append(){throw Error('audit unavailable');}},queue);
  await assert.rejects(failing.archive(context,definition.id,1),/audit unavailable/);
  assert.equal((await definitions.list(context.tenantId))[0].active,true);
  await definitions.archive(context,definition.id,1);
  assert.equal(await runtime.createRun(snapshot,event,plan,createdAt),false);
  assert.deepEqual(await runtime.listRuns(context.tenantId),[]);
  assert.deepEqual(await runtime.listActiveDefinitions(context.tenantId,event.eventType),[]);
});

test('workflow runtime repository scopes run, approval and notification reads by tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const otherTenant = 'workflow-runtime-repository-other';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', createdAt);
    const queue = new SqliteWorkflowQueueRepository(db);
    const repository = new SqliteWorkflowRuntimeRepository(db, new SqliteAuditEventRepository(db), queue);
    await seedPendingApproval(db, repository);

    assert.equal((await repository.listRuns(DEMO_TENANT_ID)).length, 1);
    assert.equal((await repository.listPendingApprovals(DEMO_TENANT_ID)).length, 1);
    assert.deepEqual(await repository.listNotifications(DEMO_TENANT_ID), []);
    assert.deepEqual(await repository.listRuns(otherTenant), []);
    assert.deepEqual(await repository.listPendingApprovals(otherTenant), []);
    assert.deepEqual(await repository.listNotifications(otherTenant), []);
  } finally {
    db.close();
  }
});

test('workflow approval decision and expiry-job cancellation roll back when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const queue = new SqliteWorkflowQueueRepository(db);
    const workingRepository = new SqliteWorkflowRuntimeRepository(db, new SqliteAuditEventRepository(db), queue);
    const { approval, run } = await seedPendingApproval(db, workingRepository);
    const auditFailure = new Error('audit writer unavailable');
    const failingRepository = new SqliteWorkflowRuntimeRepository(db, { append: async () => { throw auditFailure; } }, queue);

    await assert.rejects(decideWorkflowApproval(failingRepository, {
      tenantId: DEMO_TENANT_ID, approvalId: approval.id, actorId: 'runtime-repository-admin',
      actionDigest: approval.action_digest, decision: 'approve', decidedAt: '2026-12-03T10:01:00.000Z',
    }), (error) => error === auditFailure);

    assert.equal(db.prepare('SELECT status FROM workflow_approvals WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, approval.id).status, 'pending');
    assert.equal(db.prepare('SELECT status FROM workflow_runs WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, run.id).status, 'waiting_approval');
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, `workflow.approval.expire:${approval.id}`).status, 'pending');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), 0);
  } finally {
    db.close();
  }
});
