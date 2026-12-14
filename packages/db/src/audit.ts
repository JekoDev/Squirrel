export type AuditEventInput = {
  tenantId: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details?: Record<string, unknown>;
  occurredAt?: string;
};

/** Async port for recording an audit event with its corresponding outbox event. */
export interface AuditEventRepository {
  append(event: AuditEventInput): Promise<void>;
}
