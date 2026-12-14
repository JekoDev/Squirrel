import { randomUUID } from 'node:crypto';
import type { AuditEventInput, AuditEventRepository } from './audit.ts';
import { withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from './postgres-tenant-transaction.ts';

/**
 * Appends an audit row and its outbox event on a caller-owned transaction client.
 * The caller must commit or roll back the surrounding transaction; this class
 * intentionally does not acquire a connection or manage transaction lifetime.
 */
export class PostgresAuditEventWriter {
  constructor(private readonly client: PostgresQueryClient, private readonly tenantId: string) {
    if (!tenantId || tenantId.trim() !== tenantId || tenantId.length > 200) {
      throw new TypeError('tenantId must contain 1–200 non-whitespace-edge characters.');
    }
  }

  async append(event: Omit<AuditEventInput, 'tenantId'>): Promise<void> {
    return this.appendWithId(randomUUID(), event);
  }

  async appendWithId(id: string, event: Omit<AuditEventInput, 'tenantId'>): Promise<void> {
    const occurredAt = event.occurredAt ?? new Date().toISOString();
    const details = event.details ?? {};
    const detailsJson = JSON.stringify(details);
    if (typeof detailsJson !== 'string') throw new TypeError('Audit details must be JSON serializable.');
    const detailsSnapshot = JSON.parse(detailsJson) as Record<string, unknown>;
    const payloadJson = JSON.stringify({ actorId: event.actorId, details: detailsSnapshot });

    await this.client.query(`INSERT INTO public.audit_log
        (id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
    [id, this.tenantId, event.actorId, event.action, event.resourceType, event.resourceId, detailsJson, occurredAt]);

    await this.client.query(`INSERT INTO public.event_outbox
        (id, tenant_id, source_audit_id, event_type, aggregate_type, aggregate_id, payload_json,
         status, attempts, occurred_at, available_at)
      VALUES ($1, $2, $1, $3, $4, $5, $6::jsonb, 'pending', 0, $7::timestamptz, $7::timestamptz)`,
    [id, this.tenantId, event.action, event.resourceType, event.resourceId, payloadJson, occurredAt]);
  }
}

/** Standalone events only. Business transactions use their own PostgresAuditEventWriter. */
export class PostgresAuditEventRepository implements AuditEventRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  append({ tenantId, ...event }: AuditEventInput): Promise<void> {
    return withPostgresTenantTransaction(this.pool, tenantId, client =>
      new PostgresAuditEventWriter(client, tenantId).append(event));
  }
}
