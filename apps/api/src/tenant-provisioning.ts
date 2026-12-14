import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { DomainError } from '@squirrel/domain';
import { hashPassword, principalFor } from './auth.ts';
import type { TenantProvisioningRepository } from './tenant-provisioning-repository.ts';

const tenantIdPattern = '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$';

export function parseTenantProvisionerTenantIds(value?: string | readonly string[]): string[] {
  if (!value || (typeof value === 'string' && !value.trim())) return [];
  const ids = (typeof value === 'string' ? value.split(',') : value).map((item) => item.trim()).filter(Boolean);
  if (ids.some((id) => !new RegExp(tenantIdPattern).test(id))) {
    throw new Error('SQUIRREL_TENANT_PROVISIONER_IDS contains an invalid tenant ID.');
  }
  return [...new Set(ids)];
}

export function registerTenantProvisioningRoutes(
  app: FastifyInstance,
  repository: TenantProvisioningRepository,
  allowedProvisionerTenantIds: readonly string[],
): void {
  const allowed = new Set(allowedProvisionerTenantIds);
  const enabled = async (tenantId: string) => allowed.has(tenantId) && (await repository.canProvision?.(tenantId) ?? true);
  app.get('/api/v1/admin/tenants/provisioning', async (request) => {
    const actor = principalFor(request);
    return { enabled: await enabled(actor.tenantId) };
  });

  app.post<{ Body: {
    tenantId: string; name: string; locale?: 'de' | 'en'; timezone?: string;
    adminUsername: string; adminDisplayName: string; adminPassword: string;
  } }>('/api/v1/admin/tenants', {
    schema: { body: { type: 'object', additionalProperties: false, required: [
      'tenantId', 'name', 'adminUsername', 'adminDisplayName', 'adminPassword',
    ], properties: {
      tenantId: { type: 'string', minLength: 1, maxLength: 80, pattern: tenantIdPattern },
      name: { type: 'string', minLength: 2, maxLength: 120 },
      locale: { type: 'string', enum: ['de', 'en'] },
      timezone: { type: 'string', minLength: 1, maxLength: 80 },
      adminUsername: { type: 'string', pattern: '^[A-Za-z0-9._-]{3,48}$' },
      adminDisplayName: { type: 'string', minLength: 1, maxLength: 120 },
      adminPassword: { type: 'string', minLength: 12, maxLength: 128 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    if (!await enabled(actor.tenantId)) {
      throw new DomainError('TENANT_PROVISIONING_DISABLED', 'Tenant provisioning is disabled for this workspace.', 403);
    }
    const username = request.body.adminUsername.trim().toLowerCase();
    const displayName = request.body.adminDisplayName.trim();
    if (!displayName) throw new DomainError('TENANT_ADMIN_INVALID', 'Enter a display name for the initial administrator.', 400);
    const provisioned = await repository.createTenant({ actorTenantId: actor.tenantId, actorId: actor.id }, {
      tenantId: request.body.tenantId,
      name: request.body.name,
      locale: request.body.locale ?? 'en',
      timezone: request.body.timezone ?? 'Europe/Berlin',
      admin: {
        id: randomUUID(), username, usernameKey: username, displayName,
        passwordHash: hashPassword(request.body.adminPassword),
      },
    });
    reply.header('Cache-Control', 'no-store');
    return reply.code(201).send(provisioned);
  });
}
