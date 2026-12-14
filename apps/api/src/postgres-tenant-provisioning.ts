import { PostgresAuditEventWriter, withPostgresTenantTransaction,
  type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';
import { initializeDashboard } from './postgres-dashboard.ts';
import { prepareTenant, type TenantProvisioningContext, type TenantProvisioningInput,
  type TenantProvisioningRepository } from './tenant-provisioning-repository.ts';

async function canInsertTenant(client: PostgresQueryClient) {
  const result = await client.query(`SELECT bool_and(has_column_privilege(current_user,
    'public.tenants', field, 'INSERT')) AS permitted
    FROM unnest(ARRAY['id','name','locale','timezone','created_at']) AS fields(field)`) as { rows: { permitted: boolean }[] };
  return result.rows[0]?.permitted === true;
}

export class PostgresTenantProvisioningRepository implements TenantProvisioningRepository {
  constructor(private readonly pool: PostgresConnectionPool, private readonly modules: readonly ModuleDescriptor[]) {}

  canProvision(tenantId: string) {
    return withPostgresTenantTransaction(this.pool, tenantId, canInsertTenant);
  }

  async createTenant(context: TenantProvisioningContext, input: TenantProvisioningInput) {
    const { tenantId, name, adminName, createdAt, events } = prepareTenant(context, input);
    return withPostgresTenantTransaction(this.pool, context.actorTenantId, async client => {
      if (!await canInsertTenant(client)) {
        throw new DomainError('TENANT_PROVISIONING_DISABLED', 'Tenant provisioning is disabled for this workspace.', 403);
      }
      const actor = await client.query(`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`,
      [context.actorTenantId, context.actorId]) as { rows: unknown[] };
      if (!actor.rows.length) throw new DomainError('TENANT_PROVISIONER_INVALID', 'An active source administrator is required.', 403);

      // Both audit records and the new workspace use one connection. Only switch to a
      // validated target, and never write child rows unless this transaction created it.
      await new PostgresAuditEventWriter(client, context.actorTenantId).append(events[0]);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const inserted = await client.query(`INSERT INTO public.tenants (id,name,locale,timezone,created_at)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [tenantId, name, input.locale, input.timezone, createdAt]) as { rows: unknown[] };
      if (!inserted.rows.length) throw new DomainError('TENANT_ALREADY_EXISTS', 'That tenant ID is already in use.', 409);
      const { id, username, usernameKey, passwordHash } = input.admin;
      await client.query(`INSERT INTO public.user_accounts
        (id,tenant_id,username,username_key,display_name,password_hash,role,active,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,'admin',true,$7)`,
      [id, tenantId, username, usernameKey, adminName, passwordHash, createdAt]);
      await initializeDashboard(client, tenantId, this.modules, createdAt);
      await new PostgresAuditEventWriter(client, tenantId).append(events[1]);
      return { tenantId, name, adminUsername: username };
    });
  }
}
