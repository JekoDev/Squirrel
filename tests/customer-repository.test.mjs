import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_ACTOR_ID, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteCustomerRepository } from '../apps/api/src/customer-repository.ts';

test('customer repository resolves only an exact normalized name and returns minimal fields', async () => {
  const db = createDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'admin', 1, ?)`)
      .run(DEMO_ACTOR_ID, DEMO_TENANT_ID, 'test-admin', 'test-admin', 'Test admin', 'test-hash', '2026-12-03T00:00:00.000Z');
    const repository = new SqliteCustomerRepository(db, { append: async () => {} });
    const { result: customer } = await repository.createCustomer({
      tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID, idempotencyKey: 'customer-name-lookup',
    }, { name: '  Müller   & Söhne  ', email: 'private@example.test' });

    assert.deepEqual(await repository.findCustomerByExactName(DEMO_TENANT_ID, 'MÜLLER & SÖHNE'), {
      id: customer.id, name: 'Müller & Söhne', active: true,
    });
    assert.equal(await repository.findCustomerByExactName(DEMO_TENANT_ID, 'Müller'), null);
    assert.equal(await repository.findCustomerByExactName(DEMO_TENANT_ID, '   '), null);
    assert.equal(await repository.findCustomerByExactName('unknown-tenant', 'Müller & Söhne'), null);
    assert.equal(Object.keys(await repository.findCustomerByExactName(DEMO_TENANT_ID, 'Müller & Söhne')).length, 3);

    const inactive = await repository.updateCustomer({ tenantId: DEMO_TENANT_ID, actorId: DEMO_ACTOR_ID }, customer.id, {
      version: customer.version, active: false,
    });
    assert.deepEqual(await repository.findCustomerByExactName(DEMO_TENANT_ID, 'Müller & Söhne'), {
      id: inactive.id, name: inactive.name, active: false,
    });
  } finally {
    db.close();
  }
});
