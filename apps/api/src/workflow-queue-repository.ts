import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  acknowledgeOutboxEvent,
  appendAuditEvent,
  claimBackgroundJobs,
  claimOutboxEvents,
  cancelPendingBackgroundJob,
  completeBackgroundJob,
  enqueueBackgroundJob,
  replayDeadLetterEvent,
  retryBackgroundJob,
  retryOutboxEvent,
  type BackgroundJob,
  type DeadLetterReplayResult,
  type OutboxEvent,
  type WorkflowScheduleJobPayload,
} from '@squirrel/db';

type Row = Record<string, unknown>;

export type WorkerQueueOptions = { now?: string; limit?: number; leaseMs?: number; maxAttempts?: number };
export type DeadLetterView = {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  attempts: number;
  lastError: string | null;
  occurredAt: string;
};
export type DeadLetterReplayInput = {
  tenantId: string;
  eventId: string;
  actorId: string;
  reason: string;
  replayedAt?: string;
};
export type BackgroundJobDeadLetterView = {
  id: string;
  jobType: BackgroundJob['jobType'];
  targetId: string;
  workflowVersion: number | null;
  scheduledAt: string;
  attempts: number;
  lastError: string | null;
  failedAt: string;
};
export type BackgroundJobDeadLetterReplayResult =
  | { status: 'replayed'; jobId: string; jobType: BackgroundJob['jobType']; previousAttempts: number; previousError: string | null; replayedAt: string }
  | { status: 'not_found' }
  | { status: 'not_dead_lettered'; currentStatus: BackgroundJob['status'] };
export type BackgroundJobDeadLetterReplayInput = {
  tenantId: string;
  jobId: string;
  actorId: string;
  reason: string;
  replayedAt?: string;
};
export type ApprovalExpiryJobInput = {
  tenantId: string;
  approvalId: string;
  scheduledAt: string;
  createdAt: string;
};
export type WorkflowScheduleJobInput = {
  tenantId: string;
  workflowId: string;
  workflowVersion: number;
  scheduledAt: string;
  createdAt: string;
};

export function scheduleIdentity(input: WorkflowScheduleJobInput) {
  const eventId = `schedule-${createHash('sha256')
    .update(`${input.tenantId}\n${input.workflowId}\n${input.workflowVersion}\n${input.scheduledAt}`)
    .digest('hex')}`;
  const payload: WorkflowScheduleJobPayload = {
    workflowId: input.workflowId,
    workflowVersion: input.workflowVersion,
    eventId,
  };
  const idempotencyKey = `workflow.schedule.tick:${input.workflowId.length}:${input.workflowId}:${input.workflowVersion}:${input.scheduledAt}`;
  return { payload, idempotencyKey };
}

/** Async port for the current workflow worker's outbox and scheduled-job operations. */
export interface WorkflowQueueRepository {
  claimOutboxEvents(workerId: string, options?: WorkerQueueOptions): Promise<OutboxEvent[]>;
  acknowledgeOutboxEvent(eventId: string, workerId: string, completedAt: string): Promise<boolean>;
  retryOutboxEvent(
    eventId: string,
    workerId: string,
    reason: string,
    retryAt: string,
    maxAttempts: number,
    failedAt: string,
  ): Promise<'pending' | 'dead_lettered' | null>;
  listDeadLetters(tenantId: string): Promise<DeadLetterView[]>;
  replayDeadLetter(input: DeadLetterReplayInput): Promise<DeadLetterReplayResult>;
  listDeadLetterJobs(tenantId: string): Promise<BackgroundJobDeadLetterView[]>;
  replayDeadLetterJob(input: BackgroundJobDeadLetterReplayInput): Promise<BackgroundJobDeadLetterReplayResult>;
  enqueueApprovalExpiry(input: ApprovalExpiryJobInput): Promise<{ jobId: string; inserted: boolean }>;
  cancelApprovalExpiry(tenantId: string, approvalId: string, cancelledAt: string): Promise<boolean>;
  enqueueWorkflowSchedule(input: WorkflowScheduleJobInput): Promise<{ jobId: string; inserted: boolean }>;
  cancelWorkflowSchedules(tenantId: string, workflowId: string, cancelledAt: string): Promise<number>;
  claimBackgroundJobs(workerId: string, options?: WorkerQueueOptions): Promise<BackgroundJob[]>;
  completeBackgroundJob(jobId: string, workerId: string, completedAt: string): Promise<boolean>;
  retryBackgroundJob(
    jobId: string,
    workerId: string,
    reason: string,
    retryAt: string,
    failedAt: string,
  ): Promise<'pending' | 'dead_lettered' | null>;
}

/** Local SQLite adapter. Methods use the shared connection so callers can retain existing transaction scopes. */
export class SqliteWorkflowQueueRepository implements WorkflowQueueRepository {
  constructor(private readonly db: DatabaseSync) {}

  async claimOutboxEvents(workerId: string, options: WorkerQueueOptions = {}): Promise<OutboxEvent[]> {
    return claimOutboxEvents(this.db, workerId, options);
  }

  async acknowledgeOutboxEvent(eventId: string, workerId: string, completedAt: string): Promise<boolean> {
    return acknowledgeOutboxEvent(this.db, eventId, workerId, completedAt);
  }

  async retryOutboxEvent(
    eventId: string,
    workerId: string,
    reason: string,
    retryAt: string,
    maxAttempts: number,
    failedAt: string,
  ): Promise<'pending' | 'dead_lettered' | null> {
    return retryOutboxEvent(this.db, eventId, workerId, reason, retryAt, maxAttempts, failedAt);
  }

  async listDeadLetters(tenantId: string): Promise<DeadLetterView[]> {
    const rows = this.db.prepare(`SELECT id, event_type, aggregate_type, aggregate_id, attempts, last_error, occurred_at
      FROM event_outbox WHERE tenant_id = ? AND status = 'dead_lettered'
      ORDER BY occurred_at DESC, id DESC LIMIT 100`).all(tenantId) as Row[];
    return rows.map((row) => ({
      id: String(row.id), eventType: String(row.event_type), aggregateType: String(row.aggregate_type),
      aggregateId: String(row.aggregate_id), attempts: Number(row.attempts),
      lastError: row.last_error === null ? null : String(row.last_error), occurredAt: String(row.occurred_at),
    }));
  }

  async replayDeadLetter(input: DeadLetterReplayInput): Promise<DeadLetterReplayResult> {
    return replayDeadLetterEvent(this.db, input);
  }

  async listDeadLetterJobs(tenantId: string): Promise<BackgroundJobDeadLetterView[]> {
    const rows = this.db.prepare(`SELECT id, tenant_id, job_type, payload_json, idempotency_key, status, scheduled_at,
        attempts, max_attempts, lease_owner, lease_expires_at, last_error, updated_at
      FROM background_jobs WHERE tenant_id = ? AND status = 'dead_lettered'
      ORDER BY updated_at DESC, id DESC LIMIT 100`).all(tenantId) as Array<Row & { updated_at: string }>;
    return rows.map((row) => {
      const job = mapBackgroundJobRow(row);
      const targetId = job.jobType === 'workflow.approval.expire' ? job.payload.approvalId : job.payload.workflowId;
      return {
        id: job.id,
        jobType: job.jobType,
        targetId,
        workflowVersion: job.jobType === 'workflow.schedule.tick' ? job.payload.workflowVersion : null,
        scheduledAt: job.scheduledAt,
        attempts: job.attempts,
        lastError: job.lastError,
        failedAt: row.updated_at,
      };
    });
  }

  async replayDeadLetterJob(input: BackgroundJobDeadLetterReplayInput): Promise<BackgroundJobDeadLetterReplayResult> {
    return replayBackgroundJobDeadLetter(this.db, input);
  }

  async enqueueApprovalExpiry(input: ApprovalExpiryJobInput): Promise<{ jobId: string; inserted: boolean }> {
    return enqueueBackgroundJob(this.db, {
      tenantId: input.tenantId,
      jobType: 'workflow.approval.expire',
      payload: { approvalId: input.approvalId },
      idempotencyKey: `workflow.approval.expire:${input.approvalId}`,
      scheduledAt: input.scheduledAt,
      createdAt: input.createdAt,
    });
  }

  async cancelApprovalExpiry(tenantId: string, approvalId: string, cancelledAt: string): Promise<boolean> {
    return cancelPendingBackgroundJob(this.db, tenantId, `workflow.approval.expire:${approvalId}`, cancelledAt);
  }

  async enqueueWorkflowSchedule(input: WorkflowScheduleJobInput): Promise<{ jobId: string; inserted: boolean }> {
    const { payload, idempotencyKey } = scheduleIdentity(input);
    return enqueueBackgroundJob(this.db, {
      tenantId: input.tenantId,
      jobType: 'workflow.schedule.tick',
      payload,
      idempotencyKey,
      scheduledAt: input.scheduledAt,
      createdAt: input.createdAt,
    });
  }

  async cancelWorkflowSchedules(tenantId: string, workflowId: string, cancelledAt: string): Promise<number> {
    const prefix = `workflow.schedule.tick:${workflowId.length}:${workflowId}:`;
    const result = this.db.prepare(`UPDATE background_jobs SET status = 'cancelled', completed_at = ?, updated_at = ?
      WHERE tenant_id = ? AND job_type = 'workflow.schedule.tick' AND status = 'pending'
        AND substr(idempotency_key, 1, ?) = ?`)
      .run(cancelledAt, cancelledAt, tenantId, prefix.length, prefix);
    return Number(result.changes);
  }

  async claimBackgroundJobs(workerId: string, options: WorkerQueueOptions = {}): Promise<BackgroundJob[]> {
    return claimBackgroundJobs(this.db, workerId, options);
  }

  async completeBackgroundJob(jobId: string, workerId: string, completedAt: string): Promise<boolean> {
    return completeBackgroundJob(this.db, jobId, workerId, completedAt);
  }

  async retryBackgroundJob(
    jobId: string,
    workerId: string,
    reason: string,
    retryAt: string,
    failedAt: string,
  ): Promise<'pending' | 'dead_lettered' | null> {
    return retryBackgroundJob(this.db, jobId, workerId, reason, retryAt, failedAt);
  }
}

export function mapBackgroundJobRow(row: Row): BackgroundJob {
  const parsed = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
  const base = {
    id: String(row.id), tenantId: String(row.tenant_id), idempotencyKey: String(row.idempotency_key),
    status: String(row.status) as BackgroundJob['status'], scheduledAt: String(row.scheduled_at),
    attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts),
    leaseOwner: row.lease_owner === null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at === null ? null : String(row.lease_expires_at),
    lastError: row.last_error === null ? null : String(row.last_error),
  };
  if (row.job_type === 'workflow.approval.expire' && typeof parsed.approvalId === 'string') {
    return { ...base, jobType: 'workflow.approval.expire', payload: { approvalId: parsed.approvalId } };
  }
  if (row.job_type === 'workflow.schedule.tick' && typeof parsed.workflowId === 'string'
    && Number.isSafeInteger(parsed.workflowVersion) && typeof parsed.eventId === 'string') {
    return {
      ...base, jobType: 'workflow.schedule.tick',
      payload: { workflowId: parsed.workflowId, workflowVersion: Number(parsed.workflowVersion), eventId: parsed.eventId },
    };
  }
  throw new TypeError('Background job type or payload is not supported by this worker.');
}

function replayBackgroundJobDeadLetter(
  db: DatabaseSync,
  input: BackgroundJobDeadLetterReplayInput,
): BackgroundJobDeadLetterReplayResult {
  const replayedAt = new Date(input.replayedAt ?? new Date().toISOString());
  if (!Number.isFinite(replayedAt.getTime())) throw new TypeError('Replay timestamp must be valid.');
  const timestamp = replayedAt.toISOString();
  const reason = input.reason.trim();
  if (!input.tenantId.trim() || !input.jobId.trim() || !input.actorId.trim()) throw new TypeError('Replay identity fields are required.');
  if (reason.length < 3 || reason.length > 240) throw new RangeError('Replay reason must contain 3–240 characters.');

  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`SELECT id, tenant_id, job_type, payload_json, idempotency_key, status, scheduled_at,
        attempts, max_attempts, lease_owner, lease_expires_at, last_error, updated_at
      FROM background_jobs WHERE tenant_id = ? AND id = ?`).get(input.tenantId, input.jobId) as Row | undefined;
    if (!row) {
      db.exec('COMMIT');
      return { status: 'not_found' };
    }
    const job = mapBackgroundJobRow(row);
    if (job.status !== 'dead_lettered') {
      db.exec('COMMIT');
      return { status: 'not_dead_lettered', currentStatus: job.status };
    }

    const result = db.prepare(`UPDATE background_jobs SET status = 'pending', attempts = 0, available_at = ?,
        lease_owner = NULL, lease_expires_at = NULL, last_error = NULL, completed_at = NULL, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'dead_lettered'`)
      .run(timestamp, timestamp, input.tenantId, input.jobId);
    if (Number(result.changes) !== 1) {
      const current = db.prepare('SELECT status FROM background_jobs WHERE tenant_id = ? AND id = ?')
        .get(input.tenantId, input.jobId) as { status: BackgroundJob['status'] } | undefined;
      db.exec('COMMIT');
      return current
        ? { status: 'not_dead_lettered', currentStatus: current.status }
        : { status: 'not_found' };
    }

    const targetId = job.jobType === 'workflow.approval.expire' ? job.payload.approvalId : job.payload.workflowId;
    appendAuditEvent(db, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      action: 'system.background_job.dead_letter.replay',
      resourceType: 'background_job',
      resourceId: input.jobId,
      details: {
        reason,
        jobType: job.jobType,
        targetId,
        workflowVersion: job.jobType === 'workflow.schedule.tick' ? job.payload.workflowVersion : null,
        scheduledAt: job.scheduledAt,
        previousAttempts: job.attempts,
        previousError: job.lastError,
      },
      occurredAt: timestamp,
    });
    db.exec('COMMIT');
    return {
      status: 'replayed', jobId: job.id, jobType: job.jobType,
      previousAttempts: job.attempts, previousError: job.lastError, replayedAt: timestamp,
    };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the replay error. */ }
    throw error;
  }
}
