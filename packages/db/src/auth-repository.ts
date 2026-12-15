import { setupRows } from './setup-data.ts';
import { sqliteTransaction } from './sqlite-transaction.ts';
import type { DatabaseSync } from 'node:sqlite';

export type AuthRole = 'admin' | 'warehouse_manager' | 'operator' | 'viewer';
export type WarehouseAccessLevel = 'view' | 'edit';
export type AuthWarehouseGrant = { warehouseId: string; accessLevel: WarehouseAccessLevel };

export type LoginThrottleScope = { scope: 'account' | 'network'; keyHash: string };
export type AuthTenantRecord = { id: string; name: string };

export type AuthUserRecord = {
  id: string;
  username: string;
  usernameKey: string;
  displayName: string;
  passwordHash: string;
  role: AuthRole;
  active: boolean;
  createdAt: string;
};

export type AuthSessionPrincipal = {
  hasAuthenticator?: true;
  expiresAt: string;
  sessionId: string;
  csrfToken: string;
  tenantId: string;
  id: string;
  username: string;
  displayName: string;
  role: AuthRole;
};

export type AuthUserListItem = Omit<AuthUserRecord, 'usernameKey' | 'passwordHash'> & { warehouseGrants: AuthWarehouseGrant[] };

export type AuthAuditEvent = {
  tenantId: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details?: Record<string, unknown>;
  occurredAt: string;
};

export type NewAuthSession = {
  clientLabel?: string | null;
  id: string;
  tenantId: string;
  userId: string;
  sessionTokenHash: string;
  csrfToken: string;
  createdAt: string;
  expiresAt: string;
};

export type NewAuthUser = AuthUserRecord & { tenantId: string };

/** A transaction is bound to one tenant; methods intentionally do not accept tenant IDs again. */
export interface AuthTransaction {
  qrPolicy(lock?:boolean): Promise<{enabled:boolean;revision:string}>;
  saveQrPolicy(enabled:boolean,revision:string): Promise<void>;
  resetGeneration(): Promise<number>;
  consumeResetSetup(generation:number,digest:string): Promise<boolean>;
  setResetGrant(userId:string, sessionId:string, digest:string, now:string): Promise<boolean>;
  takeResetGrant(userId:string, sessionId:string, digest:string, now:string): Promise<boolean>;
  countUsers(): Promise<number>;
  setupDefault(): Promise<boolean | null>;
  finishSetup(actorId: string, time: string, samples: boolean): Promise<void>;
  findUserById(userId: string): Promise<AuthUserRecord | undefined>;
  findUserByUsername(usernameKey: string): Promise<AuthUserRecord | undefined>;
  insertUser(user: Omit<NewAuthUser, 'tenantId'>): Promise<void>;
  deleteExpiredSessions(now: string): Promise<void>;
  insertSession(session: Omit<NewAuthSession, 'tenantId'>): Promise<void>;
  activeSessions(userId: string, now: string, lock?: boolean): Promise<Array<{ id: string; createdAt: string; expiresAt: string; clientLabel: string | null }>>;
  revokeSession(sessionId: string, revokedAt: string): Promise<void>;
  revokeUserSessions(userId: string, revokedAt: string): Promise<void>;
  authenticator(userId: string): Promise<{ secret: string; step: number } | null>;
  setAuthenticator(userId: string, value: { secret: string; step: number } | null): Promise<void>;
  readRecoveryHash(userId: string): Promise<string | null>;
  setRecoveryHash(userId: string, digest: string | null): Promise<void>;
  updatePasswordHash(userId: string, passwordHash: string): Promise<void>;
  updateUser(userId: string, values: { displayName: string; role: AuthRole; active: boolean }): Promise<void>;
  listWarehouseIds(): Promise<string[]>;
  listUserWarehouseGrants(userId: string): Promise<AuthWarehouseGrant[]>;
  replaceUserWarehouseGrants(userId: string, grants: AuthWarehouseGrant[], updatedAt: string): Promise<void>;
  countOtherActiveAdmins(excludedUserId: string): Promise<number>;
  /** Serialize overlapping attempts until commit. Returns the admission time or null when blocked. */
  lockLoginWindow(scopes: LoginThrottleScope[], windowMs: number, limit: number): Promise<number | null>;
  clearLoginRateLimits(scopes: LoginThrottleScope[]): Promise<void>;
  recordFailedLogin(scopes: LoginThrottleScope[], nowMs: number, windowMs: number, retentionMs: number, limit: number): Promise<void>;
  recordAudit(event: Omit<AuthAuditEvent, 'tenantId'>): Promise<void>;
}

export interface AuthRepository {
  /** Resolve a pre-provisioned tenant before authentication. */
  findTenant(tenantId: string): Promise<AuthTenantRecord | undefined>;
  /** Identity reads other than session lookup require explicit tenant context. */
  countUsers(tenantId: string): Promise<number>;
  findUserById(tenantId: string, userId: string): Promise<AuthUserRecord | undefined>;
  /** Session hashes are globally unique, so the tenant is resolved from the stored session row. */
  loadSession(sessionTokenHash: string, now: string): Promise<AuthSessionPrincipal | undefined>;
  isLoginRateLimited(tenantId: string, scopes: LoginThrottleScope[], nowMs: number, windowMs: number, limit: number): Promise<boolean>;
  findUserByUsername(tenantId: string, usernameKey: string): Promise<AuthUserRecord | undefined>;
  listUsers(tenantId: string): Promise<AuthUserListItem[]>;
  /** Every write and audit operation in work must use transaction and the bound context. */
  transaction<T>(tenantId: string, work: (transaction: AuthTransaction) => Promise<T>): Promise<T>;
}

type SqliteRow = Record<string, unknown>;
export type AuthAuditWriter = (event: AuthAuditEvent) => void | Promise<void>;

function userFromRow(row: SqliteRow): AuthUserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    usernameKey: String(row.username_key),
    displayName: String(row.display_name),
    passwordHash: String(row.password_hash),
    role: String(row.role) as AuthRole,
    active: Number(row.active) === 1,
    createdAt: String(row.created_at),
  };
}

class SqliteAuthTransaction implements AuthTransaction {
  constructor(private readonly db: DatabaseSync, private readonly auditWriter: AuthAuditWriter, private readonly tenantId: string) {}

  async qrPolicy() {
    const row=this.db.prepare('SELECT enabled,revision FROM qr_login_settings WHERE tenant_id=?').get(this.tenantId);
    return {enabled:!row || row.enabled===1,revision:String(row?.revision??'initial')};
  }

  async saveQrPolicy(enabled:boolean,revision:string) {
    this.db.prepare(`INSERT INTO qr_login_settings(tenant_id,enabled,revision) VALUES(?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision`)
      .run(this.tenantId,Number(enabled),revision);
  }

  async resetGeneration() {
    return Number(this.db.prepare('SELECT reset_generation FROM tenants WHERE id=?').get(this.tenantId)?.reset_generation);
  }

  async consumeResetSetup(generation:number,digest:string) {
    return this.db.prepare(`DELETE FROM pending_reset_setup WHERE tenant_id=? AND generation=? AND code_hash=?
      AND expires_ms>? AND generation=(SELECT reset_generation FROM tenants WHERE id=?)`)
      .run(this.tenantId,generation,digest,Date.now(),this.tenantId).changes===1;
  }

  async setResetGrant(userId:string, sessionId:string, digest:string, now:string) {
    return this.db.prepare(`UPDATE auth_sessions SET reset_grant_hash=?
      WHERE tenant_id=? AND user_id=? AND id=? AND revoked_at IS NULL AND expires_at>?`)
      .run(digest,this.tenantId,userId,sessionId,now).changes===1;
  }

  async takeResetGrant(userId:string, sessionId:string, digest:string, now:string) {
    return this.db.prepare(`UPDATE auth_sessions SET reset_grant_hash=NULL
      WHERE tenant_id=? AND user_id=? AND id=? AND revoked_at IS NULL AND expires_at>? AND reset_grant_hash=?`)
      .run(this.tenantId,userId,sessionId,now,digest).changes===1;
  }

  async setupDefault(): Promise<boolean | null> {
    const eligible = this.db.prepare(`SELECT reset_generation FROM tenants WHERE id = ?
      AND (reset_generation>0 OR EXISTS (SELECT 1 FROM pending_first_setup WHERE tenant_id=tenants.id))
      AND NOT EXISTS (SELECT 1 FROM warehouses WHERE tenant_id = ?)
      AND NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = ?)
      AND NOT EXISTS (SELECT 1 FROM customers WHERE tenant_id = ?)
      AND NOT EXISTS (SELECT 1 FROM suppliers WHERE tenant_id = ?)`)
      .get(this.tenantId,this.tenantId,this.tenantId,this.tenantId,this.tenantId);
    return eligible ? Number(eligible.reset_generation)===0 : null;
  }

  async finishSetup(actorId: string, time: string, samples: boolean) {
    if (samples) {
      for (const {table,fields,values} of setupRows(this.tenantId,actorId,time,true)) {
        this.db.prepare('INSERT INTO '+table+' ('+fields.join(',')+') VALUES ('+fields.map(()=>'?').join(',')+')').run(...values);
      }
    }
    this.db.prepare('DELETE FROM pending_first_setup WHERE tenant_id = ?').run(this.tenantId);
  }

  async countUsers(): Promise<number> {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM user_accounts WHERE tenant_id = ?')
      .get(this.tenantId) as SqliteRow;
    return Number(row.count);
  }

  async findUserById(userId: string): Promise<AuthUserRecord | undefined> {
    const row = this.db.prepare(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
      FROM user_accounts WHERE tenant_id = ? AND id = ?`).get(this.tenantId, userId) as SqliteRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  async findUserByUsername(usernameKey: string): Promise<AuthUserRecord | undefined> {
    const row = this.db.prepare(`SELECT id, username, username_key, display_name, password_hash, role, active, created_at
      FROM user_accounts WHERE tenant_id = ? AND username_key = ?`).get(this.tenantId, usernameKey) as SqliteRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  async insertUser(user: Omit<NewAuthUser, 'tenantId'>): Promise<void> {
    this.db.prepare(`INSERT INTO user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(user.id, this.tenantId, user.username, user.usernameKey, user.displayName, user.passwordHash,
        user.role, Number(user.active), user.createdAt);
  }

  async deleteExpiredSessions(now: string): Promise<void> {
    this.db.prepare('DELETE FROM auth_sessions WHERE tenant_id = ? AND (expires_at <= ? OR revoked_at IS NOT NULL)')
      .run(this.tenantId, now);
  }

  async insertSession(session: Omit<NewAuthSession, 'tenantId'>): Promise<void> {
    this.db.prepare(`INSERT INTO auth_sessions
      (id, tenant_id, user_id, session_token_hash, csrf_token, created_at, expires_at, client_label)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(session.id, this.tenantId, session.userId, session.sessionTokenHash, session.csrfToken,
        session.createdAt, session.expiresAt, session.clientLabel ?? null);
  }

  async activeSessions(userId: string, now: string) {
    return this.db.prepare(`SELECT id, created_at, expires_at, client_label FROM auth_sessions
      WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?
      ORDER BY created_at DESC, id`).all(this.tenantId, userId, now).map(row => ({
      id: String(row.id), createdAt: String(row.created_at), expiresAt: String(row.expires_at),
      clientLabel: row.client_label == null ? null : String(row.client_label),
    }));
  }

  async revokeSession(sessionId: string, revokedAt: string): Promise<void> {
    this.db.prepare(`UPDATE auth_sessions SET revoked_at = ?, reset_grant_hash = NULL
      WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL`).run(revokedAt, this.tenantId, sessionId);
  }

  async revokeUserSessions(userId: string, revokedAt: string): Promise<void> {
    this.db.prepare(`UPDATE auth_sessions SET revoked_at = ?, reset_grant_hash = NULL
      WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL`).run(revokedAt, this.tenantId, userId);
  }

  async authenticator(userId: string) {
    const row = this.db.prepare('SELECT totp_secret, totp_step FROM user_accounts WHERE tenant_id = ? AND id = ?')
      .get(this.tenantId, userId);
    if (!row || (row.totp_secret == null) !== (row.totp_step == null)) throw new Error('INVALID_AUTHENTICATOR_STATE');
    return row.totp_secret == null ? null : { secret: String(row.totp_secret), step: Number(row.totp_step) };
  }

  async setAuthenticator(userId: string, value: { secret: string; step: number } | null) {
    const result = this.db.prepare('UPDATE user_accounts SET totp_secret = ?, totp_step = ? WHERE tenant_id = ? AND id = ?')
      .run(value?.secret ?? null, value?.step ?? null, this.tenantId, userId);
    if (!result.changes) throw new Error('ACCOUNT_NOT_FOUND');
  }

  async readRecoveryHash(userId: string) {
    const row = this.db.prepare('SELECT recovery_hash FROM user_accounts WHERE tenant_id = ? AND id = ?')
      .get(this.tenantId, userId);
    return row?.recovery_hash == null ? null : String(row.recovery_hash);
  }

  async setRecoveryHash(userId: string, digest: string | null) {
    const result = this.db.prepare('UPDATE user_accounts SET recovery_hash = ? WHERE tenant_id = ? AND id = ?')
      .run(digest, this.tenantId, userId);
    if (!result.changes) throw new Error('ACCOUNT_NOT_FOUND');
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    this.db.prepare('UPDATE user_accounts SET password_hash = ?, recovery_hash = NULL WHERE tenant_id = ? AND id = ?')
      .run(passwordHash, this.tenantId, userId);
  }

  async updateUser(userId: string, values: { displayName: string; role: AuthRole; active: boolean }): Promise<void> {
    this.db.prepare(`UPDATE user_accounts SET display_name = ?, role = ?, active = ?
      WHERE tenant_id = ? AND id = ?`)
      .run(values.displayName, values.role, Number(values.active), this.tenantId, userId);
  }

  async listWarehouseIds(): Promise<string[]> {
    const rows = this.db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? ORDER BY code').all(this.tenantId) as SqliteRow[];
    return rows.map((row) => String(row.id));
  }

  async listUserWarehouseGrants(userId: string): Promise<AuthWarehouseGrant[]> {
    const rows = this.db.prepare(`SELECT warehouse_id, access_level FROM user_warehouse_access
      WHERE tenant_id = ? AND user_id = ? ORDER BY warehouse_id`).all(this.tenantId, userId) as SqliteRow[];
    return rows.map((row) => ({ warehouseId: String(row.warehouse_id), accessLevel: String(row.access_level) as WarehouseAccessLevel }));
  }

  async replaceUserWarehouseGrants(userId: string, grants: AuthWarehouseGrant[], updatedAt: string): Promise<void> {
    this.db.prepare('DELETE FROM user_warehouse_access WHERE tenant_id = ? AND user_id = ?').run(this.tenantId, userId);
    const insert = this.db.prepare(`INSERT INTO user_warehouse_access
      (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const grant of grants) insert.run(this.tenantId, userId, grant.warehouseId, grant.accessLevel, updatedAt, updatedAt);
  }

  async countOtherActiveAdmins(excludedUserId: string): Promise<number> {
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM user_accounts
      WHERE tenant_id = ? AND active = 1 AND role = 'admin' AND id <> ?`)
      .get(this.tenantId, excludedUserId) as SqliteRow;
    return Number(row.count);
  }

  async lockLoginWindow(scopes: LoginThrottleScope[], windowMs: number, limit: number) {
    // sqliteTransaction already holds the BEGIN IMMEDIATE writer lock.
    const now = Date.now();
    const blocked = this.db.prepare(`SELECT 1 FROM login_rate_limits
      WHERE tenant_id=? AND scope=? AND key_hash=? AND failures>=? AND window_started_at_ms>?`);
    return scopes.some(({scope,keyHash})=>blocked.get(this.tenantId,scope,keyHash,limit,now-windowMs)) ? null : now;
  }

  async clearLoginRateLimits(scopes: LoginThrottleScope[]): Promise<void> {
    const remove = this.db.prepare('DELETE FROM login_rate_limits WHERE tenant_id = ? AND scope = ? AND key_hash = ?');
    for (const { scope, keyHash } of scopes) remove.run(this.tenantId, scope, keyHash);
  }

  async recordFailedLogin(
    scopes: LoginThrottleScope[],
    nowMs: number,
    windowMs: number,
    retentionMs: number,
    limit: number,
  ): Promise<void> {
    const read = this.db.prepare(`SELECT failures, window_started_at_ms FROM login_rate_limits
      WHERE tenant_id = ? AND scope = ? AND key_hash = ?`);
    const insert = this.db.prepare(`INSERT INTO login_rate_limits
      (tenant_id, scope, key_hash, failures, window_started_at_ms, updated_at_ms) VALUES (?, ?, ?, 1, ?, ?)
      ON CONFLICT (tenant_id, scope, key_hash) DO UPDATE SET
        failures = excluded.failures, window_started_at_ms = excluded.window_started_at_ms, updated_at_ms = excluded.updated_at_ms`);
    const increment = this.db.prepare(`UPDATE login_rate_limits SET failures = MIN(failures + 1, ?), updated_at_ms = ?
      WHERE tenant_id = ? AND scope = ? AND key_hash = ?`);
    for (const { scope, keyHash } of scopes) {
      const current = read.get(this.tenantId, scope, keyHash) as SqliteRow | undefined;
      if (!current || nowMs - Number(current.window_started_at_ms) >= windowMs) {
        insert.run(this.tenantId, scope, keyHash, nowMs, nowMs);
      } else {
        increment.run(limit, nowMs, this.tenantId, scope, keyHash);
      }
    }
    this.db.prepare('DELETE FROM login_rate_limits WHERE tenant_id = ? AND updated_at_ms < ?').run(this.tenantId,nowMs - retentionMs);
  }

  async recordAudit(event: Omit<AuthAuditEvent, 'tenantId'>): Promise<void> {
    await this.auditWriter({ ...event, tenantId: this.tenantId });
  }
}

/** Local SQLite adapter for the async auth repository contract. */
export class SqliteAuthRepository implements AuthRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditWriter: AuthAuditWriter) {}

  private transactionClient(tenantId: string): SqliteAuthTransaction {
    return new SqliteAuthTransaction(this.db, this.auditWriter, tenantId);
  }

  async findTenant(tenantId: string): Promise<AuthTenantRecord | undefined> {
    const row = this.db.prepare('SELECT id, name FROM tenants WHERE id = ?').get(tenantId) as SqliteRow | undefined;
    return row ? { id: String(row.id), name: String(row.name) } : undefined;
  }

  async countUsers(tenantId: string): Promise<number> {
    return this.transactionClient(tenantId).countUsers();
  }

  async findUserById(tenantId: string, userId: string): Promise<AuthUserRecord | undefined> {
    return this.transactionClient(tenantId).findUserById(userId);
  }

  async loadSession(sessionTokenHash: string, now: string): Promise<AuthSessionPrincipal | undefined> {
    const row = this.db.prepare(`SELECT s.id AS session_id, s.expires_at, s.tenant_id, s.csrf_token, u.id, u.username, u.display_name, u.role,
      (u.totp_secret IS NOT NULL AND u.totp_step IS NOT NULL) AS has_authenticator
      FROM auth_sessions s JOIN user_accounts u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
      WHERE s.session_token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.active = 1`)
      .get(sessionTokenHash, now) as SqliteRow | undefined;
    if (!row) return undefined;
    return {
      sessionId: String(row.session_id),
      ...(row.has_authenticator === 1 ? {hasAuthenticator:true as const} : {}),
      expiresAt: String(row.expires_at),
      csrfToken: String(row.csrf_token),
      tenantId: String(row.tenant_id),
      id: String(row.id),
      username: String(row.username),
      displayName: String(row.display_name),
      role: String(row.role) as AuthRole,
    };
  }

  async isLoginRateLimited(
    tenantId: string,
    scopes: LoginThrottleScope[],
    nowMs: number,
    windowMs: number,
    limit: number,
  ): Promise<boolean> {
    const read = this.db.prepare(`SELECT failures, window_started_at_ms FROM login_rate_limits
      WHERE tenant_id = ? AND scope = ? AND key_hash = ?`);
    for (const { scope, keyHash } of scopes) {
      const row = read.get(tenantId, scope, keyHash) as SqliteRow | undefined;
      if (row && nowMs - Number(row.window_started_at_ms) < windowMs && Number(row.failures) >= limit) return true;
    }
    return false;
  }

  async findUserByUsername(tenantId: string, usernameKey: string): Promise<AuthUserRecord | undefined> {
    return this.transactionClient(tenantId).findUserByUsername(usernameKey);
  }

  async listUsers(tenantId: string): Promise<AuthUserListItem[]> {
    const rows = this.db.prepare(`SELECT id, username, username_key, display_name, role, active, created_at
      FROM user_accounts WHERE tenant_id = ? ORDER BY username_key`).all(tenantId) as SqliteRow[];
    const grantRows = this.db.prepare(`SELECT user_id, warehouse_id, access_level FROM user_warehouse_access
      WHERE tenant_id = ? ORDER BY user_id, warehouse_id`).all(tenantId) as SqliteRow[];
    const grantsByUser = new Map<string, AuthWarehouseGrant[]>();
    for (const row of grantRows) {
      const userId = String(row.user_id);
      const grants = grantsByUser.get(userId) ?? [];
      grants.push({ warehouseId: String(row.warehouse_id), accessLevel: String(row.access_level) as WarehouseAccessLevel });
      grantsByUser.set(userId, grants);
    }
    return rows.map((row) => ({
      id: String(row.id),
      username: String(row.username),
      displayName: String(row.display_name),
      role: String(row.role) as AuthRole,
      active: Number(row.active) === 1,
      createdAt: String(row.created_at),
      warehouseGrants: grantsByUser.get(String(row.id)) ?? [],
    }));
  }

  async transaction<T>(tenantId: string, work: (transaction: AuthTransaction) => Promise<T>): Promise<T> {
    return sqliteTransaction(this.db, () => work(this.transactionClient(tenantId)));
  }
}
