import { Pool } from 'pg';
import { DatabaseConfigurationError, type databaseConfig } from './database-config.ts';
import { resetTableNames, withPostgresTenantTransaction, type PostgresConnectionPool } from '@squirrel/db';

export function connectionPoolAdapter(pool: Pool): PostgresConnectionPool {
  return {
    async connect() {
      const client = await pool.connect();
      return {
        query(text, values) {
          return values === undefined ? client.query(text) : client.query(text, [...values]);
        },
        release(error) {
          client.release(error);
        },
      };
    },
  };
}

// API and worker both verify every workspace table, including operator history.
const scopedTables = ['tenants', 'workspace_reset_log', ...resetTableNames('postgres')];

export async function openPostgresPool(config: Extract<ReturnType<typeof databaseConfig>, {driver:'postgres'}>,
  service: 'api' | 'worker') {
  const { connectionString, tenantId } = config;
  const pool = new Pool({ connectionString, max: service === 'worker' ? 4 : 12, connectionTimeoutMillis: 5000,
    application_name: 'squirrel-' + service });
  pool.on('error', () => console.error('Squirrel lost an idle PostgreSQL connection.'));
  const adapter = connectionPoolAdapter(pool);
  try {
    await withPostgresTenantTransaction(adapter, tenantId, async client => {
      const check = await client.query(`SELECT
        current_user='squirrel_runtime' AND session_user=current_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
        AND NOT has_schema_privilege(current_user,'public','CREATE') AS restricted,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relowner<>r.oid
            AND c.relrowsecurity AND c.relforcerowsecurity AND row_security_active(c.oid)) AS protected
        FROM pg_roles r WHERE rolname=current_user`, [scopedTables]) as {rows:{restricted:boolean;protected:number}[]};
      const identity = check.rows[0];
      if (!identity?.restricted || identity.protected !== scopedTables.length) {
        throw new DatabaseConfigurationError('Check PostgreSQL runtime permissions, migrations and forced row security.');
      }
      const tenant = await client.query('SELECT id FROM public.tenants WHERE id=$1', [tenantId]) as {rows:unknown[]};
      if (!tenant.rows.length) throw new DatabaseConfigurationError('The configured PostgreSQL tenant is unavailable.');
    });
    return { adapter, close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
