import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConnectorExecutionError, executeConnector } from '../packages/connectors/src/index.ts';

const products = [
  { remoteId: 'remote-fern', sku: 'FERN-01', name: 'Fern mix' },
  { remoteId: 'remote-moss', sku: 'MOSS-02', name: 'Moss tray' },
  { remoteId: 'remote-palm', sku: 'PALM-03', name: 'Palm soil' },
];

const descriptor = (timeoutMs = 1000, supportedDirections = ['inbound']) => ({
  adapterId: 'leafypaw.test.mock-catalog',
  version: '1.0.0',
  implementationStatus: 'mock_tested',
  supportedDirections,
  objectTypes: ['products'],
  requiredSecrets: ['apiToken'],
  maxRequestBytes: 32_000,
  maxResultBytes: 64_000,
  timeoutMs,
  configurationSchema: {
    type: 'object',
    properties: { accountId: { const: 'mock-leafypaw' } },
    required: ['accountId'],
    additionalProperties: false,
  },
  requestSchema: {
    type: 'object',
    properties: {
      tenantId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$' },
      connectorId: { type: 'string', minLength: 1, maxLength: 120 },
      direction: { enum: supportedDirections },
      objectType: { const: 'products' },
      mappingVersion: { type: 'string', pattern: '^v[0-9]+$' },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
      cursor: { type: ['string', 'null'], maxLength: 200 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    required: ['tenantId', 'connectorId', 'direction', 'objectType', 'mappingVersion', 'idempotencyKey', 'cursor', 'limit'],
    additionalProperties: false,
  },
  resultSchema: {
    type: 'object',
    properties: {
      status: { enum: ['succeeded', 'partial'] },
      records: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            remoteId: { type: 'string' }, sku: { type: 'string' }, name: { type: 'string' },
          },
          required: ['remoteId', 'sku', 'name'],
          additionalProperties: false,
        },
      },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: { path: { type: 'string' }, code: { type: 'string' }, rowNumber: { type: 'integer', minimum: 1 } },
          required: ['path', 'code'],
          additionalProperties: false,
        },
      },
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
});

class MockCatalogApi {
  calls = 0;
  failure;

  async listProducts(token, cursor, limit) {
    this.calls += 1;
    if (this.failure) throw this.failure;
    if (token !== 'mock-secret-value') throw new ConnectorExecutionError('CONNECTOR_REMOTE_AUTH_FAILED');
    const offset = cursor === null ? 0 : Number(cursor);
    const page = products.slice(offset, offset + limit);
    const next = offset + page.length;
    return {
      records: page,
      nextCursor: next < products.length ? String(next) : null,
      remoteVersion: 'mock-catalog-v1',
    };
  }
}

class MockCatalogAdapter {
  constructor(api = new MockCatalogApi(), timeoutMs = 1000, directions = ['inbound']) {
    this.api = api;
    this.descriptor = descriptor(timeoutMs, directions);
    this.retainedContext = null;
  }

  validateConfig(config) {
    return config?.accountId === 'mock-leafypaw'
      ? { valid: true, normalized: config }
      : { valid: false, issues: [{ path: '/accountId', code: 'account_id_unknown' }] };
  }

  async testConnection(_config, context) {
    await context.getSecret('apiToken');
    return { status: 'connected', remoteSystem: 'LeafyPaw Mock Catalog API', remoteVersion: 'mock-v1' };
  }

  async run(request, _config, context, signal) {
    this.retainedContext = context;
    if (request.idempotencyKey === 'probe-secret') await context.getSecret('ungrantedSecret');
    if (request.idempotencyKey === 'wait-for-abort') {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new ConnectorExecutionError('CONNECTOR_CANCELLED')), { once: true });
      });
    }
    const token = await context.getSecret('apiToken');
    const response = await this.api.listProducts(token, request.cursor, request.limit);
    return {
      status: 'succeeded',
      records: response.records,
      issues: [],
      nextCursor: response.nextCursor,
      receipt: {
        receiptId: `${request.connectorId}:${request.idempotencyKey}`,
        outcome: 'confirmed',
        remoteVersion: response.remoteVersion,
      },
    };
  }
}

function context(overrides = {}) {
  return {
    tenantId: 'tenant-demo',
    connectorId: 'catalog-bridge',
    runId: 'run-01',
    traceId: 'trace-01',
    deadlineAt: new Date(Date.now() + 2_000).toISOString(),
    allowedHosts: ['mock.catalog.test'],
    allowedSecretNames: ['apiToken'],
    getSecret: async (name) => name === 'apiToken' ? 'mock-secret-value' : undefined,
    ...overrides,
  };
}

function request(overrides = {}) {
  return {
    tenantId: 'tenant-demo',
    connectorId: 'catalog-bridge',
    direction: 'inbound',
    objectType: 'products',
    mappingVersion: 'v1',
    idempotencyKey: 'import-batch-01',
    cursor: null,
    limit: 2,
    ...overrides,
  };
}

test('connector SDK runs a mock API contract with bounded pagination and stable receipts', async () => {
  const api = new MockCatalogApi();
  const adapter = new MockCatalogAdapter(api);
  const first = await executeConnector(adapter, { accountId: 'mock-leafypaw' }, request(), context());
  assert.equal(adapter.descriptor.implementationStatus, 'mock_tested');
  assert.deepEqual(first.records.map(({ sku }) => sku), ['FERN-01', 'MOSS-02']);
  assert.equal(first.nextCursor, '2');
  assert.equal(first.receipt.receiptId, 'catalog-bridge:import-batch-01');
  await assert.rejects(adapter.retainedContext.getSecret('apiToken'), { code: 'CONNECTOR_CANCELLED' });
  const next = await executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ cursor: first.nextCursor, idempotencyKey: 'import-batch-02' }), context());
  assert.deepEqual(next.records.map(({ sku }) => sku), ['PALM-03']);
  assert.equal(next.nextCursor, null);
  const replay = await executeConnector(adapter, { accountId: 'mock-leafypaw' }, request(), context());
  assert.equal(replay.receipt.receiptId, first.receipt.receiptId);
  assert.equal(api.calls, 3);
});

test('connector SDK rejects invalid configuration, request schema and cross-tenant context', async () => {
  const adapter = new MockCatalogAdapter();
  await assert.rejects(executeConnector(adapter, { accountId: 'other-account' }, request(), context()), {
    code: 'CONNECTOR_CONFIG_INVALID',
  });
  await assert.rejects(executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ unexpected: true }), context()), {
    code: 'CONNECTOR_REQUEST_INVALID',
  });
  await assert.rejects(executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ tenantId: 'other-tenant' }), context()), {
    code: 'CONNECTOR_REQUEST_INVALID',
  });
});

test('connector SDK enforces scoped secrets and reports sanitized adapter failures', async () => {
  const adapter = new MockCatalogAdapter();
  await assert.rejects(executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ idempotencyKey: 'probe-secret' }), context()), (error) => {
    assert.equal(error.code, 'CONNECTOR_SECRET_ACCESS_DENIED');
    assert.equal(error.message.includes('mock-secret-value'), false);
    return true;
  });

  const api = new MockCatalogApi();
  api.failure = new Error('Remote failure included mock-secret-value');
  await assert.rejects(executeConnector(new MockCatalogAdapter(api), { accountId: 'mock-leafypaw' }, request(), context()), (error) => {
    assert.equal(error.code, 'CONNECTOR_ADAPTER_FAILED');
    assert.equal(error.message.includes('mock-secret-value'), false);
    return true;
  });
});

test('connector SDK marks rate limits retryable and unknown outbound outcomes for reconciliation', async () => {
  const api = new MockCatalogApi();
  api.failure = new ConnectorExecutionError('CONNECTOR_REMOTE_RATE_LIMITED');
  await assert.rejects(executeConnector(new MockCatalogAdapter(api), { accountId: 'mock-leafypaw' }, request(), context()), (error) => {
    assert.equal(error.code, 'CONNECTOR_REMOTE_RATE_LIMITED');
    assert.equal(error.retryable, true);
    assert.equal(api.calls, 1);
    return true;
  });

  const adapter = new MockCatalogAdapter(new MockCatalogApi(), 25, ['outbound']);
  adapter.run = async (_request, _config, _context, signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => {}, { once: true });
    setTimeout(() => resolve({ invalid: true }), 100);
  });
  await assert.rejects(executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ direction: 'outbound' }), context()), (error) => {
    assert.equal(error.code, 'CONNECTOR_DEADLINE_EXCEEDED');
    assert.equal(error.retryable, false);
    assert.equal(error.outcomeUnknown, true);
    return true;
  });
});

test('connector SDK propagates cancellation to the adapter', async () => {
  const adapter = new MockCatalogAdapter();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(executeConnector(adapter, { accountId: 'mock-leafypaw' }, request({ idempotencyKey: 'wait-for-abort' }), context(), controller.signal), {
    code: 'CONNECTOR_CANCELLED',
  });
});
