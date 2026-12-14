import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendAuditEvent, createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteWorkflowQueueRepository } from '../apps/api/src/workflow-queue-repository.ts';

const occurredAt = '2026-12-03T10:00:00.000Z';

test('workflow queue repository scopes dead letters and replays atomically through the async port', async () => {
  const db = createDatabase(':memory:');
  try {
    const queue = new SqliteWorkflowQueueRepository(db);
    const otherTenant = 'queue-repository-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', occurredAt);
    const eventId = appendAuditEvent(db, {
      tenantId: DEMO_TENANT_ID, actorId: 'queue-repository-admin', action: 'inventory.receipt.post',
      resourceType: 'receipt', resourceId: 'receipt-queue-repository', details: {}, occurredAt,
    });
    db.prepare(`UPDATE event_outbox SET status = 'dead_lettered', attempts = 3, last_error = 'temporary failure'
      WHERE tenant_id = ? AND id = ?`).run(DEMO_TENANT_ID, eventId);

    assert.deepEqual(await queue.listDeadLetters(otherTenant), []);
    assert.deepEqual(await queue.listDeadLetters(DEMO_TENANT_ID), [{
      id: eventId, eventType: 'inventory.receipt.post', aggregateType: 'receipt', aggregateId: 'receipt-queue-repository',
      attempts: 3, lastError: 'temporary failure', occurredAt,
    }]);

    const replay = await queue.replayDeadLetter({
      tenantId: DEMO_TENANT_ID, eventId, actorId: 'queue-repository-admin', reason: 'Retry after inspecting the failure.', replayedAt: '2026-12-03T10:01:00.000Z',
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(db.prepare('SELECT status, attempts FROM event_outbox WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, eventId).status, 'pending');
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
      WHERE tenant_id = ? AND action = 'system.outbox.dead_letter.replay'`).get(DEMO_TENANT_ID).count), 1);

    const claimed = await queue.claimOutboxEvents('queue-repository-worker', { now: '2026-12-03T10:01:00.000Z', limit: 10 });
    assert.ok(claimed.some((event) => event.id === eventId));
    assert.equal(await queue.retryOutboxEvent(eventId, 'queue-repository-worker', 'temporary failure',
      '2026-12-03T10:01:02.000Z', 3, '2026-12-03T10:01:01.000Z'), 'pending');
    const retried = await queue.claimOutboxEvents('queue-repository-worker', { now: '2026-12-03T10:01:02.000Z', limit: 10 });
    assert.ok(retried.some((event) => event.id === eventId));
    assert.equal(await queue.acknowledgeOutboxEvent(eventId, 'queue-repository-worker', '2026-12-03T10:01:03.000Z'), true);
  } finally {
    db.close();
  }
});

test('workflow expiry jobs participate in the caller transaction and expose async worker operations', async () => {
  const db = createDatabase(':memory:');
  try {
    const queue = new SqliteWorkflowQueueRepository(db);
    const input = {
      tenantId: DEMO_TENANT_ID, approvalId: 'queue-repository-approval-1',
      scheduledAt: '2026-12-03T11:00:00.000Z', createdAt: occurredAt,
    };

    db.exec('BEGIN IMMEDIATE');
    await queue.enqueueApprovalExpiry(input);
    db.exec('ROLLBACK');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM background_jobs WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count), 0);

    const enqueued = await queue.enqueueApprovalExpiry(input);
    assert.equal(enqueued.inserted, true);
    assert.equal(await queue.cancelApprovalExpiry(DEMO_TENANT_ID, input.approvalId, '2026-12-03T10:00:01.000Z'), true);
    assert.equal((await queue.claimBackgroundJobs('queue-repository-worker', { now: '2026-12-03T12:00:00.000Z' }))
      .some((job) => job.id === enqueued.jobId), false);

    const second = await queue.enqueueApprovalExpiry({ ...input, approvalId: 'queue-repository-approval-2' });
    const claimed = await queue.claimBackgroundJobs('queue-repository-worker', { now: '2026-12-03T12:00:00.000Z' });
    assert.ok(claimed.some((job) => job.id === second.jobId));
    assert.equal(await queue.retryBackgroundJob(second.jobId, 'queue-repository-worker', 'temporary failure',
      '2026-12-03T12:00:02.000Z', '2026-12-03T12:00:01.000Z'), 'pending');
    const retried = await queue.claimBackgroundJobs('queue-repository-worker', { now: '2026-12-03T12:00:02.000Z' });
    assert.ok(retried.some((job) => job.id === second.jobId));
    assert.equal(await queue.completeBackgroundJob(second.jobId, 'queue-repository-worker', '2026-12-03T12:00:03.000Z'), true);
  } finally {
    db.close();
  }
});

test('scheduled-job dead letters are tenant-scoped and replay atomically with an audit reason', async () => {
  const db = createDatabase(':memory:');
  try {
    const queue = new SqliteWorkflowQueueRepository(db);
    const otherTenant = 'queue-repository-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', occurredAt);
    const queued = await queue.enqueueApprovalExpiry({
      tenantId: DEMO_TENANT_ID,
      approvalId: 'queue-repository-expired-approval',
      scheduledAt: '2026-12-03T11:00:00.000Z',
      createdAt: occurredAt,
    });
    const failedAt = '2026-12-03T10:30:00.000Z';
    db.prepare(`UPDATE background_jobs SET status = 'dead_lettered', attempts = 4, last_error = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?`).run('expiry handler failed', failedAt, DEMO_TENANT_ID, queued.jobId);

    assert.deepEqual(await queue.listDeadLetterJobs(otherTenant), []);
    assert.deepEqual(await queue.listDeadLetterJobs(DEMO_TENANT_ID), [{
      id: queued.jobId,
      jobType: 'workflow.approval.expire',
      targetId: 'queue-repository-expired-approval',
      workflowVersion: null,
      scheduledAt: '2026-12-03T11:00:00.000Z',
      attempts: 4,
      lastError: 'expiry handler failed',
      failedAt,
    }]);

    const replay = await queue.replayDeadLetterJob({
      tenantId: DEMO_TENANT_ID,
      jobId: queued.jobId,
      actorId: 'queue-repository-admin',
      reason: 'Retry after checking the failed approval.',
      replayedAt: '2026-12-03T10:31:00.000Z',
    });
    assert.deepEqual(replay, {
      status: 'replayed',
      jobId: queued.jobId,
      jobType: 'workflow.approval.expire',
      previousAttempts: 4,
      previousError: 'expiry handler failed',
      replayedAt: '2026-12-03T10:31:00.000Z',
    });
    assert.deepEqual({ ...db.prepare(`SELECT status, attempts, last_error, available_at FROM background_jobs
      WHERE tenant_id = ? AND id = ?`).get(DEMO_TENANT_ID, queued.jobId) }, {
      status: 'pending', attempts: 0, last_error: null, available_at: '2026-12-03T10:31:00.000Z',
    });
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log
      WHERE tenant_id = ? AND action = 'system.background_job.dead_letter.replay' AND resource_id = ?`)
      .get(DEMO_TENANT_ID, queued.jobId).count), 1);
    assert.equal((await queue.replayDeadLetterJob({
      tenantId: DEMO_TENANT_ID,
      jobId: queued.jobId,
      actorId: 'queue-repository-admin',
      reason: 'Duplicate replay attempt.',
      replayedAt: '2026-12-03T10:32:00.000Z',
    })).status, 'not_dead_lettered');
  } finally {
    db.close();
  }
});
