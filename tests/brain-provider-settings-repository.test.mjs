import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createDatabase, DEMO_ACTOR_ID, DEMO_TENANT_ID, SqliteAuditEventRepository,
  SqliteBrainProviderSettingsRepository, PostgresBrainProviderSettingsRepository, loadPostgresMigrations,
} from '../packages/db/src/index.ts';

const localSettings = { providerKind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3' };

function addTestActor(db) {
  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES (?, ?, 'brain-admin', 'brain-admin', 'Brain Admin', 'test-hash', 'admin', 1, ?)`)
    .run(DEMO_ACTOR_ID, DEMO_TENANT_ID, '2026-12-13T00:00:00.000Z');
}

function createPool(respond, { failAt } = {}) {
  const calls = [];
  let releases = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (failAt && text.includes(failAt)) throw new Error(`query failed: ${failAt}`);
      return respond(text, values) ?? { rows: [], rowCount: 1 };
    },
    release() { releases += 1; },
  };
  return { calls, get releases() { return releases; }, async connect() { return client; } };
}

test('SQLite Brain provider settings and their audit/outbox writes share one transaction', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-brain-settings-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  addTestActor(db);
  const repository = new SqliteBrainProviderSettingsRepository(db, new SqliteAuditEventRepository(db));

  assert.equal(await repository.get(DEMO_TENANT_ID), undefined);
  await repository.saveLocal({ tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID }, localSettings, '2026-12-13T12:00:00.000Z');
  assert.deepEqual(await repository.get(DEMO_TENANT_ID), localSettings);
  assert.equal(await repository.get('another-tenant'), undefined);
  const audit = db.prepare(`SELECT action, details_json FROM audit_log
    WHERE tenant_id = ? AND action = 'brain.provider_configuration.updated'`).get(DEMO_TENANT_ID);
  assert.equal(audit.action, 'brain.provider_configuration.updated');
  assert.deepEqual(JSON.parse(audit.details_json), { providerKind: 'ollama', model: 'qwen3' });
  assert.equal(db.prepare(`SELECT count(*) AS count FROM event_outbox WHERE tenant_id = ?
    AND event_type = 'brain.provider_configuration.updated'`).get(DEMO_TENANT_ID).count, 1);

  await repository.reset({ tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID }, {
    environmentProviderId: 'environment-provider', remote: false,
  }, '2026-12-13T12:01:00.000Z');
  assert.equal(await repository.get(DEMO_TENANT_ID), undefined);
  assert.equal(db.prepare(`SELECT count(*) AS count FROM audit_log WHERE tenant_id = ?
    AND action = 'brain.provider_configuration.reset'`).get(DEMO_TENANT_ID).count, 1);
});

test('SQLite Brain settings roll back when audit storage fails', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-brain-settings-rollback-'));
  const db = createDatabase(join(dir, 'demo.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  addTestActor(db);
  const repository = new SqliteBrainProviderSettingsRepository(db, new SqliteAuditEventRepository(db));
  db.exec(`CREATE TRIGGER reject_brain_settings_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'brain.provider_configuration.updated'
    BEGIN SELECT RAISE(ABORT, 'forced Brain settings audit failure'); END`);

  await assert.rejects(repository.saveLocal({ tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID }, localSettings, '2026-12-13T12:00:00.000Z'),
    /forced Brain settings audit failure/);
  assert.equal(await repository.get(DEMO_TENANT_ID), undefined);
});

test('PostgreSQL Brain provider reads use transaction-local tenant context', async () => {
  const pool = createPool((text) => text.includes('FROM public.tenant_brain_provider_settings')
    ? { rows: [{ provider_kind: 'ollama', base_url: 'http://127.0.0.1:11434', model: 'qwen3' }] }
    : undefined);
  const repository = new PostgresBrainProviderSettingsRepository(pool);

  assert.deepEqual(await repository.get('tenant-a'), localSettings);
  assert.equal(pool.releases, 1);
  assert.deepEqual(pool.calls.map(({ text }) => text === 'BEGIN' || text === 'COMMIT' ? text
    : text.includes('set_config') ? 'tenant context' : text.includes('FROM public.tenant_brain_provider_settings') ? 'settings read' : 'query'),
  ['BEGIN', 'tenant context', 'settings read', 'COMMIT']);
  assert.deepEqual(pool.calls[1].values, ['tenant-a']);
});

test('PostgreSQL Brain provider save and reset write audit/outbox on the same tenant transaction', async () => {
  const pool = createPool(() => undefined);
  const repository = new PostgresBrainProviderSettingsRepository(pool);
  await repository.saveLocal({ tenantId: 'tenant-a', actorId: 'admin-a' }, localSettings, '2026-12-13T12:00:00.000Z');

  const insert = pool.calls.find(({ text }) => text.includes('INSERT INTO public.tenant_brain_provider_settings'));
  assert.ok(insert);
  assert.deepEqual(insert.values, ['tenant-a', 'ollama', 'http://127.0.0.1:11434', 'qwen3', 'admin-a', '2026-12-13T12:00:00.000Z']);
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')));
  assert.equal(pool.calls.at(-1).text, 'COMMIT');

  pool.calls.length = 0;
  await repository.reset({ tenantId: 'tenant-a', actorId: 'admin-a' }, { environmentProviderId: 'env-model', remote: true }, '2026-12-13T12:01:00.000Z');
  assert.ok(pool.calls.some(({ text, values }) => text.includes('DELETE FROM public.tenant_brain_provider_settings') && values[0] === 'tenant-a'));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')));
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
});

test('PostgreSQL Brain provider mutations roll back on audit failure and reject invalid settings before connecting', async () => {
  const pool = createPool(() => undefined, { failAt: 'INSERT INTO public.audit_log' });
  const repository = new PostgresBrainProviderSettingsRepository(pool);
  await assert.rejects(repository.saveLocal({ tenantId: 'tenant-a', actorId: 'admin-a' }, localSettings, '2026-12-13T12:00:00.000Z'),
    /query failed: INSERT INTO public\.audit_log/);
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')), false);

  const invalidPool = createPool(() => undefined);
  const invalidRepository = new PostgresBrainProviderSettingsRepository(invalidPool);
  await assert.rejects(invalidRepository.saveLocal({ tenantId: 'tenant-a', actorId: 'admin-a' }, {
    ...localSettings, baseUrl: ' ',
  }, '2026-12-13T12:00:00.000Z'), /settings are invalid/);
  assert.equal(invalidPool.calls.length, 0);
});

test('PostgreSQL Brain settings migration applies forced tenant RLS and bounded runtime grants', async () => {
  const migrations = await loadPostgresMigrations();
  const runtimeGrants = await readFile(new URL('../scripts/postgres-grant-runtime.sql', import.meta.url), 'utf8');
  const migration = migrations.find(({ id }) => id === '0012_brain-provider-settings');
  assert.ok(migration);
  assert.match(migration.sql, /tenant_id text PRIMARY KEY REFERENCES public\.tenants\(id\)/);
  assert.match(migration.sql, /FOREIGN KEY \(tenant_id, updated_by\) REFERENCES public\.user_accounts\(tenant_id, id\)/);
  assert.match(migration.sql, /provider_kind IN \('openai-compatible', 'ollama'\)/);
  assert.match(migration.sql, /ALTER TABLE public\.tenant_brain_provider_settings FORCE ROW LEVEL SECURITY/);
  assert.match(migration.sql, /tenant_id = current_setting\('app\.tenant_id', true\)/);
  assert.match(runtimeGrants, /GRANT SELECT, INSERT, DELETE ON TABLE public\.tenant_brain_provider_settings TO squirrel_runtime/);
  assert.match(runtimeGrants, /GRANT UPDATE \(provider_kind, base_url, model, updated_by, updated_at\) ON TABLE public\.tenant_brain_provider_settings TO squirrel_runtime/);
  assert.doesNotMatch(runtimeGrants, /GRANT\s+ALL(?:\s+PRIVILEGES)?[^;]*public\.tenant_brain_provider_settings/i);
});
