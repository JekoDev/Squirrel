import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type ConnectorRunDirection = 'inbound' | 'outbound';
export type ConnectorRunStatus = 'pending' | 'processing' | 'succeeded' | 'partial' | 'outcome_unknown' | 'dead_lettered' | 'cancelled';

export type ConnectorRunRequestData = Record<string, unknown> & {
  tenantId: string;
  connectorId: string;
  direction: ConnectorRunDirection;
  objectType: string;
  mappingVersion: string;
  idempotencyKey: string;
};

export type ConnectorRunResultData = Record<string, unknown> & {
  status: 'succeeded' | 'partial';
  records: unknown[];
  issues: unknown[];
  nextCursor: string | null;
  receipt: { receiptId: string; outcome: 'confirmed' | 'unknown'; remoteVersion: string | null };
};

export type ConnectorRun = {
  id: string;
  tenantId: string;
  connectorId: string;
  actorId: string;
  request: ConnectorRunRequestData;
  status: ConnectorRunStatus;
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastErrorCode: string | null;
  lastError: string | null;
  result: ConnectorRunResultData | null;
  createdAt: string;
};

export type ConnectorRunQueueOptions = {
  now?: string; limit?: number; leaseMs?: number;
  bindings?: readonly { tenantId: string; connectorId: string }[];
};
export type ConnectorRunDeadLetterView = {
  runId: string;
  connectorId: string;
  direction: ConnectorRunDirection;
  objectType: string;
  mappingVersion: string;
  attempts: number;
  lastErrorCode: string | null;
  lastError: string | null;
  failedAt: string;
};
export type ConnectorRunUnknownOutcomeView = {
  runId: string;
  connectorId: string;
  direction: ConnectorRunDirection;
  objectType: string;
  attempts: number;
  lastErrorCode: string | null;
  lastError: string | null;
  unresolvedAt: string;
};
export type ConnectorRunReplayResult =
  | { status: 'restore_review_required' }
  | { status: 'replayed'; runId: string; previousAttempts: number; previousError: string | null; replayedAt: string }
  | { status: 'not_found' }
  | { status: 'not_dead_lettered'; currentStatus: ConnectorRunStatus };
export type ConnectorStagingBatch = {
  id: string;
  tenantId: string;
  connectorId: string;
  runId: string;
  actorId: string;
  objectType: string;
  mappingVersion: string;
  status: 'pending_review' | 'committed' | 'discarded';
  rowCount: number;
  issues: unknown[];
  nextCursor: string | null;
  receiptId: string;
  remoteVersion: string | null;
  createdAt: string;
};
export type ConnectorStagingRow = {
  rowNumber: number;
  status: 'ready' | 'needs_review';
  record: unknown;
  issues: unknown[];
};
export type ConnectorStagingCommitInput = {
  tenantId: string;
  batchId: string;
  actorId: string;
  mapping: Record<string, string>;
  productCount: number;
  committedAt: string;
};

type Row = Record<string, unknown>;

function normalizedTimestamp(value: string, field: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`${field} must be a valid timestamp.`);
  return new Date(parsed).toISOString();
}

function positiveInteger(value: number, field: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new TypeError(`${field} is out of range.`);
  return value;
}

function withImmediateTransaction<T>(db: DatabaseSync, callback: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the transaction error. */ }
    throw error;
  }
}

function recordAudit(db: DatabaseSync, input: {
  tenantId: string; actorId: string; action: string; runId: string; occurredAt: string; details: Record<string, unknown>;
}): void {
  db.prepare(`INSERT INTO audit_log
    (id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at)
    VALUES (?, ?, ?, ?, 'connector_run', ?, ?, ?)`)
    .run(randomUUID(), input.tenantId, input.actorId, input.action, input.runId, JSON.stringify(input.details), input.occurredAt);
}

function requestJson(request: ConnectorRunRequestData): string {
  const encoded = JSON.stringify(request);
  if (Buffer.byteLength(encoded, 'utf8') > 1_000_000) throw new TypeError('Connector run request exceeds the durable queue limit.');
  const parsed = JSON.parse(encoded) as unknown;
  const secretKeys = new Set(['password', 'passwd', 'secret', 'clientsecret', 'accesstoken', 'refreshtoken', 'token', 'apikey', 'apitoken', 'authorization', 'credential', 'credentials']);
  const inspect = (value: unknown, depth: number): void => {
    if (depth > 64) throw new TypeError('Connector run request is too deeply nested.');
    if (Array.isArray(value)) {
      for (const entry of value) inspect(entry, depth + 1);
    } else if (value && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) {
        if (secretKeys.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
          throw new TypeError('Connector run requests cannot persist credential fields.');
        }
        inspect(nested, depth + 1);
      }
    }
  };
  inspect(parsed, 0);
  return encoded;
}

function mapRun(row: Row): ConnectorRun {
  const request = JSON.parse(String(row.request_json)) as ConnectorRunRequestData;
  const resultJson = row.result_json === null ? null : String(row.result_json);
  return {
    id: String(row.id), tenantId: String(row.tenant_id), connectorId: String(row.connector_id), actorId: String(row.actor_id),
    request, status: String(row.status) as ConnectorRunStatus, idempotencyKey: String(row.idempotency_key),
    attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts), availableAt: String(row.available_at),
    leaseOwner: row.lease_owner === null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at === null ? null : String(row.lease_expires_at),
    lastErrorCode: row.last_error_code === null ? null : String(row.last_error_code),
    lastError: row.last_error === null ? null : String(row.last_error),
    result: resultJson === null ? null : JSON.parse(resultJson) as ConnectorRunResultData,
    createdAt: String(row.created_at),
  };
}

const runColumns = `id, tenant_id, connector_id, actor_id, request_json, status, idempotency_key,
  attempts, max_attempts, available_at, lease_owner, lease_expires_at, last_error_code, last_error, result_json, created_at`;

export type ConnectorRunInput = {
    tenantId: string; connectorId: string; actorId: string; request: ConnectorRunRequestData;
    idempotencyKey: string; availableAt?: string; maxAttempts?: number; createdAt?: string;
  };

export function groupConnectorIssues(result: ConnectorRunResultData) {
  const rowIssues = new Map<number, unknown[]>();
  const batchIssues: unknown[] = [];
  for (const issue of result.issues) {
    const rowNumber = issue && typeof issue === 'object'
      ? Number((issue as { rowNumber?: unknown }).rowNumber) : NaN;
    if (Number.isSafeInteger(rowNumber) && rowNumber >= 1 && rowNumber <= result.records.length) {
      const issues = rowIssues.get(rowNumber) ?? [];
      issues.push(issue);
      rowIssues.set(rowNumber, issues);
    } else {
      batchIssues.push(issue);
    }
  }
  return { rowIssues, batchIssues };
}

export function prepareConnectorRun(input: ConnectorRunInput) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(input.tenantId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.connectorId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.actorId)
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(input.idempotencyKey)) {
    throw new TypeError('Connector run scope or idempotency key is invalid.');
  }
  if (!input.request || typeof input.request !== 'object' || Array.isArray(input.request)
    || input.request.tenantId !== input.tenantId || input.request.connectorId !== input.connectorId
    || input.request.idempotencyKey !== input.idempotencyKey
    || (input.request.direction !== 'inbound' && input.request.direction !== 'outbound')
    || typeof input.request.objectType !== 'string' || input.request.objectType.length < 1 || input.request.objectType.length > 100
    || typeof input.request.mappingVersion !== 'string' || input.request.mappingVersion.length < 1 || input.request.mappingVersion.length > 120) {
    throw new TypeError('Connector run request does not match its durable scope.');
  }
  const encodedRequest = requestJson(input.request);
  const availableAt = normalizedTimestamp(input.availableAt ?? input.createdAt ?? new Date().toISOString(), 'availableAt');
  const createdAt = normalizedTimestamp(input.createdAt ?? new Date().toISOString(), 'createdAt');
  const maxAttempts = positiveInteger(input.maxAttempts ?? 5, 'maxAttempts', 100);
  const requestHash = createHash('sha256').update(JSON.stringify({
    connectorId: input.connectorId, actorId: input.actorId, request: encodedRequest, maxAttempts,
  })).digest('hex');

  return { encodedRequest, availableAt, createdAt, maxAttempts, requestHash };
}

/** Enqueue a tenant-scoped run without persisting adapter configuration or secrets. */
export function enqueueConnectorRun(
  db: DatabaseSync,
  input: ConnectorRunInput,
): { runId: string; inserted: boolean } {
  const { encodedRequest, availableAt, createdAt, maxAttempts, requestHash } = prepareConnectorRun(input);
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(`SELECT id, request_hash FROM connector_runs WHERE tenant_id = ? AND idempotency_key = ?`)
      .get(input.tenantId, input.idempotencyKey) as { id: string; request_hash: string } | undefined;
    if (existing) {
      if (existing.request_hash !== requestHash) throw new Error('CONNECTOR_RUN_IDEMPOTENCY_CONFLICT');
      return { runId: existing.id, inserted: false };
    }

    const runId = randomUUID();
    db.prepare(`INSERT INTO connector_runs
      (id, tenant_id, connector_id, actor_id, request_json, request_hash, status, idempotency_key, available_at,
       attempts, max_attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?)`)
      .run(runId, input.tenantId, input.connectorId, input.actorId, encodedRequest, requestHash, input.idempotencyKey,
        availableAt, maxAttempts, createdAt, createdAt);
    recordAudit(db, {
      tenantId: input.tenantId, actorId: input.actorId, action: 'bridge.connector.run.queued', runId, occurredAt: createdAt,
      details: { connectorId: input.connectorId, direction: input.request.direction, objectType: input.request.objectType, mappingVersion: input.request.mappingVersion },
    });
    return { runId, inserted: true };
  });
}

/** Claim ready runs with a lease; an expired outbound lease is held for reconciliation, never resent. */
export function claimConnectorRuns(
  db: DatabaseSync,
  workerId: string,
  options: ConnectorRunQueueOptions = {},
): ConnectorRun[] {
  if (!workerId.trim() || workerId.length > 128) throw new TypeError('workerId must contain 1–128 characters.');
  const timestamp = normalizedTimestamp(options.now ?? new Date().toISOString(), 'now');
  const leaseMs = positiveInteger(options.leaseMs ?? 330_000, 'leaseMs', 7 * 24 * 60 * 60 * 1000);
  const limit = positiveInteger(options.limit ?? 10, 'limit', 100);
  const leaseExpiresAt = new Date(Date.parse(timestamp) + leaseMs).toISOString();

  return withImmediateTransaction(db, () => {
    const expired = db.prepare(`SELECT id, tenant_id, actor_id, request_json, attempts, max_attempts
      FROM connector_runs WHERE status = 'processing' AND lease_expires_at <= ?`).all(timestamp) as Row[];
    for (const row of expired) {
      let direction: unknown;
      try { direction = (JSON.parse(String(row.request_json)) as Record<string, unknown>).direction; } catch { direction = 'outbound'; }
      const runId = String(row.id);
      const tenantId = String(row.tenant_id);
      const actorId = String(row.actor_id);
      if (direction === 'outbound') {
        const reason = 'Worker lease expired during an outbound run; reconcile before retrying.';
        db.prepare(`UPDATE connector_runs SET status = 'outcome_unknown', lease_owner = NULL, lease_expires_at = NULL,
          last_error_code = 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN', last_error = ?, completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'processing' AND lease_expires_at <= ?`)
          .run(reason, timestamp, timestamp, runId, timestamp);
        recordAudit(db, { tenantId, actorId, action: 'bridge.connector.run.outcome_unknown', runId, occurredAt: timestamp, details: { source: 'expired_worker_lease' } });
      } else {
        const exhausted = Number(row.attempts) >= Number(row.max_attempts);
        const status = exhausted ? 'dead_lettered' : 'pending';
        const reason = exhausted ? 'Worker lease expired on final attempt.' : null;
        db.prepare(`UPDATE connector_runs SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL,
          last_error_code = ?, last_error = ?, completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'processing' AND lease_expires_at <= ?`)
          .run(status, timestamp, exhausted ? 'CONNECTOR_ATTEMPTS_EXHAUSTED' : null, reason,
            exhausted ? timestamp : null, timestamp, runId, timestamp);
        recordAudit(db, {
          tenantId, actorId, action: exhausted ? 'bridge.connector.run.dead_lettered' : 'bridge.connector.run.lease_recovered',
          runId, occurredAt: timestamp, details: { source: 'expired_worker_lease', attempts: Number(row.attempts) },
        });
      }
    }

    db.prepare(`UPDATE connector_runs SET status = 'dead_lettered', last_error_code = 'CONNECTOR_ATTEMPTS_EXHAUSTED',
      last_error = COALESCE(last_error, 'Connector run exhausted its attempt budget.'), completed_at = ?, updated_at = ?
      WHERE status = 'pending' AND attempts >= max_attempts`).run(timestamp, timestamp);
    const bindings = options.bindings === undefined ? null : JSON.stringify(options.bindings);
    const due = db.prepare(`SELECT id, attempts FROM connector_runs
      WHERE status = 'pending' AND available_at <= ?
        AND (? IS NULL OR (tenant_id, connector_id) IN (
          SELECT json_extract(value, '$.tenantId'), json_extract(value, '$.connectorId') FROM json_each(?)
        ))
      ORDER BY available_at, created_at, id LIMIT ?`)
      .all(timestamp, bindings, bindings, limit) as Array<{ id: string; attempts: number }>;
    const claim = db.prepare(`UPDATE connector_runs SET status = 'processing', attempts = attempts + 1,
      lease_owner = ?, lease_expires_at = ?, last_error_code = NULL, last_error = NULL, updated_at = ?
      WHERE id = ? AND attempts = ? AND status = 'pending' AND available_at <= ?`);
    const read = db.prepare(`SELECT ${runColumns} FROM connector_runs WHERE id = ?`);
    const claimed: ConnectorRun[] = [];
    for (const candidate of due) {
      const changed = claim.run(workerId, leaseExpiresAt, timestamp, candidate.id, candidate.attempts, timestamp);
      if (Number(changed.changes) !== 1) continue;
      const row = read.get(candidate.id) as Row;
      const run = mapRun(row);
      claimed.push(run);
      recordAudit(db, {
        tenantId: run.tenantId, actorId: run.actorId, action: 'bridge.connector.run.claimed', runId: run.id,
        occurredAt: timestamp, details: { workerId, attempt: run.attempts },
      });
    }
    return claimed;
  });
}

export function completeConnectorRun(
  db: DatabaseSync,
  input: { runId: string; workerId: string; result: ConnectorRunResultData; completedAt?: string },
): ConnectorRunStatus | null {
  const timestamp = normalizedTimestamp(input.completedAt ?? new Date().toISOString(), 'completedAt');
  const encoded = JSON.stringify(input.result);
  if (Buffer.byteLength(encoded, 'utf8') > 5_000_000) throw new TypeError('Connector run result exceeds the durable storage limit.');
  const status: ConnectorRunStatus = input.result.receipt?.outcome === 'unknown' ? 'outcome_unknown' : input.result.status;
  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT tenant_id, connector_id, actor_id, request_json FROM connector_runs
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .get(input.runId, input.workerId, timestamp) as { tenant_id: string; connector_id: string; actor_id: string; request_json: string } | undefined;
    if (!row) return null;
    const errorCode = status === 'outcome_unknown' ? 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN' : null;
    const error = status === 'outcome_unknown' ? 'The adapter returned a receipt with an unknown outcome; reconcile before retrying.' : null;
    db.prepare(`UPDATE connector_runs SET status = ?, result_json = ?, last_error_code = ?, last_error = ?,
      completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .run(status, encoded, errorCode, error, timestamp, timestamp, input.runId, input.workerId, timestamp);
    let stagingBatchId: string | null = null;
    if (status !== 'outcome_unknown') {
      const request = JSON.parse(row.request_json) as ConnectorRunRequestData;
      if (request.direction === 'inbound') {
        stagingBatchId = randomUUID();
        const { rowIssues, batchIssues } = groupConnectorIssues(input.result);
        db.prepare(`INSERT INTO connector_staging_batches
          (id, tenant_id, connector_id, run_id, actor_id, object_type, mapping_version, status, row_count,
           issues_json, next_cursor, receipt_id, remote_version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?, ?, ?, ?, ?)`)
          .run(stagingBatchId, row.tenant_id, row.connector_id, input.runId, row.actor_id,
            request.objectType, request.mappingVersion, input.result.records.length, JSON.stringify(batchIssues),
            input.result.nextCursor, input.result.receipt.receiptId, input.result.receipt.remoteVersion, timestamp, timestamp);
        const insertRow = db.prepare(`INSERT INTO connector_staging_rows
          (id, tenant_id, batch_id, row_number, status, record_json, issues_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        input.result.records.forEach((record, index) => {
          const rowNumber = index + 1;
          const issues = rowIssues.get(rowNumber) ?? [];
          insertRow.run(randomUUID(), row.tenant_id, stagingBatchId, rowNumber,
            issues.length > 0 ? 'needs_review' : 'ready', JSON.stringify(record), JSON.stringify(issues), timestamp);
        });
        recordAudit(db, {
          tenantId: row.tenant_id, actorId: row.actor_id, action: 'bridge.connector.staging.created',
          runId: stagingBatchId, occurredAt: timestamp,
          details: { connectorId: row.connector_id, sourceRunId: input.runId, objectType: request.objectType,
            mappingVersion: request.mappingVersion, rowCount: input.result.records.length,
            issueCount: input.result.issues.length, receiptId: input.result.receipt.receiptId },
        });
      }
    }
    recordAudit(db, {
      tenantId: row.tenant_id, actorId: row.actor_id,
      action: status === 'outcome_unknown' ? 'bridge.connector.run.outcome_unknown' : `bridge.connector.run.${status}`,
      runId: input.runId, occurredAt: timestamp,
      details: { resultCount: input.result.records.length, issueCount: input.result.issues.length,
        receiptId: input.result.receipt.receiptId, stagingBatchId },
    });
    return status;
  });
}

export function failConnectorRun(
  db: DatabaseSync,
  input: {
    runId: string; workerId: string; errorCode: string; errorMessage: string; retryable: boolean;
    outcomeUnknown?: boolean; retryAt: string; failedAt?: string;
  },
): ConnectorRunStatus | null {
  const timestamp = normalizedTimestamp(input.failedAt ?? new Date().toISOString(), 'failedAt');
  const availableAt = normalizedTimestamp(input.retryAt, 'retryAt');
  const errorCode = /^[A-Z0-9_]{1,80}$/.test(input.errorCode) ? input.errorCode : 'CONNECTOR_ADAPTER_FAILED';
  const error = input.errorMessage.trim().slice(0, 500) || 'The connector run failed.';

  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT tenant_id, actor_id, request_json, attempts, max_attempts FROM connector_runs
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .get(input.runId, input.workerId, timestamp) as Row | undefined;
    if (!row) return null;
    let direction: unknown;
    try { direction = (JSON.parse(String(row.request_json)) as Record<string, unknown>).direction; } catch { direction = 'outbound'; }
    const outcomeUnknown = Boolean(input.outcomeUnknown) || (direction === 'outbound' && errorCode === 'CONNECTOR_CANCELLED');
    const retry = !outcomeUnknown && input.retryable && Number(row.attempts) < Number(row.max_attempts);
    const status: ConnectorRunStatus = outcomeUnknown ? 'outcome_unknown' : retry ? 'pending' : 'dead_lettered';
    const completedAt = status === 'pending' ? null : timestamp;
    db.prepare(`UPDATE connector_runs SET status = ?, available_at = ?, last_error_code = ?, last_error = ?,
      completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .run(status, availableAt, errorCode, error, completedAt, timestamp, input.runId, input.workerId, timestamp);
    recordAudit(db, {
      tenantId: String(row.tenant_id), actorId: String(row.actor_id),
      action: `bridge.connector.run.${status}`, runId: input.runId, occurredAt: timestamp,
      details: { errorCode, attempt: Number(row.attempts), retryable: input.retryable, outcomeUnknown },
    });
    return status;
  });
}

export function listConnectorRunDeadLetters(db: DatabaseSync, tenantId: string): ConnectorRunDeadLetterView[] {
  if (!tenantId.trim() || tenantId.length > 200) throw new TypeError('tenantId is invalid.');
  const rows = db.prepare(`SELECT id, connector_id, request_json, attempts, last_error_code, last_error, updated_at
    FROM connector_runs WHERE tenant_id = ? AND status = 'dead_lettered'
    ORDER BY updated_at DESC, id DESC LIMIT 100`).all(tenantId) as Row[];
  return rows.map((row) => {
    const request = JSON.parse(String(row.request_json)) as ConnectorRunRequestData;
    return {
      runId: String(row.id), connectorId: String(row.connector_id), direction: request.direction,
      objectType: request.objectType, mappingVersion: request.mappingVersion, attempts: Number(row.attempts),
      lastErrorCode: row.last_error_code === null ? null : String(row.last_error_code),
      lastError: row.last_error === null ? null : String(row.last_error), failedAt: String(row.updated_at),
    };
  });
}

export function listConnectorRunUnknownOutcomes(db: DatabaseSync, tenantId: string): ConnectorRunUnknownOutcomeView[] {
  if (!tenantId.trim() || tenantId.length > 200) throw new TypeError('tenantId is invalid.');
  const rows = db.prepare(`SELECT id, connector_id, request_json, attempts, last_error_code, last_error, updated_at
    FROM connector_runs WHERE tenant_id = ? AND status = 'outcome_unknown'
    ORDER BY updated_at DESC, id DESC LIMIT 100`).all(tenantId) as Row[];
  return rows.map((row) => {
    const request = JSON.parse(String(row.request_json)) as ConnectorRunRequestData;
    return {
      runId: String(row.id), connectorId: String(row.connector_id), direction: request.direction,
      objectType: request.objectType, attempts: Number(row.attempts),
      lastErrorCode: row.last_error_code === null ? null : String(row.last_error_code),
      lastError: row.last_error === null ? null : String(row.last_error), unresolvedAt: String(row.updated_at),
    };
  });
}

/** Replay only an explicitly dead-lettered run; unknown outbound outcomes need separate reconciliation. */
export function replayDeadLetterConnectorRun(db: DatabaseSync, input: {
  tenantId: string; runId: string; actorId: string; reason: string; replayedAt?: string; confirmedNotApplied?:boolean;
}): ConnectorRunReplayResult {
  const replayedAt = normalizedTimestamp(input.replayedAt ?? new Date().toISOString(), 'replayedAt');
  const reason = input.reason.trim().slice(0, 240);
  if (!reason || !input.tenantId.trim() || !input.runId.trim() || !input.actorId.trim()) {
    throw new TypeError('Connector run replay requires a tenant, run, actor, and reason.');
  }
  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT status, attempts, last_error, last_error_code FROM connector_runs WHERE tenant_id = ? AND id = ?`)
      .get(input.tenantId, input.runId) as { status: ConnectorRunStatus; attempts: number; last_error: string | null; last_error_code:string|null } | undefined;
    if (!row) return { status: 'not_found' };
    if (row.status !== 'dead_lettered') return { status: 'not_dead_lettered', currentStatus: row.status };
    const review=row.last_error_code==='RESTORE_REVIEW';
    if(review && input.confirmedNotApplied!==true) return {status:'restore_review_required'};
    const actor = db.prepare("SELECT id FROM user_accounts WHERE tenant_id = ? AND id = ? AND active=1 AND role='admin'")
      .get(input.tenantId, input.actorId);
    if (!actor) throw new Error('CONNECTOR_RUN_REPLAY_ACTOR_INVALID');
    const changed = db.prepare(`UPDATE connector_runs SET status = 'pending', attempts = 0, available_at = ?,
      lease_owner = NULL, lease_expires_at = NULL, last_error_code = NULL, last_error = NULL,
      result_json = NULL, completed_at = NULL, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status = 'dead_lettered'`)
      .run(replayedAt, replayedAt, input.tenantId, input.runId);
    if (Number(changed.changes) !== 1) {
      const current = db.prepare('SELECT status FROM connector_runs WHERE tenant_id = ? AND id = ?')
        .get(input.tenantId, input.runId) as { status: ConnectorRunStatus } | undefined;
      return current ? { status: 'not_dead_lettered', currentStatus: current.status } : { status: 'not_found' };
    }
    recordAudit(db, {
      tenantId: input.tenantId, actorId: input.actorId, action: 'bridge.connector.run.dead_letter.replay',
      runId: input.runId, occurredAt: replayedAt,
      details: { reason, previousAttempts: Number(row.attempts), previousError: row.last_error, ...(review?{confirmedNotApplied:true}:{}) },
    });
    return {
      status: 'replayed', runId: input.runId, previousAttempts: Number(row.attempts),
      previousError: row.last_error, replayedAt,
    };
  });
}

export function listConnectorStagingBatches(db: DatabaseSync, tenantId: string): ConnectorStagingBatch[] {
  if (!tenantId.trim() || tenantId.length > 200) throw new TypeError('tenantId is invalid.');
  const rows = db.prepare(`SELECT id, tenant_id, connector_id, run_id, actor_id, object_type, mapping_version,
      status, row_count, issues_json, next_cursor, receipt_id, remote_version, created_at
    FROM connector_staging_batches WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`).all(tenantId) as Row[];
  return rows.map((row) => ({
    id: String(row.id), tenantId: String(row.tenant_id), connectorId: String(row.connector_id),
    runId: String(row.run_id), actorId: String(row.actor_id), objectType: String(row.object_type),
    mappingVersion: String(row.mapping_version), status: String(row.status) as ConnectorStagingBatch['status'],
    rowCount: Number(row.row_count), issues: JSON.parse(String(row.issues_json)) as unknown[],
    nextCursor: row.next_cursor === null ? null : String(row.next_cursor), receiptId: String(row.receipt_id),
    remoteVersion: row.remote_version === null ? null : String(row.remote_version), createdAt: String(row.created_at),
  }));
}

export function getConnectorStagingBatch(db: DatabaseSync, tenantId: string, batchId: string): ConnectorStagingBatch | null {
  if (!tenantId.trim() || tenantId.length > 200 || !batchId.trim() || batchId.length > 120) {
    throw new TypeError('Connector staging scope is invalid.');
  }
  const row = db.prepare(`SELECT id, tenant_id, connector_id, run_id, actor_id, object_type, mapping_version,
      status, row_count, issues_json, next_cursor, receipt_id, remote_version, created_at
    FROM connector_staging_batches WHERE tenant_id = ? AND id = ?`).get(tenantId, batchId) as Row | undefined;
  if (!row) return null;
  return {
    id: String(row.id), tenantId: String(row.tenant_id), connectorId: String(row.connector_id),
    runId: String(row.run_id), actorId: String(row.actor_id), objectType: String(row.object_type),
    mappingVersion: String(row.mapping_version), status: String(row.status) as ConnectorStagingBatch['status'],
    rowCount: Number(row.row_count), issues: JSON.parse(String(row.issues_json)) as unknown[],
    nextCursor: row.next_cursor === null ? null : String(row.next_cursor), receiptId: String(row.receipt_id),
    remoteVersion: row.remote_version === null ? null : String(row.remote_version), createdAt: String(row.created_at),
  };
}

export function listConnectorStagingRows(db: DatabaseSync, tenantId: string, batchId: string): ConnectorStagingRow[] {
  if (!tenantId.trim() || tenantId.length > 200 || !batchId.trim() || batchId.length > 120) {
    throw new TypeError('Connector staging scope is invalid.');
  }
  const rows = db.prepare(`SELECT row_number, status, record_json, issues_json FROM connector_staging_rows
    WHERE tenant_id = ? AND batch_id = ? ORDER BY row_number LIMIT 10_000`).all(tenantId, batchId) as Row[];
  return rows.map((row) => ({
    rowNumber: Number(row.row_number), status: String(row.status) as ConnectorStagingRow['status'],
    record: JSON.parse(String(row.record_json)) as unknown, issues: JSON.parse(String(row.issues_json)) as unknown[],
  }));
}

export function prepareConnectorCommit(input: ConnectorStagingCommitInput) {
  const committedAt = normalizedTimestamp(input.committedAt, 'committedAt');
  const productCount = positiveInteger(input.productCount, 'productCount', 500);
  const allowedFields = new Set(['sku', 'name', 'category', 'uom', 'reorderPoint', 'safetyStock', 'barcode', 'unitVolumeCm3']);
  if (!input.tenantId.trim() || !input.batchId.trim() || !input.actorId.trim()
    || Object.entries(input.mapping).some(([field, path]) => !allowedFields.has(field)
      || typeof path !== 'string' || path.length > 160)) {
    throw new TypeError('Connector staging commit scope or field mapping is invalid.');
  }
  const mappingJson = JSON.stringify(Object.fromEntries(Object.entries(input.mapping).sort(([a], [b]) => a.localeCompare(b))));
  const mappingHash = createHash('sha256').update(mappingJson).digest('hex');
  return { committedAt, productCount, mappingJson, mappingHash };
}

/** Record Core import and staging completion inside the catalog import transaction. */
export function commitConnectorStagingWithinTransaction(db: DatabaseSync, input: ConnectorStagingCommitInput): 'committed' | 'already_committed' | 'not_found' | 'not_ready' {
  const { committedAt, productCount, mappingJson, mappingHash } = prepareConnectorCommit(input);
  const batch = db.prepare(`SELECT status, issues_json FROM connector_staging_batches WHERE tenant_id = ? AND id = ?`)
    .get(input.tenantId, input.batchId) as { status: ConnectorStagingBatch['status']; issues_json: string } | undefined;
  if (!batch) return 'not_found';
  if (batch.status === 'committed') {
    const prior = db.prepare(`SELECT mapping_hash FROM connector_staging_commits WHERE tenant_id = ? AND batch_id = ?`)
      .get(input.tenantId, input.batchId) as { mapping_hash: string } | undefined;
    if (prior?.mapping_hash !== mappingHash) throw new Error('CONNECTOR_STAGING_COMMIT_IDEMPOTENCY_CONFLICT');
    return 'already_committed';
  }
  if (batch.status !== 'pending_review') return 'not_ready';
  if ((JSON.parse(batch.issues_json) as unknown[]).length > 0) throw new Error('CONNECTOR_STAGING_REQUIRES_REVIEW');
  const rowIssue = db.prepare(`SELECT 1 FROM connector_staging_rows
    WHERE tenant_id = ? AND batch_id = ? AND status <> 'ready' LIMIT 1`).get(input.tenantId, input.batchId);
  if (rowIssue) throw new Error('CONNECTOR_STAGING_REQUIRES_REVIEW');
  const actor = db.prepare('SELECT id FROM user_accounts WHERE tenant_id = ? AND id = ?').get(input.tenantId, input.actorId);
  if (!actor) throw new Error('CONNECTOR_STAGING_COMMIT_ACTOR_INVALID');
  const changed = db.prepare(`UPDATE connector_staging_batches SET status = 'committed', updated_at = ?
    WHERE tenant_id = ? AND id = ? AND status = 'pending_review'`).run(committedAt, input.tenantId, input.batchId);
  if (Number(changed.changes) !== 1) return 'not_ready';
  db.prepare(`INSERT INTO connector_staging_commits
    (tenant_id, batch_id, mapping_json, mapping_hash, actor_id, product_count, committed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(input.tenantId, input.batchId, mappingJson, mappingHash, input.actorId, productCount, committedAt);
  recordAudit(db, {
    tenantId: input.tenantId, actorId: input.actorId, action: 'bridge.connector.staging.commit',
    runId: input.batchId, occurredAt: committedAt,
    details: { mappingHash, mappedFields: Object.keys(input.mapping).sort(), productCount },
  });
  return 'committed';
}

/** Create the durable run queue. Requests hold no adapter configuration or secret values. */
export function migrateConnectorRuns(db: DatabaseSync): void {
  const migration = '2026-12-10-connector-runs-v1';
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(migration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS connector_runs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      connector_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      request_json TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'succeeded', 'partial', 'outcome_unknown', 'dead_lettered', 'cancelled')),
      idempotency_key TEXT NOT NULL,
      available_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
      lease_owner TEXT,
      lease_expires_at TEXT,
      last_error_code TEXT,
      last_error TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, idempotency_key),
      FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id),
      CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
      CHECK ((status IN ('succeeded', 'partial', 'outcome_unknown', 'dead_lettered', 'cancelled') AND completed_at IS NOT NULL)
        OR (status NOT IN ('succeeded', 'partial', 'outcome_unknown', 'dead_lettered', 'cancelled') AND completed_at IS NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_connector_runs_ready ON connector_runs(status, available_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_connector_runs_lease ON connector_runs(status, lease_expires_at);
    CREATE INDEX IF NOT EXISTS idx_connector_runs_tenant_history ON connector_runs(tenant_id, created_at DESC);`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(migration, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Create durable, review-only staging for validated inbound connector pages. */
export function migrateConnectorStaging(db: DatabaseSync): void {
  const migration = '2026-12-10-connector-staging-v1';
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(migration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS connector_staging_batches (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      connector_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      object_type TEXT NOT NULL,
      mapping_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending_review', 'committed', 'discarded')),
      row_count INTEGER NOT NULL CHECK (row_count >= 0),
      issues_json TEXT NOT NULL,
      next_cursor TEXT,
      receipt_id TEXT NOT NULL,
      remote_version TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, run_id),
      FOREIGN KEY (tenant_id, run_id) REFERENCES connector_runs(tenant_id, id),
      FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS connector_staging_rows (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      row_number INTEGER NOT NULL CHECK (row_number > 0),
      status TEXT NOT NULL CHECK (status IN ('ready', 'needs_review')),
      record_json TEXT NOT NULL,
      issues_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, batch_id, row_number),
      FOREIGN KEY (tenant_id, batch_id) REFERENCES connector_staging_batches(tenant_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_connector_staging_batches_review
      ON connector_staging_batches(tenant_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_connector_staging_rows_batch
      ON connector_staging_rows(tenant_id, batch_id, row_number);`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(migration, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

export function migrateConnectorStagingCommits(db: DatabaseSync): void {
  const migration = '2026-12-10-connector-staging-commit-v1';
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(migration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS connector_staging_commits (
      tenant_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      mapping_json TEXT NOT NULL,
      mapping_hash TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      product_count INTEGER NOT NULL CHECK (product_count > 0),
      committed_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, batch_id),
      FOREIGN KEY (tenant_id, batch_id) REFERENCES connector_staging_batches(tenant_id, id),
      FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id)
    ) STRICT;`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(migration, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}
