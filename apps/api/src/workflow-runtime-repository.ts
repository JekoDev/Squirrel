import { createHash, randomUUID } from 'node:crypto';
import { sqliteTransaction } from '@squirrel/db';
import type { DatabaseSync } from 'node:sqlite';
import { appendAuditEventWithId, type AuditEventRepository, type WorkflowScheduleJobPayload } from '@squirrel/db';
import { DomainError, nextCronOccurrence, planWorkflow, SCHEDULED_WORKFLOW_EVENT_TYPE, type WorkflowDefinition, type WorkflowEvent, type WorkflowPlan, workflowTriggerEventType } from '@squirrel/domain';
import type { WorkflowQueueRepository } from './workflow-queue-repository.ts';

export function mapEmailDraft(row: Record<string,unknown>, result: Record<string,unknown>) {
  return {
    id:String(row.id), runId:String(row.run_id), stepId:String(row.step_id), createdAt:String(row.completed_at),
    workflowId:String(row.workflow_id), workflowVersion:Number(row.workflow_version),
    current:Boolean(row.active && row.current_version===row.workflow_version && row.run_status==='completed'),
    delivery:String(result.delivery ?? 'draft'),
    brainTone:typeof result.brainTone==='string'?result.brainTone:null,
    suggestion:typeof result.brainSuggestion==='string'?result.brainSuggestion:null,
    originalMessage:typeof result.originalMessage==='string'?result.originalMessage:null,
    actionDigest:digest([row.tenant_id,row.id,row.run_id,row.workflow_id,row.workflow_version,row.step_id,result.recipient,result.subject,result.message,
      ...(result.brainTone ? [result.brainTone,result.brainSuggestion ?? null,result.reviewRevision ?? 0] : [])]),
    recipient:String(result.recipient), subject:String(result.subject), message:String(result.message),
  };
}
export type MailTransition = {
  tenantId:string; actorId:string; id:string; actionDigest:string;
} & ({state:'sending'|'rejected'|'accepted'|'unknown'|'applied'|'discarded'} | {state:'suggested';suggestion:string});

export function checkMailTransition(row:Row|undefined, change:MailTransition) {
  const result = typeof row?.result_json==='string' ? JSON.parse(row.result_json) : row?.result_json;
  const reviewing=change.state==='suggested' || change.state==='applied' || change.state==='discarded';
  const initial=change.state==='sending' || change.state==='rejected';
  const editable=result?.delivery==='pending' || result?.delivery===undefined;
  const validState=reviewing ? editable && result?.brainTone && !result.originalMessage &&
    (change.state==='suggested' ? !result.brainSuggestion : !!result.brainSuggestion)
    : result?.delivery===(initial?'pending':'sending') && !(change.state==='sending' && result.brainSuggestion);
  if (!row || result?.kind!=='email_draft' || !validState ||
      mapEmailDraft(row,result).actionDigest!==change.actionDigest ||
      ((reviewing || change.state==='sending') && (!row.active || row.current_version!==row.workflow_version || row.run_status!=='completed'))) {
    throw new DomainError('DRAFT_CHANGED','Draft unavailable or workflow no longer active.',409);
  }
  const updated={...result};
  if (change.state==='suggested') updated.brainSuggestion=change.suggestion;
  else if (change.state==='applied' || change.state==='discarded') {
    if (change.state==='applied') {
      updated.originalMessage=result.message;
      updated.message=result.brainSuggestion;
    }
    delete updated.brainSuggestion;
  } else updated.delivery=change.state;
  if (reviewing) updated.reviewRevision=(result.reviewRevision ?? 0)+1;
  return {
    result:JSON.stringify(updated),
    audit:{actorId:change.actorId,action:'workflow.email.'+change.state,resourceType:'workflow_email_draft',
      resourceId:change.id,details:{runId:String(row.run_id),actionDigest:change.actionDigest},occurredAt:new Date().toISOString()},
  };
}

type WorkflowEmailDraft = ReturnType<typeof mapEmailDraft>;

type Row = Record<string, unknown>;
export type WorkflowRuntimeDefinition = {
  id: string;
  tenantId: string;
  currentVersion: number;
  definition: WorkflowDefinition;
};

export type WorkflowApprovalSnapshot = {
  id: string;
  runId: string;
  stepId: string;
  actionDigest: string;
  status: string;
  expiresAt: string;
  workflowId: string;
  workflowVersion: number;
  runStatus: string;
  definition: WorkflowDefinition;
  event: WorkflowEvent;
  decisions: Record<string, 'approved' | 'rejected'>;
};

export type WorkflowRuntimeRepositoryErrorCode =
  | 'WORKFLOW_APPROVAL_NOT_FOUND'
  | 'WORKFLOW_APPROVAL_ALREADY_DECIDED'
  | 'WORKFLOW_APPROVAL_DIGEST_MISMATCH'
  | 'WORKFLOW_DEFINITION_MISMATCH';

export class WorkflowRuntimeRepositoryError extends Error {
  constructor(readonly code: WorkflowRuntimeRepositoryErrorCode, message: string, readonly statusCode = 409) {
    super(message);
    this.name = 'WorkflowRuntimeRepositoryError';
  }
}

export type WorkflowRunView = {
  id: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type WorkflowPendingApprovalView = {
  id: string;
  runId: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  stepId: string;
  actionDigest: string;
  message: string;
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  expiresAt: string;
  requestedAt: string;
};

export type WorkflowNotificationView = {
  id: string;
  runId: string;
  stepId: string;
  severity: string;
  title: string;
  message: string;
  createdAt: string;
  readAt: string | null;
};

export type WorkflowApprovalDecision = {
  tenantId: string;
  approvalId: string;
  actorId: string;
  actionDigest: string;
  decision: 'approve' | 'reject';
  decidedAt: string;
};

export type WorkflowApprovalDecisionResult = { status: 'approved' | 'rejected' | 'expired'; runId: string };

export interface WorkflowRuntimeRepository {
  listActiveDefinitions(tenantId: string, eventType: string): Promise<WorkflowRuntimeDefinition[]>;
  createRun(workflow: WorkflowRuntimeDefinition, event: WorkflowEvent, plan: WorkflowPlan, createdAt: string): Promise<boolean>;
  processScheduledTick(tenantId: string, payload: WorkflowScheduleJobPayload, scheduledAt: string, processedAt: string): Promise<boolean>;
  listRuns(tenantId: string): Promise<WorkflowRunView[]>;
  listPendingApprovals(tenantId: string): Promise<WorkflowPendingApprovalView[]>;
  transitionMail(change:MailTransition):Promise<void>;
  listEmailDrafts(tenantId:string): Promise<WorkflowEmailDraft[]>;
  listNotifications(tenantId: string): Promise<WorkflowNotificationView[]>;
  getApprovalForDecision(tenantId: string, approvalId: string): Promise<WorkflowApprovalSnapshot | undefined>;
  decideApproval(input: WorkflowApprovalDecision, plan?: WorkflowPlan): Promise<WorkflowApprovalDecisionResult>;
  expireApprovalFromJob(tenantId: string, approvalId: string, expiredAt: string): Promise<boolean>;
  expireDueApprovals(expiredAt: string, limit?: number): Promise<number>;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function digest(value: unknown): string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function mapDefinition(row: Row): WorkflowRuntimeDefinition {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    currentVersion: Number(row.current_version),
    definition: JSON.parse(String(row.definition_json)) as WorkflowDefinition,
  };
}

function readEvent(json: unknown): WorkflowEvent {
  return JSON.parse(String(json)) as WorkflowEvent;
}

export function mapRun(row: Row): WorkflowRunView {
  const event = readEvent(row.event_snapshot_json);
  return {
    id: String(row.id), workflowId: String(row.workflow_id), workflowName: String(row.workflow_name),
    workflowVersion: Number(row.workflow_version), eventId: String(row.event_id), eventType: event.eventType,
    aggregateType: event.aggregateType, aggregateId: event.aggregateId, status: String(row.status),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
  };
}

export function mapApproval(row: Row): WorkflowPendingApprovalView {
  const event = readEvent(row.event_snapshot_json);
  return {
    id: String(row.id), runId: String(row.run_id), workflowId: String(row.workflow_id),
    workflowName: String(row.workflow_name), workflowVersion: Number(row.workflow_version),
    stepId: String(row.step_id), actionDigest: String(row.action_digest), message: String(row.message),
    eventId: event.id, eventType: event.eventType, aggregateType: event.aggregateType, aggregateId: event.aggregateId,
    expiresAt: String(row.expires_at), requestedAt: String(row.requested_at),
  };
}

/** Shared runtime for workflow runs, approval decisions, drafts and notifications. */
export class SqliteWorkflowRuntimeRepository implements WorkflowRuntimeRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly auditEvents: AuditEventRepository,
    private readonly workflowQueue: WorkflowQueueRepository,
  ) {}

  async listActiveDefinitions(tenantId: string, eventType: string): Promise<WorkflowRuntimeDefinition[]> {
    const rows = this.db.prepare(`SELECT definitions.id, definitions.tenant_id, definitions.current_version, versions.definition_json
      FROM workflow_definitions AS definitions
      JOIN workflow_definition_versions AS versions
        ON versions.tenant_id = definitions.tenant_id AND versions.workflow_id = definitions.id
        AND versions.version = definitions.current_version
      WHERE definitions.tenant_id = ? AND definitions.active = 1 AND definitions.trigger_event_type = ?
      ORDER BY definitions.id`).all(tenantId, eventType) as Row[];
    return rows.map(mapDefinition);
  }

  async createRun(workflow: WorkflowRuntimeDefinition, event: WorkflowEvent, plan: WorkflowPlan, createdAt: string): Promise<boolean> {
    return this.transaction(async () => {
      if (workflow.id !== workflow.definition.id || workflowTriggerEventType(workflow.definition.trigger) !== event.eventType
        || workflow.tenantId !== event.tenantId) {
        throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH',
          'The saved workflow does not match the event or registry record.', 500);
      }
      // The worker may have fetched this definition before a concurrent edit or archive.
      const current=this.db.prepare(`SELECT v.definition_json FROM workflow_definitions d
        JOIN workflow_definition_versions v ON v.tenant_id=d.tenant_id AND v.workflow_id=d.id AND v.version=d.current_version
        WHERE d.tenant_id=? AND d.id=? AND d.current_version=? AND d.active=1 AND d.archived_at IS NULL`)
        .get(workflow.tenantId,workflow.id,workflow.currentVersion);
      if (!current) return false;
      const saved=JSON.parse(String(current.definition_json)) as WorkflowDefinition;
      if (digest(saved)!==digest(workflow.definition) || digest(planWorkflow(saved,event))!==digest(plan)) {
        throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH','The execution plan does not match the saved definition.',500);
      }
      return this.createRunWithinTransaction(workflow, event, plan, createdAt);
    });
  }

  async processScheduledTick(
    tenantId: string,
    payload: WorkflowScheduleJobPayload,
    scheduledAt: string,
    processedAt: string,
  ): Promise<boolean> {
    const scheduledTime = Date.parse(scheduledAt);
    const processedTime = Date.parse(processedAt);
    if (!Number.isFinite(scheduledTime) || !Number.isFinite(processedTime)) {
      throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH', 'The scheduled tick time is invalid.', 400);
    }
    if (processedTime < scheduledTime) {
      throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH', 'A scheduled tick cannot run before its due time.', 409);
    }
    return this.transaction(async () => {
      const row = this.db.prepare(`SELECT definitions.id, definitions.tenant_id, definitions.current_version,
          definitions.created_by, versions.definition_json
        FROM workflow_definitions AS definitions
        JOIN workflow_definition_versions AS versions
          ON versions.tenant_id = definitions.tenant_id AND versions.workflow_id = definitions.id
          AND versions.version = definitions.current_version
        WHERE definitions.tenant_id = ? AND definitions.id = ? AND definitions.current_version = ? AND definitions.active = 1`)
        .get(tenantId, payload.workflowId, payload.workflowVersion) as Row | undefined;
      if (!row) return false;
      const workflow = mapDefinition(row);
      if (workflow.definition.id !== payload.workflowId || !('type' in workflow.definition.trigger)
        || !['interval', 'cron'].includes(workflow.definition.trigger.type)) return false;

      const occurredAt = new Date(scheduledTime).toISOString();
      const tickDetails = {
        workflowId: payload.workflowId,
        workflowVersion: payload.workflowVersion,
        scheduledAt: occurredAt,
        source: 'scheduler',
        trigger: workflow.definition.trigger,
      };
      const event: WorkflowEvent = {
        id: payload.eventId,
        tenantId,
        eventType: SCHEDULED_WORKFLOW_EVENT_TYPE,
        aggregateType: 'workflow_schedule',
        aggregateId: payload.workflowId,
        payload: {
          actorId: String(row.created_by),
          details: tickDetails,
        },
        occurredAt,
      };
      appendAuditEventWithId(this.db, payload.eventId, {
        tenantId,
        actorId: String(row.created_by),
        action: SCHEDULED_WORKFLOW_EVENT_TYPE,
        resourceType: 'workflow_schedule',
        resourceId: payload.workflowId,
        details: tickDetails,
        occurredAt: event.occurredAt,
      });
      const plan = planWorkflow(workflow.definition, event);
      const created = await this.createRunWithinTransaction(workflow, event, plan, new Date(processedTime).toISOString());

      const nextScheduledAt = workflow.definition.trigger.type === 'interval'
        ? (() => {
          const intervalMs = workflow.definition.trigger.everyMinutes * 60_000;
          const missedIntervals = Math.floor(Math.max(0, processedTime - scheduledTime) / intervalMs);
          return new Date(scheduledTime + (missedIntervals + 1) * intervalMs).toISOString();
        })()
        : nextCronOccurrence(workflow.definition.trigger.expression, new Date(processedTime), workflow.definition.trigger.timeZone ?? 'UTC');
      await this.workflowQueue.enqueueWorkflowSchedule({
        tenantId,
        workflowId: workflow.id,
        workflowVersion: workflow.currentVersion,
        scheduledAt: nextScheduledAt,
        createdAt: new Date(processedTime).toISOString(),
      });
      return created;
    });
  }

  async listRuns(tenantId: string): Promise<WorkflowRunView[]> {
    const rows = this.db.prepare(`SELECT runs.id, runs.workflow_id, runs.workflow_version, runs.event_id, runs.status,
        runs.created_at, runs.updated_at, runs.completed_at, runs.event_snapshot_json, definitions.name AS workflow_name
      FROM workflow_runs AS runs JOIN workflow_definitions AS definitions
        ON definitions.tenant_id = runs.tenant_id AND definitions.id = runs.workflow_id
      WHERE runs.tenant_id = ? ORDER BY runs.created_at DESC, runs.id DESC LIMIT 100`).all(tenantId) as Row[];
    return rows.map(mapRun);
  }

  async listPendingApprovals(tenantId: string): Promise<WorkflowPendingApprovalView[]> {
    const rows = this.db.prepare(`SELECT approvals.id, approvals.run_id, approvals.step_id, approvals.action_digest,
        approvals.message, approvals.expires_at, approvals.requested_at, runs.workflow_id, runs.workflow_version,
        definitions.name AS workflow_name, runs.event_snapshot_json
      FROM workflow_approvals AS approvals JOIN workflow_runs AS runs
        ON runs.tenant_id = approvals.tenant_id AND runs.id = approvals.run_id
      JOIN workflow_definitions AS definitions ON definitions.tenant_id = runs.tenant_id AND definitions.id = runs.workflow_id
      WHERE approvals.tenant_id = ? AND approvals.status = 'pending'
      ORDER BY approvals.expires_at, approvals.requested_at LIMIT 100`).all(tenantId) as Row[];
    return rows.map(mapApproval);
  }

  async transitionMail(change:MailTransition) {
    await this.transaction(()=>{
      const row=this.db.prepare(`SELECT s.*,r.workflow_id,r.workflow_version,r.status AS run_status,d.active,d.current_version
        FROM workflow_step_runs s JOIN workflow_runs r ON r.tenant_id=s.tenant_id AND r.id=s.run_id
        JOIN workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
        WHERE s.tenant_id=? AND s.id=? AND s.status='completed'`).get(change.tenantId,change.id) as Row|undefined;
      const {result,audit}=checkMailTransition(row,change);
      this.db.prepare('UPDATE workflow_step_runs SET result_json=? WHERE tenant_id=? AND id=?')
        .run(result,change.tenantId,change.id);
      appendAuditEventWithId(this.db,randomUUID(),{...audit,tenantId:change.tenantId});
    });
  }

  async listEmailDrafts(tenantId: string): Promise<WorkflowEmailDraft[]> {
    const rows = this.db.prepare(`SELECT s.tenant_id,s.id,s.run_id,s.step_id,s.completed_at,s.result_json,r.workflow_id,r.workflow_version,d.active,d.current_version,r.status AS run_status
      FROM workflow_step_runs s JOIN workflow_runs r ON r.tenant_id=s.tenant_id AND r.id=s.run_id
      JOIN workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
      WHERE s.tenant_id=? AND s.status='completed' AND json_extract(s.result_json,'$.kind')='email_draft'
      ORDER BY s.completed_at DESC,s.id DESC LIMIT 100`).all(tenantId) as Row[];
    return rows.map(row=>mapEmailDraft(row, JSON.parse(String(row.result_json))));
  }

  async listNotifications(tenantId: string): Promise<WorkflowNotificationView[]> {
    const rows = this.db.prepare(`SELECT id, run_id, step_id, severity, title, message, created_at, read_at
      FROM workflow_notifications WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`).all(tenantId) as Row[];
    return rows.map((row) => ({
      id: String(row.id), runId: String(row.run_id), stepId: String(row.step_id), severity: String(row.severity),
      title: String(row.title), message: String(row.message), createdAt: String(row.created_at),
      readAt: row.read_at === null ? null : String(row.read_at),
    }));
  }

  async getApprovalForDecision(tenantId: string, approvalId: string): Promise<WorkflowApprovalSnapshot | undefined> {
    const row = this.db.prepare(`SELECT approvals.id, approvals.run_id, approvals.step_id, approvals.action_digest,
        approvals.status, approvals.expires_at, runs.workflow_id, runs.workflow_version,
        runs.definition_snapshot_json, runs.event_snapshot_json, runs.status AS run_status
      FROM workflow_approvals AS approvals JOIN workflow_runs AS runs
        ON runs.tenant_id = approvals.tenant_id AND runs.id = approvals.run_id
      WHERE approvals.tenant_id = ? AND approvals.id = ?`).get(tenantId, approvalId) as Row | undefined;
    if (!row) return undefined;
    const decisions = this.db.prepare(`SELECT step_id, status FROM workflow_approvals
      WHERE tenant_id = ? AND run_id = ? AND status IN ('approved', 'rejected')`)
      .all(tenantId, String(row.run_id)) as Array<{ step_id: string; status: 'approved' | 'rejected' }>;
    return {
      id: String(row.id), runId: String(row.run_id), stepId: String(row.step_id), actionDigest: String(row.action_digest),
      status: String(row.status), expiresAt: String(row.expires_at), workflowId: String(row.workflow_id),
      workflowVersion: Number(row.workflow_version), runStatus: String(row.run_status),
      definition: JSON.parse(String(row.definition_snapshot_json)) as WorkflowDefinition,
      event: readEvent(row.event_snapshot_json),
      decisions: Object.fromEntries(decisions.map((decision) => [decision.step_id, decision.status])),
    };
  }

  async decideApproval(input: WorkflowApprovalDecision, plan?: WorkflowPlan): Promise<WorkflowApprovalDecisionResult> {
    return this.transaction(async () => {
      const row = this.db.prepare(`SELECT approvals.id, approvals.run_id, approvals.step_id, approvals.action_digest,
          approvals.status, approvals.expires_at, runs.workflow_id, runs.workflow_version,
          runs.definition_snapshot_json, runs.event_snapshot_json, runs.status AS run_status
        FROM workflow_approvals AS approvals JOIN workflow_runs AS runs
          ON runs.tenant_id = approvals.tenant_id AND runs.id = approvals.run_id
        WHERE approvals.tenant_id = ? AND approvals.id = ?`).get(input.tenantId, input.approvalId) as Row | undefined;
      if (!row) throw new WorkflowRuntimeRepositoryError('WORKFLOW_APPROVAL_NOT_FOUND', 'Workflow approval was not found.', 404);
      if (row.status !== 'pending' || row.run_status !== 'waiting_approval') {
        throw new WorkflowRuntimeRepositoryError('WORKFLOW_APPROVAL_ALREADY_DECIDED', 'This workflow approval is no longer pending.');
      }
      if (row.action_digest !== input.actionDigest) {
        throw new WorkflowRuntimeRepositoryError('WORKFLOW_APPROVAL_DIGEST_MISMATCH', 'The workflow approval changed. Reload it before deciding.');
      }
      const runId = String(row.run_id);
      if (String(row.expires_at) <= input.decidedAt) {
        await this.expireApproval(row, input.decidedAt, input.actorId,
          { workflowId: row.workflow_id, runId, decisionAttempt: input.decision });
        return { status: 'expired', runId };
      }

      const status = input.decision === 'approve' ? 'approved' : 'rejected';
      const updated = this.db.prepare(`UPDATE workflow_approvals SET status = ?, decided_by = ?, decided_at = ?
        WHERE tenant_id = ? AND id = ? AND status = 'pending'`)
        .run(status, input.actorId, input.decidedAt, input.tenantId, input.approvalId);
      if (Number(updated.changes) !== 1) {
        throw new WorkflowRuntimeRepositoryError('WORKFLOW_APPROVAL_ALREADY_DECIDED', 'This workflow approval is no longer pending.');
      }
      if (!plan) throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH', 'The approval continuation plan is missing.', 500);
      await this.workflowQueue.cancelApprovalExpiry(input.tenantId, input.approvalId, input.decidedAt);
      const definition = JSON.parse(String(row.definition_snapshot_json)) as WorkflowDefinition;
      const event = readEvent(row.event_snapshot_json);
      await this.writePlan(runId, input.tenantId, Number(row.workflow_version), definition, event, plan, input.decidedAt);
      await this.auditEvents.append({
        tenantId: input.tenantId, actorId: input.actorId, action: `workflow.approval.${status}`,
        resourceType: 'workflow_approval', resourceId: input.approvalId,
        details: { workflowId: row.workflow_id, runId, actionDigest: input.actionDigest }, occurredAt: input.decidedAt,
      });
      return { status, runId };
    });
  }

  async expireApprovalFromJob(tenantId: string, approvalId: string, expiredAt: string): Promise<boolean> {
    return this.transaction(async () => {
      const row = this.db.prepare(`SELECT approvals.id, approvals.tenant_id, approvals.run_id, approvals.step_id,
          runs.definition_snapshot_json, runs.event_snapshot_json
        FROM workflow_approvals AS approvals JOIN workflow_runs AS runs
          ON runs.tenant_id = approvals.tenant_id AND runs.id = approvals.run_id
        WHERE approvals.tenant_id = ? AND approvals.id = ? AND approvals.status = 'pending'
          AND runs.status = 'waiting_approval' AND approvals.expires_at <= ?`)
        .get(tenantId, approvalId, expiredAt) as Row | undefined;
      if (!row) return false;
      await this.expireApproval(row, expiredAt, 'system:workflow-expirer', {
        runId: row.run_id, stepId: row.step_id, source: 'scheduled_job',
      });
      return true;
    });
  }

  async expireDueApprovals(expiredAt: string, limit = 100): Promise<number> {
    return this.transaction(async () => {
      const pending = this.db.prepare(`SELECT approvals.id, approvals.tenant_id, approvals.run_id, approvals.step_id,
          runs.definition_snapshot_json, runs.event_snapshot_json
        FROM workflow_approvals AS approvals JOIN workflow_runs AS runs
          ON runs.tenant_id = approvals.tenant_id AND runs.id = approvals.run_id
        WHERE approvals.status = 'pending' AND runs.status = 'waiting_approval' AND approvals.expires_at <= ?
        ORDER BY approvals.expires_at LIMIT ?`).all(expiredAt, limit) as Row[];
      for (const approval of pending) {
        await this.expireApproval(approval, expiredAt, 'system:workflow-expirer', {
          runId: approval.run_id, stepId: approval.step_id, source: 'recovery_sweep',
        });
      }
      return pending.length;
    });
  }

  private async createRunWithinTransaction(
    workflow: WorkflowRuntimeDefinition,
    event: WorkflowEvent,
    plan: WorkflowPlan,
    createdAt: string,
  ): Promise<boolean> {
    const runId = randomUUID();
    const inserted = this.db.prepare(`INSERT OR IGNORE INTO workflow_runs
      (id, tenant_id, workflow_id, workflow_version, event_id, definition_snapshot_json, event_snapshot_json, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`)
      .run(runId, workflow.tenantId, workflow.id, workflow.currentVersion, event.id,
        JSON.stringify(workflow.definition), JSON.stringify(event), createdAt, createdAt);
    if (Number(inserted.changes) !== 1) return false;
    await this.writePlan(runId, workflow.tenantId, workflow.currentVersion, workflow.definition, event, plan, createdAt);
    return true;
  }

  private async writePlan(
    runId: string,
    tenantId: string,
    workflowVersion: number,
    definition: WorkflowDefinition,
    event: WorkflowEvent,
    plan: WorkflowPlan,
    createdAt: string,
  ): Promise<void> {
    const approvalStepById = new Map(definition.steps.filter((step) => step.kind === 'approval').map((step) => [step.id, step]));
    const insertStep = this.db.prepare(`INSERT INTO workflow_step_runs
      (id, tenant_id, run_id, step_id, position, status, input_json, result_json, created_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, run_id, step_id) DO UPDATE SET
        status = excluded.status, result_json = excluded.result_json, completed_at = excluded.completed_at`);
    const insertApproval = this.db.prepare(`INSERT OR IGNORE INTO workflow_approvals
      (id, tenant_id, run_id, step_id, action_digest, message, status, expires_at, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`);
    const insertNotification = this.db.prepare(`INSERT OR IGNORE INTO workflow_notifications
      (id, tenant_id, run_id, step_id, severity, title, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

    for (const [position, planned] of plan.steps.entries()) {
      const resultJson = planned.result === undefined ? null : JSON.stringify(planned.result);
      const completedAt = planned.status === 'waiting_approval' ? null : createdAt;
      insertStep.run(randomUUID(), tenantId, runId, planned.stepId, position, planned.status,
        JSON.stringify({ eventId: event.id, eventType: event.eventType, aggregateId: event.aggregateId }), resultJson, createdAt, completedAt);

      if (planned.status === 'waiting_approval') {
        const step = approvalStepById.get(planned.stepId);
        if (!step || step.kind !== 'approval') {
          throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH', 'The approval step is unavailable.', 500);
        }
        const actionDigest = digest({ tenantId, workflowId: definition.id, workflowVersion, eventId: event.id, stepId: step.id, message: step.message });
        const expiresAt = new Date(Date.parse(createdAt) + step.expiresAfterMinutes * 60_000).toISOString();
        insertApproval.run(randomUUID(), tenantId, runId, step.id, actionDigest, step.message, expiresAt, createdAt);
        const approval = this.db.prepare(`SELECT id, status, expires_at FROM workflow_approvals
          WHERE tenant_id = ? AND run_id = ? AND step_id = ?`).get(tenantId, runId, step.id) as Row | undefined;
        if (!approval) throw new WorkflowRuntimeRepositoryError('WORKFLOW_APPROVAL_ALREADY_DECIDED', 'The approval request could not be stored.', 500);
        if (approval.status === 'pending') {
          await this.workflowQueue.enqueueApprovalExpiry({
            tenantId, approvalId: String(approval.id), scheduledAt: String(approval.expires_at), createdAt,
          });
        }
      }

      if (planned.kind === 'notification' && planned.status === 'completed' && planned.result) {
        insertNotification.run(randomUUID(), tenantId, runId, planned.stepId,
          String(planned.result.severity), String(planned.result.title), String(planned.result.message), createdAt);
      }
    }

    const finished = plan.status !== 'waiting_approval';
    this.db.prepare(`UPDATE workflow_runs SET status = ?, updated_at = ?, completed_at = ? WHERE tenant_id = ? AND id = ?`)
      .run(plan.status, createdAt, finished ? createdAt : null, tenantId, runId);
  }

  private async expireApproval(row: Row, expiredAt: string, actorId: string, details: Row): Promise<void> {
    const tenantId = String(row.tenant_id);
    const approvalId = String(row.id);
    const runId = String(row.run_id);
    const stepId = String(row.step_id);
    const updated = this.db.prepare(`UPDATE workflow_approvals SET status = 'expired', decided_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'pending'`).run(expiredAt, tenantId, approvalId);
    if (Number(updated.changes) !== 1) return;
    this.db.prepare(`UPDATE workflow_step_runs SET status = 'expired', completed_at = ?, result_json = ?
      WHERE tenant_id = ? AND run_id = ? AND step_id = ? AND status = 'waiting_approval'`)
      .run(expiredAt, JSON.stringify({ reason: 'approval_expired' }), tenantId, runId, stepId);
    this.db.prepare(`UPDATE workflow_runs SET status = 'expired', updated_at = ?, completed_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'waiting_approval'`)
      .run(expiredAt, expiredAt, tenantId, runId);
    const definition = JSON.parse(String(row.definition_snapshot_json)) as WorkflowDefinition;
    const event = readEvent(row.event_snapshot_json);
    const approvalIndex = definition.steps.findIndex((step) => step.id === stepId);
    if (approvalIndex < 0) throw new WorkflowRuntimeRepositoryError('WORKFLOW_DEFINITION_MISMATCH', 'The approval step is not in the saved definition.', 500);
    const insertSkipped = this.db.prepare(`INSERT OR IGNORE INTO workflow_step_runs
      (id, tenant_id, run_id, step_id, position, status, input_json, result_json, created_at, completed_at)
      VALUES (?, ?, ?, ?, ?, 'skipped', ?, ?, ?, ?)`);
    for (let position = approvalIndex + 1; position < definition.steps.length; position += 1) {
      const step = definition.steps[position];
      if (!step) continue;
      insertSkipped.run(randomUUID(), tenantId, runId, step.id, position,
        JSON.stringify({ eventId: event.id, eventType: event.eventType, aggregateId: event.aggregateId }),
        JSON.stringify({ reason: 'approval_expired' }), expiredAt, expiredAt);
    }
    await this.workflowQueue.cancelApprovalExpiry(tenantId, approvalId, expiredAt);
    await this.auditEvents.append({
      tenantId, actorId, action: 'workflow.approval.expired', resourceType: 'workflow_approval', resourceId: approvalId,
      details: { runId, stepId, ...details }, occurredAt: expiredAt,
    });
  }

  private async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return sqliteTransaction(this.db, work);
  }
}
