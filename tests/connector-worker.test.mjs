import { ConnectorRuntimeRegistry } from '../apps/api/src/connector-runtime-registry.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConnectorExecutionError } from '@squirrel/connectors';
import {
  createDatabase,
  claimConnectorRuns,
  DEMO_ACTOR_ID,
  DEMO_TENANT_ID,
  enqueueConnectorRun,
  migrateConnectorRuns,
  migrateConnectorStaging,
  migrateConnectorStagingCommits,
} from '../packages/db/src/index.ts';
import { SqliteConnectorRunRepository } from '../apps/api/src/connector-run-repository.ts';
import { runConnectorBatch } from '../apps/api/src/connector-worker.ts';

const timestamp = () => new Date().toISOString();

function descriptor(directions = ['inbound']) {
  return {
    adapterId: 'leafypaw.test.worker',
    version: '1.0.0',
    implementationStatus: 'mock_tested',
    supportedDirections: directions,
    objectTypes: ['products'],
    requiredSecrets: [],
    maxRequestBytes: 16_000,
    maxResultBytes: 32_000,
    timeoutMs: 1_000,
    configurationSchema: { type: 'object', additionalProperties: false },
    requestSchema: {
      type: 'object',
      properties: {
        tenantId: { type: 'string' },
        connectorId: { type: 'string' },
        direction: { enum: directions },
        objectType: { const: 'products' },
        mappingVersion: { type: 'string' },
        idempotencyKey: { type: 'string' },
        cursor: { type: ['string', 'null'] },
      },
      required: ['tenantId', 'connectorId', 'direction', 'objectType', 'mappingVersion', 'idempotencyKey', 'cursor'],
      additionalProperties: false,
    },
    resultSchema: {
      type: 'object',
      properties: {
        status: { enum: ['succeeded', 'partial'] },
        records: { type: 'array' },
        issues: { type: 'array' },
        nextCursor: { type: ['string', 'null'] },
        receipt: {
          type: 'object',
          properties: {
            receiptId: { type: 'string' },
            outcome: { enum: ['confirmed', 'unknown'] },
            remoteVersion: { type: ['string', 'null'] },
          },
          required: ['receiptId', 'outcome', 'remoteVersion'],
          additionalProperties: false,
        },
      },
      required: ['status', 'records', 'issues', 'nextCursor', 'receipt'],
      additionalProperties: false,
    },
  };
}

function makeAdapter(run, directions = ['inbound']) {
  return {
    descriptor: descriptor(directions),
    validateConfig: () => ({ valid: true, normalized: {} }),
    testConnection: async () => ({ status: 'connected', remoteSystem: 'worker mock' }),
    run,
  };
}

function request(overrides = {}) {
  return {
    tenantId: DEMO_TENANT_ID,
    connectorId: 'bridge-worker-test',
    direction: 'inbound',
    objectType: 'products',
    mappingVersion: 'v1',
    idempotencyKey: 'connector-worker-job-01',
    cursor: null,
    ...overrides,
  };
}

function enqueue(db, runRequest, createdAt = timestamp()) {
  db.prepare(`INSERT OR IGNORE INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, 'connector-test', 'connector-test', 'Connector Test', 'not-a-login-hash', 'admin', 1, ?)`)
    .run(DEMO_ACTOR_ID, DEMO_TENANT_ID, createdAt);
  return enqueueConnectorRun(db, {
    tenantId: DEMO_TENANT_ID,
    connectorId: runRequest.connectorId,
    actorId: DEMO_ACTOR_ID,
    request: runRequest,
    idempotencyKey: runRequest.idempotencyKey,
    createdAt,
  });
}

function binding(adapter) {
  return { adapter, config: {}, allowedHosts: ['mock.catalog.test'], allowedSecretNames: [], getSecret: async () => undefined };
}

test('outbound receipt storage failure requires reconciliation before replay', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const { runId } = enqueue(db, request({ direction: 'outbound' }));
    let sent = 0;
    const adapter = makeAdapter(async () => {
      sent++;
      return {
        status: 'succeeded', records: [], issues: [], nextCursor: null,
        receipt: { receiptId: 'remote-1', outcome: 'confirmed', remoteVersion: null },
      };
    }, ['outbound']);
    let attemptedWrite = false;
    repo.complete = async () => {
      attemptedWrite = true;
      throw new Error('receipt storage failed');
    };
    const runtime = { resolve: async () => binding(adapter) };
    const result = await runConnectorBatch(repo, runtime, 'receipt-worker');
    assert.equal(attemptedWrite, true);
    assert.equal(result.outcomeUnknown, 1);
    assert.deepEqual((await repo.listUnknownOutcomes(DEMO_TENANT_ID)).map(row => row.runId), [runId]);
    assert.deepEqual(await repo.listDeadLetters(DEMO_TENANT_ID), []);
    assert.equal((await runConnectorBatch(repo, runtime, 'next-worker')).claimed, 0);
    assert.equal(sent, 1);
  } finally {
    db.close();
  }
});

test('a lease that expired during runtime resolution prevents outbound dispatch', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const now = new Date(Date.now() - 600_000).toISOString();
    enqueue(db, request({ direction: 'outbound' }), now);
    let sent = 0;
    const adapter = makeAdapter(async () => { sent++; }, ['outbound']);
    const result = await runConnectorBatch(repo, { resolve: async () => binding(adapter) }, 'slow-worker', { now });
    assert.equal(result.claimed, 1);
    assert.equal(sent, 0);
    assert.equal(result.leaseLost, 1);
  } finally {
    db.close();
  }
});

test('connector run and staging migrations are repeat-safe', () => {
  const db = createDatabase(':memory:');
  try {
    migrateConnectorRuns(db);
    migrateConnectorStaging(db);
    migrateConnectorStagingCommits(db);
    migrateConnectorStagingCommits(db);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM app_migrations WHERE version IN ('2026-12-10-connector-runs-v1', '2026-12-10-connector-staging-v1', '2026-12-10-connector-staging-commit-v1')")
      .get().count), 3);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'connector_staging_rows'").get());
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'connector_staging_commits'").get());
  } finally {
    db.close();
  }
});

test('connector run persists, executes in the worker, and records the validated receipt', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const runRequest = request();
    const queued = enqueue(db, runRequest);
    assert.equal(queued.inserted, true);
    const adapter = makeAdapter(async () => ({
      status: 'partial', records: [{ sku: 'MOSS-01' }, { sku: 'FERN-02' }],
      issues: [{ path: '/sku', code: 'duplicate_sku', rowNumber: 2 }], nextCursor: 'cursor-2',
      receipt: { receiptId: 'mock-receipt-1', outcome: 'confirmed', remoteVersion: 'v1' },
    }));
    const runtime = { resolve: async (run) => run.connectorId === runRequest.connectorId ? binding(adapter) : undefined };

    const result = await runConnectorBatch(repo, runtime, 'connector-worker-test');
    assert.deepEqual(result, { claimed: 1, succeeded: 0, partial: 1, retried: 0, deadLettered: 0, outcomeUnknown: 0, leaseLost: 0 });
    const stored = db.prepare('SELECT status, attempts, result_json FROM connector_runs WHERE id = ?').get(queued.runId);
    assert.equal(stored.status, 'partial');
    assert.equal(stored.attempts, 1);
    assert.equal(JSON.parse(stored.result_json).receipt.receiptId, 'mock-receipt-1');
    assert.ok(db.prepare("SELECT id FROM audit_log WHERE resource_id = ? AND action = 'bridge.connector.run.partial'").get(queued.runId));
    const [batch] = await repo.listStagingBatches(DEMO_TENANT_ID);
    assert.equal(batch.runId, queued.runId);
    assert.equal(batch.status, 'pending_review');
    assert.equal(batch.rowCount, 2);
    assert.equal(batch.receiptId, 'mock-receipt-1');
    const rows = await repo.listStagingRows(DEMO_TENANT_ID, batch.id);
    assert.deepEqual(rows.map(({ rowNumber, status }) => ({ rowNumber, status })), [
      { rowNumber: 1, status: 'ready' }, { rowNumber: 2, status: 'needs_review' },
    ]);
    assert.equal((await repo.listStagingRows('other-tenant', batch.id)).length, 0);
    assert.ok(db.prepare("SELECT id FROM audit_log WHERE resource_id = ? AND action = 'bridge.connector.staging.created'").get(batch.id));
  } finally {
    db.close();
  }
});

test('connector run idempotency rejects a reused key with a different request', () => {
  const db = createDatabase(':memory:');
  try {
    const first = request();
    const queued = enqueue(db, first);
    assert.deepEqual(enqueue(db, first), { runId: queued.runId, inserted: false });
    assert.throws(() => enqueue(db, request({ objectType: 'customers' })), { message: 'CONNECTOR_RUN_IDEMPOTENCY_CONFLICT' });
    assert.throws(() => enqueue(db, request({
      idempotencyKey: 'connector-worker-job-secret', filters: { api_token: 'must-not-be-persisted' },
    })), /cannot persist credential fields/);
    const saved = db.prepare('SELECT request_json FROM connector_runs WHERE id = ?').get(queued.runId);
    assert.equal(saved.request_json.includes('mock-secret'), false);
  } finally {
    db.close();
  }
});

test('connector worker retries a classified transient error and completes the later attempt', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const queued = enqueue(db, request());
    let calls = 0;
    const adapter = makeAdapter(async () => {
      calls += 1;
      if (calls === 1) throw new ConnectorExecutionError('CONNECTOR_REMOTE_RATE_LIMITED');
      return {
        status: 'succeeded', records: [], issues: [], nextCursor: null,
        receipt: { receiptId: 'retry-receipt', outcome: 'confirmed', remoteVersion: null },
      };
    });
    const runtime = { resolve: async () => binding(adapter) };

    const first = await runConnectorBatch(repo, runtime, 'connector-retry-worker');
    assert.equal(first.retried, 1);
    const waiting = db.prepare('SELECT status, attempts, available_at FROM connector_runs WHERE id = ?').get(queued.runId);
    assert.equal(waiting.status, 'pending');
    assert.equal(waiting.attempts, 1);

    const second = await runConnectorBatch(repo, runtime, 'connector-retry-worker', {
      now: new Date(Date.parse(waiting.available_at) + 1).toISOString(),
    });
    assert.equal(second.succeeded, 1);
    assert.equal(calls, 2);
    assert.equal(db.prepare('SELECT status, attempts FROM connector_runs WHERE id = ?').get(queued.runId).status, 'succeeded');
  } finally {
    db.close();
  }
});

test('connector worker dead-letters permanent errors and holds unknown outbound outcomes for reconciliation', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const permanent = enqueue(db, request({ idempotencyKey: 'connector-worker-job-02' }));
    const outboundRequest = request({
      direction: 'outbound',
      idempotencyKey: 'connector-worker-job-03',
    });
    const outbound = enqueue(db, outboundRequest);
    const permanentAdapter = makeAdapter(async () => { throw new ConnectorExecutionError('CONNECTOR_REMOTE_AUTH_FAILED'); });
    const unknownAdapter = makeAdapter(async () => { throw new ConnectorExecutionError('CONNECTOR_REMOTE_OUTCOME_UNKNOWN'); }, ['outbound']);
    const runtime = {
      resolve: async (run) => run.idempotencyKey === outboundRequest.idempotencyKey
        ? binding(unknownAdapter) : binding(permanentAdapter),
    };

    const result = await runConnectorBatch(repo, runtime, 'connector-failure-worker', { limit: 2 });
    assert.equal(result.deadLettered, 1);
    assert.equal(result.outcomeUnknown, 1);
    assert.equal(db.prepare('SELECT status FROM connector_runs WHERE id = ?').get(permanent.runId).status, 'dead_lettered');
    assert.equal(db.prepare('SELECT status FROM connector_runs WHERE id = ?').get(outbound.runId).status, 'outcome_unknown');
    const deadLetters = await repo.listDeadLetters(DEMO_TENANT_ID);
    assert.deepEqual(deadLetters.map((entry) => entry.runId), [permanent.runId]);
    assert.equal((await repo.replayDeadLetter({
      tenantId: DEMO_TENANT_ID,
      runId: permanent.runId,
      actorId: DEMO_ACTOR_ID,
      reason: 'Credentials were rotated and checked.',
    })).status, 'replayed');
    assert.deepEqual(await repo.replayDeadLetter({
      tenantId: DEMO_TENANT_ID,
      runId: outbound.runId,
      actorId: DEMO_ACTOR_ID,
      reason: 'Check the remote receipt first.',
    }), { status: 'not_dead_lettered', currentStatus: 'outcome_unknown' });
    assert.equal(db.prepare('SELECT status, attempts FROM connector_runs WHERE id = ?').get(permanent.runId).status, 'pending');
  } finally {
    db.close();
  }
});

test('expired outbound worker leases become outcome unknown instead of being claimed again', () => {
  const db = createDatabase(':memory:');
  try {
    const outbound = request({ direction: 'outbound', idempotencyKey: 'connector-worker-job-04' });
    const queued = enqueue(db, outbound, '2026-12-10T09:00:00.000Z');
    const first = claimConnectorRuns(db, 'connector-worker-a', {
      now: '2026-12-10T09:00:01.000Z', leaseMs: 1_000,
    });
    assert.equal(first.length, 1);
    assert.equal(first[0].id, queued.runId);
    const afterExpiry = claimConnectorRuns(db, 'connector-worker-b', {
      now: '2026-12-10T09:00:02.001Z', leaseMs: 1_000,
    });
    assert.deepEqual(afterExpiry, []);
    assert.equal(db.prepare('SELECT status, attempts FROM connector_runs WHERE id = ?').get(queued.runId).status, 'outcome_unknown');
    assert.ok(db.prepare("SELECT id FROM audit_log WHERE resource_id = ? AND action = 'bridge.connector.run.outcome_unknown'").get(queued.runId));
  } finally {
    db.close();
  }
});


test('registry claims only registered tenant and connector pairs while recovering expired leases', async () => {
  const db = createDatabase(':memory:');
  try {
    const repo = new SqliteConnectorRunRepository(db);
    const registry = new ConnectorRuntimeRegistry();
    const expired = enqueue(db,request({direction:'outbound'}),'2025-01-01T00:00:00.000Z');
    await repo.claimReady('offline',{now:'2025-01-01T00:00:01.000Z'});
    const skipped = enqueue(db,request({connectorId:'other',idempotencyKey:'skipped'}),'2025-02-01T00:00:00.000Z');
    const active = request({idempotencyKey:'active'});
    enqueue(db,active);
    assert.equal((await runConnectorBatch(repo,registry,'empty')).claimed,0);
    assert.equal((await repo.listUnknownOutcomes(DEMO_TENANT_ID))[0].runId,expired.runId);
    const adapter = binding(makeAdapter(async () => ({
      status:'succeeded',records:[],issues:[],nextCursor:null,
      receipt:{receiptId:'registered',outcome:'confirmed',remoteVersion:null},
    })));
    registry.register('different-tenant','other',adapter);
    registry.register(DEMO_TENANT_ID,active.connectorId,adapter);
    assert.equal((await runConnectorBatch(repo,registry,'registered')).succeeded,1);
    assert.equal(db.prepare('SELECT attempts FROM connector_runs WHERE id=?').get(skipped.runId).attempts,0);
  } finally {
    db.close();
  }
});
