import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendAuditEvent, createDatabase, DEMO_TENANT_ID, SqliteAuthRepository } from '../packages/db/src/index.ts';

function newUser(overrides = {}) {
  return {
    id: 'auth-user-test',
    username: 'operator.test',
    usernameKey: 'operator.test',
    displayName: 'Operator Test',
    passwordHash: 'test-hash',
    role: 'operator',
    active: true,
    createdAt: '2026-12-03T00:00:00.000Z',
    ...overrides,
  };
}

test('async SQLite auth repository commits identity writes and returns normalized records', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteAuthRepository(db, () => {});
    const user = newUser();
    await repository.transaction(DEMO_TENANT_ID, async (transaction) => {
      await transaction.insertUser(user);
      await Promise.resolve();
    });

    assert.equal(await repository.countUsers(DEMO_TENANT_ID), 1);
    assert.deepEqual(await repository.findUserByUsername(DEMO_TENANT_ID, 'operator.test'), user);
    assert.deepEqual(await repository.listUsers(DEMO_TENANT_ID), [{
      id: 'auth-user-test', username: 'operator.test', displayName: 'Operator Test', role: 'operator',
      active: true, createdAt: '2026-12-03T00:00:00.000Z',
      warehouseGrants: [],
    }]);
  } finally {
    db.close();
  }
});

test('async SQLite auth repository rolls back user writes when transaction work fails', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteAuthRepository(db, () => {});
    const failure = new Error('audit write failed');
    const user = newUser();

    await assert.rejects(repository.transaction(DEMO_TENANT_ID, async (transaction) => {
      await transaction.insertUser(user);
      await transaction.recordAudit({
        actorId: 'auth-user-test', action: 'users.create',
        resourceType: 'user', resourceId: 'auth-user-test', occurredAt: '2026-12-03T00:00:00.000Z',
      });
      throw failure;
    }), (error) => error === failure);

    assert.equal(await repository.countUsers(DEMO_TENANT_ID), 0);
    assert.equal(await repository.findUserByUsername(DEMO_TENANT_ID, 'operator.test'), undefined);
  } finally {
    db.close();
  }
});

test('async SQLite auth repository rolls back if the audit writer fails', async () => {
  const db = createDatabase(':memory:');
  try {
    const auditFailure = new Error('outbox unavailable');
    const repository = new SqliteAuthRepository(db, async () => { throw auditFailure; });
    const user = newUser();

    await assert.rejects(repository.transaction(DEMO_TENANT_ID, async (transaction) => {
      await transaction.insertUser(user);
      await transaction.recordAudit({
        actorId: 'auth-user-test', action: 'users.create',
        resourceType: 'user', resourceId: 'auth-user-test', occurredAt: '2026-12-03T00:00:00.000Z',
      });
    }), (error) => error === auditFailure);

    assert.equal(await repository.countUsers(DEMO_TENANT_ID), 0);
  } finally {
    db.close();
  }
});

test('auth unit of work binds identity rows and audit events to its tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    const tenantId = 'tenant-repository-test';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenantId, 'Repository Test', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    const repository = new SqliteAuthRepository(db, (event) => appendAuditEvent(db, event));
    const user = newUser({ id: 'auth-user-tenant-test' });

    await repository.transaction(tenantId, async (transaction) => {
      await transaction.insertUser(user);
      await transaction.recordAudit({
        actorId: user.id, action: 'users.create', resourceType: 'user', resourceId: user.id,
        details: { role: user.role }, occurredAt: user.createdAt,
      });
    });

    assert.equal(await repository.countUsers(tenantId), 1);
    assert.equal(await repository.countUsers(DEMO_TENANT_ID), 0);
    const audit = db.prepare('SELECT tenant_id FROM audit_log WHERE action = ? AND resource_id = ?')
      .get('users.create', user.id);
    assert.equal(audit.tenant_id, tenantId);
  } finally {
    db.close();
  }
});
