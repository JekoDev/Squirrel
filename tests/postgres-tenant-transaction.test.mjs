import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withPostgresTenantTransaction } from '../packages/db/src/index.ts';

function createPool(options = {}) {
  const calls = [];
  const releases = [];
  let connections = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (text === 'ROLLBACK' && options.rollbackError) throw options.rollbackError;
      return { rowCount: 1 };
    },
    release(error) {
      releases.push(error);
    },
  };

  return {
    calls,
    releases,
    get connections() { return connections; },
    async connect() {
      connections += 1;
      return client;
    },
  };
}

test('PostgreSQL tenant transaction pins tenant context and work to one transaction connection', async () => {
  const pool = createPool();
  const result = await withPostgresTenantTransaction(pool, 'tenant-a', async (client) => {
    await client.query('SELECT * FROM products WHERE tenant_id = $1', ['tenant-a']);
    return 'done';
  });

  assert.equal(result, 'done');
  assert.equal(pool.connections, 1);
  assert.deepEqual(pool.calls.map(({ text }) => text), [
    'BEGIN',
    "SELECT set_config('app.tenant_id', $1, true)",
    'SELECT * FROM products WHERE tenant_id = $1',
    'COMMIT',
  ]);
  assert.deepEqual(pool.calls[1].values, ['tenant-a']);
  assert.deepEqual(pool.releases, [undefined]);
});

test('PostgreSQL tenant transaction rolls back callback failures and releases the client', async () => {
  const pool = createPool();
  const callbackError = new Error('business query failed');

  await assert.rejects(
    withPostgresTenantTransaction(pool, 'tenant-a', async () => {
      throw callbackError;
    }),
    (error) => error === callbackError,
  );

  assert.deepEqual(pool.calls.map(({ text }) => text), [
    'BEGIN',
    "SELECT set_config('app.tenant_id', $1, true)",
    'ROLLBACK',
  ]);
  assert.deepEqual(pool.releases, [undefined]);
});

test('PostgreSQL tenant transaction passes rollback errors to pool release without masking the original failure', async () => {
  const rollbackError = new Error('rollback failed');
  const callbackError = new Error('business query failed');
  const pool = createPool({ rollbackError });

  await assert.rejects(
    withPostgresTenantTransaction(pool, 'tenant-a', async () => {
      throw callbackError;
    }),
    (error) => error === callbackError,
  );

  assert.deepEqual(pool.releases, [rollbackError]);
});

test('PostgreSQL tenant transaction validates tenant context before checking out a connection', async () => {
  for (const tenantId of ['', ' ', ' tenant-a', 'tenant-a ', 'x'.repeat(201)]) {
    const pool = createPool();
    await assert.rejects(withPostgresTenantTransaction(pool, tenantId, async () => 'unused'), TypeError);
    assert.equal(pool.connections, 0);
  }
});

test('PostgreSQL tenant identifier is parameterized instead of interpolated into SQL', async () => {
  const pool = createPool();
  const tenantId = "tenant'; SELECT pg_sleep(10); --";

  await withPostgresTenantTransaction(pool, tenantId, async () => 'done');

  assert.equal(pool.calls[1].text, "SELECT set_config('app.tenant_id', $1, true)");
  assert.deepEqual(pool.calls[1].values, [tenantId]);
});
