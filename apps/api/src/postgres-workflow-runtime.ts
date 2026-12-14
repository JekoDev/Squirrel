import {mapEmailDraft,checkMailTransition,type MailTransition} from './workflow-runtime-repository.ts';
import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool,
  type PostgresQueryClient as Client, type WorkflowScheduleJobPayload } from '@squirrel/db';
import { DomainError, nextCronOccurrence, planWorkflow, SCHEDULED_WORKFLOW_EVENT_TYPE, workflowTriggerEventType,
  type WorkflowDefinition, type WorkflowEvent, type WorkflowPlan } from '@squirrel/domain';
import { PostgresJobScheduler } from './postgres-workflow-queue.ts';
import { scheduleIdentity } from './workflow-queue-repository.ts';
import { digest, mapRun, mapApproval, WorkflowRuntimeRepositoryError as RuntimeError,
  type WorkflowRuntimeRepository, type WorkflowRuntimeDefinition as Definition, type WorkflowApprovalSnapshot,
  type WorkflowApprovalDecision, type WorkflowApprovalDecisionResult } from './workflow-runtime-repository.ts';

type Row = Record<string,unknown>;
type Run = { tenantId:string; id:string; version:number; definition:WorkflowDefinition; event:WorkflowEvent };
type Snapshot = WorkflowApprovalSnapshot & { tenantId:string };

async function rows<T=Row>(client:Client,sql:string,params:unknown[]) {
  return (await client.query(sql,params) as {rows:T[]}).rows;
}

function view(row:Row) {
  return Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Date ? v.toISOString() :
    k==='event_snapshot_json' ? JSON.stringify(v) : v]));
}

async function writePlan(client:Client,run:Run,plan:WorkflowPlan,at:string) {
  const {tenantId,id,definition,event,version} = run;
  const input = JSON.stringify({eventId:event.id,eventType:event.eventType,aggregateId:event.aggregateId});
  for (const [position,step] of plan.steps.entries()) {
    const waiting = step.status==='waiting_approval';
    await client.query(`INSERT INTO public.workflow_step_runs AS original
      (tenant_id,id,run_id,step_id,position,status,input_json,result_json,created_at,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)
      ON CONFLICT (tenant_id,run_id,step_id) DO UPDATE SET status=excluded.status,
        result_json=excluded.result_json,completed_at=excluded.completed_at WHERE original.status='waiting_approval'`,
    [tenantId,randomUUID(),id,step.stepId,position,step.status,input,JSON.stringify(step.result) ?? null,at,waiting ? null : at]);
    if (waiting) {
      const approval = definition.steps.find(s=>s.id===step.stepId);
      if (approval?.kind!=='approval') throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Missing approval step.',500);
      const approvalId = randomUUID();
      const actionDigest = digest({tenantId,workflowId:definition.id,workflowVersion:version,
        eventId:event.id,stepId:step.stepId,message:approval.message});
      const expiresAt = new Date(Date.parse(at)+approval.expiresAfterMinutes*60000).toISOString();
      await client.query(`INSERT INTO public.workflow_approvals
        (tenant_id,id,run_id,step_id,action_digest,message,requested_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[tenantId,approvalId,id,step.stepId,actionDigest,approval.message,at,expiresAt]);
      await new PostgresJobScheduler(client).enqueueApprovalExpiry({tenantId,approvalId,scheduledAt:expiresAt,createdAt:at});
    }
    if (step.kind==='notification' && step.status==='completed' && step.result) {
      await client.query(`INSERT INTO public.workflow_notifications
        (tenant_id,id,run_id,step_id,severity,title,message,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (tenant_id,run_id,step_id) DO NOTHING`,
      [tenantId,randomUUID(),id,step.stepId,step.result.severity,step.result.title,step.result.message,at]);
    }
  }
  await client.query(`UPDATE public.workflow_runs SET status=$3,updated_at=$4,completed_at=$5
    WHERE tenant_id=$1 AND id=$2`,[tenantId,id,plan.status,at,plan.status==='waiting_approval' ? null : at]);
}

async function start(client:Client,workflow:Definition,event:WorkflowEvent,plan:WorkflowPlan,at:string) {
  const {tenantId,currentVersion:version,definition} = workflow;
  const id = randomUUID();
  const inserted = await rows(client,`INSERT INTO public.workflow_runs
    (tenant_id,id,workflow_id,workflow_version,event_id,definition_snapshot_json,event_snapshot_json,status,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'running',$8,$8)
    ON CONFLICT (tenant_id,workflow_id,event_id) DO NOTHING RETURNING id`,
  [tenantId,id,definition.id,version,event.id,JSON.stringify(definition),JSON.stringify(event),at]);
  if (!inserted.length) return false;
  await writePlan(client,{tenantId,id,version,definition,event},plan,at);
  return true;
}

const definitionSelect = `SELECT d.id,d.tenant_id AS "tenantId",d.current_version AS "currentVersion",
  d.created_by,v.definition_json AS definition FROM public.workflow_definitions d
  JOIN public.workflow_definition_versions v ON v.tenant_id=d.tenant_id AND v.workflow_id=d.id AND v.version=d.current_version
  WHERE d.tenant_id=$1 AND d.active`;

export class PostgresWorkflowRuntimeRepository implements WorkflowRuntimeRepository {
  constructor(private readonly pool:PostgresConnectionPool,private readonly tenant:string) {}

  private async run<T>(tenantId:string,work:(client:Client)=>Promise<T>) {
    if (tenantId!==this.tenant) throw new DomainError('FORBIDDEN','Workflow tenant mismatch.',403);
    return withPostgresTenantTransaction(this.pool,tenantId,work);
  }

  listActiveDefinitions(tenantId:string,eventType:string) {
    return this.run(tenantId,c=>rows<Definition>(c,definitionSelect+' AND d.trigger_event_type=$2 ORDER BY d.id',[tenantId,eventType]));
  }

  createRun(workflow:Definition,event:WorkflowEvent,plan:WorkflowPlan,at:string) {
    return this.run(workflow.tenantId,async client=>{
      if (workflow.id!==workflow.definition.id || event.tenantId!==workflow.tenantId ||
        workflowTriggerEventType(workflow.definition.trigger)!==event.eventType) {
        throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Workflow does not match the event.',500);
      }
      const [saved] = await rows<Definition>(client,definitionSelect+
        ' AND d.id=$2 AND d.current_version=$3 FOR SHARE OF d',[workflow.tenantId,workflow.id,workflow.currentVersion]);
      if (!saved) return false;
      if (digest(saved.definition)!==digest(workflow.definition) || digest(planWorkflow(saved.definition,event))!==digest(plan)) {
        throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','The execution plan does not match the saved definition.',500);
      }
      return start(client,saved,event,plan,at);
    });
  }

  processScheduledTick(tenantId:string,payload:WorkflowScheduleJobPayload,scheduledAt:string,processedAt:string) {
    return this.run(tenantId,async client=>{
      const due=Date.parse(scheduledAt), now=Date.parse(processedAt);
      if (!Number.isFinite(due) || !Number.isFinite(now) || now<due) {
        throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Invalid or premature schedule tick.');
      }
      const [saved] = await rows<Definition & {created_by:string}>(client,definitionSelect+
        ' AND d.id=$2 AND d.current_version=$3 FOR SHARE OF d',[tenantId,payload.workflowId,payload.workflowVersion]);
      if (!saved || !('type' in saved.definition.trigger)) return false;
      const trigger = saved.definition.trigger;
      const at = new Date(now).toISOString(), occurredAt = new Date(due).toISOString();
      const identity = {tenantId,workflowId:saved.id,workflowVersion:saved.currentVersion,scheduledAt:occurredAt,createdAt:at};
      if (scheduleIdentity(identity).payload.eventId!==payload.eventId) {
        throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Schedule identity does not match its due time.');
      }
      const details = {workflowId:saved.id,workflowVersion:saved.currentVersion,scheduledAt:occurredAt,source:'scheduler',trigger};
      const event:WorkflowEvent = {id:payload.eventId,tenantId,eventType:SCHEDULED_WORKFLOW_EVENT_TYPE,
        aggregateType:'workflow_schedule',aggregateId:saved.id,payload:{actorId:saved.created_by,details},occurredAt};
      if (!await start(client,saved,event,planWorkflow(saved.definition,event),at)) return false;
      await new PostgresAuditEventWriter(client,tenantId).appendWithId(event.id,{actorId:saved.created_by,
        action:event.eventType,resourceType:event.aggregateType,resourceId:saved.id,details,occurredAt});
      const next = trigger.type==='interval'
        ? new Date(now+trigger.everyMinutes*60000-(now-due)%(trigger.everyMinutes*60000)).toISOString()
        : nextCronOccurrence(trigger.expression,new Date(now),trigger.timeZone ?? 'UTC');
      await new PostgresJobScheduler(client).enqueueWorkflowSchedule({...identity,scheduledAt:next});
      return true;
    });
  }

  listRuns(tenantId:string) {
    return this.run(tenantId,async c=>(await rows(c,`SELECT r.*,d.name AS workflow_name FROM public.workflow_runs r
      JOIN public.workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
      WHERE r.tenant_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`,[tenantId])).map(r=>mapRun(view(r))));
  }

  listPendingApprovals(tenantId:string) {
    return this.run(tenantId,async c=>(await rows(c,`SELECT a.*,r.workflow_id,r.workflow_version,r.event_snapshot_json,
      d.name AS workflow_name FROM public.workflow_approvals a JOIN public.workflow_runs r
        ON r.tenant_id=a.tenant_id AND r.id=a.run_id
      JOIN public.workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
      WHERE a.tenant_id=$1 AND a.status='pending' ORDER BY a.expires_at,a.requested_at,a.id LIMIT 100`,
    [tenantId])).map(r=>mapApproval(view(r))));
  }

  async transitionMail(change:MailTransition) {
    await this.run(change.tenantId,async client=>{
      const [row]=await rows(client,`SELECT s.*,r.workflow_id,r.workflow_version,r.status AS run_status,d.active,d.current_version
        FROM public.workflow_step_runs s JOIN public.workflow_runs r ON r.tenant_id=s.tenant_id AND r.id=s.run_id
        JOIN public.workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
        WHERE s.tenant_id=$1 AND s.id=$2 AND s.status='completed' FOR UPDATE OF s,d`,[change.tenantId,change.id]);
      const {result,audit}=checkMailTransition(row,change);
      await client.query('UPDATE public.workflow_step_runs SET result_json=$3::jsonb WHERE tenant_id=$1 AND id=$2',
        [change.tenantId,change.id,result]);
      await new PostgresAuditEventWriter(client,change.tenantId).append(audit);
    });
  }

  listEmailDrafts(tenantId:string) {
    return this.run(tenantId,async c=>(await rows(c,`SELECT s.tenant_id,s.id,s.run_id,s.step_id,s.completed_at,s.result_json,r.workflow_id,r.workflow_version,d.active,d.current_version,r.status AS run_status
      FROM public.workflow_step_runs s JOIN public.workflow_runs r ON r.tenant_id=s.tenant_id AND r.id=s.run_id
      JOIN public.workflow_definitions d ON d.tenant_id=r.tenant_id AND d.id=r.workflow_id
      WHERE s.tenant_id=$1 AND s.status='completed' AND s.result_json->>'kind'='email_draft'
      ORDER BY s.completed_at DESC,s.id DESC LIMIT 100`,[tenantId])).map(row=>mapEmailDraft(view(row),row.result_json as Record<string,unknown>)));
  }

  listNotifications(tenantId:string) {
    return this.run(tenantId,async c=>(await rows(c,`SELECT * FROM public.workflow_notifications
      WHERE tenant_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[tenantId])).map(r=>({
      id:String(r.id),runId:String(r.run_id),stepId:String(r.step_id),severity:String(r.severity),
      title:String(r.title),message:String(r.message),createdAt:(r.created_at as Date).toISOString(),
      readAt:(r.read_at as Date|null)?.toISOString() ?? null,
    })));
  }

  getApprovalForDecision(tenantId:string,id:string) {
    return this.run(tenantId,c=>approval(c,tenantId,id,false));
  }

  decideApproval(input:WorkflowApprovalDecision,plan?:WorkflowPlan):Promise<WorkflowApprovalDecisionResult> {
    const {tenantId,actorId,approvalId,actionDigest,decidedAt} = input;
    return this.run(tenantId,async client=>{
      const actor = await rows(client,`SELECT id FROM public.user_accounts WHERE tenant_id=$1 AND id=$2 AND active
        AND role IN ('admin','warehouse_manager') FOR SHARE`,[tenantId,actorId]);
      if (!actor.length) throw new DomainError('FORBIDDEN','Workflow approval permission is required.',403);
      const current = await approval(client,tenantId,approvalId,true);
      if (!current) throw new RuntimeError('WORKFLOW_APPROVAL_NOT_FOUND','Workflow approval was not found.',404);
      if (current.status!=='pending' || current.runStatus!=='waiting_approval') {
        throw new RuntimeError('WORKFLOW_APPROVAL_ALREADY_DECIDED','This workflow approval is no longer pending.');
      }
      if (current.actionDigest!==actionDigest) throw new RuntimeError('WORKFLOW_APPROVAL_DIGEST_MISMATCH','Reload the approval.');
      const {runId,workflowId,workflowVersion,definition,event} = current;
      if (Date.parse(current.expiresAt)<=Date.parse(decidedAt)) {
        await expire(client,current,decidedAt,actorId,{workflowId,decisionAttempt:input.decision});
        return {status:'expired',runId};
      }
      const status = input.decision==='approve' ? 'approved' : 'rejected';
      const next = planWorkflow(definition,event,{...current.decisions,[current.stepId]:status});
      if (!plan || digest(plan)!==digest(next)) throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Invalid approval continuation.',500);
      await client.query(`UPDATE public.workflow_approvals SET status=$3,decided_by=$4,decided_at=$5
        WHERE tenant_id=$1 AND id=$2`,[tenantId,approvalId,status,actorId,decidedAt]);
      await new PostgresJobScheduler(client).cancelApprovalExpiry(tenantId,approvalId,decidedAt);
      await writePlan(client,{tenantId,id:runId,version:workflowVersion,definition,event},next,decidedAt);
      await new PostgresAuditEventWriter(client,tenantId).append({actorId,action:'workflow.approval.'+status,
        resourceType:'workflow_approval',resourceId:approvalId,details:{workflowId,runId,actionDigest},occurredAt:decidedAt});
      return {status,runId};
    });
  }

  expireApprovalFromJob(tenantId:string,id:string,at:string) {
    return this.run(tenantId,async client=>{
      const current = await approval(client,tenantId,id,true);
      if (!current || current.status!=='pending' || current.runStatus!=='waiting_approval' ||
        Date.parse(current.expiresAt)>Date.parse(at)) return false;
      await expire(client,current,at,'system:workflow-expirer',{source:'scheduled_job'});
      return true;
    });
  }

  expireDueApprovals(at:string,limit=100) {
    return this.run(this.tenant,async client=>{
      const due = await rows<{id:string}>(client,`SELECT id FROM public.workflow_approvals
        WHERE tenant_id=$1 AND status='pending' AND expires_at<=$2 ORDER BY expires_at,id LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [this.tenant,at,limit]);
      let count=0;
      for (const {id} of due) {
        const current = await approval(client,this.tenant,id,true);
        if (!current || current.runStatus!=='waiting_approval') continue;
        await expire(client,current,at,'system:workflow-expirer',{source:'recovery_sweep'});
        count++;
      }
      return count;
    });
  }
}

async function approval(client:Client,tenantId:string,id:string,lock:boolean):Promise<Snapshot|undefined> {
  const [record] = await rows<Snapshot & {deadline:Date}>(client,`SELECT a.id,a.tenant_id AS "tenantId",
    a.run_id AS "runId",a.step_id AS "stepId",a.action_digest AS "actionDigest",a.status,a.expires_at AS deadline,
    r.workflow_id AS "workflowId",r.workflow_version AS "workflowVersion",r.status AS "runStatus",
    r.definition_snapshot_json AS definition,r.event_snapshot_json AS event,
    coalesce((SELECT jsonb_object_agg(d.step_id,d.status) FROM public.workflow_approvals d
      WHERE d.tenant_id=a.tenant_id AND d.run_id=a.run_id AND d.status IN ('approved','rejected')),'{}'::jsonb) decisions
    FROM public.workflow_approvals a JOIN public.workflow_runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id
    WHERE a.tenant_id=$1 AND a.id=$2 ${lock ? 'FOR UPDATE OF a,r' : ''}`,[tenantId,id]);
  if (!record) return undefined;
  const {deadline,...rest} = record;
  return {...rest,expiresAt:deadline.toISOString()};
}

async function expire(client:Client,current:Snapshot,at:string,actorId:string,details:Row) {
  const {tenantId,id,runId,stepId,definition,event} = current;
  const index = definition.steps.findIndex(s=>s.id===stepId);
  if (index<0) throw new RuntimeError('WORKFLOW_DEFINITION_MISMATCH','Missing approval step.',500);
  await client.query(`UPDATE public.workflow_approvals SET status='expired',decided_at=$3 WHERE tenant_id=$1 AND id=$2`,
    [tenantId,id,at]);
  await client.query(`UPDATE public.workflow_runs SET status='expired',updated_at=$3,completed_at=$3
    WHERE tenant_id=$1 AND id=$2`,[tenantId,runId,at]);
  const result = JSON.stringify({reason:'approval_expired'});
  await client.query(`UPDATE public.workflow_step_runs SET status='expired',completed_at=$4,result_json=$5::jsonb
    WHERE tenant_id=$1 AND run_id=$2 AND step_id=$3`,[tenantId,runId,stepId,at,result]);
  const input = JSON.stringify({eventId:event.id,eventType:event.eventType,aggregateId:event.aggregateId});
  for (let position=index+1;position<definition.steps.length;position++) {
    await client.query(`INSERT INTO public.workflow_step_runs
      (tenant_id,id,run_id,step_id,position,status,input_json,result_json,created_at,completed_at)
      VALUES ($1,$2,$3,$4,$5,'skipped',$6::jsonb,$7::jsonb,$8,$8)`,
    [tenantId,randomUUID(),runId,definition.steps[position]!.id,position,input,result,at]);
  }
  await new PostgresJobScheduler(client).cancelApprovalExpiry(tenantId,id,at);
  await new PostgresAuditEventWriter(client,tenantId).append({actorId,action:'workflow.approval.expired',
    resourceType:'workflow_approval',resourceId:id,details:{runId,stepId,...details},occurredAt:at});
}
