import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { withPostgresTenantTransaction } from '@squirrel/db';
import { connectionPoolAdapter } from './postgres-pool.ts';
import { tenantIdPattern } from './database-config.ts';

export async function initialize(connectionString = process.env.SQUIRREL_MIGRATOR_DATABASE_URL?.trim()) {
  const id = process.env.SQUIRREL_TENANT_ID;
  const name = process.env.SQUIRREL_TENANT_NAME?.trim();
  if (!connectionString || !id || !tenantIdPattern.test(id) || !name || name.length > 120) {
    throw new Error('Set SQUIRREL_MIGRATOR_DATABASE_URL, SQUIRREL_TENANT_ID and SQUIRREL_TENANT_NAME (1–120 characters).');
  }
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  try {
    const created = await withPostgresTenantTransaction(connectionPoolAdapter(pool), id, async client => {
      const result = await client.query(
        'INSERT INTO public.tenants (id,name,created_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO NOTHING RETURNING id',
        [id, name]) as {rows:unknown[]};
      return result.rows.length === 1;
    });
    console.info(created ? 'Tenant created.' : 'Existing tenant unchanged.');
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) initialize().catch(() => {
  console.error('Tenant initialization failed. Check migrations and owner access.');
  process.exitCode = 1;
});
