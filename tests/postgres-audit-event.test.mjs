import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostgresAuditEventWriter, withPostgresTenantTransaction } from '../packages/db/src/index.ts';

function createPool({ failAt } = {}) {
  const calls = [];
  let connectionCount = 0;
  let releases = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (failAt && text.includes(failAt)) throw new Error(`query failed: ${failAt}`);
      return { rowCount: 1 };
    },
    release() { releases += 1; },
  };
  return {
    calls,
    get connectionCount() { return connectionCount; },
    get releases() { return releases; },
    async connect() { connectionCount += 1; return client; },
  };
}

test('PostgreSQL audit writer inserts audit and outbox on the caller transaction', async () => {
  const pool = createPool();
  await withPostgresTenantTransaction(pool, 'tenant-a', async (client) => {
    await new PostgresAuditEventWriter(client, 'tenant-a').append({
      actorId: 'user-a', action: 'catalog.product.updated', resourceType: 'product', resourceId: 'product-a',
      details: { sku: 'A-7', changed: ['name'] }, occurredAt: '2026-12-11T12:00:00.000Z',
    });
  });

  assert.equal(pool.connectionCount, 1);
  assert.equal(pool.releases, 1);
  assert.deepEqual(pool.calls.map(({ text }) => text === 'BEGIN' || text === 'COMMIT' ? text
    : text.includes('set_config') ? 'tenant context'
      : text.includes('INSERT INTO public.audit_log') ? 'audit'
        : text.includes('INSERT INTO public.event_outbox') ? 'outbox' : 'unexpected'), [
    'BEGIN', 'tenant context', 'audit', 'outbox', 'COMMIT',
  ]);

  const [, , audit, outbox] = pool.calls;
  const eventId = audit.values[0];
  assert.match(eventId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(audit.values, [eventId, 'tenant-a', 'user-a', 'catalog.product.updated', 'product', 'product-a',
    JSON.stringify({ sku: 'A-7', changed: ['name'] }), '2026-12-11T12:00:00.000Z']);
  assert.deepEqual(outbox.values, [eventId, 'tenant-a', 'catalog.product.updated', 'product', 'product-a',
    JSON.stringify({ actorId: 'user-a', details: { sku: 'A-7', changed: ['name'] } }), '2026-12-11T12:00:00.000Z']);
  assert.deepEqual(pool.calls[1].values, ['tenant-a']);
});

test('PostgreSQL audit insert failure prevents the outbox insert and rolls back', async () => {
  const pool = createPool({ failAt: 'INSERT INTO public.audit_log' });
  await assert.rejects(withPostgresTenantTransaction(pool, 'tenant-a', async (client) => {
    await new PostgresAuditEventWriter(client, 'tenant-a').append({
      actorId: 'user-a', action: 'catalog.product.updated', resourceType: 'product', resourceId: 'product-a',
    });
  }), /query failed: INSERT INTO public\.audit_log/);

  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')), false);
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.releases, 1);
});

test('PostgreSQL outbox insert failure rolls back the earlier audit insert on the same connection', async () => {
  const pool = createPool({ failAt: 'INSERT INTO public.event_outbox' });
  await assert.rejects(withPostgresTenantTransaction(pool, 'tenant-a', async (client) => {
    await new PostgresAuditEventWriter(client, 'tenant-a').append({
      actorId: 'user-a', action: 'catalog.product.updated', resourceType: 'product', resourceId: 'product-a',
    });
  }), /query failed: INSERT INTO public\.event_outbox/);

  assert.equal(pool.calls.filter(({ text }) => text.includes('INSERT INTO public.audit_log')).length, 1);
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.connectionCount, 1);
  assert.equal(pool.releases, 1);
});

test('PostgreSQL audit writer rejects an invalid tenant before a query can be issued', () => {
  const client = { async query() { assert.fail('invalid tenant must be rejected before SQL'); } };
  for (const tenantId of ['', ' tenant-a', 'tenant-a ', 'x'.repeat(201)]) {
    assert.throws(() => new PostgresAuditEventWriter(client, tenantId), TypeError);
  }
});

test('PostgreSQL audit writer rejects unserializable details before either insert', async () => {
  const calls = [];
  const client = { async query(text) { calls.push(text); return { rowCount: 1 }; } };
  const details = {};
  details.self = details;

  await assert.rejects(new PostgresAuditEventWriter(client, 'tenant-a').append({
    actorId: 'user-a', action: 'catalog.product.updated', resourceType: 'product', resourceId: 'product-a', details,
  }), TypeError);
  assert.deepEqual(calls, []);
});
