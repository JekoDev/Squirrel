import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteDashboardLayoutRepository } from '../apps/api/src/dashboard-layout-repository.ts';

const createdAt = '2026-12-12T12:00:00.000Z';
const context = { tenantId: DEMO_TENANT_ID, actorId: 'dashboard-layout-admin' };

function layout(pageId = 'overview') {
  return { schemaVersion: 2, pageId, widgets: [] };
}

function validateStoredLayout(revision) {
  return JSON.parse(revision.layoutJson);
}

function addAdmin(db) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, 'layout-admin', 'layout-admin', 'Layout Admin', 'test-hash', 'admin', 1, ?)`)
    .run(context.actorId, DEMO_TENANT_ID, createdAt);
}

test('dashboard layout repository versions tenant-scoped drafts, publish and restore revisions', async () => {
  const db = createDatabase(':memory:');
  try {
    const otherTenant = 'dashboard-layout-other-tenant';
    addAdmin(db);
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', createdAt);
    const repository = new SqliteDashboardLayoutRepository(db, { append: async () => {} });
    repository.initializeTenants([DEMO_TENANT_ID, otherTenant], createdAt);

    const draft = await repository.saveDraft({ context, expectedVersion: 0, layout: layout(), createdAt, assertEnabled: () => {} });
    const published = await repository.publishDraft({
      context, expectedVersion: 1, draftRevisionId: draft.revisionId, createdAt,
      validateRevision: validateStoredLayout, assertEnabled: () => {},
    });
    const restored = await repository.restorePublishedAsDraft({
      context, expectedVersion: 2, revisionId: published.revisionId, createdAt,
      validateRevision: validateStoredLayout, assertEnabled: () => {},
    });

    assert.deepEqual(await repository.getState(DEMO_TENANT_ID), {
      currentVersion: 3, publishedRevisionId: published.revisionId, draftRevisionId: restored.revisionId,
    });
    assert.deepEqual(await repository.getState(otherTenant), {
      currentVersion: 0, publishedRevisionId: null, draftRevisionId: null,
    });
    assert.equal((await repository.listHistory(otherTenant)).length, 0);
    assert.deepEqual(JSON.parse((await repository.getRevision(DEMO_TENANT_ID, restored.revisionId)).layoutJson), layout());
    await assert.rejects(repository.saveDraft({ context, expectedVersion: 0, layout: layout('stale'), createdAt, assertEnabled: () => {} }),
      (error) => error?.code === 'LAYOUT_VERSION_CONFLICT');
    await assert.rejects(repository.publishDraft({
      context: { tenantId: otherTenant, actorId: 'other-admin' }, expectedVersion: 0,
      draftRevisionId: draft.revisionId, createdAt, validateRevision: validateStoredLayout, assertEnabled: () => {},
    }), (error) => error?.code === 'LAYOUT_DRAFT_CHANGED');
  } finally {
    db.close();
  }
});

test('dashboard layout repository rolls revision and state back when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    addAdmin(db);
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteDashboardLayoutRepository(db, { append: async () => { throw auditFailure; } });
    repository.initializeTenants([DEMO_TENANT_ID], createdAt);

    await assert.rejects(repository.saveDraft({ context, expectedVersion: 0, layout: layout(), createdAt, assertEnabled: () => {} }),
      (error) => error === auditFailure);

    assert.deepEqual(await repository.getState(DEMO_TENANT_ID), {
      currentVersion: 0, publishedRevisionId: null, draftRevisionId: null,
    });
    assert.equal((await repository.listHistory(DEMO_TENANT_ID)).length, 0);
  } finally {
    db.close();
  }
});
