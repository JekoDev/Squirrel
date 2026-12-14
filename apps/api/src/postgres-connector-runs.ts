import { randomUUID } from 'node:crypto';
import { groupConnectorIssues, prepareConnectorRun, PostgresAuditEventWriter, withPostgresTenantTransaction,
  type ConnectorRun, type ConnectorRunInput, type ConnectorRunQueueOptions, type ConnectorRunReplayResult,
  type ConnectorRunStatus, type ConnectorStagingBatch, type ConnectorStagingRow,
  type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import type { ConnectorRunRepository } from './connector-run-repository.ts';

type Input<K extends keyof ConnectorRunRepository> = Parameters<ConnectorRunRepository[K]>[0];
type Row = {
  tenant_id: string; id: string; actor_id: string; connector_id: string; request_json: ConnectorRun['request'];
  idempotency_key: string; status: ConnectorRunStatus; attempts: number; max_attempts: number;
  lease_owner: string | null; lease_expires_at: Date | null; last_error_code: string | null;
  last_error: string | null; result_json: ConnectorRun['result']; available_at: Date; created_at: Date; updated_at: Date;
};

async function rows<T = Row>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}

function iso(value?: string) {
  return new Date(value ?? Date.now()).toISOString();
}

function audit(client: Client, tenantId: string, actorId: string, resourceId: string,
  action: string, occurredAt: string, details: Record<string, unknown>) {
  return new PostgresAuditEventWriter(client, tenantId).append({
    actorId, action: 'bridge.connector.' + action, resourceId, resourceType: 'connector_run', occurredAt, details,
  });
}

export class PostgresConnectorRunRepository implements ConnectorRunRepository {
  constructor(private readonly pool: PostgresConnectionPool, private readonly tenantId: string) {}

  private transaction<T>(tenantId: string, fn: (client: Client) => Promise<T>) {
    if (tenantId !== this.tenantId) throw new Error('CONNECTOR_TENANT_MISMATCH');
    return withPostgresTenantTransaction(this.pool, tenantId, fn);
  }

  async enqueue(input: ConnectorRunInput) {
    const { encodedRequest, requestHash, maxAttempts, availableAt, createdAt } = prepareConnectorRun(input);
    const { tenantId, connectorId, actorId, idempotencyKey, request } = input;
    return this.transaction(tenantId, async client => {
      const runId = randomUUID();
      const [created] = await rows(client, `INSERT INTO public.connector_runs
        (tenant_id,id,connector_id,actor_id,request_json,request_hash,idempotency_key,max_attempts,available_at,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
        ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
      [tenantId,runId,connectorId,actorId,encodedRequest,requestHash,idempotencyKey,maxAttempts,availableAt,createdAt]);
      if (!created) {
        const [existing] = await rows<{id:string; request_hash:string}>(client,
          'SELECT id,request_hash FROM public.connector_runs WHERE tenant_id=$1 AND idempotency_key=$2',
          [tenantId,idempotencyKey]);
        if (existing?.request_hash !== requestHash) throw new Error('CONNECTOR_RUN_IDEMPOTENCY_CONFLICT');
        return { runId: existing.id, inserted: false };
      }
      await audit(client,tenantId,actorId,runId,'run.queued',createdAt,{
        connectorId, direction: request.direction, objectType: request.objectType, mappingVersion: request.mappingVersion,
      });
      return { runId, inserted: true };
    });
  }

  async claimReady(workerId: string, options: ConnectorRunQueueOptions = {}) {
    const { limit = 10, leaseMs = 330_000 } = options;
    if (!workerId.trim() || workerId.length > 128 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 604_800_000) throw new TypeError('Invalid connector claim.');
    const tenant = this.tenantId;
    return this.transaction(tenant, async client => {
      const now = iso(options.now);
      const expires = new Date(Date.parse(now) + leaseMs).toISOString();
      const expired = await rows(client, `SELECT * FROM public.connector_runs WHERE tenant_id=$1
        AND status='processing' AND lease_expires_at <= $2 ORDER BY lease_expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`,
      [tenant,now]);
      for (const row of expired) {
        const unknown = row.request_json.direction === 'outbound';
        const status = unknown ? 'outcome_unknown' : row.attempts >= row.max_attempts ? 'dead_lettered' : 'pending';
        const code = unknown ? 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN' : status === 'pending' ? null : 'CONNECTOR_ATTEMPTS_EXHAUSTED';
        await client.query(`UPDATE public.connector_runs SET status=$3,lease_owner=NULL,lease_expires_at=NULL,
          available_at=$4,updated_at=$4,completed_at=$5,last_error_code=$6,last_error=$7 WHERE tenant_id=$1 AND id=$2`,
        [tenant,row.id,status,now,status === 'pending' ? null : now,code,unknown
          ? 'Worker lease expired during an outbound run; reconcile before retrying.'
          : code ? 'Worker lease expired on final attempt.' : null]);
        await audit(client,tenant,row.actor_id,row.id,'run.' + (status === 'pending' ? 'lease_recovered' : status),
          now,{ source:'expired_worker_lease', attempts:row.attempts });
      }
      const claimed = await rows(client, `WITH due AS (
        SELECT id FROM public.connector_runs WHERE tenant_id=$1 AND status='pending' AND available_at <= $2
          AND ($6::text[] IS NULL OR connector_id=ANY($6::text[]))
        ORDER BY available_at,created_at,id LIMIT $3 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE public.connector_runs r SET status='processing',attempts=attempts+1,lease_owner=$4,lease_expires_at=$5,
          updated_at=$2,last_error_code=NULL,last_error=NULL FROM due WHERE r.tenant_id=$1 AND r.id=due.id RETURNING r.*
      ) SELECT * FROM claimed ORDER BY available_at,created_at,id`, [tenant,now,limit,workerId,expires,
        options.bindings?.filter(binding => binding.tenantId === tenant).map(binding => binding.connectorId) ?? null]);
      for (const r of claimed) {
        await audit(client,tenant,r.actor_id,r.id,'run.claimed',now,{workerId,attempt:r.attempts});
      }
      return claimed.map((r): ConnectorRun => ({
        id:r.id,tenantId:tenant,connectorId:r.connector_id,actorId:r.actor_id,request:r.request_json,status:r.status,
        idempotencyKey:r.idempotency_key,attempts:r.attempts,maxAttempts:r.max_attempts,availableAt:r.available_at.toISOString(),
        leaseOwner:workerId,leaseExpiresAt:expires,lastErrorCode:null,lastError:null,result:r.result_json,createdAt:r.created_at.toISOString(),
      }));
    });
  }

  private async owned(client: Client, input: {runId:string;workerId:string}, now:string) {
    const [row] = await rows(client,`SELECT * FROM public.connector_runs WHERE tenant_id=$1 AND id=$2
      AND status='processing' AND lease_owner=$3 AND lease_expires_at > $4 FOR UPDATE`,
    [this.tenantId,input.runId,input.workerId,now]);
    return row;
  }

  async fail(input: Input<'fail'>): Promise<ConnectorRunStatus | null> {
    const tenant = this.tenantId;
    const code = /^[A-Z0-9_]{1,80}$/.test(input.errorCode) ? input.errorCode : 'CONNECTOR_ADAPTER_FAILED';
    const message = input.errorMessage.trim().slice(0,500) || 'The connector run failed.';
    return this.transaction(tenant,async client => {
      const now = iso(input.failedAt);
      const r = await this.owned(client,input,now);
      if (!r) return null;
      const outcomeUnknown = Boolean(input.outcomeUnknown) || code === 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN' ||
        (r.request_json.direction === 'outbound' && code === 'CONNECTOR_CANCELLED');
      const status = outcomeUnknown ? 'outcome_unknown' : input.retryable && r.attempts < r.max_attempts ? 'pending' : 'dead_lettered';
      await client.query(`UPDATE public.connector_runs SET status=$3,lease_owner=NULL,lease_expires_at=NULL,
        available_at=$4,updated_at=$5,completed_at=$6,last_error_code=$7,last_error=$8 WHERE tenant_id=$1 AND id=$2`,
      [tenant,r.id,status,iso(input.retryAt),now,status === 'pending' ? null : now,code,message]);
      await audit(client,tenant,r.actor_id,r.id,'run.' + status,now,
        { errorCode:code,attempt:r.attempts,retryable:input.retryable,outcomeUnknown });
      return status;
    });
  }

  async complete(input: Input<'complete'>): Promise<ConnectorRunStatus | null> {
    const { result } = input;
    const tenant = this.tenantId;
    const encoded = JSON.stringify(result);
    if (Buffer.byteLength(encoded) > 5_000_000) throw new TypeError('Connector run result exceeds the durable storage limit.');
    const unknown = result.receipt.outcome === 'unknown';
    const status = unknown ? 'outcome_unknown' : result.status;
    return this.transaction(tenant,async client => {
      const now = iso(input.completedAt);
      const r = await this.owned(client,input,now);
      if (!r) return null;
      await client.query(`UPDATE public.connector_runs SET status=$3,lease_owner=NULL,lease_expires_at=NULL,
        result_json=$4,updated_at=$5,completed_at=$5,last_error_code=$6,last_error=$7 WHERE tenant_id=$1 AND id=$2`,
      [tenant,r.id,status,encoded,now,unknown ? 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN' : null,
        unknown ? 'The adapter returned a receipt with an unknown outcome; reconcile before retrying.' : null]);
      const { receiptId, remoteVersion } = result.receipt;
      const { direction, objectType, mappingVersion } = r.request_json;
      const issueCount = result.issues.length;
      let stagingBatchId = null;
      if (!unknown && direction === 'inbound') {
        stagingBatchId = randomUUID();
        const { batchIssues, rowIssues } = groupConnectorIssues(result);
        await client.query(`INSERT INTO public.connector_staging_batches
          (tenant_id,id,run_id,row_count,issues_json,next_cursor,receipt_id,remote_version,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[tenant,stagingBatchId,r.id,result.records.length,
          JSON.stringify(batchIssues),result.nextCursor,receiptId,remoteVersion,now]);
        await client.query(`INSERT INTO public.connector_staging_rows (tenant_id,batch_id,row_number,record_json,issues_json)
          SELECT $1,$2,n::integer,record,COALESCE($4::jsonb -> (n::text),'[]'::jsonb)
          FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS items(record,n)`,
        [tenant,stagingBatchId,JSON.stringify(result.records),JSON.stringify(Object.fromEntries(rowIssues))]);
        await audit(client,tenant,r.actor_id,stagingBatchId,'staging.created',now,{
          connectorId:r.connector_id,sourceRunId:r.id,objectType,mappingVersion,rowCount:result.records.length,issueCount,receiptId,
        });
      }
      await audit(client,tenant,r.actor_id,r.id,'run.' + status,now,{
        resultCount:result.records.length,issueCount,receiptId,stagingBatchId,
      });
      return status;
    });
  }

  private async failures(tenant: string, status: 'dead_lettered' | 'outcome_unknown') {
    const list = await this.transaction(tenant,client => rows(client,`SELECT id,connector_id,request_json,attempts,
      last_error_code,last_error,updated_at FROM public.connector_runs WHERE tenant_id=$1 AND status=$2
      ORDER BY updated_at DESC,id DESC LIMIT 100`,[tenant,status]));
    return list.map(r => ({
      runId:r.id,connectorId:r.connector_id,direction:r.request_json.direction,objectType:r.request_json.objectType,
      mappingVersion:r.request_json.mappingVersion,attempts:r.attempts,lastErrorCode:r.last_error_code,
      lastError:r.last_error,updatedAt:r.updated_at.toISOString(),
    }));
  }

  async listDeadLetters(tenant: string) {
    return (await this.failures(tenant,'dead_lettered')).map(({updatedAt,...r}) => ({...r,failedAt:updatedAt}));
  }

  async listUnknownOutcomes(tenant: string) {
    return (await this.failures(tenant,'outcome_unknown')).map(({updatedAt,mappingVersion,...r}) => ({...r,unresolvedAt:updatedAt}));
  }

  async replayDeadLetter(input: Input<'replayDeadLetter'>): Promise<ConnectorRunReplayResult> {
    const {tenantId,actorId,runId} = input;
    const reason = input.reason.trim().slice(0,240);
    if (reason.length < 3) throw new TypeError('Provide a replay reason of at least 3 characters.');
    return this.transaction<ConnectorRunReplayResult>(tenantId,async client => {
      const [admin] = await rows(client,`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`,[tenantId,actorId]);
      if (!admin) throw new Error('CONNECTOR_RUN_REPLAY_ACTOR_INVALID');
      const [r] = await rows(client,'SELECT status,attempts,last_error,last_error_code FROM public.connector_runs WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [tenantId,runId]);
      if (!r) return {status:'not_found'};
      if (r.status !== 'dead_lettered') return {status:'not_dead_lettered',currentStatus:r.status};
      const review=r.last_error_code==='RESTORE_REVIEW';
      if(review && input.confirmedNotApplied!==true) return {status:'restore_review_required'};
      const replayedAt = iso(input.replayedAt);
      await client.query(`UPDATE public.connector_runs SET status='pending',attempts=0,available_at=$3,
        updated_at=$3,last_error_code=NULL,last_error=NULL,result_json=NULL,completed_at=NULL WHERE tenant_id=$1 AND id=$2`,
      [tenantId,runId,replayedAt]);
      const previous = {previousAttempts:r.attempts,previousError:r.last_error};
      await audit(client,tenantId,actorId,runId,'run.dead_letter.replay',replayedAt,{reason,...previous,...(review?{confirmedNotApplied:true}:{})});
      return {status:'replayed',runId,...previous,replayedAt};
    });
  }

  private async batches(tenant: string, batchId: string | null) {
    const list = await this.transaction(tenant,client => rows<Omit<ConnectorStagingBatch,'createdAt'> & {createdAt:Date}>(client,
      `SELECT b.id,b.tenant_id AS "tenantId",r.connector_id AS "connectorId",b.run_id AS "runId",r.actor_id AS "actorId",
        r.request_json->>'objectType' AS "objectType",r.request_json->>'mappingVersion' AS "mappingVersion",
        b.status,b.row_count AS "rowCount",b.issues_json AS issues,b.next_cursor AS "nextCursor",
        b.receipt_id AS "receiptId",b.remote_version AS "remoteVersion",b.created_at AS "createdAt"
        FROM public.connector_staging_batches b JOIN public.connector_runs r ON r.tenant_id=b.tenant_id AND r.id=b.run_id
        WHERE b.tenant_id=$1 AND ($2::text IS NULL OR b.id=$2) ORDER BY b.created_at DESC,b.id DESC LIMIT 100`,
      [tenant,batchId]));
    return list.map(r => ({...r,createdAt:r.createdAt.toISOString()}));
  }

  listStagingBatches(tenant: string) {
    return this.batches(tenant,null);
  }

  async getStagingBatch(tenant: string, batchId: string) {
    return (await this.batches(tenant,batchId))[0] ?? null;
  }

  listStagingRows(tenant: string, batchId: string) {
    return this.transaction(tenant,client => rows<ConnectorStagingRow>(client,`SELECT row_number AS "rowNumber",
      CASE WHEN issues_json='[]'::jsonb THEN 'ready' ELSE 'needs_review' END AS status,
      record_json AS record,issues_json AS issues FROM public.connector_staging_rows
      WHERE tenant_id=$1 AND batch_id=$2 ORDER BY row_number`,[tenant,batchId]));
  }
}
