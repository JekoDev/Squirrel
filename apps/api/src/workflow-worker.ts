import {
  type BackgroundJob,
  type OutboxEvent,
} from '@squirrel/db';
import { parseWorkflowEvent, planWorkflow } from '@squirrel/domain';
import {
  type WorkflowApprovalDecision,
  type WorkflowApprovalDecisionResult,
  type WorkflowRuntimeRepository,
  WorkflowRuntimeRepositoryError,
} from './workflow-runtime-repository.ts';
import type { WorkflowQueueRepository } from './workflow-queue-repository.ts';

export class WorkflowRuntimeError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 409) {
    super(message);
    this.name = 'WorkflowRuntimeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function isoNow(): string {
  return new Date().toISOString();
}

function canonicalEvent(event: OutboxEvent) {
  return parseWorkflowEvent({
    id: event.id,
    tenantId: event.tenantId,
    eventType: event.eventType,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    payload: event.payload,
    occurredAt: event.occurredAt,
  });
}

/** Execute matching enabled definitions with at-most-once run creation per outbox event. */
export async function processOutboxEvent(
  repository: WorkflowRuntimeRepository,
  eventInput: OutboxEvent,
  createdAt = isoNow(),
): Promise<number> {
  const event = canonicalEvent(eventInput);
  if (event.eventType.startsWith('workflow.') || event.eventType.startsWith('system.')) return 0;
  const workflows = await repository.listActiveDefinitions(event.tenantId, event.eventType);
  let createdRuns = 0;
  const errors: Error[] = [];
  for (const workflow of workflows) {
    try {
      const plan = planWorkflow(workflow.definition, event);
      if (await repository.createRun(workflow, event, plan, createdAt)) createdRuns += 1;
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error('Workflow execution failed.'));
    }
  }
  if (errors.length > 0) {
    throw new WorkflowRuntimeError('WORKFLOW_EXECUTION_FAILED', `${errors.length} workflow run(s) failed.`, 500);
  }
  return createdRuns;
}

/** Compatibility/recovery sweep for operators or migrations; normal expiry uses durable jobs. */
export async function expireWorkflowApprovals(repository: WorkflowRuntimeRepository, expiredAt = isoNow()): Promise<number> {
  const parsed = Date.parse(expiredAt);
  if (!Number.isFinite(parsed)) throw new WorkflowRuntimeError('WORKFLOW_DECISION_TIME_INVALID', 'The approval expiry time is invalid.', 400);
  return repository.expireDueApprovals(new Date(parsed).toISOString(), 100);
}

export type WorkerBatchResult = {
  claimed: number; delivered: number; retried: number; deadLettered: number; leaseLost: number;
  jobsClaimed: number; jobsCompleted: number; jobsRetried: number; jobsDeadLettered: number; jobsLeaseLost: number;
  runsCreated: number; approvalsExpired: number;
};

/** Claim, execute and acknowledge a batch; failed handlers use bounded exponential retry. */
export async function runWorkerBatch(
  queueRepository: WorkflowQueueRepository,
  workflowRepository: WorkflowRuntimeRepository,
  workerId: string,
  options: { now?: string; limit?: number; leaseMs?: number; maxAttempts?: number } = {},
): Promise<WorkerBatchResult> {
  const clock = () => options.now ?? isoNow();
  const timestamp = clock();
  const events = await queueRepository.claimOutboxEvents(workerId, { ...options, now: timestamp });
  const result: WorkerBatchResult = {
    claimed: events.length, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 0,
    jobsClaimed: 0, jobsCompleted: 0, jobsRetried: 0, jobsDeadLettered: 0, jobsLeaseLost: 0,
    runsCreated: 0, approvalsExpired: 0,
  };
  for (const event of events) {
    const started = clock();
    if (event.leaseExpiresAt && Date.parse(event.leaseExpiresAt) <= Date.parse(started)) {
      result.leaseLost += 1;
      continue;
    }
    try {
      result.runsCreated += await processOutboxEvent(workflowRepository, event, started);
      if (await queueRepository.acknowledgeOutboxEvent(event.id, workerId, clock())) result.delivered += 1;
      else result.leaseLost += 1;
    } catch (error) {
      const delayMs = Math.min(60_000, 1_000 * (2 ** Math.max(0, event.attempts - 1)));
      const failedAt = clock();
      const retryAt = new Date(Date.parse(failedAt) + delayMs).toISOString();
      const status = await queueRepository.retryOutboxEvent(event.id, workerId,
        error instanceof Error ? error.message : 'Workflow processing failed.', retryAt, options.maxAttempts ?? 5, failedAt);
      if (status === 'dead_lettered') result.deadLettered += 1;
      else if (status === 'pending') result.retried += 1;
      else result.leaseLost += 1;
    }
  }
  const jobTime = clock();
  const jobs = await queueRepository.claimBackgroundJobs(workerId, {
    now: jobTime,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.leaseMs === undefined ? {} : { leaseMs: options.leaseMs }),
  });
  result.jobsClaimed = jobs.length;
  for (const job of jobs) {
    const started = clock();
    if (job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) <= Date.parse(started)) {
      result.jobsLeaseLost += 1;
      continue;
    }
    try {
      if (job.jobType === 'workflow.approval.expire') {
        if (await expireApprovalJob(workflowRepository, job, started)) result.approvalsExpired += 1;
      } else if (job.jobType === 'workflow.schedule.tick') {
        if (await workflowRepository.processScheduledTick(job.tenantId, job.payload, job.scheduledAt, started)) {
          result.runsCreated += 1;
        }
      } else {
        throw new WorkflowRuntimeError('WORKFLOW_JOB_TYPE_UNSUPPORTED', 'The worker received an unsupported scheduled job.', 500);
      }
      if (await queueRepository.completeBackgroundJob(job.id, workerId, clock())) result.jobsCompleted += 1;
      else result.jobsLeaseLost += 1;
    } catch (error) {
      const delayMs = Math.min(60_000, 1_000 * (2 ** Math.max(0, job.attempts - 1)));
      const failedAt = clock();
      const retryAt = new Date(Date.parse(failedAt) + delayMs).toISOString();
      const status = await queueRepository.retryBackgroundJob(job.id, workerId,
        error instanceof Error ? error.message : 'Background job processing failed.', retryAt, failedAt);
      if (status === 'dead_lettered') result.jobsDeadLettered += 1;
      else if (status === 'pending') result.jobsRetried += 1;
      else result.jobsLeaseLost += 1;
    }
  }
  return result;
}

async function expireApprovalJob(
  repository: WorkflowRuntimeRepository,
  job: Extract<BackgroundJob, { jobType: 'workflow.approval.expire' }>,
  executedAt: string,
): Promise<boolean> {
  const parsed = Date.parse(executedAt);
  if (!Number.isFinite(parsed)) throw new WorkflowRuntimeError('WORKFLOW_DECISION_TIME_INVALID', 'The approval expiry time is invalid.', 400);
  return repository.expireApprovalFromJob(job.tenantId, job.payload.approvalId, new Date(parsed).toISOString());
}

export type ApprovalDecisionInput = Omit<WorkflowApprovalDecision, 'decidedAt'> & { decidedAt?: string };

export async function decideWorkflowApproval(
  repository: WorkflowRuntimeRepository,
  input: ApprovalDecisionInput,
): Promise<WorkflowApprovalDecisionResult> {
  const parsedDecisionTime = Date.parse(input.decidedAt ?? isoNow());
  if (!Number.isFinite(parsedDecisionTime)) {
    throw new WorkflowRuntimeError('WORKFLOW_DECISION_TIME_INVALID', 'The approval decision time is invalid.', 400);
  }
  const decision: WorkflowApprovalDecision = { ...input, decidedAt: new Date(parsedDecisionTime).toISOString() };
  const snapshot = await repository.getApprovalForDecision(decision.tenantId, decision.approvalId);
  if (!snapshot) throw new WorkflowRuntimeError('WORKFLOW_APPROVAL_NOT_FOUND', 'Workflow approval was not found.', 404);
  if (snapshot.status !== 'pending' || snapshot.runStatus !== 'waiting_approval') {
    throw new WorkflowRuntimeError('WORKFLOW_APPROVAL_ALREADY_DECIDED', 'This workflow approval is no longer pending.', 409);
  }
  if (snapshot.actionDigest !== decision.actionDigest) {
    throw new WorkflowRuntimeError('WORKFLOW_APPROVAL_DIGEST_MISMATCH', 'The workflow approval changed. Reload it before deciding.', 409);
  }
  const expired = snapshot.expiresAt <= decision.decidedAt;
  const plan = expired ? undefined : planWorkflow(snapshot.definition, snapshot.event, {
    ...snapshot.decisions,
    [snapshot.stepId]: decision.decision === 'approve' ? 'approved' : 'rejected',
  });
  try {
    return await repository.decideApproval(decision, plan);
  } catch (error) {
    if (error instanceof WorkflowRuntimeRepositoryError) {
      throw new WorkflowRuntimeError(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}
