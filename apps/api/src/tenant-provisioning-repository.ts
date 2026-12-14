import { sqliteTransaction } from '@squirrel/db';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';

export type TenantProvisioningContext = { actorTenantId: string; actorId: string };
export type TenantProvisioningInput = {
  tenantId: string;
  name: string;
  locale: 'de' | 'en';
  timezone: string;
  admin: { id: string; username: string; usernameKey: string; displayName: string; passwordHash: string };
};
export type ProvisionedTenant = { tenantId: string; name: string; adminUsername: string };

export interface TenantProvisioningRepository {
  canProvision?(tenantId: string): Promise<boolean>;
  createTenant(context: TenantProvisioningContext, input: TenantProvisioningInput): Promise<ProvisionedTenant>;
}

export function prepareTenant(context: TenantProvisioningContext, input: TenantProvisioningInput) {
  const tenantId = input.tenantId.trim();
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tenantId)) {
    throw new DomainError('TENANT_ID_INVALID', 'Tenant ID must start with a letter or number and use only letters, numbers, dots, underscores or hyphens.', 400);
  }
  if (name.length < 2 || name.length > 120) throw new DomainError('TENANT_NAME_INVALID', 'Tenant name must be between 2 and 120 characters.', 400);
  if (!['de', 'en'].includes(input.locale)) throw new DomainError('TENANT_LOCALE_INVALID', 'Choose German or English for the new tenant.', 400);
  try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }); }
  catch { throw new DomainError('TENANT_TIMEZONE_INVALID', 'Choose a valid IANA time zone.', 400); }
  const adminName = input.admin.displayName.trim();
  if (!input.admin.id || !/^[A-Za-z0-9._-]{3,48}$/.test(input.admin.username) || input.admin.usernameKey !== input.admin.username.toLowerCase()
    || adminName.length < 1 || adminName.length > 120 || !input.admin.passwordHash) {
    throw new DomainError('TENANT_ADMIN_INVALID', 'The initial tenant administrator is incomplete.', 400);
  }

  const createdAt = new Date().toISOString();
  const events = [
    {
      tenantId: context.actorTenantId,
      actorId: context.actorId,
      action: 'tenant.provision',
      resourceType: 'tenant',
      resourceId: tenantId,
      details: { name, locale: input.locale, timezone: input.timezone },
      occurredAt: createdAt,
    },
    {
      tenantId,
      actorId: input.admin.id,
      action: 'tenant.bootstrap',
      resourceType: 'tenant',
      resourceId: tenantId,
      details: { provisionedByTenantId: context.actorTenantId },
      occurredAt: createdAt,
    },
  ] as const;
  return { tenantId, name, adminName, createdAt, events };
}

/** Local SQLite tenant creation. The first admin and both audit/outbox records share one transaction. */
export class SqliteTenantProvisioningRepository implements TenantProvisioningRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly auditEvents: AuditEventRepository,
    private readonly initializeModules: (tenantId: string) => void = () => undefined,
  ) {}

  async createTenant(context: TenantProvisioningContext, input: TenantProvisioningInput): Promise<ProvisionedTenant> {
    const { tenantId, name, adminName, createdAt, events } = prepareTenant(context, input);
    return sqliteTransaction(this.db, async () => {
      const actor = this.db.prepare(`SELECT id FROM user_accounts
        WHERE tenant_id = ? AND id = ? AND active = 1 AND role = 'admin'`).get(context.actorTenantId, context.actorId);
      if (!actor) throw new DomainError('TENANT_PROVISIONER_INVALID', 'An active source administrator is required.', 403);
      const existing = this.db.prepare('SELECT id FROM tenants WHERE id = ?').get(tenantId);
      if (existing) throw new DomainError('TENANT_ALREADY_EXISTS', 'That tenant ID is already in use.', 409);
      this.db.prepare(`INSERT INTO tenants (id, name, locale, timezone, created_at)
        VALUES (?, ?, ?, ?, ?)`)
        .run(tenantId, name, input.locale, input.timezone, createdAt);
      this.db.prepare(`INSERT INTO user_accounts
        (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'admin', 1, ?)`)
        .run(input.admin.id, tenantId, input.admin.username, input.admin.usernameKey, adminName, input.admin.passwordHash, createdAt);
      this.initializeModules(tenantId);
      for (const event of events) await this.auditEvents.append(event);
      return { tenantId, name, adminUsername: input.admin.username };
    });
  }
}
