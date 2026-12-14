import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqliteCatalogRepository } from '../apps/api/src/catalog-repository.ts';
import { appendAuditEvent, createDatabase, DEMO_TENANT_ID, SqliteAuthRepository, sqliteTransaction } from '../packages/db/src/index.ts';

test('a queued auth write starts after catalog rollback and commits its own audit and outbox', async (t) => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const catalog = new SqliteCatalogRepository(db, { append: async (event) => {
    appendAuditEvent(db, event);
    entered.resolve();
    await resume.promise;
    throw new Error('audit interrupted');
  } });
  const auth = new SqliteAuthRepository(db, (event) => appendAuditEvent(db, event));
  const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
  const first = assert.rejects(catalog.createProduct(context, {
    sku: 'QUEUED', name: 'Queued', category: 'Test', uom: 'pcs', reorderPoint: '1',
  }), /audit interrupted/);
  await entered.promise;
  let started = false;
  const second = auth.transaction(context.tenantId, async (tx) => {
    started = true;
    assert.equal(db.prepare("SELECT id FROM products WHERE sku = 'QUEUED'").get(), undefined);
    await tx.recordAudit({ actorId: context.actorId, action: 'queued.auth', resourceType: 'user',
      resourceId: context.actorId, details: {}, occurredAt: new Date().toISOString() });
  });
  assert.equal(started, false);
  resume.resolve();
  await Promise.all([first, second]);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_log JOIN event_outbox USING (id) WHERE action = 'queued.auth'").get().n, 1);
  assert.equal(db.isTransaction, false);
});

test('nested transactions fail promptly and independent connections proceed', async (t) => {
  const a = createDatabase(':memory:');
  const b = createDatabase(':memory:');
  t.after(() => { a.close(); b.close(); });
  await sqliteTransaction(a, async () => {
    await assert.rejects(sqliteTransaction(a, () => 1), /Nested SQLite/);
    assert.equal(await sqliteTransaction(b, () => 42), 42);
  });
});
