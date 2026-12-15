import { setupRows } from './setup-data.ts';
import { createHash } from 'node:crypto';
import type {
  AuthAuditEvent,
  AuthRepository,
  AuthRole,
  AuthSessionPrincipal,
  AuthTransaction,
  AuthTenantRecord,
  AuthUserListItem,
  AuthUserRecord,
  AuthWarehouseGrant,
  LoginThrottleScope,
  NewAuthSession,
  WarehouseAccessLevel,
} from './auth-repository.ts';
import type { PostgresConnectionPool, PostgresQueryClient } from './postgres-tenant-transaction.ts';
import { withPostgresSessionLookupTransaction, withPostgresTenantTransaction } from './postgres-tenant-transaction.ts';
import { PostgresAuditEventWriter } from './postgres-audit-event-writer.ts';

type Row = Record<string, unknown>;
type QueryResult<RowType> = { rows: RowType[]; rowCount?: number | null };

const roles: readonly AuthRole[] = ['admin', 'warehouse_manager', 'operator', 'viewer'];

async function lockTenantAuthChanges(client: PostgresQueryClient, tenantId: string): Promise<void> {
  // Advisory locking avoids granting the runtime role UPDATE access to tenant rows.
  const lockKey = createHash('sha256').update(`squirrel:auth:${tenantId}`).digest().readBigInt64BE(0).toString();
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey]);
}

function queryRows<T extends Row>(result: unknown): T[] {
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

function requiredString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`The PostgreSQL row has no valid ${key}.`);
  return value;
}

function timestampString(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new TypeError('The PostgreSQL row contains an invalid timestamp.');
  return date.toISOString();
}

function roleValue(value: unknown): AuthRole {
  if (typeof value !== 'string' || !roles.includes(value as AuthRole)) throw new TypeError('The PostgreSQL row contains an unsupported account role.');
  return value as AuthRole;
}

function userFromRow(row: Row): AuthUserRecord {
  return {
    id: requiredString(row, 'id'),
    username: requiredString(row, 'username'),
    usernameKey: requiredString(row, 'username_key'),
    displayName: requiredString(row, 'display_name'),
    passwordHash: requiredString(row, 'password_hash'),
    role: roleValue(row.role),
    active: row.active === true,
    createdAt: timestampString(row.created_at),
  };
}

function warehouseGrantFromRow(row: Row): AuthWarehouseGrant {
  const accessLevel = requiredString(row, 'access_level');
  if (accessLevel !== 'view' && accessLevel !== 'edit') throw new TypeError('The PostgreSQL row contains an unsupported warehouse access level.');
  return { warehouseId: requiredString(row, 'warehouse_id'), accessLevel: accessLevel as WarehouseAccessLevel };
}

class PostgresAuthTransaction implements AuthTransaction {
  private readonly auditEvents: PostgresAuditEventWriter;

  constructor(private readonly client: PostgresQueryClient, private readonly tenantId: string) {
    this.auditEvents = new PostgresAuditEventWriter(client, tenantId);
  }

  async qrPolicy(lock=false) {
    if(lock)await lockTenantAuthChanges(this.client,this.tenantId);
    const [row]=queryRows(await this.client.query('SELECT enabled,revision FROM public.qr_login_settings WHERE tenant_id=$1',[this.tenantId]));
    return {enabled:!row || row.enabled===true,revision:String(row?.revision??'initial')};
  }

  async saveQrPolicy(enabled:boolean,revision:string) {
    await this.client.query(`INSERT INTO public.qr_login_settings(tenant_id,enabled,revision) VALUES($1,$2,$3)
      ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision`,[this.tenantId,enabled,revision]);
  }

  async resetGeneration() {
    const [row]=queryRows(await this.client.query('SELECT reset_generation FROM public.tenants WHERE id=$1',[this.tenantId]));
    return Number(row?.reset_generation);
  }

  async consumeResetSetup(generation:number,digest:string) {
    return rowCount(await this.client.query(`DELETE FROM public.pending_reset_setup
      WHERE tenant_id=$1 AND generation=$2 AND code_hash=$3 AND expires_ms>floor(extract(epoch FROM clock_timestamp())*1000)
      AND generation=(SELECT reset_generation FROM public.tenants WHERE id=$1)`,
      [this.tenantId,generation,digest]))===1;
  }

  async setResetGrant(userId:string, sessionId:string, digest:string, now:string) {
    return rowCount(await this.client.query(`UPDATE public.auth_sessions SET reset_grant_hash=$1
      WHERE tenant_id=$2 AND user_id=$3 AND id=$4 AND revoked_at IS NULL AND expires_at>$5::timestamptz`,
      [digest,this.tenantId,userId,sessionId,now]))===1;
  }

  async takeResetGrant(userId:string, sessionId:string, digest:string, now:string) {
    return rowCount(await this.client.query(`UPDATE public.auth_sessions SET reset_grant_hash=NULL
      WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND revoked_at IS NULL AND expires_at>$4::timestamptz AND reset_grant_hash=$5`,
      [this.tenantId,userId,sessionId,now,digest]))===1;
  }

  async setupDefault(): Promise<boolean | null> {
    const [row] = queryRows(await this.client.query(`SELECT
      NOT EXISTS (SELECT 1 FROM public.warehouses WHERE tenant_id = $1)
      AND NOT EXISTS (SELECT 1 FROM public.products WHERE tenant_id = $1)
      AND NOT EXISTS (SELECT 1 FROM public.customers WHERE tenant_id = $1)
      AND NOT EXISTS (SELECT 1 FROM public.suppliers WHERE tenant_id = $1) AS empty`,[this.tenantId]));
    return row?.empty === true ? false : null;
  }

  async finishSetup(actorId: string, time: string, samples: boolean) {
    if (!samples) return;
    for (const {table,fields,values} of setupRows(this.tenantId,actorId,time,false)) {
      const placeholders = fields.map((_,index)=>'$'+(index+1));
      await this.client.query('INSERT INTO public.'+table+' ('+fields.join(',')+') VALUES ('+placeholders.join(',')+')',values);
    }
  }

  async countUsers(): Promise<number> {
    // Bootstrap relies on this check and the following insert sharing one transaction.
    // The tenant-scoped advisory lock serializes concurrent bootstrap at READ COMMITTED.
    await lockTenantAuthChanges(this.client, this.tenantId);
    const rows = queryRows(await this.client.query('SELECT COUNT(*) AS count FROM public.user_accounts WHERE tenant_id = $1', [this.tenantId]));
    return Number(rows[0]?.count ?? 0);
  }

  async findUserById(userId: string): Promise<AuthUserRecord | undefined> {
    const rows = queryRows(await this.client.query(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
      FROM public.user_accounts WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [this.tenantId, userId]));
    return rows[0] ? userFromRow(rows[0]) : undefined;
  }

  async findUserByUsername(usernameKey: string): Promise<AuthUserRecord | undefined> {
    const rows = queryRows(await this.client.query(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
      FROM public.user_accounts WHERE tenant_id = $1 AND username_key = $2`, [this.tenantId, usernameKey]));
    return rows[0] ? userFromRow(rows[0]) : undefined;
  }

  async insertUser(user: AuthUserRecord): Promise<void> {
    await this.client.query(`INSERT INTO public.user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)`,
    [user.id, this.tenantId, user.username, user.usernameKey, user.displayName, user.passwordHash, user.role, user.active, user.createdAt]);
  }

  async deleteExpiredSessions(now: string): Promise<void> {
    await this.client.query(`DELETE FROM public.auth_sessions
      WHERE tenant_id = $1 AND (expires_at <= $2::timestamptz OR revoked_at IS NOT NULL)`, [this.tenantId, now]);
  }

  async insertSession(session: Omit<NewAuthSession, 'tenantId'>): Promise<void> {
    await this.client.query(`INSERT INTO public.auth_sessions
      (id, tenant_id, user_id, session_token_hash, csrf_token, created_at, expires_at, client_label)
      VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8)`,
    [session.id, this.tenantId, session.userId, session.sessionTokenHash, session.csrfToken, session.createdAt, session.expiresAt, session.clientLabel ?? null]);
  }

  async activeSessions(userId: string, now: string, lock = false) {
    return queryRows(await this.client.query(`SELECT id, created_at, expires_at, client_label FROM public.auth_sessions
      WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > $3::timestamptz
      ORDER BY created_at DESC, id ${lock ? 'FOR UPDATE' : ''}`, [this.tenantId, userId, now])).map(row => ({
      id: requiredString(row, 'id'), createdAt: timestampString(row.created_at), expiresAt: timestampString(row.expires_at),
      clientLabel: row.client_label == null ? null : requiredString(row, 'client_label'),
    }));
  }

  async revokeSession(sessionId: string, revokedAt: string): Promise<void> {
    await this.client.query(`UPDATE public.auth_sessions SET revoked_at = $1::timestamptz, reset_grant_hash = NULL
      WHERE tenant_id = $2 AND id = $3 AND revoked_at IS NULL`, [revokedAt, this.tenantId, sessionId]);
  }

  async revokeUserSessions(userId: string, revokedAt: string): Promise<void> {
    await this.client.query(`UPDATE public.auth_sessions SET revoked_at = $1::timestamptz, reset_grant_hash = NULL
      WHERE tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL`, [revokedAt, this.tenantId, userId]);
  }

  async authenticator(userId: string) {
    const [row] = queryRows(await this.client.query(`SELECT totp_secret, totp_step FROM public.user_accounts
      WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [this.tenantId, userId]));
    if (!row || (row.totp_secret == null) !== (row.totp_step == null)) throw new Error('INVALID_AUTHENTICATOR_STATE');
    return row.totp_secret == null ? null : { secret: requiredString(row, 'totp_secret'), step: Number(row.totp_step) };
  }

  async setAuthenticator(userId: string, value: { secret: string; step: number } | null) {
    const result = await this.client.query(`UPDATE public.user_accounts SET totp_secret = $1, totp_step = $2
      WHERE tenant_id = $3 AND id = $4`, [value?.secret ?? null, value?.step ?? null, this.tenantId, userId]);
    if (rowCount(result) !== 1) throw new Error('POSTGRES_AUTH_USER_NOT_FOUND');
  }

  async readRecoveryHash(userId: string) {
    const [row] = queryRows(await this.client.query(`SELECT recovery_hash FROM public.user_accounts
      WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [this.tenantId, userId]));
    return row?.recovery_hash == null ? null : requiredString(row, 'recovery_hash');
  }

  async setRecoveryHash(userId: string, digest: string | null) {
    const result = await this.client.query(`UPDATE public.user_accounts SET recovery_hash = $1
      WHERE tenant_id = $2 AND id = $3`, [digest, this.tenantId, userId]);
    if (rowCount(result) !== 1) throw new Error('POSTGRES_AUTH_USER_NOT_FOUND');
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    const result = await this.client.query(`UPDATE public.user_accounts SET password_hash = $1, recovery_hash = NULL
      WHERE tenant_id = $2 AND id = $3`, [passwordHash, this.tenantId, userId]);
    if (rowCount(result) === 0) throw new Error('POSTGRES_AUTH_USER_NOT_FOUND');
  }

  async updateUser(userId: string, values: { displayName: string; role: AuthRole; active: boolean }): Promise<void> {
    const result = await this.client.query(`UPDATE public.user_accounts SET display_name = $1, role = $2, active = $3
      WHERE tenant_id = $4 AND id = $5`, [values.displayName, values.role, values.active, this.tenantId, userId]);
    if (rowCount(result) === 0) throw new Error('POSTGRES_AUTH_USER_NOT_FOUND');
  }

  async listWarehouseIds(): Promise<string[]> {
    const rows = queryRows(await this.client.query(`SELECT id FROM public.warehouses
      WHERE tenant_id = $1 ORDER BY code COLLATE "C"`, [this.tenantId]));
    return rows.map((row) => requiredString(row, 'id'));
  }

  async listUserWarehouseGrants(userId: string): Promise<AuthWarehouseGrant[]> {
    const rows = queryRows(await this.client.query(`SELECT warehouse_id, access_level FROM public.user_warehouse_access
      WHERE tenant_id = $1 AND user_id = $2 ORDER BY warehouse_id COLLATE "C"`, [this.tenantId, userId]));
    return rows.map(warehouseGrantFromRow);
  }

  async replaceUserWarehouseGrants(userId: string, grants: AuthWarehouseGrant[], updatedAt: string): Promise<void> {
    await this.client.query('DELETE FROM public.user_warehouse_access WHERE tenant_id = $1 AND user_id = $2', [this.tenantId, userId]);
    for (const grant of grants) {
      await this.client.query(`INSERT INTO public.user_warehouse_access
        (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)`,
      [this.tenantId, userId, grant.warehouseId, grant.accessLevel, updatedAt]);
    }
  }

  async countOtherActiveAdmins(excludedUserId: string): Promise<number> {
    // Serialize administrator removals within this tenant so two concurrent requests cannot remove the last admin.
    await lockTenantAuthChanges(this.client, this.tenantId);
    const rows = queryRows(await this.client.query(`SELECT COUNT(*) AS count FROM public.user_accounts
      WHERE tenant_id = $1 AND active = true AND role = 'admin' AND id <> $2`, [this.tenantId, excludedUserId]));
    return Number(rows[0]?.count ?? 0);
  }

  async lockLoginWindow(scopes: LoginThrottleScope[], windowMs: number, limit: number) {
    // A row lock alone cannot serialize the first attempts when no counter exists.
    // Lock in a stable order, then take a fresh READ COMMITTED snapshot after waiting.
    const locks = scopes.map(({scope,keyHash})=>createHash('sha256')
      .update(JSON.stringify(['squirrel:throttle:v1',this.tenantId,scope,keyHash]))
      .digest().readBigInt64BE(0).toString());
    for (const id of [...new Set(locks)].sort()) {
      await this.client.query('SELECT pg_advisory_xact_lock($1::bigint)',[id]);
    }
    const [row] = queryRows(await this.client.query(`WITH tick AS (
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms
      )
      SELECT ms, current_setting('transaction_isolation') AS isolation_level, EXISTS (
        SELECT 1 FROM public.login_rate_limits AS counter
        JOIN unnest($2::text[], $3::text[]) AS requested(scope,key_hash)
          ON requested.scope=counter.scope AND requested.key_hash=counter.key_hash
        WHERE counter.tenant_id=$1 AND counter.failures >= $4
          AND counter.window_started_at_ms > tick.ms - $5::bigint
      ) AS blocked FROM tick`,[this.tenantId,scopes.map(s=>s.scope),scopes.map(s=>s.keyHash),limit,windowMs]));
    if (row?.isolation_level !== 'read committed' || typeof row.blocked !== 'boolean' || !Number.isSafeInteger(Number(row.ms))) {
      throw new Error('Invalid PostgreSQL login window. READ COMMITTED is required.');
    }
    return row.blocked ? null : Number(row.ms);
  }

  async clearLoginRateLimits(scopes: LoginThrottleScope[]): Promise<void> {
    for (const scope of scopes) {
      await this.client.query(`DELETE FROM public.login_rate_limits
        WHERE tenant_id = $1 AND scope = $2 AND key_hash = $3`, [this.tenantId, scope.scope, scope.keyHash]);
    }
  }

  async recordFailedLogin(
    scopes: LoginThrottleScope[],
    nowMs: number,
    windowMs: number,
    retentionMs: number,
    limit: number,
  ): Promise<void> {
    for (const scope of scopes) {
      await this.client.query(`INSERT INTO public.login_rate_limits AS current_window
        (tenant_id, scope, key_hash, failures, window_started_at_ms, updated_at_ms)
        VALUES ($1, $2, $3, 1, $4, $4)
        ON CONFLICT (tenant_id, scope, key_hash) DO UPDATE SET
          failures = CASE WHEN EXCLUDED.window_started_at_ms - current_window.window_started_at_ms >= $5
            THEN 1 ELSE LEAST(current_window.failures + 1, $6) END,
          window_started_at_ms = CASE WHEN EXCLUDED.window_started_at_ms - current_window.window_started_at_ms >= $5
            THEN EXCLUDED.window_started_at_ms ELSE current_window.window_started_at_ms END,
          updated_at_ms = EXCLUDED.updated_at_ms`,
      [this.tenantId, scope.scope, scope.keyHash, nowMs, windowMs, limit]);
    }
    await this.client.query(`DELETE FROM public.login_rate_limits WHERE tenant_id=$1 AND (scope,key_hash) IN (
      SELECT scope,key_hash FROM public.login_rate_limits WHERE tenant_id=$1 AND updated_at_ms < $2
      ORDER BY updated_at_ms LIMIT 128 FOR UPDATE SKIP LOCKED)`,
      [this.tenantId, nowMs - retentionMs]);
  }

  async recordAudit(event: Omit<AuthAuditEvent, 'tenantId'>): Promise<void> {
    await this.auditEvents.append(event);
  }
}

/** PostgreSQL identity adapter. Tenant reads and writes use transaction-local RLS context. */
export class PostgresAuthRepository implements AuthRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async findTenant(tenantId: string): Promise<AuthTenantRecord | undefined> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = queryRows(await client.query('SELECT id, name FROM public.tenants WHERE id = $1', [tenantId]));
      return rows[0] ? { id: requiredString(rows[0], 'id'), name: requiredString(rows[0], 'name') } : undefined;
    });
  }

  async countUsers(tenantId: string): Promise<number> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = queryRows(await client.query('SELECT COUNT(*) AS count FROM public.user_accounts WHERE tenant_id = $1', [tenantId]));
      return Number(rows[0]?.count ?? 0);
    });
  }

  async findUserById(tenantId: string, userId: string): Promise<AuthUserRecord | undefined> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = queryRows(await client.query(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
        FROM public.user_accounts WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]));
      return rows[0] ? userFromRow(rows[0]) : undefined;
    });
  }

  async loadSession(sessionTokenHash: string, now: string): Promise<AuthSessionPrincipal | undefined> {
    return withPostgresSessionLookupTransaction(this.pool, sessionTokenHash, async (client) => {
      const rows = queryRows(await client.query(`SELECT s.id AS session_id, s.expires_at, s.csrf_token, s.tenant_id,
          u.id, u.username, u.display_name, u.role,
          (u.totp_secret IS NOT NULL AND u.totp_step IS NOT NULL) AS has_authenticator
        FROM public.auth_sessions AS s
        JOIN public.user_accounts AS u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
        WHERE s.session_token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2::timestamptz AND u.active = true
        LIMIT 1`, [sessionTokenHash, now]));
      const row = rows[0];
      if (!row) return undefined;
      return {
        sessionId: requiredString(row, 'session_id'),
        ...(row.has_authenticator === true ? {hasAuthenticator:true as const} : {}),
        expiresAt: timestampString(row.expires_at),
        csrfToken: requiredString(row, 'csrf_token'),
        tenantId: requiredString(row, 'tenant_id'),
        id: requiredString(row, 'id'),
        username: requiredString(row, 'username'),
        displayName: requiredString(row, 'display_name'),
        role: roleValue(row.role),
      };
    });
  }

  async isLoginRateLimited(
    tenantId: string,
    scopes: LoginThrottleScope[],
    nowMs: number,
    windowMs: number,
    limit: number,
  ): Promise<boolean> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      for (const scope of scopes) {
        const rows = queryRows(await client.query(`SELECT failures, window_started_at_ms FROM public.login_rate_limits
          WHERE tenant_id = $1 AND scope = $2 AND key_hash = $3`, [tenantId, scope.scope, scope.keyHash]));
        const row = rows[0];
        if (row && nowMs - Number(row.window_started_at_ms) < windowMs && Number(row.failures) >= limit) return true;
      }
      return false;
    });
  }

  async findUserByUsername(tenantId: string, usernameKey: string): Promise<AuthUserRecord | undefined> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = queryRows(await client.query(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
        FROM public.user_accounts WHERE tenant_id = $1 AND username_key = $2`, [tenantId, usernameKey]));
      return rows[0] ? userFromRow(rows[0]) : undefined;
    });
  }

  async listUsers(tenantId: string): Promise<AuthUserListItem[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = queryRows(await client.query(`SELECT id, username, display_name, role, active, created_at
        FROM public.user_accounts WHERE tenant_id = $1 ORDER BY username_key COLLATE "C"`, [tenantId]));
      const grantRows = queryRows(await client.query(`SELECT user_id, warehouse_id, access_level FROM public.user_warehouse_access
        WHERE tenant_id = $1 ORDER BY user_id COLLATE "C", warehouse_id COLLATE "C"`, [tenantId]));
      const grantsByUser = new Map<string, AuthWarehouseGrant[]>();
      for (const row of grantRows) {
        const userId = requiredString(row, 'user_id');
        const grants = grantsByUser.get(userId) ?? [];
        grants.push(warehouseGrantFromRow(row));
        grantsByUser.set(userId, grants);
      }
      return rows.map((row) => {
        const id = requiredString(row, 'id');
        return {
          id,
          username: requiredString(row, 'username'),
          displayName: requiredString(row, 'display_name'),
          role: roleValue(row.role),
          active: row.active === true,
          createdAt: timestampString(row.created_at),
          warehouseGrants: grantsByUser.get(id) ?? [],
        };
      });
    });
  }

  async transaction<T>(tenantId: string, work: (transaction: AuthTransaction) => Promise<T>): Promise<T> {
    return withPostgresTenantTransaction(this.pool, tenantId, (client) => work(new PostgresAuthTransaction(client, tenantId)));
  }
}
