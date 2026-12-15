import { base32, matchTotp, openTotp, sealTotp, totpKey } from './totp.ts';
import { QrLogins, unavailable as qrUnavailable } from './qr-login.ts';
import { consumeResetGrant, issueResetGrant, previewId, preparationScope, resetProofPattern, type ResetPreview } from './workspace-reset-auth.ts';
import { maintenanceChannel, type ResetConfirmation } from './maintenance-channel.ts';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthRepository, AuthRole as UserRole, AuthTransaction, AuthUserRecord, AuthWarehouseGrant, LoginThrottleScope } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import { resetSetupDigest } from '@squirrel/db';
import { assertRequestOrigin, hasLoopbackRequestHost, isLoopbackRequestHost, resolveClientAddress } from './request-origin.ts';
import type { WarehouseAccessRepository } from './warehouse-access.ts';

export type { UserRole };
export type AuthPrincipal = {
  id: string;
  tenantId: string;
  username: string;
  displayName: string;
  role: UserRole;
  sessionId: string;
};

declare module 'fastify' {
  interface FastifyContextConfig {
    squirrelWebAsset?: boolean;
  }
  interface FastifyRequest {
    squirrelClientAddress: string;
    squirrelPrincipal: AuthPrincipal | null;
    squirrelCsrfToken: string | null;
    squirrelExpiresAt: string | null;
  }
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_RETENTION_MS = 24 * 60 * 60 * 1000;
const LOGIN_FAILURE_LIMIT = 5;
const SESSION_COOKIE = 'squirrel_session';
const roles: UserRole[] = ['admin', 'warehouse_manager', 'operator', 'viewer'];
const rolePermissions: Record<UserRole, string[]> = {
  admin: ['*'],
  warehouse_manager: ['messages.use', 'dashboard.read', 'stock.read', 'stock.write', 'stock.adjust.approve', 'orders.read', 'orders.write', 'orders.ship', 'orders.assign', 'users.read', 'catalog.manage', 'locations.manage', 'procurement.manage', 'quality.manage', 'module.invoke', 'workflow.read', 'workflow.approve', 'warehouse_access.read', 'warehouse_access.request', 'warehouse_access.decide', 'account.password'],
  operator: ['messages.use', 'dashboard.read', 'stock.read', 'stock.write', 'orders.read', 'orders.write', 'orders.ship', 'module.invoke', 'warehouse_access.read', 'warehouse_access.request', 'account.password'],
  viewer: ['messages.use', 'dashboard.read', 'stock.read', 'orders.read', 'module.invoke', 'warehouse_access.read', 'warehouse_access.request', 'account.password'],
};
const routePermissions: Record<string, string> = {
  'GET /api/v1/messages': 'messages.use',
  'GET /api/v1/messages/recipients': 'messages.use',
  'GET /api/v1/messages/status': 'messages.use',
  'GET /api/v1/messages/:id/receipts': 'messages.broadcast',
  'POST /api/v1/messages/direct': 'messages.use',
  'POST /api/v1/messages/broadcast': 'messages.broadcast',
  'PUT /api/v1/messages/:id/read': 'messages.use',
  'GET /api/v1/dashboard': 'dashboard.read',
  'GET /api/v1/help': 'dashboard.read',
  'GET /api/v1/brain/history': 'brain.history',
  'GET /api/v1/brain/history/:id': 'brain.history',
  'GET /api/v1/brain/status': 'dashboard.read',
  'GET /api/v1/brain/quotas': 'stock.read',
  'PUT /api/v1/brain/quotas': 'dashboard.manage',
  'GET /api/v1/agent/tools': 'dashboard.read',
  'POST /api/v1/agent/invoke': 'dashboard.read',
  'GET /api/v1/agent/reviews': 'catalog.manage',
  'POST /api/v1/agent/decide': 'catalog.manage',
  'POST /api/v1/brain/check': 'dashboard.manage',
  'GET /api/v1/brain/configuration': 'dashboard.manage',
  'PUT /api/v1/brain/configuration/remote': 'dashboard.manage',
  'PUT /api/v1/brain/configuration/local': 'dashboard.manage',
  'POST /api/v1/brain/configuration/reset': 'dashboard.manage',
  'POST /api/v1/brain/assist': 'stock.read',
  'GET /api/v1/dashboard/layout': 'dashboard.read',
  'GET /api/v1/dashboard/layout/editor': 'dashboard.manage',
  'GET /api/v1/dashboard/layout/history': 'dashboard.manage',
  'PUT /api/v1/dashboard/layout': 'dashboard.manage',
  'POST /api/v1/dashboard/layout/publish': 'dashboard.manage',
  'POST /api/v1/dashboard/layout/restore/:revisionId': 'dashboard.manage',
  'GET /api/v1/catalog': 'catalog.manage',
  'PUT /api/v1/admin/product-names': 'users.manage',
  'GET /api/v1/products': 'stock.read',
  'GET /api/v1/bridge/products/export': 'stock.read',
  'GET /api/v1/customers': 'orders.read',
  'POST /api/v1/customers': 'catalog.manage',
  'PATCH /api/v1/customers/:customerId': 'catalog.manage',
  'GET /api/v1/warehouses': 'stock.read',
  'GET /api/v1/locations': 'stock.read',
  'POST /api/v1/products': 'catalog.manage',
  'POST /api/v1/bridge/products/import/preview': 'catalog.manage',
  'POST /api/v1/bridge/products/import': 'catalog.manage',
  'PATCH /api/v1/products/:productId': 'catalog.manage',
  'POST /api/v1/products/:productId/purge': 'catalog.purge',
  'PUT /api/v1/inventory/note': 'catalog.manage',
  'PUT /api/v1/products/:productId/handling': 'catalog.manage',
  'GET /api/v1/products/:productId/suppliers': 'procurement.manage',
  'PUT /api/v1/products/:productId/suppliers': 'procurement.manage',
  'POST /api/v1/warehouses': 'locations.manage',
  'POST /api/v1/locations': 'locations.manage',
  'PATCH /api/v1/locations/:locationId': 'locations.manage',
  'GET /api/v1/suppliers': 'stock.read',
  'POST /api/v1/suppliers': 'procurement.manage',
  'GET /api/v1/purchase-orders': 'stock.read',
  'GET /api/v1/advance-shipment-notices': 'stock.read',
  'GET /api/v1/purchase-order-discrepancies': 'stock.read',
  'POST /api/v1/purchase-orders': 'procurement.manage',
  'GET /api/v1/warehouses/:warehouseId/reorder-schedule': 'procurement.manage',
  'PUT /api/v1/warehouses/:warehouseId/reorder-schedule': 'procurement.manage',
  'POST /api/v1/warehouses/:warehouseId/reorder-schedule/reject': 'procurement.manage',
  'POST /api/v1/purchase-orders/:purchaseOrderId/advance-shipment-notices': 'procurement.manage',
  'POST /api/v1/advance-shipment-notices/:noticeId/arrive': 'procurement.manage',
  'POST /api/v1/advance-shipment-notices/:noticeId/cancel': 'procurement.manage',
  'POST /api/v1/purchase-orders/:purchaseOrderId/lines/:lineId/discrepancies': 'stock.write',
  'POST /api/v1/purchase-orders/:purchaseOrderId/discrepancies/:discrepancyId/resolve': 'procurement.manage',
  'PATCH /api/v1/purchase-orders/:purchaseOrderId': 'procurement.manage',
  'POST /api/v1/purchase-orders/:purchaseOrderId/cancel': 'procurement.manage',
  'POST /api/v1/purchase-orders/:purchaseOrderId/lines/:lineId/receive': 'stock.write',
  'GET /api/v1/quality-inspections': 'stock.read',
  'GET /api/v1/putaway-tasks': 'stock.read',
  'POST /api/v1/putaway-tasks/:taskId/complete': 'stock.write',
  'POST /api/v1/quality-inspections/:inspectionId/inspect': 'quality.manage',
  'POST /api/v1/quality-inspections/:inspectionId/release': 'quality.manage',
  'POST /api/v1/quality-inspections/:inspectionId/dispose-rejected': 'quality.manage',
  'GET /api/v1/inventory': 'stock.read',
  'POST /api/v1/admin/inventory/projections/rebuild': 'inventory.reconcile',
  'GET /api/v1/cycle-count-adjustments': 'stock.read',
  'POST /api/v1/cycle-count-adjustments/:countId/decision': 'stock.adjust.approve',
  'GET /api/v1/orders': 'orders.read',
  'GET /api/v1/warehouses/:warehouseId/pick-assignees': 'orders.assign',
  'PATCH /api/v1/orders/:orderId/pick-task': 'orders.assign',
  'GET /api/v1/movements': 'stock.read',
  'GET /api/v1/reports/sales': 'orders.read',
  'GET /api/v1/reports/sales/export': 'orders.read',
  'GET /api/v1/reports/sales/journal': 'orders.read',
  'GET /api/v1/reports/valuation': 'procurement.manage',
  'GET /api/v1/reports/movements': 'stock.read',
  'GET /api/v1/reports/movements/export': 'stock.read',
  'GET /api/v1/reports/capacity': 'stock.read',
  'GET /api/v1/reports/capacity/export': 'stock.read',
  'GET /api/v1/reports/recall-trace': 'stock.read',
  'GET /api/v1/modules': 'stock.read',
  'GET /api/v1/modules/:moduleId/data': 'module.invoke',
  'PATCH /api/v1/modules/:moduleId/lifecycle': 'module.manage',
  'POST /api/v1/receipts': 'stock.write',
  'POST /api/v1/transfers': 'stock.write',
  'POST /api/v1/counts': 'stock.write',
  'POST /api/v1/orders': 'orders.write',
  'POST /api/v1/orders/:orderId/backorders/reserve': 'orders.write',
  'GET /api/v1/orders/:orderId/confirmation': 'orders.read',
  'POST /api/v1/orders/:orderId/confirmation': 'orders.write',
  'POST /api/v1/orders/:orderId/cancel': 'orders.write',
  'POST /api/v1/orders/:orderId/returns': 'orders.write',
  'POST /api/v1/orders/:orderId/pick': 'orders.ship',
  'POST /api/v1/orders/:orderId/packages': 'orders.ship',
  'POST /api/v1/orders/:orderId/packages/:packageId/void': 'orders.ship',
  'POST /api/v1/orders/:orderId/ship': 'orders.ship',
  'GET /api/v1/users': 'users.read',
  'GET /api/v1/admin/qr-login': 'users.manage',
  'PUT /api/v1/admin/qr-login': 'users.manage',
  'GET /api/v1/admin/tenants/provisioning': 'tenants.manage',
  'GET /api/v1/admin/workspace/reset-preview': 'workspace.reset',
  'POST /api/v1/admin/workspace/reset-authorize': 'workspace.reset',
  'POST /api/v1/admin/workspace/reset-prepare': 'workspace.reset',
  'POST /api/v1/admin/workspace/reset-commit': 'workspace.reset',
  'POST /api/v1/admin/workspace/reset-cancel': 'workspace.reset',
  'POST /api/v1/admin/tenants': 'tenants.manage',
  'POST /api/v1/users': 'users.manage',
  'PATCH /api/v1/users/:userId': 'users.manage',
  'POST /api/v1/users/:userId/password-reset': 'users.manage',
  'GET /api/v1/auth/sessions': 'account.password',
  'POST /api/v1/auth/sessions/revoke': 'account.password',
  'GET /api/v1/auth/authenticator': 'account.password',
  'POST /api/v1/auth/authenticator': 'account.password',
  'POST /api/v1/auth/recovery-code': 'account.password',
  'POST /api/v1/auth/password': 'account.password',
  'GET /api/v1/warehouse-access-requests': 'warehouse_access.read',
  'GET /api/v1/warehouse-access-requests/warehouses': 'warehouse_access.read',
  'POST /api/v1/warehouse-access-requests': 'warehouse_access.request',
  'POST /api/v1/warehouse-access-requests/:requestId/decision': 'warehouse_access.decide',
  'GET /api/v1/workflows': 'workflow.read',
  'POST /api/v1/workflows': 'workflow.manage',
  'PUT /api/v1/workflows/:workflowId': 'workflow.manage',
  'POST /api/v1/workflows/:workflowId/archive': 'workflow.manage',
  'POST /api/v1/workflows/dry-run': 'workflow.manage',
  'POST /api/v1/workflows/dry-run/sample': 'workflow.manage',
  'GET /api/v1/workflow-runs': 'workflow.read',
  'GET /api/v1/workflow-approvals': 'workflow.approve',
  'POST /api/v1/workflow-approvals/:approvalId': 'workflow.approve',
  'POST /api/v1/workflow-email-drafts/:draftId/rewrite': 'workflow.manage',
  'POST /api/v1/workflow-email-drafts/:draftId/decision': 'workflow.manage',
  'GET /api/v1/workflow-email-drafts': 'workflow.manage',
  'GET /api/v1/workflow-notifications': 'workflow.read',
  'GET /api/v1/outbox/dead-letters': 'outbox.manage',
  'POST /api/v1/outbox/dead-letters/:eventId/replay': 'outbox.manage',
  'GET /api/v1/background-jobs/dead-letters': 'outbox.manage',
  'POST /api/v1/background-jobs/dead-letters/:jobId/replay': 'outbox.manage',
  'GET /api/v1/bridge/connector-runs/dead-letters': 'bridge.manage',
  'GET /api/v1/bridge/connector-runs/outcome-unknown': 'bridge.manage',
  'POST /api/v1/bridge/connector-runs/dead-letters/:runId/replay': 'bridge.manage',
  'GET /api/v1/bridge/connector-staging/batches': 'bridge.manage',
  'GET /api/v1/bridge/connector-staging/batches/:batchId/rows': 'bridge.manage',
  'POST /api/v1/bridge/connector-staging/batches/:batchId/preview': 'bridge.manage',
  'POST /api/v1/bridge/connector-staging/batches/:batchId/commit': 'bridge.manage',
};
const publicRoutes = new Set([
  'GET /api/v1/health',
  'GET /api/v1/auth/status',
  'POST /api/v1/auth/bootstrap',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/qr/start',
  'POST /api/v1/auth/qr/desktop',
  'POST /api/v1/auth/recover',
]);
const sessionRoutes = new Set(['GET /api/v1/auth/me','POST /api/v1/auth/logout',
  'POST /api/v1/auth/qr/inspect','POST /api/v1/auth/qr/approve']);
const offlineRoutes = new Set([
  'POST /api/v1/bridge/connector-runs/dead-letters/:runId/replay',
  'POST /api/v1/counts',
  'POST /api/v1/orders/:orderId/pick',
  'POST /api/v1/purchase-orders/:purchaseOrderId/lines/:lineId/receive',
  'POST /api/v1/putaway-tasks/:taskId/complete',
]);

export function apiAccessCatalog() {
  const permissions=new Map<string,string>();
  const add=(route:string,permission:string)=>{
    if (permissions.has(route)) throw new Error('Duplicate API access policy for '+route);
    permissions.set(route,permission);
  };
  for (const route of publicRoutes) add(route,'public');
  for (const route of sessionRoutes) add(route,'session');
  for (const [route,permission] of Object.entries(routePermissions)) add(route,permission);
  return {cookie:SESSION_COOKIE,routes:new Map([...permissions].map(([route,permission])=>[route,{
    generationBound:offlineRoutes.has(route),
    permission,roles:roles.filter(role=>permission==='session' || (permission!=='public' && can(role,permission))),
  }]))};
}
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TENANT_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$';
const PASSWORD_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32).toString('hex'));

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

function safeTokenEqual(left: string, right: string): boolean {
  const leftHash = createHash('sha256').update(left).digest();
  const rightHash = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const digest = scryptSync(password, salt, 64, PASSWORD_OPTIONS);
  return ['scrypt', '32768', '8', '1', salt.toString('base64url'), digest.toString('base64url')].join('$');
}

function verifyPassword(password: string, encoded: string): boolean {
  const [scheme, nValue, rValue, pValue, saltValue, hashValue] = encoded.split('$');
  if (scheme !== 'scrypt' || !nValue || !rValue || !pValue || !saltValue || !hashValue) return false;
  const N = Number(nValue);
  const r = Number(rValue);
  const p = Number(pValue);
  const expected = Buffer.from(hashValue, 'base64url');
  if (!Number.isInteger(N) || N < 16_384 || N > 65_536 || r !== 8 || p !== 1 || expected.length !== 64) return false;
  const actual = scryptSync(password, Buffer.from(saltValue, 'base64url'), expected.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(expected, actual);
}

function publicUser(user: AuthUserRecord) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const values = header.split(';').map((part) => part.trim()).filter((part) => part.startsWith(name + '='));
  if (values.length !== 1) return undefined;
  return values[0]?.slice(name.length + 1);
}

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string, secureCookies: boolean): void {
  const secure = secureCookies || request.protocol === 'https' ? '; Secure' : '';
  reply.header('Set-Cookie',
    SESSION_COOKIE + '=' + token + '; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=43200' + secure);
}

function setClearedSessionCookie(request: FastifyRequest, reply: FastifyReply, secureCookies: boolean): void {
  const secure = secureCookies || request.protocol === 'https' ? '; Secure' : '';
  reply.header('Set-Cookie',
    SESSION_COOKIE + '=; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=0' + secure);
}

function loginThrottleScopes(ip: string, username: string): LoginThrottleScope[] {
  const hash = (scope: string, value: string) => createHash('sha256')
    .update(`squirrel/login-rate-limit/v1\0${scope}\0${value}`)
    .digest('hex');
  return [
    { scope: 'account', keyHash: hash('account', `${ip}\0${username}`) },
    { scope: 'network', keyHash: hash('network', ip) },
  ];
}

function newRecoveryCode() {
  return randomBytes(24).toString('hex').toUpperCase().match(/.{8}/g)!.join('-');
}

function recoveryDigest(code: string) {
  return createHash('sha256').update('squirrel:recovery:v1:' + code.replace(/[\s-]/g, '').toUpperCase()).digest('hex');
}

function sessionHandle(id: string) {
  return createHash('sha256').update('squirrel:session-display:' + id).digest('hex');
}

function clientLabel(agent = '') {
  const browser = /Edg(?:A|iOS)?\//.test(agent) ? 'Edge' : /Firefox\/|FxiOS\//.test(agent) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS'
    : /Windows/.test(agent) ? 'Windows' : /Macintosh/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return [browser, system].filter(Boolean).join(' · ') || null;
}

async function createSession(transaction: AuthTransaction, user: AuthUserRecord, action: string, agent?: string) {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + SESSION_TTL_MS).toISOString();
  const sessionId = randomUUID();

  await transaction.deleteExpiredSessions(createdAt.toISOString());
  await transaction.insertSession({
    id: sessionId,
    clientLabel: clientLabel(agent),
    userId: user.id,
    sessionTokenHash: createHash('sha256').update(token).digest('hex'),
    csrfToken,
    createdAt: createdAt.toISOString(),
    expiresAt,
  });
  await transaction.recordAudit({
    actorId: user.id, action, resourceType: 'user', resourceId: user.id, details: {},
    occurredAt: createdAt.toISOString(),
  });
  const generation=await transaction.resetGeneration();
  return { token, result: { user: { ...publicUser(user), ...(generation ? {generation} : {}) }, csrfToken, expiresAt } };
}

function can(role: UserRole, permission: string): boolean {
  const grants = rolePermissions[role];
  return grants.includes('*') || grants.includes(permission);
}

export function hasPermission(role: UserRole, permission: string): boolean {
  return can(role, permission);
}

export function principalFor(request: FastifyRequest): AuthPrincipal {
  if (!request.squirrelPrincipal) throw new DomainError('UNAUTHENTICATED', 'Sign in to continue.', 401);
  return request.squirrelPrincipal;
}

async function replaceWarehouseGrants(
  transaction: AuthTransaction,
  userId: string,
  grants: AuthWarehouseGrant[],
  updatedAt: string,
): Promise<void> {
  const seen = new Set<string>();
  const warehouseIds = new Set(await transaction.listWarehouseIds());
  for (const grant of grants) {
    if (seen.has(grant.warehouseId)) throw new DomainError('DUPLICATE_WAREHOUSE_GRANT', 'A warehouse can only have one access level per account.', 400);
    if (!warehouseIds.has(grant.warehouseId)) throw new DomainError('WAREHOUSE_NOT_FOUND', 'A selected warehouse was not found.', 404);
    seen.add(grant.warehouseId);
  }
  await transaction.replaceUserWarehouseGrants(userId, grants, updatedAt);
}

// Bound work before parsing credentials or querying a tenant. The database separately
// enforces persistent failed-attempt limits across processes, accounts and addresses.
function loginRequestLimit() {
  const windows=new Map<string,{until:number;count:number}>();
  return async (request:FastifyRequest,reply:FastifyReply)=>{
    const now=performance.now();
    // Fixed expiries keep entries in insertion order. Cleanup is amortized O(1).
    for(const [key,bucket] of windows){
      if(bucket.until>now)break;
      windows.delete(key);
    }
    const address=createHash('sha256').update(request.squirrelClientAddress).digest('hex');
    let bucket=windows.get(address);
    if(!bucket && windows.size<4096){
      bucket={until:now+60_000,count:0};
      windows.set(address,bucket);
    }
    if(!bucket || ++bucket.count>60){
      reply.header('Retry-After',bucket?Math.ceil((bucket.until-now)/1000):60);
      throw new DomainError('LOGIN_RATE_LIMITED','Too many sign-in attempts. Try again later.',429);
    }
  };
}

export function registerAuth(
  app: FastifyInstance,
  repository: AuthRepository,
  options: { tenantId: string; resetPreview?:(tenantId:string)=>Promise<ResetPreview>; totpKeyHex?: string; mfaPolicy?: string; proxyPeers?: ReadonlySet<string>; warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>; allowedHostnames?: readonly string[]; allowedOrigins?: readonly string[]; bootstrapToken?: string; bootstrapTokenRequired?: boolean; secureCookies?: boolean },
): void {
  const { tenantId } = options;
  const key = totpKey(options.totpKeyHex);
  const policy = options.mfaPolicy ?? 'optional';
  if (!['optional','admin','all'].includes(policy)) throw new Error('Invalid SQUIRREL_MFA_POLICY. Choose optional, admin or all.');
  if (policy !== 'optional' && !key) throw new Error('Mandatory MFA requires SQUIRREL_TOTP_KEY.');
  const required = (role: UserRole) => policy === 'all' || (policy === 'admin' && role === 'admin');
  const binding = (user: AuthUserRecord) => 'enroll:' + createHash('sha256').update(user.passwordHash).digest('hex');
  const enrollment = (tenantId: string, user: AuthUserRecord) => {
    if (!key) throw new DomainError('TOTP_UNAVAILABLE','Authenticator key unavailable.',503);
    const seed = randomBytes(20);
    return { enrollment: {secret:base32(seed),proof:sealTotp(key,seed,{tenantId,id:user.id},binding(user))} };
  };
  const bootstrapTokenConfigured = typeof options.bootstrapToken === 'string' && options.bootstrapToken.length > 0;
  const bootstrapTokenRequired = options.bootstrapTokenRequired === true || bootstrapTokenConfigured;

  const peers = options.proxyPeers ?? new Set<string>();
  // Only use after resolveClientAddress has verified the proxy peer and public origin.
  const qrTransportAllowed=(request:FastifyRequest)=>request.protocol==='https'
    || (peers.size>0 && options.secureCookies===true) || isLoopbackRequestHost(request);
  app.decorateRequest('squirrelClientAddress', '');
  app.decorateRequest('squirrelPrincipal', null);
  app.decorateRequest('squirrelCsrfToken', null);
  app.decorateRequest('squirrelExpiresAt', null);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    assertRequestOrigin(request, options.allowedHostnames ?? ['localhost', '127.0.0.1', '::1'], options.allowedOrigins ?? []);
    request.squirrelClientAddress = resolveClientAddress(request,peers,options.allowedOrigins ?? []);
    if (request.routeOptions.config?.squirrelWebAsset && (request.method === 'GET' || request.method === 'HEAD')) {
      if (/^\/api(?:[/?]|$)/i.test(request.url)) {
        throw new DomainError('NOT_FOUND', 'Route not found.', 404);
      }
      return;
    }
    const route = request.routeOptions.url ?? request.url.split('?')[0] ?? '';
    const routeKey = request.method.toUpperCase() + ' ' + route;
    if(route.startsWith('/api/v1/auth/qr/') && !qrTransportAllowed(request))
      throw new DomainError('QR_HTTPS_REQUIRED','Use HTTPS for QR sign-in outside localhost.',403);
    if (publicRoutes.has(routeKey)) return;

    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token || !SESSION_TOKEN_PATTERN.test(token)) {
      throw new DomainError('UNAUTHENTICATED', 'Sign in to continue.', 401);
    }

    const session = await repository.loadSession(
      createHash('sha256').update(token).digest('hex'), new Date().toISOString(),
    );
    if (!session) throw new DomainError('UNAUTHENTICATED', 'Sign in to continue.', 401);

    const role = session.role;
    if (required(role) && !session.hasAuthenticator && routeKey !== 'POST /api/v1/auth/logout') {
      throw new DomainError('MFA_ENROLLMENT_REQUIRED','Sign in again to set up your authenticator.',401);
    }
    if (!roles.includes(role)) throw new DomainError('FORBIDDEN', 'This account has no supported role.', 403);
    request.squirrelPrincipal = {
      id: session.id,
      tenantId: session.tenantId,
      username: session.username,
      displayName: session.displayName,
      role,
      sessionId: session.sessionId,
    };
    request.squirrelCsrfToken = session.csrfToken;
    request.squirrelExpiresAt = session.expiresAt;

    if (!sessionRoutes.has(routeKey)) {
      const requiredPermission = routePermissions[routeKey];
      if (!requiredPermission || !can(role, requiredPermission)) {
        throw new DomainError('FORBIDDEN', 'Your role cannot perform this action.', 403);
      }
    }

    const csrf = request.headers['x-csrf-token'];
    if ((request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') || csrf !== undefined) {
      if (typeof csrf !== 'string' || !safeTokenEqual(csrf, session.csrfToken)) {
        throw new DomainError('CSRF_INVALID', 'Refresh your session before submitting this action.', 403);
      }
    }
    if (offlineRoutes.has(routeKey)) {
      const generation=await repository.transaction(session.tenantId,tx=>tx.resetGeneration());
      const supplied=request.headers['x-squirrel-generation'] ?? '0';
      if (supplied!==String(generation)) {
        throw new DomainError('OFFLINE_GENERATION_CHANGED','Workspace changed. Discard old offline work and sign in again.',409);
      }
    }
  });

  const resolveTenantId = async (requestedTenantId?: string): Promise<string> => {
    const selectedTenantId = requestedTenantId?.trim() || tenantId;
    const tenant = await repository.findTenant(selectedTenantId);
    if (!tenant) throw new DomainError('TENANT_NOT_FOUND', 'That workspace was not found.', 404);
    return tenant.id;
  };

  app.get<{ Querystring: { tenantId?: string } }>('/api/v1/auth/status', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      tenantId: { type: 'string', minLength: 1, maxLength: 80, pattern: TENANT_ID_PATTERN },
    } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const selectedTenantId = await resolveTenantId(request.query.tenantId);
    const bootstrapRequired = await repository.countUsers(selectedTenantId) === 0;
    const {sampleDataDefault,resetSetupRequired}=bootstrapRequired
      ? await repository.transaction(selectedTenantId, async transaction=>({
        sampleDataDefault:await transaction.setupDefault(),resetSetupRequired:await transaction.resetGeneration()!==0,
      })) : {sampleDataDefault:null,resetSetupRequired:false};
    return {
      tenantId: selectedTenantId,
      bootstrapRequired,
      ...(!bootstrapRequired && (!qrTransportAllowed(request)
        || !await repository.transaction(selectedTenantId,async tx=>(await tx.qrPolicy()).enabled))
        ? {qrLoginEnabled:false} : {}),
      ...(sampleDataDefault === null ? {} : { sampleDataDefault }),
      bootstrapTokenRequired:bootstrapTokenRequired || resetSetupRequired,
      ...(resetSetupRequired?{resetSetupRequired:true}:{}),
    };
  });

  app.post<{ Body: { tenantId?: string; username: string; displayName: string; password: string; sampleData?: boolean; bootstrapToken?: string } }>('/api/v1/auth/bootstrap', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['username', 'displayName', 'password'], properties: {
      tenantId: { type: 'string', minLength: 1, maxLength: 80, pattern: TENANT_ID_PATTERN },
      username: { type: 'string', pattern: '^[A-Za-z0-9._-]{3,48}$' },
      displayName: { type: 'string', minLength: 1, maxLength: 120 },
      password: { type: 'string', minLength: 12, maxLength: 128 },
      sampleData: { type: 'boolean' },
      bootstrapToken: { type: 'string', minLength: 32, maxLength: 256 },
    } } },
  }, async (request, reply) => {
    if (!hasLoopbackRequestHost(request)) {
      throw new DomainError('BOOTSTRAP_LOCAL_ONLY', 'First-admin setup is available only on the local demo listener.', 403);
    }
    const selectedTenantId = await resolveTenantId(request.body.tenantId);
    const created = await repository.transaction(selectedTenantId, async (transaction) => {
      const users=await transaction.countUsers();
      const generation=await transaction.resetGeneration();
      const supplied=request.body.bootstrapToken??'';
      if(generation!==0) {
        if(users===0 && (!/^[a-f0-9]{64}$/.test(supplied) ||
          !await transaction.consumeResetSetup(generation,resetSetupDigest(selectedTenantId,generation,supplied)))) {
          throw new DomainError('RESET_SETUP_CODE_INVALID','Use a current one-time setup code from the operator.',403);
        }
      } else if(bootstrapTokenRequired) {
        const configured=options.bootstrapToken??'';
        if(Buffer.byteLength(configured)<32 || !safeTokenEqual(supplied,configured))
          throw new DomainError('BOOTSTRAP_TOKEN_INVALID','A valid bootstrap token is required for first-admin setup.',403);
      } else if(!isLoopbackRequestHost(request)) {
        throw new DomainError('BOOTSTRAP_LOCAL_ONLY','First-admin setup is available only on the local demo listener.',403);
      }
      if (users !== 0) {
        throw new DomainError('BOOTSTRAP_COMPLETE', 'The initial account has already been created.', 409);
      }
      const id = randomUUID();
      const username = normalizeUsername(request.body.username);
      const user: AuthUserRecord = {
        id, username, usernameKey: username, displayName: request.body.displayName.trim(),
        passwordHash: hashPassword(request.body.password), role: 'admin', active: true,
        createdAt: new Date().toISOString(),
      };
      const defaultSamples = await transaction.setupDefault();
      if (defaultSamples === null && (generation!==0 || request.body.sampleData === true)) {
        throw new DomainError('SETUP_NOT_EMPTY', 'Sample data requires a new, empty workspace.', 409);
      }
      await transaction.insertUser(user);
      if (defaultSamples !== null) {
        const samples = request.body.sampleData ?? defaultSamples;
        await transaction.finishSetup(id,user.createdAt,samples);
        await transaction.recordAudit({actorId:id,action:'setup.initial_data',resourceType:'tenant',resourceId:selectedTenantId,
          details:{sampleData:samples},occurredAt:user.createdAt});
      }
      if (required(user.role)) {
        await transaction.recordAudit({actorId:id,action:'auth.bootstrap',resourceType:'user',resourceId:id,
          details:{enrollmentRequired:true},occurredAt:user.createdAt});
        return enrollment(selectedTenantId,user);
      }
      return createSession(transaction, user, 'auth.bootstrap', request.headers['user-agent']);
    });
    if ('enrollment' in created) return reply.code(202).send(created);
    setSessionCookie(request, reply, created.token, options.secureCookies === true);
    reply.header('Cache-Control', 'no-store');
    return reply.code(201).send(created.result);
  });

  app.post<{ Body: { tenantId?: string; username: string; password: string; otp?: string; enrollmentProof?: string } }>('/api/v1/auth/login', {
    bodyLimit:4096,
    onRequest:loginRequestLimit(),
    schema: { body: { type: 'object', additionalProperties: false, required: ['username', 'password'], properties: {
      tenantId: { type: 'string', minLength: 1, maxLength: 80, pattern: TENANT_ID_PATTERN },
      username: { type: 'string', minLength: 3, maxLength: 48 },
      password: { type: 'string', minLength: 1, maxLength: 128 },
      enrollmentProof: { type:'string',minLength:1,maxLength:128 },
      otp: { type: 'string', pattern: '^[0-9]{6}$', maxLength: 6 },
    } } },
  }, async (request, reply) => {
    const selectedTenantId = await resolveTenantId(request.body.tenantId);
    const username = normalizeUsername(request.body.username);
    const throttleScopes = loginThrottleScopes(request.squirrelClientAddress, username);
    throttleScopes.push(loginThrottleScopes('password-global',username)[0]!);
    const otpScope = loginThrottleScopes('totp-global', username)[0]!;
    const scopes = [...throttleScopes,otpScope];
    const user = await repository.findUserByUsername(selectedTenantId, username);
    const storedHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
    const created = await repository.transaction(selectedTenantId, async (transaction) => {
      const now = await transaction.lockLoginWindow(scopes,LOGIN_FAILURE_WINDOW_MS,LOGIN_FAILURE_LIMIT);
      if (now === null) throw new DomainError('LOGIN_RATE_LIMITED','Too many sign-in attempts. Try again later.',429);
      const passwordMatches = verifyPassword(request.body.password, storedHash);
      if (!user || !user.active || !passwordMatches) {
        await transaction.recordFailedLogin(throttleScopes,now,LOGIN_FAILURE_WINDOW_MS,LOGIN_FAILURE_RETENTION_MS,LOGIN_FAILURE_LIMIT);
        // Return a failure so that the transaction commits the counters.
        return 'invalid-password' as const;
      }
      // Recheck the account after waiting for any concurrent attempt or password reset.
      const current = await transaction.findUserById(user.id);
      if (!current?.active || current.passwordHash !== storedHash || current.usernameKey !== user.usernameKey) {
        throw new DomainError('AUTH_FAILED', 'Username or password is incorrect.', 401);
      }
      const factor = await transaction.authenticator(current.id);
      const proof = request.body.enrollmentProof;
      if (proof && (factor || !required(current.role))) throw new DomainError('TOTP_SETUP_EXPIRED','Restart sign-in.',400);
      if (!factor && required(current.role) && !proof) return enrollment(selectedTenantId,current);
      if (factor || proof) {
        const subject = {tenantId:selectedTenantId,id:current.id};
        const seed = factor ? openTotp(key,factor.secret,subject) : openTotp(key,proof!,subject,binding(current));
        if (!request.body.otp) throw new DomainError('TOTP_REQUIRED', 'Enter your authenticator code.', 401);
        const step = matchTotp(seed, request.body.otp, factor?.step ?? -1);
        if (step === null) {
          await transaction.recordFailedLogin(scopes, now, LOGIN_FAILURE_WINDOW_MS, LOGIN_FAILURE_RETENTION_MS, LOGIN_FAILURE_LIMIT);
          return null;
        }
        await transaction.setAuthenticator(current.id, { secret:factor?.secret ?? sealTotp(key!,seed,subject), step });
        if (!factor) {
          await transaction.revokeUserSessions(current.id,new Date().toISOString());
          await transaction.recordAudit({actorId:current.id,action:'auth.totp_enable',resourceType:'user',resourceId:current.id,
            details:{mandatory:true},occurredAt:new Date().toISOString()});
        }
      }
      await transaction.clearLoginRateLimits(scopes);
      return createSession(transaction, current, 'auth.login', request.headers['user-agent']);
    });
    if (created === 'invalid-password') throw new DomainError('AUTH_FAILED', 'Username or password is incorrect.', 401);
    if (!created) throw new DomainError('TOTP_INVALID', 'Use a fresh authenticator code.', 401);
    if ('enrollment' in created) return reply.code(202).send(created);
    setSessionCookie(request, reply, created.token, options.secureCookies === true);
    reply.header('Cache-Control', 'no-store');
    return reply.send(created.result);
  });

  const qr = new QrLogins();
  app.get('/api/v1/admin/qr-login', async request =>
    repository.transaction(principalFor(request).tenantId,tx=>tx.qrPolicy()));
  app.put<{Body:{enabled:boolean;revision:string}}>('/api/v1/admin/qr-login',{
    schema:{body:{type:'object',additionalProperties:false,required:['enabled','revision'],properties:{
      enabled:{type:'boolean'},revision:{type:'string',minLength:1,maxLength:36},
    }}},
  },async request=>{
    const actor=principalFor(request);
    return repository.transaction(actor.tenantId,async tx=>{
      const current=await tx.qrPolicy(true);
      const admin=await tx.findUserById(actor.id);
      if(!admin?.active || admin.role!=='admin')throw new DomainError('FORBIDDEN','Administrator access required.',403);
      if(current.revision!==request.body.revision)throw new DomainError('QR_POLICY_CHANGED','Reload the QR sign-in settings.',409);
      const {enabled}=request.body;
      if(current.enabled===enabled)return current;
      const revision=randomUUID();
      await tx.saveQrPolicy(enabled,revision);
      await tx.recordAudit({actorId:actor.id,action:'auth.qr_login_setting',resourceType:'tenant',resourceId:actor.tenantId,
        details:{before:current.enabled,enabled},occurredAt:new Date().toISOString()});
      return {enabled,revision};
    });
  });
  const pairingRevision=async(tx:AuthTransaction,lock=false)=>{
    const policy=await tx.qrPolicy(lock);
    if(!policy.enabled)return qrUnavailable();
    return (await tx.resetGeneration())+':'+policy.revision;
  };
  const qrId = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$', maxLength: 43 };
  // Delayed cancellation must never clear a newer pairing in the same browser.
  const qrCookie = (id:string) => 'squirrel_qr_'+createHash('sha256').update(id).digest('hex').slice(0,32);
  function setPairingCookie(request:FastifyRequest,reply:FastifyReply,name:string,value:string){
    const secure = options.secureCookies || request.protocol === 'https' ? '; Secure' : '';
    reply.header('Set-Cookie',name+'='+value+'; HttpOnly; SameSite=Strict; Path=/api/v1/auth/qr; Max-Age='+(value?'90':'0')+secure);
  }
  app.post<{Body:{tenantId:string}}>('/api/v1/auth/qr/start', {
    onRequest:loginRequestLimit(),
    schema: { body: { type:'object', additionalProperties:false, required:['tenantId'],
      properties:{tenantId:{type:'string',pattern:TENANT_ID_PATTERN,maxLength:80}} } },
  }, async (request,reply) => {
    const previous = new Map<string,string>();
    for(const part of request.headers.cookie?.split(';')??[]){
      const match=/^(squirrel_qr_[a-f0-9]{32})=([A-Za-z0-9_-]{43})$/.exec(part.trim());
      if(!match)continue;
      if(previous.has(match[1]!)||previous.size>=8)return qrUnavailable();
      previous.set(match[1]!,match[2]!);
    }
    const workspace=await resolveTenantId(request.body.tenantId);
    const revision=await repository.transaction(workspace,tx=>pairingRevision(tx));
    const {secret,...data} = qr.start(workspace,request.squirrelClientAddress,
      clientLabel(request.headers['user-agent']),[...previous.values()],revision);
    for(const name of previous.keys())setPairingCookie(request,reply,name,'');
    setPairingCookie(request,reply,qrCookie(data.id),secret);
    return data;
  });
  app.post<{Body:{id:string}}>('/api/v1/auth/qr/inspect', {
    schema:{body:{type:'object',additionalProperties:false,required:['id'],properties:{id:qrId}}},
  }, async request => {
    const workspace=principalFor(request).tenantId;
    return qr.phone(request.body.id,workspace,await repository.transaction(workspace,tx=>pairingRevision(tx)));
  });
  app.post<{Body:{id:string;code:string}}>('/api/v1/auth/qr/approve', {
    schema:{body:{type:'object',additionalProperties:false,required:['id','code'],
      properties:{id:qrId,code:{type:'string',pattern:'^[0-9]{6}$',maxLength:6}}}},
  }, async request => {
    const user = principalFor(request);
    qr.approve(request.body.id,user.tenantId,request.body.code,
      {userId:user.id,sessionId:user.sessionId,username:user.username},
      await repository.transaction(user.tenantId,tx=>pairingRevision(tx)));
    return {status:'approved'};
  });
  app.post<{Body:{id:string;action:'poll'|'cancel'|'finish'}}>('/api/v1/auth/qr/desktop', {
    bodyLimit:4096,
    schema:{body:{type:'object',additionalProperties:false,required:['id','action'],
      properties:{id:qrId,action:{type:'string',enum:['poll','cancel','finish']}}}},
  }, async (request,reply) => {
    const {id,action} = request.body;
    const name=qrCookie(id);
    const entry = qr.desktop(id,readCookie(request.headers.cookie,name),action);
    if (action === 'cancel') {
      setPairingCookie(request,reply,name,'');
      return {status:'cancelled'};
    }
    const source = entry.approval;
    if (action === 'poll') {
      if(await repository.transaction(entry.tenant,tx=>pairingRevision(tx))!==entry.revision)return qrUnavailable();
      return source ? {status:'approved',username:source.username} : {status:'pending'};
    }
    if (!source) return qrUnavailable();
    const created = await repository.transaction(entry.tenant,async tx => {
      // Share the tenant lock with policy changes, even when no settings row exists yet.
      if(await pairingRevision(tx,true)!==entry.revision)return qrUnavailable();
      const current = await tx.findUserById(source.userId);
      if (!current?.active || current.username !== source.username) return qrUnavailable();
      const sessions = await tx.activeSessions(current.id,new Date().toISOString(),true);
      if (!sessions.some(s => s.id === source.sessionId && Date.parse(s.expiresAt) > Date.now())
          || entry.expires <= Date.now()) return qrUnavailable();
      return createSession(tx,current,'auth.qr_login',request.headers['user-agent']);
    }).finally(()=>setPairingCookie(request,reply,name,''));
    setSessionCookie(request,reply,created.token,options.secureCookies === true);
    return created.result;
  });

  app.get('/api/v1/auth/me', async (request) => {
    const principal = principalFor(request);
    const generation=await repository.transaction(principal.tenantId,tx=>tx.resetGeneration());
    return {
      user: { id: principal.id, username: principal.username, displayName: principal.displayName, role: principal.role,
        ...(generation ? {generation} : {}) },
      tenantId: principal.tenantId,
      csrfToken: request.squirrelCsrfToken,
      expiresAt: request.squirrelExpiresAt,
    };
  });

  const checkRecoveryLimit = async (tx: AuthTransaction, ip: string, username: string, action: string) => {
    const scopes = loginThrottleScopes(action + ':' + ip, username);
    const [account] = loginThrottleScopes(action + ':all', username);
    if (account) scopes.push(account);
    const admitted = await tx.lockLoginWindow(scopes,LOGIN_FAILURE_WINDOW_MS,LOGIN_FAILURE_LIMIT);
    if (admitted === null) {
      throw new DomainError('RECOVERY_RATE_LIMITED', 'Too many attempts. Try again later.', 429);
    }
    return {scopes,fail:()=>tx.recordFailedLogin(scopes,admitted,LOGIN_FAILURE_WINDOW_MS,LOGIN_FAILURE_RETENTION_MS,LOGIN_FAILURE_LIMIT)};
  };

  const resetPreview=options.resetPreview;
  if(resetPreview) {
    const prepare=maintenanceChannel();
    const readPreview=async (actor:AuthPrincipal)=>{
      const workspace=await repository.findTenant(actor.tenantId);
      if(!workspace) throw new DomainError('TENANT_NOT_FOUND','Workspace unavailable.',404);
      const view=await resetPreview(actor.tenantId);
      return {name:workspace.name,...view};
    };
    app.get('/api/v1/admin/workspace/reset-preview',async request=>{
      const actor=principalFor(request);
      const view=await readPreview(actor);
      if(view.status!=='preview_only') return {...view,previewId:null};
      const generation=await repository.transaction(actor.tenantId,tx=>tx.resetGeneration());
      return {...view,previewId:previewId(actor,generation,view.name,view),canPrepare:!!prepare};
    });

    app.post<{Body:{currentPassword:string;otp?:string;previewId:string}}>(
      '/api/v1/admin/workspace/reset-authorize',{
        schema:{body:{type:'object',additionalProperties:false,required:['currentPassword','previewId'],properties:{
          currentPassword:{type:'string',minLength:1,maxLength:128},
          otp:{type:'string',pattern:'^[0-9]{6}$',maxLength:6},
          previewId:{type:'string',pattern:'^[a-f0-9]{64}$',maxLength:64},
        }}},
      },async request=>{
        const actor=principalFor(request);
        const view=await readPreview(actor);
        const grant=await repository.transaction(actor.tenantId,async tx=>{
          const generation=await tx.resetGeneration();
          const expected=previewId(actor,generation,view.name,view);
          if(!expected || !safeTokenEqual(request.body.previewId,expected))
            throw new DomainError('RESET_PREVIEW_STALE','Refresh the workspace preview.',409);
          const {fail,scopes}=await checkRecoveryLimit(tx,request.squirrelClientAddress,actor.username,'workspace-reset');
          const current=await tx.findUserById(actor.id);
          if(!current?.active || current.role!=='admin')
            throw new DomainError('FORBIDDEN','Administrator required.',403);
          if(!verifyPassword(request.body.currentPassword,current.passwordHash)) {
            await fail();
            return null;
          }
          const factor=await tx.authenticator(actor.id);
          if(factor) {
            const seed=openTotp(key,factor.secret,actor);
            const step=matchTotp(seed,request.body.otp??'',factor.step);
            seed.fill(0);
            if(step===null) {
              await fail();
              return null;
            }
            await tx.setAuthenticator(actor.id,{secret:factor.secret,step});
          } else if(required(current.role)) {
            throw new DomainError('MFA_REQUIRED','Set up your authenticator first.',403);
          }
          await tx.clearLoginRateLimits(scopes);
          const scope=preparationScope(actor,generation,view.name,view);
          if(!scope) throw new DomainError('RESET_PREVIEW_STALE','Refresh the workspace preview.',409);
          return issueResetGrant(tx,actor,generation,scope);
        });
        if(!grant) throw new DomainError('RESET_AUTH_INVALID','Check your password and use a fresh authenticator code.',403);
        return grant;
      });

    app.post<{Body:{proof:string}}>('/api/v1/admin/workspace/reset-prepare',{
      schema:{body:{type:'object',additionalProperties:false,required:['proof'],
        properties:{proof:{type:'string',pattern:resetProofPattern,maxLength:143}}}},
    },async request=>{
      if(!prepare) throw new DomainError('RESET_MAINTENANCE_DISABLED','Maintenance service is disabled.',503);
      return prepare(principalFor(request),request.body.proof);
    });

    app.post<{Body:ResetConfirmation & {proof:string}}>('/api/v1/admin/workspace/reset-commit',{
      schema:{body:{type:'object',additionalProperties:false,required:['proof','operationId','digest','typedTenant','acceptLoss'],
        properties:{proof:{type:'string',pattern:resetProofPattern,maxLength:143},
          operationId:{type:'string',pattern:'^[a-f0-9]{64}$'},digest:{type:'string',pattern:'^[a-f0-9]{64}$'},
          typedTenant:{type:'string',minLength:1,maxLength:80},acceptLoss:{const:true}}}},
    },async (request,reply)=>{
      if(!prepare) throw new DomainError('RESET_MAINTENANCE_DISABLED','Maintenance service is disabled.',503);
      const actor=principalFor(request);
      const {proof,...confirmation}=request.body;
      if(confirmation.typedTenant!==actor.tenantId || confirmation.acceptLoss!==true)
        throw new DomainError('RESET_CONFIRMATION_INVALID','Confirm the exact workspace ID.',400);
      const result=await prepare(actor,proof,confirmation);
      reply.header('Cache-Control','no-store');
      return result;
    });

    app.post<{Body:{proof:string}}>('/api/v1/admin/workspace/reset-cancel',{
      schema:{body:{type:'object',additionalProperties:false,required:['proof'],
        properties:{proof:{type:'string',pattern:resetProofPattern,maxLength:143}}}},
    },async request=>{
      const actor=principalFor(request);
      const cancelled=await repository.transaction(actor.tenantId,async tx=>{
        if(!await consumeResetGrant(tx,actor,request.body.proof)) return false;
        await tx.recordAudit({actorId:actor.id,action:'workspace.reset_cancelled',resourceType:'workspace',
          resourceId:actor.tenantId,occurredAt:new Date().toISOString()});
        return true;
      });
      if(!cancelled) throw new DomainError('RESET_GRANT_INVALID','Confirmation expired or unavailable.',409);
      return {cancelled:true};
    });
  }

  app.get('/api/v1/auth/authenticator', async (request, reply) => {
    const actor = principalFor(request);
    reply.header('Cache-Control', 'no-store');
    const enabled = await repository.transaction(actor.tenantId, async tx => !!await tx.authenticator(actor.id));
    return { enabled, configured: !!key, ...(required(actor.role) ? {required:true} : {}) };
  });

  app.post<{ Body: { currentPassword: string; action: 'begin' | 'enable' | 'disable'; otp?: string; proof?: string } }>(
    '/api/v1/auth/authenticator', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['currentPassword', 'action'],
      properties: { currentPassword: { type: 'string', minLength: 1, maxLength: 128 },
        action: { type: 'string', enum: ['begin', 'enable', 'disable'] },
        otp: { type: 'string', pattern: '^[0-9]{6}$', maxLength: 6 },
        proof: { type: 'string', minLength: 1, maxLength: 128 },
      } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!key) throw new DomainError('TOTP_UNAVAILABLE', 'Authenticator key unavailable.', 503);
    const actor = principalFor(request);
    const { action, currentPassword, otp, proof } = request.body;
    const observed = await repository.findUserById(actor.tenantId, actor.id);
    const result = await repository.transaction(actor.tenantId, async tx => {
      const {scopes,fail} = await checkRecoveryLimit(tx, request.squirrelClientAddress, actor.username, 'manage-totp');
      if (!observed?.active || !verifyPassword(currentPassword, observed.passwordHash)) {
        await fail();
        return 'invalid-password' as const;
      }
      const current = await tx.findUserById(actor.id);
      const now = new Date().toISOString();
      if (!current?.active || current.passwordHash !== observed.passwordHash ||
        !(await tx.activeSessions(actor.id, now, true)).some(row => row.id === actor.sessionId))
        throw new DomainError('SESSION_EXPIRED', 'Sign in again.', 401);
      const existing = await tx.authenticator(actor.id);
      if (action === 'disable' && required(current.role)) throw new DomainError('MFA_REQUIRED','Your role requires two-factor authentication.',403);
      if ((action === 'disable') !== !!existing) throw new DomainError('TOTP_STATE_CHANGED', 'Reload the account page.', 409);
      if (action === 'begin') {
        const seed = randomBytes(20);
        return { secret: base32(seed), proof: sealTotp(key, seed, actor, actor.sessionId) };
      }
      const seed = existing ? openTotp(key, existing.secret, actor) : openTotp(key, proof ?? '', actor, actor.sessionId);
      const step = matchTotp(seed, otp ?? '', existing?.step ?? -1);
      if (step === null) {
        await fail();
        return null;
      }
      await tx.setAuthenticator(actor.id, existing ? null : { secret: sealTotp(key, seed, actor), step });
      await tx.clearLoginRateLimits(scopes);
      await tx.revokeUserSessions(actor.id, now);
      return createSession(tx, current, 'auth.totp_' + action, request.headers['user-agent']);
    });
    if (result === 'invalid-password') throw new DomainError('CURRENT_PASSWORD_INVALID', 'The current password is incorrect.', 403);
    if (!result) throw new DomainError('TOTP_INVALID', 'Use a fresh authenticator code.', 400);
    if ('proof' in result) return result;
    setSessionCookie(request, reply, result.token, options.secureCookies === true);
    return result.result;
  });

  app.post<{ Body: { currentPassword: string; action: 'issue' | 'disable' } }>('/api/v1/auth/recovery-code', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['currentPassword', 'action'],
      properties: { currentPassword: { type: 'string', minLength: 1, maxLength: 128 },
        action: { type: 'string', enum: ['issue', 'disable'] } } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const actor = principalFor(request);
    const observed = await repository.findUserById(actor.tenantId, actor.id);
    const code = request.body.action === 'issue' ? newRecoveryCode() : null;
    const changed = await repository.transaction(actor.tenantId, async tx => {
      const {scopes,fail} = await checkRecoveryLimit(tx, request.squirrelClientAddress, actor.username, 'manage-recovery');
      if (!observed?.active || !verifyPassword(request.body.currentPassword, observed.passwordHash)) {
        await fail();
        return false;
      }
      const current = await tx.findUserById(actor.id);
      const now = new Date().toISOString();
      if (!current?.active || current.passwordHash !== observed.passwordHash ||
        !(await tx.activeSessions(actor.id, now, true)).some(row => row.id === actor.sessionId))
        throw new DomainError('SESSION_EXPIRED', 'Sign in again.', 401);
      await tx.setRecoveryHash(actor.id, code ? recoveryDigest(code) : null);
      await tx.clearLoginRateLimits(scopes);
      await tx.recordAudit({ actorId: actor.id, action: 'auth.recovery_' + request.body.action,
        resourceType: 'user', resourceId: actor.id, occurredAt: now, details: {} });
      return true;
    });
    if (!changed) throw new DomainError('CURRENT_PASSWORD_INVALID', 'The current password is incorrect.', 403);
    return { code };
  });

  app.post<{ Body: { tenantId?: string; username: string; code: string; newPassword: string } }>('/api/v1/auth/recover', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['username', 'code', 'newPassword'],
      properties: {
        tenantId: { type: 'string', minLength: 1, maxLength: 80, pattern: TENANT_ID_PATTERN },
        username: { type: 'string', minLength: 3, maxLength: 48 },
        code: { type: 'string', minLength: 1, maxLength: 96 },
        newPassword: { type: 'string', minLength: 12, maxLength: 128 },
      } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const tenant = await resolveTenantId(request.body.tenantId);
    const username = normalizeUsername(request.body.username);
    const supplied = recoveryDigest(request.body.code);
    const replacement = await repository.transaction(tenant, async tx => {
      const {scopes,fail} = await checkRecoveryLimit(tx, request.squirrelClientAddress, username, 'recover');
      const user = await tx.findUserByUsername(username);
      const current = user && await tx.findUserById(user.id);
      const stored = current && await tx.readRecoveryHash(current.id);
      const matches = safeTokenEqual(supplied, stored ?? '0'.repeat(64));
      if (!matches || !stored || !current?.active || current.usernameKey !== username) {
        await fail();
        return null;
      }
      if (verifyPassword(request.body.newPassword, current.passwordHash))
        throw new DomainError('PASSWORD_UNCHANGED', 'Choose a different password.', 400);
      const now = new Date().toISOString();
      const code = newRecoveryCode();
      await tx.updatePasswordHash(current.id, hashPassword(request.body.newPassword));
      await tx.setRecoveryHash(current.id, recoveryDigest(code));
      await tx.revokeUserSessions(current.id, now);
      await tx.clearLoginRateLimits(scopes);
      await tx.recordAudit({ actorId: current.id, action: 'auth.recovered', resourceType: 'user',
        resourceId: current.id, occurredAt: now, details: { sessionRevocation: 'all' } });
      return code;
    });
    if (!replacement) throw new DomainError('RECOVERY_FAILED', 'The account or recovery code is invalid.', 400);
    return { code: replacement };
  });

  app.get('/api/v1/auth/sessions', async (request, reply) => {
    const principal = principalFor(request);
    reply.header('Cache-Control', 'no-store');
    return repository.transaction(principal.tenantId, async transaction => {
      const active = await transaction.activeSessions(principal.id, new Date().toISOString());
      if (!active.some(row => row.id === principal.sessionId)) throw new DomainError('SESSION_EXPIRED', 'Sign in again.', 401);
      return active.map(({ id, ...info }) => ({
        ...info, current: id === principal.sessionId, handle: sessionHandle(id),
      }));
    });
  });

  app.post<{ Body: { handle: string } }>('/api/v1/auth/sessions/revoke', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['handle'],
      properties: { handle: { type: 'string', pattern: '^[a-f0-9]{64}$', maxLength: 64 } } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    reply.header('Cache-Control', 'no-store');
    return repository.transaction(principal.tenantId, async transaction => {
      const now = new Date().toISOString();
      const active = await transaction.activeSessions(principal.id, now, true);
      if (!active.some(row => row.id === principal.sessionId)) throw new DomainError('SESSION_EXPIRED', 'Sign in again.', 401);
      const target = active.find(row => sessionHandle(row.id) === request.body.handle);
      if (!target) throw new DomainError('SESSION_NOT_FOUND', 'This session is no longer available.', 404);
      if (target.id === principal.sessionId) throw new DomainError('CURRENT_SESSION', 'Use sign out for the current session.', 409);
      await transaction.revokeSession(target.id, now);
      await transaction.recordAudit({
        actorId: principal.id, action: 'auth.session_revoke', resourceType: 'user', resourceId: principal.id,
        details: { targetCreatedAt: target.createdAt, clientLabel: target.clientLabel }, occurredAt: now,
      });
      return { status: 'revoked' };
    });
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const principal = principalFor(request);
    await repository.transaction(principal.tenantId, async (transaction) => {
      const revokedAt = new Date().toISOString();
      await transaction.revokeSession(principal.sessionId, revokedAt);
      await transaction.recordAudit({
        actorId: principal.id, action: 'auth.logout', resourceType: 'user', resourceId: principal.id,
        details: {}, occurredAt: revokedAt,
      });
    });
    setClearedSessionCookie(request, reply, options.secureCookies === true);
    return { status: 'signed_out' };
  });

  app.post<{ Body: { currentPassword: string; newPassword: string } }>('/api/v1/auth/password', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['currentPassword', 'newPassword'], properties: {
      currentPassword: { type: 'string', minLength: 1, maxLength: 128 },
      newPassword: { type: 'string', minLength: 12, maxLength: 128 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const observed = await repository.findUserById(actor.tenantId, actor.id);
    if (!observed || !observed.active) throw new DomainError('USER_NOT_FOUND', 'User account was not found.', 404);
    const created = await repository.transaction(actor.tenantId, async (transaction) => {
      const {scopes,fail} = await checkRecoveryLimit(transaction, request.squirrelClientAddress, actor.username, 'change-password');
      if (!verifyPassword(request.body.currentPassword, observed.passwordHash)) {
        await fail();
        return null;
      }
      if (verifyPassword(request.body.newPassword, observed.passwordHash)) {
        throw new DomainError('PASSWORD_UNCHANGED', 'Choose a password different from the current password.', 400);
      }
      const passwordHash = hashPassword(request.body.newPassword);
      const current = await transaction.findUserById(actor.id);
      if (!current || !current.active) throw new DomainError('USER_NOT_FOUND', 'User account was not found.', 404);
      if (current.passwordHash !== observed.passwordHash) {
        throw new DomainError('PASSWORD_CHANGED_CONCURRENTLY', 'The account password changed. Sign in again and retry.', 409);
      }
      const changedAt = new Date().toISOString();
      if (!(await transaction.activeSessions(current.id, changedAt, true)).some(row => row.id === actor.sessionId))
        throw new DomainError('SESSION_EXPIRED', 'Sign in again.', 401);
      await transaction.updatePasswordHash(current.id, passwordHash);
      await transaction.clearLoginRateLimits(scopes);
      await transaction.revokeUserSessions(current.id, changedAt);
      return createSession(transaction, { ...current, passwordHash }, 'auth.password_change', request.headers['user-agent']);
    });
    if (!created) throw new DomainError('CURRENT_PASSWORD_INVALID', 'The current password is incorrect.', 403);
    setSessionCookie(request, reply, created.token, options.secureCookies === true);
    return reply.send(created.result);
  });

  app.get('/api/v1/users', async (request) => {
    const actor = principalFor(request);
    const users = await repository.listUsers(actor.tenantId);
    if (hasPermission(actor.role, '*')) return users;
    const visibleWarehouses = await options.warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return users.flatMap((user) => {
      const warehouseGrants = user.warehouseGrants.filter((grant) => visibleWarehouses.has(grant.warehouseId));
      return warehouseGrants.length > 0 ? [{ ...user, warehouseGrants }] : [];
    });
  });

  app.post<{ Body: { username: string; displayName: string; password: string; role: UserRole; warehouseGrants?: AuthWarehouseGrant[] } }>('/api/v1/users', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['username', 'displayName', 'password', 'role'], properties: {
      username: { type: 'string', pattern: '^[A-Za-z0-9._-]{3,48}$' },
      displayName: { type: 'string', minLength: 1, maxLength: 120 },
      password: { type: 'string', minLength: 12, maxLength: 128 },
      role: { type: 'string', enum: roles },
      warehouseGrants: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['warehouseId', 'accessLevel'], properties: {
        warehouseId: { type: 'string', minLength: 1, maxLength: 80 }, accessLevel: { type: 'string', enum: ['view', 'edit'] },
      } } },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const result = await repository.transaction(actor.tenantId, async (transaction) => {
      const username = normalizeUsername(request.body.username);
      const existing = await transaction.findUserByUsername(username);
      if (existing) throw new DomainError('USERNAME_TAKEN', 'That username is already in use.', 409);
      const id = randomUUID();
      const displayName = request.body.displayName.trim();
      const createdAt = new Date().toISOString();
      const warehouseGrants = request.body.warehouseGrants ?? [];
      await transaction.insertUser({
        id, username, usernameKey: username, displayName, passwordHash: hashPassword(request.body.password),
        role: request.body.role, active: true, createdAt,
      });
      await replaceWarehouseGrants(transaction, id, warehouseGrants, createdAt);
      await transaction.recordAudit({
        actorId: actor.id, action: 'users.create', resourceType: 'user', resourceId: id,
        details: { role: request.body.role, warehouseGrants }, occurredAt: createdAt,
      });
      return { id, username, displayName, role: request.body.role, warehouseGrants };
    });
    return reply.code(201).send(result);
  });

  app.patch<{ Params: { userId: string }; Body: { displayName?: string; role?: UserRole; active?: boolean; warehouseGrants?: AuthWarehouseGrant[] } }>('/api/v1/users/:userId', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['userId'], properties: { userId: { type: 'string', minLength: 1, maxLength: 64 } } },
      body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
        displayName: { type: 'string', minLength: 1, maxLength: 120 },
        role: { type: 'string', enum: roles },
        active: { type: 'boolean' },
        warehouseGrants: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['warehouseId', 'accessLevel'], properties: {
          warehouseId: { type: 'string', minLength: 1, maxLength: 80 }, accessLevel: { type: 'string', enum: ['view', 'edit'] },
        } } },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const result = await repository.transaction(actor.tenantId, async (transaction) => {
      const current = await transaction.findUserById(request.params.userId);
      if (!current) throw new DomainError('USER_NOT_FOUND', 'User account was not found.', 404);

      const nextName = request.body.displayName === undefined ? current.displayName : request.body.displayName.trim();
      if (!nextName) throw new DomainError('INVALID_DISPLAY_NAME', 'Display name cannot be blank.', 400);
      const nextRole = request.body.role ?? current.role;
      const nextActive = request.body.active ?? current.active;
      const currentGrants = await transaction.listUserWarehouseGrants(current.id);
      const nextGrants = request.body.warehouseGrants ?? currentGrants;
      const roleChanged = nextRole !== current.role;
      const activeChanged = nextActive !== current.active;
      const nameChanged = nextName !== current.displayName;
      const grantsChanged = request.body.warehouseGrants !== undefined
        && JSON.stringify([...currentGrants].sort((a, b) => a.warehouseId.localeCompare(b.warehouseId)))
          !== JSON.stringify([...nextGrants].sort((a, b) => a.warehouseId.localeCompare(b.warehouseId)));

      if (current.id === actor.id && (roleChanged || (activeChanged && !nextActive))) {
        throw new DomainError('SELF_ACCOUNT_CHANGE', 'You cannot change your own role or deactivate your own account.', 403);
      }
      if (current.role === 'admin' && current.active && (nextRole !== 'admin' || !nextActive)) {
        const otherAdmins = await transaction.countOtherActiveAdmins(current.id);
        if (otherAdmins === 0) {
          throw new DomainError('LAST_ACTIVE_ADMIN', 'At least one active admin account must remain.', 409);
        }
      }

      if (nameChanged || roleChanged || activeChanged || grantsChanged) {
        const updatedAt = new Date().toISOString();
        if (grantsChanged) await replaceWarehouseGrants(transaction, current.id, nextGrants, updatedAt);
        await transaction.updateUser(current.id, { displayName: nextName, role: nextRole, active: nextActive });
        if (roleChanged || activeChanged) await transaction.setRecoveryHash(current.id, null);
        if (roleChanged || activeChanged || (grantsChanged && current.role !== 'admin' && nextRole !== 'admin')) {
          await transaction.revokeUserSessions(current.id, updatedAt);
        }
        await transaction.recordAudit({
          actorId: actor.id, action: 'users.update', resourceType: 'user', resourceId: current.id,
          details: { displayNameChanged: nameChanged, role: nextRole, active: nextActive, warehouseGrants: grantsChanged ? nextGrants : undefined }, occurredAt: updatedAt,
        });
      }
      return {
        id: current.id,
        username: current.username,
        displayName: nextName,
        role: nextRole,
        active: nextActive,
        createdAt: current.createdAt,
        warehouseGrants: nextGrants,
      };
    });
    return reply.send(result);
  });

  app.post<{ Params: { userId: string }; Body: { newPassword: string } }>('/api/v1/users/:userId/password-reset', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['userId'], properties: { userId: { type: 'string', minLength: 1, maxLength: 64 } } },
      body: { type: 'object', additionalProperties: false, required: ['newPassword'], properties: {
        newPassword: { type: 'string', minLength: 12, maxLength: 128 },
      } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    if (request.params.userId === actor.id) {
      throw new DomainError('SELF_PASSWORD_RESET', 'Use the current-password form to change your own password.', 403);
    }
    const passwordHash = hashPassword(request.body.newPassword);
    return repository.transaction(actor.tenantId, async (transaction) => {
      const target = await transaction.findUserById(request.params.userId);
      if (!target) throw new DomainError('USER_NOT_FOUND', 'User account was not found.', 404);
      const changedAt = new Date().toISOString();
      await transaction.updatePasswordHash(target.id, passwordHash);
      await transaction.revokeUserSessions(target.id, changedAt);
      await transaction.recordAudit({
        actorId: actor.id, action: 'users.password_reset', resourceType: 'user', resourceId: target.id,
        details: { sessionRevocation: 'all', initiatedByAdmin: true }, occurredAt: changedAt,
      });
      return { id: target.id, username: target.username, status: 'password_reset' };
    });
  });
}
