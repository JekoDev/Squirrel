import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, prepareBackgroundJob, withPostgresTenantTransaction,
  type BackgroundJob, type BackgroundJobInput, type DeadLetterReplayResult, type OutboxEvent,
  type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import { mapBackgroundJobRow, scheduleIdentity, type WorkflowQueueRepository, type WorkerQueueOptions,
  type ApprovalExpiryJobInput, type WorkflowScheduleJobInput, type DeadLetterReplayInput,
  type BackgroundJobDeadLetterReplayInput, type BackgroundJobDeadLetterReplayResult } from './workflow-queue-repository.ts';

type Queue = 'event_outbox' | 'background_jobs';
type Row = Record<string,unknown> & {
  id:string; tenant_id:string; attempts:number; lease_owner:string|null; lease_expires_at:Date|null;
  occurred_at:Date; scheduled_at:Date; updated_at:Date; last_error:string|null;
  event_type:string; aggregate_type:string; aggregate_id:string; payload_json:Record<string,unknown>;
};

async function query(client:Client, sql:string, values:unknown[]) {
  return (await client.query(sql,values) as {rows:Row[]}).rows;
}

function time(value:string) {
  return new Date(value).toISOString();
}

function bounded(n:number, max:number) {
  if (!Number.isSafeInteger(n) || n<1 || n>max) throw new RangeError('Queue option outside supported bounds.');
  return n;
}

function job(row:Row) {
  return mapBackgroundJobRow({ ...row,scheduled_at:row.scheduled_at.toISOString(),
    lease_expires_at:row.lease_expires_at?.toISOString() ?? null,payload_json:JSON.stringify(row.payload_json) });
}

function target(j:BackgroundJob) {
  return j.jobType==='workflow.approval.expire'
    ? { targetId:j.payload.approvalId,workflowVersion:null }
    : { targetId:j.payload.workflowId,workflowVersion:j.payload.workflowVersion };
}

// This writer can also be used inside the transaction that creates an approval or changes a schedule.
export class PostgresJobScheduler {
  constructor(private readonly client:Client) {}

  private async enqueue(input:BackgroundJobInput) {
    const { scheduledAt,createdAt,maxAttempts,payloadJson,requestHash } = prepareBackgroundJob(input);
    const id = randomUUID();
    const [inserted] = await query(this.client,`INSERT INTO public.background_jobs
      (tenant_id,id,job_type,payload_json,idempotency_key,request_hash,scheduled_at,available_at,max_attempts,created_at,updated_at)
      VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$7,$8,$9,$9)
      ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
    [input.tenantId,id,input.jobType,payloadJson,input.idempotencyKey,requestHash,scheduledAt,maxAttempts,createdAt]);
    if (inserted) return { jobId:id,inserted:true };
    const [existing] = await query(this.client,
      'SELECT id,request_hash FROM public.background_jobs WHERE tenant_id=$1 AND idempotency_key=$2',
      [input.tenantId,input.idempotencyKey]);
    if (existing?.request_hash!==requestHash) throw new Error('BACKGROUND_JOB_IDEMPOTENCY_CONFLICT');
    return { jobId:existing.id,inserted:false };
  }

  enqueueApprovalExpiry(input:ApprovalExpiryJobInput) {
    return this.enqueue({ ...input,jobType:'workflow.approval.expire',payload:{approvalId:input.approvalId},
      idempotencyKey:'workflow.approval.expire:'+input.approvalId });
  }

  enqueueWorkflowSchedule(input:WorkflowScheduleJobInput) {
    return this.enqueue({ ...input,jobType:'workflow.schedule.tick',...scheduleIdentity(input) });
  }

  async cancelApprovalExpiry(tenant:string,approvalId:string,at:string) {
    const rows = await query(this.client,`UPDATE public.background_jobs SET status='cancelled',completed_at=$3,updated_at=$3
      WHERE tenant_id=$1 AND idempotency_key=$2 AND status='pending' RETURNING id`,
    [tenant,'workflow.approval.expire:'+approvalId,time(at)]);
    return rows.length===1;
  }

  async cancelWorkflowSchedules(tenant:string,workflowId:string,at:string) {
    const rows = await query(this.client,`UPDATE public.background_jobs SET status='cancelled',completed_at=$3,updated_at=$3
      WHERE tenant_id=$1 AND job_type='workflow.schedule.tick' AND payload_json->>'workflowId'=$2
        AND status='pending' RETURNING id`,[tenant,workflowId,time(at)]);
    return rows.length;
  }
}

// Each worker queue is explicitly bound to a tenant. Claim and acknowledgement never need a cross-tenant role.
export class PostgresWorkflowQueueRepository implements WorkflowQueueRepository {
  constructor(private readonly pool:PostgresConnectionPool,private readonly tenant:string) {}

  private async run<T>(tenant:string,work:(client:Client)=>Promise<T>) {
    if (tenant!==this.tenant) throw new DomainError('FORBIDDEN','Queue tenant mismatch.',403);
    return withPostgresTenantTransaction(this.pool,tenant,work);
  }

  enqueueApprovalExpiry(input:ApprovalExpiryJobInput) {
    return this.run(input.tenantId,c=>new PostgresJobScheduler(c).enqueueApprovalExpiry(input));
  }
  enqueueWorkflowSchedule(input:WorkflowScheduleJobInput) {
    return this.run(input.tenantId,c=>new PostgresJobScheduler(c).enqueueWorkflowSchedule(input));
  }
  cancelApprovalExpiry(tenant:string,id:string,at:string) {
    return this.run(tenant,c=>new PostgresJobScheduler(c).cancelApprovalExpiry(tenant,id,at));
  }
  cancelWorkflowSchedules(tenant:string,id:string,at:string) {
    return this.run(tenant,c=>new PostgresJobScheduler(c).cancelWorkflowSchedules(tenant,id,at));
  }

  private async claim(table:Queue,worker:string,options:WorkerQueueOptions) {
    if (!worker.trim() || worker.length>128) throw new TypeError('workerId must contain 1–128 characters.');
    const now = time(options.now ?? new Date().toISOString());
    const expires = new Date(Date.parse(now)+bounded(options.leaseMs ?? 30000,604800000)).toISOString();
    const limit = bounded(options.limit ?? 25,100);
    const jobs = table==='background_jobs';
    const created = jobs ? 'created_at' : 'occurred_at';
    const budget = jobs ? 'max_attempts' : String(bounded(options.maxAttempts ?? 5,100));
    const updated = jobs ? ',updated_at=$2' : '';
    return this.run(this.tenant,async client => {
      await client.query(`WITH expired AS (
        SELECT id FROM public.${table} WHERE tenant_id=$1 AND attempts>=${budget}
          AND ((status='processing' AND lease_expires_at<=$2) OR (status='pending' AND available_at<=$2))
        ORDER BY id FOR UPDATE SKIP LOCKED)
        UPDATE public.${table} q SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,
          last_error=coalesce(last_error,'Worker lease expired on final attempt')${updated}
        FROM expired WHERE q.tenant_id=$1 AND q.id=expired.id`,[this.tenant,now]);
      return query(client,`WITH due AS (
        SELECT id FROM public.${table} WHERE tenant_id=$1 AND attempts<${budget}
          AND ((status='pending' AND available_at<=$2) OR (status='processing' AND lease_expires_at<=$2))
        ORDER BY available_at,${created},id LIMIT $3 FOR UPDATE SKIP LOCKED),
        claimed AS (UPDATE public.${table} q SET status='processing',attempts=attempts+1,
          lease_owner=$4,lease_expires_at=$5${jobs ? updated : ',last_error=NULL'}
          FROM due WHERE q.tenant_id=$1 AND q.id=due.id RETURNING q.*)
        SELECT * FROM claimed ORDER BY available_at,${created},id`,[this.tenant,now,limit,worker,expires]);
    });
  }

  async claimOutboxEvents(worker:string,options:WorkerQueueOptions={}):Promise<OutboxEvent[]> {
    return (await this.claim('event_outbox',worker,options)).map(r=>({
      id:r.id,tenantId:r.tenant_id,eventType:r.event_type,aggregateType:r.aggregate_type,aggregateId:r.aggregate_id,
      payload:r.payload_json,occurredAt:r.occurred_at.toISOString(),status:'processing',attempts:r.attempts,
      leaseOwner:r.lease_owner,leaseExpiresAt:r.lease_expires_at!.toISOString(),lastError:r.last_error,
    }));
  }

  async claimBackgroundJobs(worker:string,options:WorkerQueueOptions={}) {
    return (await this.claim('background_jobs',worker,options)).map(job);
  }

  private finish(table:Queue,id:string,worker:string,at:string) {
    const jobs = table==='background_jobs';
    return this.run(this.tenant,async client => (await query(client,`UPDATE public.${table}
      SET status='${jobs ? 'completed' : 'delivered'}',completed_at=$4,lease_owner=NULL,lease_expires_at=NULL,
        last_error=NULL${jobs ? ',updated_at=$4' : ''}
      WHERE tenant_id=$1 AND id=$2 AND status='processing' AND lease_owner=$3 AND lease_expires_at>$4 RETURNING id`,
    [this.tenant,id,worker,time(at)])).length===1);
  }

  acknowledgeOutboxEvent(id:string,worker:string,at:string) { return this.finish('event_outbox',id,worker,at); }
  completeBackgroundJob(id:string,worker:string,at:string) { return this.finish('background_jobs',id,worker,at); }

  private retry(table:Queue,id:string,worker:string,reason:string,retryAt:string,failedAt:string,maxAttempts:number) {
    const jobs = table==='background_jobs';
    const budget = jobs ? 'max_attempts' : String(bounded(maxAttempts,100));
    const message = reason.trim().slice(0,2000) || (jobs ? 'Unspecified background job failure' : 'Unspecified event delivery failure');
    return this.run(this.tenant,async client => {
      const [row] = await query(client,`UPDATE public.${table}
        SET status=CASE WHEN attempts>=${budget} THEN 'dead_lettered' ELSE 'pending' END,
          available_at=$5,last_error=$6,lease_owner=NULL,lease_expires_at=NULL${jobs ? ',updated_at=$4' : ''}
        WHERE tenant_id=$1 AND id=$2 AND status='processing' AND lease_owner=$3 AND lease_expires_at>$4 RETURNING status`,
      [this.tenant,id,worker,time(failedAt),time(retryAt),message]);
      return row ? row.status as 'pending'|'dead_lettered' : null;
    });
  }

  retryOutboxEvent(id:string,worker:string,reason:string,retryAt:string,maxAttempts:number,failedAt:string) {
    return this.retry('event_outbox',id,worker,reason,retryAt,failedAt,maxAttempts);
  }
  retryBackgroundJob(id:string,worker:string,reason:string,retryAt:string,failedAt:string) {
    return this.retry('background_jobs',id,worker,reason,retryAt,failedAt,5);
  }

  listDeadLetters(tenant:string) {
    return this.run(tenant,async client => (await query(client,`SELECT id,event_type,aggregate_type,aggregate_id,
        attempts,last_error,occurred_at FROM public.event_outbox WHERE tenant_id=$1 AND status='dead_lettered'
      ORDER BY occurred_at DESC,id DESC LIMIT 100`,[tenant])).map(r=>({
      id:r.id,eventType:r.event_type,aggregateType:r.aggregate_type,aggregateId:r.aggregate_id,
      attempts:r.attempts,lastError:r.last_error,occurredAt:r.occurred_at.toISOString(),
    })));
  }

  listDeadLetterJobs(tenant:string) {
    return this.run(tenant,async client => (await query(client,`SELECT * FROM public.background_jobs
      WHERE tenant_id=$1 AND status='dead_lettered' ORDER BY updated_at DESC,id DESC LIMIT 100`,[tenant])).map(r=>{
      const j = job(r);
      return { id:j.id,jobType:j.jobType,...target(j),scheduledAt:j.scheduledAt,
        attempts:j.attempts,lastError:j.lastError,failedAt:r.updated_at.toISOString() };
    }));
  }

  private async replay(input:DeadLetterReplayInput|BackgroundJobDeadLetterReplayInput,table:Queue,id:string) {
    const {tenantId,actorId} = input;
    const at = time(input.replayedAt ?? new Date().toISOString());
    const reason = input.reason.trim();
    if (!id.trim() || !actorId.trim()) throw new TypeError('Replay identity fields are required.');
    if (reason.length<3 || reason.length>240) throw new RangeError('Replay reason must contain 3–240 characters.');
    return this.run(tenantId,async client => {
      const [admin] = await query(client,`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`,[tenantId,actorId]);
      if (!admin) throw new DomainError('FORBIDDEN','Only active administrators may replay failed work.',403);
      const [r] = await query(client,`SELECT * FROM public.${table} WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[tenantId,id]);
      if (!r || r.status!=='dead_lettered') return { row:r,at };
      const j = table==='background_jobs' ? job(r) : null;
      await client.query(`UPDATE public.${table} SET status='pending',attempts=0,available_at=$3,last_error=NULL,
        completed_at=NULL,lease_owner=NULL,lease_expires_at=NULL${j ? ',updated_at=$3' : ''} WHERE tenant_id=$1 AND id=$2`,
      [tenantId,id,at]);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action:j ? 'system.background_job.dead_letter.replay' : 'system.outbox.dead_letter.replay',
        resourceType:j ? 'background_job' : 'outbox_event',resourceId:id,occurredAt:at,
        details:{reason,previousAttempts:r.attempts,previousError:r.last_error,
          ...(j ? {jobType:j.jobType,...target(j),scheduledAt:j.scheduledAt} : {})},
      });
      return {row:r,at};
    });
  }

  async replayDeadLetter(input:DeadLetterReplayInput):Promise<DeadLetterReplayResult> {
    const {row,at} = await this.replay(input,'event_outbox',input.eventId);
    if (!row) return {status:'not_found'};
    if (row.status!=='dead_lettered') return {status:'not_dead_lettered',currentStatus:row.status as OutboxEvent['status']};
    return {status:'replayed',eventId:row.id,previousAttempts:row.attempts,previousError:row.last_error,replayedAt:at};
  }
  async replayDeadLetterJob(input:BackgroundJobDeadLetterReplayInput):Promise<BackgroundJobDeadLetterReplayResult> {
    const {row,at} = await this.replay(input,'background_jobs',input.jobId);
    if (!row) return {status:'not_found'};
    if (row.status!=='dead_lettered') return {status:'not_dead_lettered',currentStatus:row.status as BackgroundJob['status']};
    return {status:'replayed',jobId:row.id,jobType:job(row).jobType,previousAttempts:row.attempts,previousError:row.last_error,replayedAt:at};
  }
}
