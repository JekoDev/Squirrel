import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { appendAuditEvent, createDatabase, migrateBackgroundJobs, SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { parseWorkflowDefinition } from '../packages/domain/src/workflows.ts';
import { decideWorkflowApproval, processOutboxEvent, runWorkerBatch } from '../apps/api/src/workflow-worker.ts';
import { SqliteWorkflowRuntimeRepository } from '../apps/api/src/workflow-runtime-repository.ts';
import { SqliteWorkflowQueueRepository } from '../apps/api/src/workflow-queue-repository.ts';

const tenantId = 'demo-leafypaw';

function addUser(db) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('workflow-admin', ?, 'workflow-admin', 'workflow-admin', 'Workflow Admin', 'test-hash', 'admin', 1, ?)`)
    .run(tenantId, '2026-12-03T09:00:00.000Z');
}

function workflowRepositories(db) {
  const queue = new SqliteWorkflowQueueRepository(db);
  const runtime = new SqliteWorkflowRuntimeRepository(db, new SqliteAuditEventRepository(db), queue);
  return { queue, runtime };
}

function registerWorkflow(db, definition, createdAt = '2026-12-03T09:00:00.000Z') {
  const definitionJson = JSON.stringify(definition);
  const contentHash = createHash('sha256').update(definitionJson).digest('hex');
  const triggerEventType = definition.trigger.eventType ?? 'workflow.schedule.tick';
  db.prepare(`INSERT INTO workflow_definitions
    (id, tenant_id, name, trigger_event_type, current_version, active, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1, 'workflow-admin', ?, ?)`)
    .run(definition.id, tenantId, definition.name, triggerEventType, createdAt, createdAt);
  db.prepare(`INSERT INTO workflow_definition_versions
    (tenant_id, workflow_id, version, definition_json, content_hash, created_by, created_at)
    VALUES (?, ?, 1, ?, ?, 'workflow-admin', ?)`)
    .run(tenantId, definition.id, definitionJson, contentHash, createdAt);
}

function recordEvent(db, eventType, aggregateId, details, occurredAt) {
  const id = appendAuditEvent(db, {
    tenantId, actorId: 'workflow-admin', action: eventType, resourceType: 'inventory_movement', resourceId: aggregateId,
    details, occurredAt,
  });
  return {
    id, tenantId, eventType, aggregateType: 'inventory_movement', aggregateId,
    payload: { actorId: 'workflow-admin', details }, occurredAt,
    status: 'pending', attempts: 0, leaseOwner: null, leaseExpiresAt: null, lastError: null,
  };
}

test('worker creates one approval-gated run and resumes it once after an authorized decision', async () => {
  const db = createDatabase(':memory:');
  const eventTime = '2026-12-03T10:00:00.000Z';
  try {
    addUser(db);
    const definition = {
      schemaVersion: 1, id: 'inventory.review-variance', name: 'Review count variance',
      trigger: { eventType: 'inventory.count.post' },
      steps: [
        { id: 'variance', kind: 'condition', field: 'event.payload.details.variance', operator: 'not_equals', value: '0' },
        { id: 'approval', kind: 'approval', message: 'Review this count adjustment.', expiresAfterMinutes: 60 },
        { id: 'notify', kind: 'notification', severity: 'warning', title: 'Adjustment approved', message: 'Follow up on the count.' },
      ],
    };
    registerWorkflow(db, definition);
    const event = recordEvent(db, 'inventory.count.post', 'movement-1', { variance: '-2' }, eventTime);

    const { queue, runtime: repository } = workflowRepositories(db);
    const batch = await runWorkerBatch(queue, repository, 'workflow-worker', { now: eventTime, limit: 10, leaseMs: 30_000, maxAttempts: 3 });
    assert.deepEqual(batch, {
      claimed: 1, delivered: 1, retried: 0, deadLettered: 0, leaseLost: 0,
      jobsClaimed: 0, jobsCompleted: 0, jobsRetried: 0, jobsDeadLettered: 0, jobsLeaseLost: 0,
      runsCreated: 1, approvalsExpired: 0,
    });
    const run = db.prepare('SELECT id, workflow_version, status FROM workflow_runs WHERE tenant_id = ? AND event_id = ?')
      .get(tenantId, event.id);
    assert.equal(run.workflow_version, 1);
    assert.equal(run.status, 'waiting_approval');
    const approval = db.prepare(`SELECT id, action_digest, status FROM workflow_approvals WHERE tenant_id = ? AND run_id = ?`)
      .get(tenantId, run.id);
    assert.equal(approval.status, 'pending');
    const expiryJob = db.prepare(`SELECT id, status, job_type, scheduled_at, attempts FROM background_jobs WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(tenantId, `workflow.approval.expire:${approval.id}`);
    assert.deepEqual({ status: expiryJob.status, job_type: expiryJob.job_type, scheduled_at: expiryJob.scheduled_at, attempts: expiryJob.attempts }, {
      status: 'pending', job_type: 'workflow.approval.expire', scheduled_at: '2026-12-03T11:00:00.000Z', attempts: 0,
    });
    db.prepare('DELETE FROM background_jobs WHERE id = ?').run(expiryJob.id);
    db.prepare("DELETE FROM app_migrations WHERE version = '2026-12-03-background-jobs-v1'").run();
    db.exec('DROP TABLE background_jobs');
    migrateBackgroundJobs(db);
    migrateBackgroundJobs(db);
    const recoveredExpiryJob = db.prepare(`SELECT status, job_type, scheduled_at FROM background_jobs WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(tenantId, `workflow.approval.expire:${approval.id}`);
    assert.deepEqual({ ...recoveredExpiryJob }, {
      status: 'pending', job_type: 'workflow.approval.expire', scheduled_at: '2026-12-03T11:00:00.000Z',
    });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM background_jobs WHERE tenant_id = ? AND idempotency_key = ?')
      .get(tenantId, `workflow.approval.expire:${approval.id}`).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications WHERE tenant_id = ?').get(tenantId).count, 0);

    await assert.rejects(decideWorkflowApproval(repository, {
      tenantId, approvalId: approval.id, actorId: 'workflow-admin', actionDigest: '0'.repeat(64), decision: 'approve',
      decidedAt: '2026-12-03T10:01:00.000Z',
    }), { code: 'WORKFLOW_APPROVAL_DIGEST_MISMATCH' });
    assert.equal(db.prepare('SELECT status FROM workflow_approvals WHERE id = ?').get(approval.id).status, 'pending');

    const decision = await decideWorkflowApproval(repository, {
      tenantId, approvalId: approval.id, actorId: 'workflow-admin', actionDigest: approval.action_digest, decision: 'approve',
      decidedAt: '2026-12-03T10:01:00.000Z',
    });
    assert.deepEqual(decision, { status: 'approved', runId: run.id });
    assert.equal(db.prepare('SELECT status FROM workflow_runs WHERE id = ?').get(run.id).status, 'completed');
    assert.equal(db.prepare('SELECT status FROM workflow_approvals WHERE id = ?').get(approval.id).status, 'approved');
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE idempotency_key = ?')
      .get(`workflow.approval.expire:${approval.id}`).status, 'cancelled');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications WHERE tenant_id = ?').get(tenantId).count, 1);

    assert.equal(await processOutboxEvent(repository, event, '2026-12-03T10:02:00.000Z'), 0, 'replaying the event does not create another run');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_runs WHERE tenant_id = ? AND event_id = ?').get(tenantId, event.id).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications WHERE tenant_id = ?').get(tenantId).count, 1);
    await assert.rejects(decideWorkflowApproval(repository, {
      tenantId, approvalId: approval.id, actorId: 'workflow-admin', actionDigest: approval.action_digest, decision: 'approve',
      decidedAt: '2026-12-03T10:02:00.000Z',
    }), { code: 'WORKFLOW_APPROVAL_ALREADY_DECIDED' });
  } finally {
    db.close();
  }
});

test('worker expires approvals atomically and stops later workflow steps', async () => {
  const db = createDatabase(':memory:');
  const eventTime = '2026-12-03T10:00:00.000Z';
  try {
    addUser(db);
    const definition = {
      schemaVersion: 1, id: 'catalog.review-update', name: 'Review catalog update',
      trigger: { eventType: 'catalog.product.update' },
      steps: [
        { id: 'approval', kind: 'approval', message: 'Review this product change.', expiresAfterMinutes: 1 },
        { id: 'notify', kind: 'notification', severity: 'notice', title: 'Product updated', message: 'The product update was reviewed.' },
      ],
    };
    registerWorkflow(db, definition);
    const event = recordEvent(db, 'catalog.product.update', 'product-1', { sku: 'MOSS-001' }, eventTime);
    const { queue, runtime: repository } = workflowRepositories(db);
    const batch = await runWorkerBatch(queue, repository, 'workflow-worker', { now: eventTime, limit: 10, maxAttempts: 3 });
    assert.equal(batch.runsCreated, 1);
    assert.equal(batch.delivered, 1);

    const expired = await runWorkerBatch(queue, repository, 'workflow-worker', { now: '2026-12-03T10:01:00.000Z', limit: 10, maxAttempts: 3 });
    assert.equal(expired.approvalsExpired, 1);
    assert.equal(expired.jobsClaimed, 1);
    assert.equal(expired.jobsCompleted, 1);
    assert.equal(db.prepare('SELECT status FROM workflow_runs WHERE tenant_id = ? AND event_id = ?').get(tenantId, event.id).status, 'expired');
    assert.equal(db.prepare('SELECT status FROM workflow_approvals WHERE tenant_id = ? AND run_id = (SELECT id FROM workflow_runs WHERE event_id = ?)')
      .get(tenantId, event.id).status, 'expired');
    assert.equal(db.prepare('SELECT status FROM workflow_step_runs WHERE tenant_id = ? AND run_id = (SELECT id FROM workflow_runs WHERE event_id = ?) AND step_id = ?')
      .get(tenantId, event.id, 'notify').status, 'skipped');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications WHERE tenant_id = ?').get(tenantId).count, 0);
    const approvalId = db.prepare(`SELECT id FROM workflow_approvals WHERE tenant_id = ?
      AND run_id = (SELECT id FROM workflow_runs WHERE event_id = ?)`).get(tenantId, event.id).id;
    assert.equal(db.prepare('SELECT status FROM background_jobs WHERE idempotency_key = ?')
      .get(`workflow.approval.expire:${approvalId}`).status, 'completed');
  } finally {
    db.close();
  }
});

test('system control events cannot trigger user workflows', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db);
    registerWorkflow(db, {
      schemaVersion: 1, id: 'system.replay-observer', name: 'Replay observer',
      trigger: { eventType: 'system.outbox.dead_letter.replay' },
      steps: [{ id: 'notify', kind: 'notification', severity: 'warning', title: 'Replay', message: 'A replay occurred.' }],
    });
    const event = recordEvent(db, 'system.outbox.dead_letter.replay', 'outbox-event-1', { reason: 'control event' }, '2026-12-03T10:00:00.000Z');
    assert.equal(await processOutboxEvent(workflowRepositories(db).runtime, event, '2026-12-03T10:00:01.000Z'), 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_runs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workflow_notifications').get().count, 0);
  } finally {
    db.close();
  }
});

test('interval workflow ticks create one audited run and a durable next tick across lease retries', async () => {
  const db = createDatabase(':memory:');
  const scheduledAt = '2026-12-03T12:00:00.000Z';
  try {
    addUser(db);
    const definition = {
      schemaVersion: 1, id: 'inventory.scheduled-summary', name: 'Scheduled summary',
      trigger: { type: 'interval', everyMinutes: 5 },
      steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: 'Scheduled check', message: 'The scheduled check ran.' }],
    };
    assert.deepEqual(parseWorkflowDefinition(definition).trigger, { type: 'interval', everyMinutes: 5 });
    assert.throws(() => parseWorkflowDefinition({
      ...definition, trigger: { type: 'interval', everyMinutes: 0 },
    }), /everyMinutes/);
    registerWorkflow(db, definition);
    const { queue, runtime } = workflowRepositories(db);
    const enqueued = await queue.enqueueWorkflowSchedule({
      tenantId, workflowId: definition.id, workflowVersion: 1, scheduledAt, createdAt: '2026-12-03T11:55:00.000Z',
    });
    assert.equal(enqueued.inserted, true);
    const firstClaim = await queue.claimBackgroundJobs('schedule-worker-one', { now: scheduledAt, leaseMs: 1_000 });
    const firstJob = firstClaim.find((job) => job.id === enqueued.jobId);
    assert.ok(firstJob);
    assert.equal(firstJob.jobType, 'workflow.schedule.tick');
    assert.equal(await runtime.processScheduledTick(tenantId, firstJob.payload, firstJob.scheduledAt, scheduledAt), true);

    const retryAt = '2026-12-03T12:00:01.001Z';
    const reclaimed = await queue.claimBackgroundJobs('schedule-worker-two', { now: retryAt, leaseMs: 1_000 });
    const retryJob = reclaimed.find((job) => job.id === enqueued.jobId);
    assert.ok(retryJob);
    assert.equal(await runtime.processScheduledTick(tenantId, retryJob.payload, retryJob.scheduledAt, retryAt), false);
    assert.equal(await queue.completeBackgroundJob(retryJob.id, 'schedule-worker-two', retryAt), true);

    const run = db.prepare(`SELECT runs.event_id, runs.event_snapshot_json, runs.status
      FROM workflow_runs AS runs WHERE runs.tenant_id = ? AND runs.workflow_id = ?`).get(tenantId, definition.id);
    assert.ok(run);
    assert.equal(run.status, 'completed');
    const event = JSON.parse(run.event_snapshot_json);
    assert.equal(event.eventType, 'workflow.schedule.tick');
    assert.equal(event.occurredAt, scheduledAt);
    assert.equal(event.aggregateId, definition.id);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM workflow_runs
      WHERE tenant_id = ? AND workflow_id = ?`).get(tenantId, definition.id).count), 1);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM workflow_notifications
      WHERE tenant_id = ?`).get(tenantId).count), 1);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
      WHERE tenant_id = ? AND id = ? AND action = 'workflow.schedule.tick'`).get(tenantId, run.event_id).count), 1);
    const scheduledEvents = db.prepare(`SELECT status FROM event_outbox WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, run.event_id);
    assert.equal(scheduledEvents.status, 'pending');
    const storedOutboxEvent = db.prepare(`SELECT event_type, aggregate_id, payload_json, occurred_at
      FROM event_outbox WHERE tenant_id = ? AND id = ?`).get(tenantId, run.event_id);
    assert.equal(storedOutboxEvent.event_type, event.eventType);
    assert.equal(storedOutboxEvent.aggregate_id, event.aggregateId);
    assert.deepEqual(JSON.parse(storedOutboxEvent.payload_json), event.payload);
    assert.equal(storedOutboxEvent.occurred_at, event.occurredAt);

    const jobs = db.prepare(`SELECT job_type, status, scheduled_at FROM background_jobs
      WHERE tenant_id = ? ORDER BY scheduled_at`).all(tenantId);
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].status, 'completed');
    assert.equal(jobs[1].status, 'pending');
    assert.equal(jobs[1].scheduled_at, '2026-12-03T12:05:00.000Z');
  } finally {
    db.close();
  }
});

test('scheduled jobs for disabled or superseded workflow versions are no-ops', async () => {
  const db = createDatabase(':memory:');
  try {
    addUser(db);
    const definition = {
      schemaVersion: 1, id: 'inventory.stale-schedule', name: 'Stale schedule',
      trigger: { type: 'interval', everyMinutes: 10 },
      steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: 'Should not run', message: 'Stale.' }],
    };
    registerWorkflow(db, definition);
    const { queue, runtime } = workflowRepositories(db);
    const enqueued = await queue.enqueueWorkflowSchedule({
      tenantId, workflowId: definition.id, workflowVersion: 1, scheduledAt: '2026-12-03T13:00:00.000Z',
      createdAt: '2026-12-03T12:50:00.000Z',
    });
    db.prepare(`UPDATE workflow_definitions SET active = 0, current_version = 2 WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, definition.id);
    const claimed = await queue.claimBackgroundJobs('stale-schedule-worker', { now: '2026-12-03T13:00:00.000Z' });
    const job = claimed.find((candidate) => candidate.id === enqueued.jobId);
    assert.ok(job);
    assert.equal(await runtime.processScheduledTick(tenantId, job.payload, job.scheduledAt, '2026-12-03T13:00:00.000Z'), false);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_runs WHERE tenant_id = ? AND workflow_id = ?')
      .get(tenantId, definition.id).count), 0);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM background_jobs
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick'`).get(tenantId).count), 1);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
      WHERE tenant_id = ? AND action = 'workflow.schedule.tick'`).get(tenantId).count), 0);
  } finally {
    db.close();
  }
});

test('a late interval tick skips missed periods instead of enqueuing a catch-up burst', async () => {
  const db = createDatabase(':memory:');
  const scheduledAt = '2026-12-03T14:00:00.000Z';
  try {
    addUser(db);
    const definition = {
      schemaVersion: 1, id: 'inventory.late-scheduled-summary', name: 'Late scheduled summary',
      trigger: { type: 'interval', everyMinutes: 5 },
      steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: 'Scheduled check', message: 'One late check ran.' }],
    };
    registerWorkflow(db, definition);
    const { queue, runtime } = workflowRepositories(db);
    const enqueued = await queue.enqueueWorkflowSchedule({
      tenantId, workflowId: definition.id, workflowVersion: 1, scheduledAt, createdAt: '2026-12-03T13:55:00.000Z',
    });
    const claimed = await queue.claimBackgroundJobs('late-schedule-worker', { now: '2026-12-03T14:17:00.000Z' });
    const job = claimed.find((candidate) => candidate.id === enqueued.jobId);
    assert.ok(job);
    assert.equal(await runtime.processScheduledTick(tenantId, job.payload, job.scheduledAt, '2026-12-03T14:17:00.000Z'), true);
    const next = db.prepare(`SELECT scheduled_at FROM background_jobs WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick'
      AND status = 'pending'`).get(tenantId);
    assert.equal(next.scheduled_at, '2026-12-03T14:20:00.000Z');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_runs WHERE tenant_id = ? AND workflow_id = ?')
      .get(tenantId, definition.id).count), 1);
  } finally {
    db.close();
  }
});

test('worker checks the actual lease deadline after slow handlers and skips expired work', async t => {
  const db = createDatabase(':memory:');
  const start = '2026-12-03T10:00:00.000Z';
  t.mock.timers.enable({ apis:['Date'], now:Date.parse(start) });
  try {
    addUser(db);
    const {queue} = workflowRepositories(db);
    for (const id of ['one','two']) {
      recordEvent(db,'inventory.count.post',id,{variance:'1'},start);
      await queue.enqueueWorkflowSchedule({tenantId,workflowId:id,workflowVersion:1,scheduledAt:start,createdAt:start});
    }
    let events = 0, jobs = 0;
    const slow = {
      async listActiveDefinitions() { events++; t.mock.timers.tick(1001); return []; },
      async processScheduledTick() { jobs++; t.mock.timers.tick(1001); throw new Error('Slow handler'); },
    };
    const batch = await runWorkerBatch(queue,slow,'slow-worker',{leaseMs:1000});
    assert.equal(events,1);
    assert.equal(jobs,1);
    assert.equal(batch.leaseLost,2);
    assert.equal(batch.jobsLeaseLost,2);
    assert.equal(batch.delivered,0);
    assert.equal(batch.jobsRetried,0);
    assert.equal((await queue.claimOutboxEvents('second-worker')).length,2);
    assert.equal((await queue.claimBackgroundJobs('second-worker')).length,2);
  } finally { db.close(); }
});
