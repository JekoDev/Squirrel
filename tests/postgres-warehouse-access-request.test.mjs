import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PostgresWarehouseAccessRequestRepository,
  WarehouseAccessRequestError,
} from '../packages/db/src/index.ts';

const pendingRequest = {
  id: 'request-a', requester_id: 'operator-a', requester_name: 'Operator A', warehouse_id: 'warehouse-a',
  warehouse_code: 'A', warehouse_name: 'Warehouse A', requested_access_level: 'edit', status: 'pending', note: null,
  decision_by_name: null, decision_reason: null, created_at: '2026-12-11T12:00:00.000Z', decided_at: null,
};

function createPool(respond, { failAt } = {}) {
  const calls = [];
  let connectionCount = 0;
  let releases = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (failAt && text.includes(failAt)) throw new Error(`query failed: ${failAt}`);
      return respond(text, values) ?? { rows: [], rowCount: 1 };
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

test('PostgreSQL warehouse request creation writes request, audit and outbox in one tenant transaction', async () => {
  const pool = createPool((text) => {
    if (text.startsWith('SELECT id FROM public.warehouses')) return { rows: [{ id: 'warehouse-a' }] };
    if (text.startsWith('SELECT role, active FROM public.user_accounts')) return { rows: [{ role: 'operator', active: true }] };
    if (text.includes('SELECT access_level FROM public.user_warehouse_access')) return { rows: [] };
    if (text.includes('SELECT id FROM public.warehouse_access_requests')) return { rows: [] };
    if (text.includes('FROM public.warehouse_access_requests request')) return { rows: [{ ...pendingRequest, note: 'Need stock access' }] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresWarehouseAccessRequestRepository(pool);

  const result = await repository.create({ tenantId: 'tenant-a', actorId: 'operator-a', role: 'operator' }, {
    warehouseId: 'warehouse-a', accessLevel: 'edit', note: '  Need stock access  ',
  });

  assert.equal(result.status, 'pending');
  assert.equal(result.note, 'Need stock access');
  assert.equal(pool.connectionCount, 1);
  assert.equal(pool.releases, 1);
  assert.deepEqual(pool.calls.map(({ text }) => text === 'BEGIN' || text === 'COMMIT' ? text
    : text.includes('set_config') ? 'tenant context'
      : text.includes('pg_advisory_xact_lock') ? 'serialize requester'
        : text.includes('INSERT INTO public.warehouse_access_requests') ? 'request'
          : text.includes('INSERT INTO public.audit_log') ? 'audit'
            : text.includes('INSERT INTO public.event_outbox') ? 'outbox'
              : text.includes('FROM public.warehouse_access_requests request') ? 'read back' : 'query'), [
    'BEGIN', 'tenant context', 'serialize requester', 'query', 'query', 'query', 'query', 'request', 'audit', 'outbox', 'read back', 'COMMIT',
  ]);
  const requestInsert = pool.calls.find(({ text }) => text.includes('INSERT INTO public.warehouse_access_requests'));
  assert.deepEqual(requestInsert.values.slice(1, 7), [
    'tenant-a', 'operator-a', 'warehouse-a', 'edit', 'Need stock access', requestInsert.values[6],
  ]);
  assert.equal(pool.calls[1].values[0], 'tenant-a');
});

test('PostgreSQL warehouse request forbids a manager without edit access before writes', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.warehouse_access_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
      return { rows: [{ requester_id: 'operator-a', warehouse_id: 'warehouse-a', requested_access_level: 'edit', status: 'pending' }] };
    }
    if (text.includes('SELECT 1 FROM public.user_warehouse_access')) {
      assert.match(text, /access_level = 'edit' FOR SHARE/);
      return { rows: [] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresWarehouseAccessRequestRepository(pool);

  await assert.rejects(repository.decide({ tenantId: 'tenant-a', actorId: 'manager-a', role: 'warehouse_manager' }, 'request-a', 'approved'),
    (error) => error instanceof WarehouseAccessRequestError && error.code === 'ACCESS_REQUEST_FORBIDDEN');
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.calls.some(({ text }) => text.includes('UPDATE public.warehouse_access_requests SET')), false);
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')), false);
});

test('PostgreSQL request approval grants warehouse access, revokes old sessions and records the decision atomically', async () => {
  const pool = createPool((text, values) => {
    if (text.includes('FROM public.warehouse_access_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
      return { rows: [{ requester_id: 'operator-a', warehouse_id: 'warehouse-a', requested_access_level: 'edit', status: 'pending' }] };
    }
    if (text.includes('SELECT role, active FROM public.user_accounts')) return { rows: [{ role: 'operator', active: true }] };
    if (text.includes('SELECT access_level FROM public.user_warehouse_access') && text.includes('FOR UPDATE')) return { rows: [] };
    if (text.includes('UPDATE public.warehouse_access_requests')) return { rows: [], rowCount: 1 };
    if (text.includes('FROM public.warehouse_access_requests request')) {
      return { rows: [{ ...pendingRequest, status: 'approved', decision_by_name: 'Admin A', decided_at: '2026-12-11T12:01:00.000Z' }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresWarehouseAccessRequestRepository(pool);
  const result = await repository.decide({ tenantId: 'tenant-a', actorId: 'admin-a', role: 'admin' }, 'request-a', 'approved');

  assert.equal(result.status, 'approved');
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
  const grant = pool.calls.find(({ text }) => text.includes('INSERT INTO public.user_warehouse_access'));
  assert.deepEqual(grant.values, ['tenant-a', 'operator-a', 'warehouse-a', 'edit', grant.values[4]]);
  assert.ok(pool.calls.some(({ text }) => text.includes('UPDATE public.auth_sessions SET revoked_at')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')));
});

test('PostgreSQL request decision audit failure rolls back the access grant and decision together', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.warehouse_access_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
      return { rows: [{ requester_id: 'operator-a', warehouse_id: 'warehouse-a', requested_access_level: 'view', status: 'pending' }] };
    }
    if (text.includes('SELECT role, active FROM public.user_accounts')) return { rows: [{ role: 'operator', active: true }] };
    if (text.includes('SELECT access_level FROM public.user_warehouse_access') && text.includes('FOR UPDATE')) return { rows: [] };
    if (text.includes('UPDATE public.warehouse_access_requests')) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }, { failAt: 'INSERT INTO public.audit_log' });
  const repository = new PostgresWarehouseAccessRequestRepository(pool);

  await assert.rejects(repository.decide({ tenantId: 'tenant-a', actorId: 'admin-a', role: 'admin' }, 'request-a', 'approved'),
    /query failed: INSERT INTO public\.audit_log/);
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.user_warehouse_access')));
  assert.ok(pool.calls.some(({ text }) => text.includes('UPDATE public.warehouse_access_requests')));
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')), false);
});
