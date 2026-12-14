import { createHash, randomUUID } from 'node:crypto';
import type { PostgresConnectionPool, PostgresQueryClient } from './postgres-tenant-transaction.ts';
import { withPostgresTenantTransaction } from './postgres-tenant-transaction.ts';
import { PostgresAuditEventWriter } from './postgres-audit-event-writer.ts';
import {
  WarehouseAccessRequestError,
  type WarehouseAccessRequestContext,
  type WarehouseAccessRequestDecision,
  type WarehouseAccessRequestOption,
  type WarehouseAccessRequestRecord,
  type WarehouseAccessRequestRepository,
  type WarehouseRequestAccessLevel,
} from './warehouse-access-request-repository.ts';

type Row = Record<string, unknown>;
type QueryResult<RowType> = { rows: RowType[]; rowCount?: number | null };

const requestSelect = `SELECT request.id, request.requester_id, requester.display_name AS requester_name,
    request.warehouse_id, warehouse.code AS warehouse_code, warehouse.name AS warehouse_name,
    request.requested_access_level, request.status, request.note, decision_user.display_name AS decision_by_name,
    request.decision_reason, request.created_at, request.decided_at
  FROM public.warehouse_access_requests request
  JOIN public.user_accounts requester ON requester.tenant_id = request.tenant_id AND requester.id = request.requester_id
  JOIN public.warehouses warehouse ON warehouse.tenant_id = request.tenant_id AND warehouse.id = request.warehouse_id
  LEFT JOIN public.user_accounts decision_user ON decision_user.tenant_id = request.tenant_id AND decision_user.id = request.decision_by`;

function rowsFromResult<T extends Row>(result: unknown): T[] {
  if (!result || typeof result !== 'object' || !Array.isArray((result as QueryResult<T>).rows)) {
    throw new TypeError('The PostgreSQL client returned an invalid query result.');
  }
  return (result as QueryResult<T>).rows;
}

function rowCount(result: unknown): number {
  if (!result || typeof result !== 'object') throw new TypeError('The PostgreSQL client returned an invalid query result.');
  const count = (result as QueryResult<Row>).rowCount;
  return typeof count === 'number' ? count : 0;
}

function stringValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`The PostgreSQL row has no valid ${key}.`);
  return value;
}

function nullableString(row: Row, key: string): string | null {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
}

function timestampValue(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new TypeError('The PostgreSQL row contains an invalid timestamp.');
  return date.toISOString();
}

function requestFromRow(row: Row): WarehouseAccessRequestRecord {
  const accessLevel = stringValue(row, 'requested_access_level');
  const status = stringValue(row, 'status');
  if (accessLevel !== 'view' && accessLevel !== 'edit') throw new TypeError('The PostgreSQL row has an unsupported access level.');
  if (status !== 'pending' && status !== 'approved' && status !== 'denied') throw new TypeError('The PostgreSQL row has an unsupported request status.');
  return {
    id: stringValue(row, 'id'),
    requesterId: stringValue(row, 'requester_id'),
    requesterName: stringValue(row, 'requester_name'),
    warehouseId: stringValue(row, 'warehouse_id'),
    warehouseCode: stringValue(row, 'warehouse_code'),
    warehouseName: stringValue(row, 'warehouse_name'),
    requestedAccessLevel: accessLevel as WarehouseRequestAccessLevel,
    status,
    note: nullableString(row, 'note'),
    decisionByName: nullableString(row, 'decision_by_name'),
    decisionReason: nullableString(row, 'decision_reason'),
    createdAt: timestampValue(row.created_at),
    decidedAt: row.decided_at === null || row.decided_at === undefined ? null : timestampValue(row.decided_at),
  };
}

function advisoryKey(tenantId: string, requesterId: string, warehouseId: string): string {
  return createHash('sha256')
    .update(`squirrel:warehouse-access-request:${tenantId}:${requesterId}:${warehouseId}`)
    .digest().readBigInt64BE(0).toString();
}

function postgresError(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== 'object') return {};
  const candidate = error as { code?: unknown; constraint?: unknown };
  return {
    ...(typeof candidate.code === 'string' ? { code: candidate.code } : {}),
    ...(typeof candidate.constraint === 'string' ? { constraint: candidate.constraint } : {}),
  };
}

async function selectRequest(client: PostgresQueryClient, tenantId: string, requestId: string): Promise<WarehouseAccessRequestRecord> {
  const rows = rowsFromResult(await client.query(`${requestSelect} WHERE request.tenant_id = $1 AND request.id = $2`, [tenantId, requestId]));
  if (!rows[0]) throw new WarehouseAccessRequestError('ACCESS_REQUEST_NOT_FOUND');
  return requestFromRow(rows[0]);
}

/** PostgreSQL adapter for warehouse requests; grants, revocations and audit share one tenant transaction. */
export class PostgresWarehouseAccessRequestRepository implements WarehouseAccessRequestRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async listVisible(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestRecord[]> {
    return withPostgresTenantTransaction(this.pool, context.tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`${requestSelect}
        WHERE request.tenant_id = $1 AND (
          request.requester_id = $2
          OR (request.status = 'pending' AND $3 = 'admin')
          OR (request.status = 'pending' AND $3 = 'warehouse_manager' AND EXISTS (
            SELECT 1 FROM public.user_warehouse_access grant_row
            WHERE grant_row.tenant_id = request.tenant_id AND grant_row.user_id = $2
              AND grant_row.warehouse_id = request.warehouse_id AND grant_row.access_level = 'edit'
          ))
        )
        ORDER BY CASE WHEN request.status = 'pending' THEN 0 ELSE 1 END, request.created_at DESC, request.id`,
      [context.tenantId, context.actorId, context.role]));
      return rows.map(requestFromRow);
    });
  }

  async listWarehouseOptions(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestOption[]> {
    return withPostgresTenantTransaction(this.pool, context.tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`SELECT warehouse.id, warehouse.code, warehouse.name,
          CASE WHEN $1 = 'admin' THEN 'edit' ELSE grant_row.access_level END AS access_level,
          pending.requested_access_level AS pending_access_level
        FROM public.warehouses warehouse
        LEFT JOIN public.user_warehouse_access grant_row
          ON grant_row.tenant_id = warehouse.tenant_id AND grant_row.warehouse_id = warehouse.id AND grant_row.user_id = $2
        LEFT JOIN LATERAL (
          SELECT request.requested_access_level FROM public.warehouse_access_requests request
          WHERE request.tenant_id = warehouse.tenant_id AND request.warehouse_id = warehouse.id
            AND request.requester_id = $2 AND request.status = 'pending'
          ORDER BY request.created_at DESC, request.id LIMIT 1
        ) pending ON true
        WHERE warehouse.tenant_id = $3 ORDER BY warehouse.code COLLATE "C"`,
      [context.role, context.actorId, context.tenantId]));
      return rows.map((row) => {
        const access = row.access_level;
        const pending = row.pending_access_level;
        return {
          id: stringValue(row, 'id'), code: stringValue(row, 'code'), name: stringValue(row, 'name'),
          accessLevel: access === 'view' || access === 'edit' ? access : null,
          pendingAccessLevel: pending === 'view' || pending === 'edit' ? pending : null,
        };
      });
    });
  }

  async create(context: WarehouseAccessRequestContext, input: {
    warehouseId: string; accessLevel: WarehouseRequestAccessLevel; note?: string;
  }): Promise<WarehouseAccessRequestRecord> {
    try {
      return await withPostgresTenantTransaction(this.pool, context.tenantId, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [advisoryKey(context.tenantId, context.actorId, input.warehouseId)]);
        const warehouse = rowsFromResult(await client.query('SELECT id FROM public.warehouses WHERE tenant_id = $1 AND id = $2',
          [context.tenantId, input.warehouseId]));
        if (!warehouse[0]) throw new WarehouseAccessRequestError('WAREHOUSE_NOT_FOUND');

        const requesterRows = rowsFromResult(await client.query('SELECT role, active FROM public.user_accounts WHERE tenant_id = $1 AND id = $2',
          [context.tenantId, context.actorId]));
        const requester = requesterRows[0];
        if (!requester || requester.active !== true) throw new WarehouseAccessRequestError('REQUESTER_NOT_FOUND');

        const grants = rowsFromResult(await client.query(`SELECT access_level FROM public.user_warehouse_access
          WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id = $3`, [context.tenantId, context.actorId, input.warehouseId]));
        const currentLevel = grants[0]?.access_level ?? '';
        if (requester.role === 'admin' || currentLevel === 'edit' || (currentLevel === 'view' && input.accessLevel === 'view')) {
          throw new WarehouseAccessRequestError('ACCESS_ALREADY_GRANTED');
        }

        const pending = rowsFromResult(await client.query(`SELECT id FROM public.warehouse_access_requests
          WHERE tenant_id = $1 AND requester_id = $2 AND warehouse_id = $3 AND status = 'pending'`,
        [context.tenantId, context.actorId, input.warehouseId]));
        if (pending.length > 0) throw new WarehouseAccessRequestError('ACCESS_REQUEST_ALREADY_PENDING');

        const createdAt = new Date().toISOString();
        const id = randomUUID();
        const note = input.note?.trim() || null;
        await client.query(`INSERT INTO public.warehouse_access_requests
          (id, tenant_id, requester_id, warehouse_id, requested_access_level, status, note, created_at)
          VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7::timestamptz)`,
        [id, context.tenantId, context.actorId, input.warehouseId, input.accessLevel, note, createdAt]);
        await new PostgresAuditEventWriter(client, context.tenantId).append({
          actorId: context.actorId, action: 'warehouse_access.request', resourceType: 'warehouse_access_request', resourceId: id,
          details: { warehouseId: input.warehouseId, requestedAccessLevel: input.accessLevel, note }, occurredAt: createdAt,
        });
        return selectRequest(client, context.tenantId, id);
      });
    } catch (error) {
      const pgError = postgresError(error);
      if (pgError.code === '23505' && pgError.constraint === 'warehouse_access_requests_pending_user_warehouse_idx') {
        throw new WarehouseAccessRequestError('ACCESS_REQUEST_ALREADY_PENDING');
      }
      throw error;
    }
  }

  async decide(context: WarehouseAccessRequestContext, requestId: string,
    decision: WarehouseAccessRequestDecision, reason?: string): Promise<WarehouseAccessRequestRecord> {
    return withPostgresTenantTransaction(this.pool, context.tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`SELECT requester_id, warehouse_id, requested_access_level, status
        FROM public.warehouse_access_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [context.tenantId, requestId]));
      const current = rows[0];
      if (!current) throw new WarehouseAccessRequestError('ACCESS_REQUEST_NOT_FOUND');
      const requesterId = stringValue(current, 'requester_id');
      const warehouseId = stringValue(current, 'warehouse_id');

      if (context.role !== 'admin') {
        if (context.role !== 'warehouse_manager') throw new WarehouseAccessRequestError('ACCESS_REQUEST_FORBIDDEN');
        const authority = rowsFromResult(await client.query(`SELECT 1 FROM public.user_warehouse_access
          WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id = $3 AND access_level = 'edit' FOR SHARE`,
        [context.tenantId, context.actorId, warehouseId]));
        if (!authority[0]) throw new WarehouseAccessRequestError('ACCESS_REQUEST_FORBIDDEN');
      }
      if (requesterId === context.actorId) throw new WarehouseAccessRequestError('ACCESS_REQUEST_SELF_DECISION');
      if (current.status !== 'pending') throw new WarehouseAccessRequestError('ACCESS_REQUEST_ALREADY_DECIDED');
      const decisionReason = reason?.trim() || null;
      if (decision === 'denied' && !decisionReason) throw new WarehouseAccessRequestError('ACCESS_REQUEST_REASON_REQUIRED');

      const decidedAt = new Date().toISOString();
      let grantedAccessLevel: string | null = null;
      if (decision === 'approved') {
        const requesterRows = rowsFromResult(await client.query('SELECT role, active FROM public.user_accounts WHERE tenant_id = $1 AND id = $2',
          [context.tenantId, requesterId]));
        const requester = requesterRows[0];
        if (!requester) throw new WarehouseAccessRequestError('REQUESTER_NOT_FOUND');
        if (requester.active !== true) throw new WarehouseAccessRequestError('ACCESS_REQUESTER_INACTIVE');
        const existingRows = rowsFromResult(await client.query(`SELECT access_level FROM public.user_warehouse_access
          WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id = $3 FOR UPDATE`, [context.tenantId, requesterId, warehouseId]));
        const previousLevel = existingRows[0]?.access_level ?? '';
        grantedAccessLevel = requester.role === 'admin' ? 'edit'
          : previousLevel === 'edit' || current.requested_access_level === 'edit' ? 'edit' : 'view';
        const accessChanged = requester.role !== 'admin' && previousLevel !== grantedAccessLevel;
        if (requester.role !== 'admin') {
          await client.query(`INSERT INTO public.user_warehouse_access (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)
            ON CONFLICT (tenant_id, user_id, warehouse_id) DO UPDATE SET access_level = EXCLUDED.access_level, updated_at = EXCLUDED.updated_at`,
          [context.tenantId, requesterId, warehouseId, grantedAccessLevel, decidedAt]);
          if (accessChanged) {
            await client.query(`UPDATE public.auth_sessions SET revoked_at = $1::timestamptz
              WHERE tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL`, [decidedAt, context.tenantId, requesterId]);
          }
        }
      }

      const update = await client.query(`UPDATE public.warehouse_access_requests
        SET status = $1, decision_by = $2, decision_reason = $3, decided_at = $4::timestamptz
        WHERE tenant_id = $5 AND id = $6 AND status = 'pending'`,
      [decision, context.actorId, decisionReason, decidedAt, context.tenantId, requestId]);
      if (rowCount(update) !== 1) throw new WarehouseAccessRequestError('ACCESS_REQUEST_ALREADY_DECIDED');
      await new PostgresAuditEventWriter(client, context.tenantId).append({
        actorId: context.actorId,
        action: decision === 'approved' ? 'warehouse_access.approve' : 'warehouse_access.deny',
        resourceType: 'warehouse_access_request', resourceId: requestId,
        details: {
          requesterId, warehouseId, requestedAccessLevel: String(current.requested_access_level),
          grantedAccessLevel, decisionReason,
        }, occurredAt: decidedAt,
      });
      return selectRequest(client, context.tenantId, requestId);
    });
  }
}
