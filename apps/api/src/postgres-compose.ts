import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { migratePostgresDatabase } from './postgres-migrate.ts';
import { initialize } from './postgres-init.ts';
import { tenantIdPattern } from './database-config.ts';

// Only for the dedicated Compose cluster. No external connection string is accepted.
async function provision() {
  const owner = process.env.SQUIRREL_PG_OWNER_PASSWORD;
  const runtime = process.env.SQUIRREL_PG_RUNTIME_PASSWORD;
  const name = process.env.SQUIRREL_TENANT_NAME?.trim();
  if (!owner || !runtime || ![owner,runtime].every(value=>/^[a-f0-9]{64}$/.test(value)) || owner===runtime ||
      !tenantIdPattern.test(process.env.SQUIRREL_TENANT_ID ?? '') || !name || name.length>120) {
    throw new Error('Invalid settings');
  }
  const target = { host:'database', port:5432, database:'squirrel', connectionTimeoutMillis:5000 };
  const admin = new Client({...target,user:'squirrel_owner',password:owner});
  await admin.connect();
  try {
    await admin.query("SELECT set_config('squirrel.initial_password',$1,false)",[runtime]);
    await admin.query(`DO $setup$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='squirrel_runtime') THEN
          EXECUTE format('CREATE ROLE squirrel_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
            current_setting('squirrel.initial_password'));
        END IF;
      END $setup$`);
    await admin.query('RESET squirrel.initial_password');
    const check = new Client({...target,user:'squirrel_runtime',password:runtime});
    try {
      await check.connect();
    } finally {
      await check.end();
    }
    const ownerUrl = 'postgresql://squirrel_owner:' + owner + '@database:5432/squirrel';
    await migratePostgresDatabase(ownerUrl);
    await admin.query(await readFile(new URL('../../../scripts/postgres-grant-runtime.sql',import.meta.url),'utf8'));
    await initialize(ownerUrl);
    console.info('PostgreSQL setup complete.');
  } finally {
    await admin.end();
  }
}

provision().catch(() => {
  console.error('PostgreSQL setup failed. Check the original volume credentials, tenant settings, migrations and runtime grants.');
  process.exitCode = 1;
});
