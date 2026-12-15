import {editableTasks,stockWarehouses} from './offline-sync.ts';
import {useReceivingPage} from './ReceivingPages.tsx';
import {indexTitles,ProductName} from './ProductName.tsx';
import { HandlingToolbar, Markers, PickMarkers, matchesHandling } from './Handling.tsx';
import { lowStockProducts } from './stock-status.ts';
import { DesktopLogin, PhoneApproval, QrLoginSettings } from './QrLogin.tsx';
import { ReorderSchedule } from './ReorderSchedule.tsx';
import { EmployeeImport } from './EmployeeImport';
import { WorkspaceResetPreview } from './WorkspaceResetPreview';
import {searchGuides,type HelpTopic} from './help-search.ts';
import {WorkflowGraph} from './WorkflowGraph';
import { salesMoney, workflowDraftFields, workflowEventPreset, workflowEventPresets } from '@squirrel/domain';
import { hasReceivedReturns, orderPricing, pricingCsv } from './order-pricing.ts';
import { sessionIsCurrent, watchSession } from './session-watch.ts';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { ApiError, get, patch, patchWithIdempotency, post, postWithIdempotency, put, setCsrfToken, type AdvanceShipmentNotice, type CapacityReport, type TaxProfile, type Catalog, type CycleCountAdjustment, type Customer, type Dashboard, type InventoryRow, type Location, type Movement, type MovementReport, type Order, type PickAssignee, type Product, type ProductSupplierInput, type ProductSupplierOffer, type PurchaseOrder, type PurchaseOrderDiscrepancy, type PurchaseOrderDiscrepancyKind, type PurchaseOrderDiscrepancyResolutionAction, type PutawayTask, type QualityInspection, type ReplenishmentSuggestion, type Supplier, type Warehouse, type WarehouseAccessRequest, type WarehouseAccessRequestOption } from './api.ts';
import type { AdvanceShipmentPackageType } from './api.ts';
import type { RecallTrace } from './api.ts';
import {OrderConfirmation} from './OrderConfirmation.tsx';
import {Messages} from './Messages.tsx';
import {ContextNotes,type NoteActions} from './ContextNotes.tsx';
import { LabelStudio } from './LabelStudio.tsx';
import { translate, type Locale, type MessageKey } from './i18n.ts';
import { CameraScanInput } from './CameraScanInput.tsx';
import { AgentReviews } from './AgentReviews.tsx';
const Scanner=lazy(()=>import('./Scanner.tsx').then(module=>({default:module.Scanner})));
import { downloadInternalBarcodeSvg, generateInternalBarcode, InternalBarcodeSvg } from './internal-barcode.tsx';
import { availableOfflinePutawayTasks, createOfflineCountEntry, createOfflinePickEntry, createOfflinePutawayEntry, createOfflineReceiptEntry, syncOfflineCounts, syncOfflinePicks, syncOfflinePutaways, syncOfflineReceipts, toOfflinePickOrders, toOfflinePutawayTasks, toOfflineReceiptOrders, type OfflineCountEntry, type OfflineCycleCountBody, type OfflinePickBody, type OfflinePickEntry, type OfflinePickOrder, type OfflinePutawayBody, type OfflinePutawayEntry, type OfflinePutawayTask, type OfflineReceiptBody, type OfflineReceiptEntry, type OfflineReceiptOrder } from './offline-sync.ts';
import { OfflineStorageError } from './offline-crypto.ts';
import { reviewOfflineLogout, OfflineQueueChangedError, prepareOfflineStorage, clearOfflineUserData, deleteOfflineCount, deleteOfflinePick, deleteOfflinePutaway, deleteOfflineReceipt, deleteOfflineSnapshot, listOfflineCounts, listOfflinePicks, listOfflinePutaway, listOfflineReceipts, readOfflineSnapshot, saveOfflineCount, saveOfflinePick, saveOfflinePutaway, saveOfflineReceipt, saveOfflineSnapshot } from './offline-store.ts';
import { offlineOwner, matchesOfflineScope, type OfflineScope } from './offline-scope.ts';
import { orderDashboardWidgets, resolveWidgetPlacement } from '@squirrel/layouts/placement';
import { type DashboardBreakpoint, type DashboardLayout, type DashboardLayoutEditorState, type DashboardLayoutHistoryEntry, type DashboardLayoutRevision, type DashboardWidget, type GridPlacement } from '@squirrel/layouts';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';
import type { JsonScalar, WorkflowDefinition, WorkflowPlan, WorkflowStep } from '@squirrel/domain';

const LazyAssistantPage = lazy(() => import('./AssistantPage.tsx').then((module) => ({ default: module.AssistantPage })));

type Page = 'overview' | 'inventory' | 'replenishment' | 'catalog' | 'customers' | 'receiving' | 'orders' | 'activity' | 'reports' | 'modules' | 'studio' | 'users' | 'accessRequests' | 'jobs' | 'workflows' | 'assistant' | 'account';
type AuthMode = 'checking' | 'bootstrap' | 'login' | 'authenticated' | 'unavailable';
type AuthUser = { id: string; generation?: number; username: string; displayName: string; role: 'admin' | 'warehouse_manager' | 'operator' | 'viewer' };
type ConnectionState = 'checking' | 'connected' | 'offline' | 'server_unavailable';
type WarehouseAccessChoice = 'none' | 'view' | 'edit';
type WarehouseGrant = { warehouseId: string; accessLevel: 'view' | 'edit' };
type ManagedUser = AuthUser & { active: boolean; createdAt: string; warehouseGrants: WarehouseGrant[] };
type ManagedModule = ModuleDescriptor & {
  enabled: boolean;
  lifecycleState: 'enabled' | 'disabled' | 'not_enabled' | 'version_changed';
  stateVersion: number;
  recordedVersion: string | null;
  inUse: boolean;
  requiredByEnabledModule: boolean;
};
type DeadLetter = { id: string; eventType: string; aggregateType: string; aggregateId: string; attempts: number; lastError: string | null; occurredAt: string };
type BackgroundJobDeadLetter = { id: string; jobType: 'workflow.approval.expire' | 'workflow.schedule.tick'; targetId: string; workflowVersion: number | null; scheduledAt: string; attempts: number; lastError: string | null; failedAt: string };
type ConnectorRunDeadLetter = { runId: string; connectorId: string; direction: 'inbound' | 'outbound'; objectType: string; mappingVersion: string; attempts: number; lastErrorCode: string | null; lastError: string | null; failedAt: string };
type ConnectorRunUnknownOutcome = { runId: string; connectorId: string; direction: 'inbound' | 'outbound'; objectType: string; attempts: number; lastErrorCode: string | null; lastError: string | null; unresolvedAt: string };
type ConnectorStagingBatch = { id: string; tenantId: string; connectorId: string; runId: string; actorId: string; objectType: string; mappingVersion: string; status: 'pending_review' | 'committed' | 'discarded'; rowCount: number; issues: unknown[]; nextCursor: string | null; receiptId: string; remoteVersion: string | null; createdAt: string };
type ConnectorStagingRow = { rowNumber: number; status: 'ready' | 'needs_review'; record: unknown; issues: unknown[] };
type ConnectorStagingMapping = { sku: string; name: string; category: string; uom: string; reorderPoint: string; safetyStock: string; maxStock: string; barcode: string; tags: string; unitVolumeCm3: string };
type WorkflowRecord = WorkflowDefinition & { active: boolean; version: number; createdAt?: string; updatedAt: string };
type Snapshot = {
  dashboard: Dashboard; products: Product[]; warehouses: Warehouse[]; locations: Location[]; orders: Order[];
  movements: Movement[]; inventory: InventoryRow[]; modules: ManagedModule[]; layout: DashboardLayoutRevision;
  users: ManagedUser[]; catalog: Catalog | null; deadLetters: DeadLetter[]; deadLetterJobs: BackgroundJobDeadLetter[];
  connectorDeadLetters: ConnectorRunDeadLetter[]; connectorUnknownOutcomes: ConnectorRunUnknownOutcome[];
  connectorStagingBatches: ConnectorStagingBatch[]; workflows: WorkflowRecord[]; suppliers: Supplier[]; customers: Customer[];
  purchaseOrders: PurchaseOrder[]; purchaseOrderDiscrepancies: PurchaseOrderDiscrepancy[]; advanceShipmentNotices: AdvanceShipmentNotice[];
  qualityInspections: QualityInspection[]; putawayTasks: PutawayTask[]; cycleCountAdjustments: CycleCountAdjustment[];
  accessRequests: WarehouseAccessRequest[]; accessRequestWarehouses: WarehouseAccessRequestOption[];
};
type ProductImportPreview = {
  valid: boolean; totalRows: number; validRows: number; invalidRows: number; fileIssues: string[];
  rows: Array<{ rowNumber: number; sku?: string; valid: boolean; issues: string[] }>;
};
type AuthForm = { sampleData?: boolean; otp?: string; enrollmentProof?: string; tenantId: string; username: string; password: string; displayName?: string; bootstrapToken?: string };
type RequiredEnrollment = {tenantId:string; username:string; secret:string; proof:string};
type OfflineInventoryCache = Pick<Snapshot, 'products' | 'warehouses' | 'locations' | 'inventory'> & { pickOrders?: OfflinePickOrder[]; receiptOrders?: OfflineReceiptOrder[]; putawayTasks?: OfflinePutawayTask[] };
type OfflineReceiptMetadata = { orderId: string; lineId: string; orderNumber: string; warehouseCode: string; sku: string };
type OfflinePutawayMetadata = { taskId: string; sku: string; lotCode: string; warehouseCode: string };

function parseSerialList(value: string): string[] {
  return value.split(/[\\n,;]+/).map((serial) => serial.trim()).filter(Boolean);
}

function restoreStockAccess(cache:OfflineInventoryCache,user:AuthUser){
  const warehouses=stockWarehouses(cache.warehouses,user.role);
  return {...cache,warehouses,
    pickOrders:editableTasks(cache.pickOrders??[],warehouses),
    receiptOrders:editableTasks(cache.receiptOrders??[],warehouses),
    putawayTasks:editableTasks(cache.putawayTasks??[],warehouses)};
}

function toOfflineSnapshot(cache: OfflineInventoryCache): Snapshot {
  return {
    products: cache.products,
    warehouses: cache.warehouses,
    locations: cache.locations,
    inventory: cache.inventory,
    dashboard: {} as Dashboard,
    orders: [], movements: [], modules: [], layout: {} as DashboardLayoutRevision, users: [], catalog: null,
    deadLetters: [], deadLetterJobs: [], connectorDeadLetters: [], connectorUnknownOutcomes: [], connectorStagingBatches: [],
    workflows: [], suppliers: [], customers: [], purchaseOrders: [], purchaseOrderDiscrepancies: [], advanceShipmentNotices: [], qualityInspections: [], putawayTasks: [],
    cycleCountAdjustments: [], accessRequests: [], accessRequestWarehouses: [],
  };
}

function cacheableOfflineInventory(snapshot: Snapshot, userId: string): OfflineInventoryCache {
  return {
    products: snapshot.products,
    warehouses: snapshot.warehouses,
    locations: snapshot.locations,
    inventory: snapshot.inventory.map(({productNote,locationNote,lots,...row})=>({...row,lots:lots.map(({note,...lot})=>lot)})),
    pickOrders: toOfflinePickOrders(snapshot.orders, userId,snapshot.warehouses),
    receiptOrders: toOfflineReceiptOrders(snapshot.purchaseOrders, snapshot.locations, snapshot.warehouses, snapshot.products),
    putawayTasks: toOfflinePutawayTasks(snapshot.putawayTasks, snapshot.locations, snapshot.warehouses),
  };
}

const OFFLINE_SESSION_KEY = 'squirrel.offline.session.v1';
const OFFLINE_ACTIVE_SCOPE_KEY = 'squirrel.offline.active-scope.v1';
// Keep failed cleanup pending, including when the same account signs back in.
type PendingCleanup = OfflineScope & {purge?: boolean};
const OFFLINE_PENDING_CLEANUP_KEY = 'squirrel.offline.pending-cleanup.v1';
const OFFLINE_IDENTITY_BLOCKED_KEY = 'squirrel.offline.identity-blocked.v1';
const SESSION_TRANSITION_KEY = 'squirrel.session-transition.v1';
const OFFLINE_SCOPE_CHANNEL = 'squirrel.offline.scope.v1';
const LOCALE_STORAGE_KEY = 'squirrel.ui-locale.v1';
const OFFLINE_SNAPSHOT_TTL_MS = 8 * 60 * 60 * 1000;
const SESSION_TRANSITION_TTL_MS = 2 * 60 * 1000;
const AUTH_FLOW_LOCK_NAME = 'squirrel.auth-flow.v1';
const AUTH_FLOW_LOCK_KEY = 'squirrel.auth-flow-lock.v1';

class OfflineIdentityCleanupError extends Error {
  constructor() {
    super('Stored offline data could not be safely cleared. Sign in again or clear browser data before switching accounts.');
    this.name = 'OfflineIdentityCleanupError';
  }
}

let offlineIdentityBlocked = false;
let offlineIdentityUpdate: Promise<void> = Promise.resolve();
const ownedSessionTransitions = new Set<string>();
const tabSender = crypto.getRandomValues(new Uint32Array(4)).join('-');
type OfflineScopeMessage = { kind: 'scope'; sender: string; scope: OfflineScope | null }
  | { kind: 'session-transition'; phase: 'begin' | 'end'; id: string };

type SessionTransitionMarker = { id: string; startedAt: number };

function parseSessionTransitionMarker(raw: string): SessionTransitionMarker | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as { id?: unknown; startedAt?: unknown };
    return typeof record.id === 'string' && typeof record.startedAt === 'number'
      ? { id: record.id, startedAt: record.startedAt }
      : null;
  } catch { return null; }
}

function readSessionTransitionMarker(): SessionTransitionMarker | null {
  try {
    const raw = localStorage.getItem(SESSION_TRANSITION_KEY);
    if (raw === null) return null;
    const marker = parseSessionTransitionMarker(raw);
    const expired = !marker || marker.startedAt <= 0 || marker.startedAt > Date.now() + 60_000
      || Date.now() - marker.startedAt >= SESSION_TRANSITION_TTL_MS;
    if (expired) {
      if (localStorage.getItem(SESSION_TRANSITION_KEY) === raw) localStorage.removeItem(SESSION_TRANSITION_KEY);
      return null;
    }
    return marker;
  } catch { return null; }
}

function sessionTransitionId(raw: string | null): string | null {
  if (!raw) return null;
  return parseSessionTransitionMarker(raw)?.id ?? raw;
}

function isSessionTransitionPending(): boolean {
  return readSessionTransitionMarker() !== null;
}

function sessionTransitionRecoveryDelay(): number {
  try {
    const raw = localStorage.getItem(SESSION_TRANSITION_KEY);
    if (raw === null) return SESSION_TRANSITION_TTL_MS;
    const marker = parseSessionTransitionMarker(raw);
    if (!marker || marker.startedAt <= 0 || marker.startedAt > Date.now() + 60_000) {
      if (localStorage.getItem(SESSION_TRANSITION_KEY) === raw) localStorage.removeItem(SESSION_TRANSITION_KEY);
      return 0;
    }
    return Math.max(0, marker.startedAt + SESSION_TRANSITION_TTL_MS - Date.now());
  } catch { return SESSION_TRANSITION_TTL_MS; }
}

type ActiveScope=OfflineScope & {expiresAt?:string};
function readActiveOfflineScope(): ActiveScope | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OFFLINE_ACTIVE_SCOPE_KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as { tenantId?: unknown; userId?: unknown; expiresAt?:unknown };
    return typeof record.tenantId === 'string' && typeof record.userId === 'string'
      ? { tenantId: record.tenantId, userId: record.userId,
          ...(typeof record.expiresAt==='string'?{expiresAt:record.expiresAt}:{}) }
      : null;
  } catch { return null; }
}

// A peer may rotate the session for the same account. A shared deadline
// only invalidates stale tabs. Only the server can grant a new deadline.
function replacedSession(active:ActiveScope|null,scope:OfflineScope,deadline:string){
  return !!active?.expiresAt && matchesOfflineScope(active,scope) && active.expiresAt!==deadline;
}

function originScopeMatches(scope: OfflineScope): boolean | null {
  try {
    if (localStorage.getItem(OFFLINE_IDENTITY_BLOCKED_KEY) === '1'
      || isSessionTransitionPending()) return false;
    const raw = localStorage.getItem(OFFLINE_ACTIVE_SCOPE_KEY);
    if (raw === null) return false;
    let activeScope: OfflineScope | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const record = parsed as { tenantId?: unknown; userId?: unknown };
        if (typeof record.tenantId === 'string' && typeof record.userId === 'string') {
          activeScope = { tenantId: record.tenantId, userId: record.userId };
        }
      }
    } catch { return false; }
    return activeScope !== null && matchesOfflineScope(activeScope, scope);
  } catch { return null; }
}

function notifyOfflineScopeChange(scope: OfflineScope | null): void {
  try {
    const channel = new BroadcastChannel(OFFLINE_SCOPE_CHANNEL);
    channel.postMessage({ kind: 'scope', sender: tabSender, scope } satisfies OfflineScopeMessage);
    channel.close();
  } catch { /* Storage events and focus checks remain available. */ }
}

function notifySessionTransition(phase: 'begin' | 'end', id: string): void {
  try {
    const channel = new BroadcastChannel(OFFLINE_SCOPE_CHANNEL);
    channel.postMessage({ kind: 'session-transition', phase, id } satisfies OfflineScopeMessage);
    channel.close();
  } catch { /* Storage events and focus checks remain available. */ }
}

function beginSessionTransition(): string {
  const id = crypto.randomUUID();
  ownedSessionTransitions.add(id);
  try { localStorage.setItem(SESSION_TRANSITION_KEY, JSON.stringify({ id, startedAt: Date.now() } satisfies SessionTransitionMarker)); } catch { /* Online session transitions still work when storage is disabled. */ }
  notifySessionTransition('begin', id);
  return id;
}

function endSessionTransition(id: string): void {
  try {
    const raw = localStorage.getItem(SESSION_TRANSITION_KEY);
    if (raw !== null && sessionTransitionId(raw) === id) localStorage.removeItem(SESSION_TRANSITION_KEY);
  } catch { /* Missing marker keeps offline access unavailable. */ }
  notifySessionTransition('end', id);
}

function renewSessionTransition(id: string): void {
  try {
    const raw = localStorage.getItem(SESSION_TRANSITION_KEY);
    if (raw !== null && sessionTransitionId(raw) === id) {
      localStorage.setItem(SESSION_TRANSITION_KEY, JSON.stringify({ id, startedAt: Date.now() } satisfies SessionTransitionMarker));
    }
  } catch { /* BroadcastChannel can still refresh the transition lease. */ }
  notifySessionTransition('begin', id);
}

async function withAuthFlowLock<T>(run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(AUTH_FLOW_LOCK_NAME, { mode: 'exclusive' }, run);
  }
  const ownerId = crypto.randomUUID();
  const deadline = Date.now() + SESSION_TRANSITION_TTL_MS * 3;
  const wait = (milliseconds: number) => new Promise<void>((resolveWait) => window.setTimeout(resolveWait, milliseconds));
  const readLock = (): { ownerId: string; expiresAt: number } | null => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(AUTH_FLOW_LOCK_KEY) ?? 'null');
      if (!parsed || typeof parsed !== 'object') return null;
      const record = parsed as { ownerId?: unknown; expiresAt?: unknown };
      return typeof record.ownerId === 'string' && typeof record.expiresAt === 'number'
        ? { ownerId: record.ownerId, expiresAt: record.expiresAt } : null;
    } catch { return null; }
  };
  while (Date.now() < deadline) {
    try {
      const lock = readLock();
      if (!lock || lock.expiresAt <= Date.now()) {
        localStorage.setItem(AUTH_FLOW_LOCK_KEY, JSON.stringify({ ownerId, expiresAt: Date.now() + SESSION_TRANSITION_TTL_MS }));
        await wait(40);
        if (readLock()?.ownerId === ownerId) {
          const heartbeat = window.setInterval(() => {
            if (readLock()?.ownerId === ownerId) {
              try { localStorage.setItem(AUTH_FLOW_LOCK_KEY, JSON.stringify({ ownerId, expiresAt: Date.now() + SESSION_TRANSITION_TTL_MS })); } catch { /* The lease can expire if browser storage is revoked. */ }
            }
          }, Math.floor(SESSION_TRANSITION_TTL_MS / 3));
          try { return await run(); }
          finally {
            window.clearInterval(heartbeat);
            if (readLock()?.ownerId === ownerId) {
              try { localStorage.removeItem(AUTH_FLOW_LOCK_KEY); } catch { /* An expired lease can be reclaimed later. */ }
            }
          }
        }
      }
    } catch { return run(); }
    await wait(50 + Math.floor(Math.random() * 50));
  }
  throw new Error('Authentication coordination timed out.');
}

async function withSessionTransition<T>(run: () => Promise<T>): Promise<T> {
  const id = beginSessionTransition();
  const heartbeat = window.setInterval(() => renewSessionTransition(id), Math.floor(SESSION_TRANSITION_TTL_MS / 3));
  try { return await run(); }
  finally {
    window.clearInterval(heartbeat);
    endSessionTransition(id);
  }
}

function setGlobalOfflineBlock(): void {
  offlineIdentityBlocked = true;
  try { localStorage.setItem(OFFLINE_IDENTITY_BLOCKED_KEY, '1'); } catch {
    try { localStorage.removeItem(OFFLINE_ACTIVE_SCOPE_KEY); } catch { /* Unavailable local storage disables offline restoration. */ }
  }
  try { sessionStorage.setItem(OFFLINE_IDENTITY_BLOCKED_KEY, '1'); } catch { /* Keep the in-memory block for this page session. */ }
  notifyOfflineScopeChange(null);
}

function readPendingOfflineCleanupScopes(): PendingCleanup[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OFFLINE_PENDING_CLEANUP_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const scopes = parsed.filter((item): item is OfflineScope => item !== null && typeof item === 'object'
      && typeof (item as OfflineScope).tenantId === 'string' && (item as OfflineScope).tenantId.length > 0
      && (item as OfflineScope).tenantId.length <= 200
      && typeof (item as OfflineScope).userId === 'string' && (item as OfflineScope).userId.length > 0
      && (item as OfflineScope).userId.length <= 200);
    const unique = new Map<string, OfflineScope>();
    for (const scope of scopes) unique.set(`${scope.tenantId}\u0000${scope.userId}`, scope);
    return [...unique.values()].slice(-32);
  } catch { return []; }
}

// A quota error can prevent persisting the cleanup marker even while this tab
// remains open. Never resume its old outbox on an immediate same-account login.
let deferredLogout: PendingCleanup | undefined;

function rememberOfflineScopesForCleanup(scopes: readonly PendingCleanup[]): void {
  const pending = new Map<string, PendingCleanup>();
  for (const scope of [...readPendingOfflineCleanupScopes(), ...scopes]) {
    if (!scope.tenantId || scope.tenantId.length > 200 || !scope.userId || scope.userId.length > 200) continue;
    const key = `${scope.tenantId}\u0000${scope.userId}`;
    if (!pending.get(key)?.purge) pending.set(key,scope);
  }
  try { localStorage.setItem(OFFLINE_PENDING_CLEANUP_KEY, JSON.stringify([...pending.values()].slice(-32))); }
  catch { /* Offline access is blocked when shared browser storage is unavailable. */ }
}

function forgetTabIdentity():void{
  offlineIdentityBlocked=true;
  try {sessionStorage.removeItem(OFFLINE_SESSION_KEY);} catch { /* The in-memory block still applies. */ }
}

function invalidateOfflineIdentity(): void {
  const previous = readStoredOfflineIdentity();
  // Late failures in an already locked tab cannot invalidate its successor.
  if(!previous && offlineIdentityBlocked)return;
  const active = readActiveOfflineScope();
  const scope = previous ? {tenantId:previous.tenantId,userId:offlineOwner(previous.user)} : active;
  forgetTabIdentity();
  if (isSessionTransitionPending() || (active && previous && !matchesOfflineScope(active,scope))) return;
  if(previous && scope && replacedSession(active,scope,previous.expiresAt))return;
  if(scope)rememberOfflineScopesForCleanup([{...scope,purge:true}]);
  setGlobalOfflineBlock();
  if (!scope) return;
  // Order cleanup ahead of any later sign-in, even for the same account.
  offlineIdentityUpdate = offlineIdentityUpdate.then(async () => {
    await clearOfflineUserData(scope.tenantId,scope.userId);
  }).catch(() => { /* Keep access blocked and the pending cleanup marker for retry. */ });
}

function saveOfflineIdentity(tenantId: string, user: AuthUser, expiresAt: string, stillCurrent=()=>true): Promise<void> {
  const update = offlineIdentityUpdate.then(async () => {
    if(!stillCurrent())return;
    const previous = readStoredOfflineIdentity();
    const nextScope = { tenantId, userId: offlineOwner(user) };
    const previousScopes = new Map<string, OfflineScope>();
    const sharedScope = readActiveOfflineScope();
    if (sharedScope) previousScopes.set(`${sharedScope.tenantId}\u0000${sharedScope.userId}`, sharedScope);
    const pendingCleanup = readPendingOfflineCleanupScopes();
    if(deferredLogout)pendingCleanup.push(deferredLogout);
    for (const pendingScope of pendingCleanup) {
      previousScopes.set(`${pendingScope.tenantId}\u0000${pendingScope.userId}`, pendingScope);
    }
    if (previous) {
      const tabScope = { tenantId: previous.tenantId, userId: offlineOwner(previous.user) };
      previousScopes.set(`${tabScope.tenantId}\u0000${tabScope.userId}`, tabScope);
    }
    rememberOfflineScopesForCleanup([...previousScopes.values()]);
    for (const previousScope of previousScopes.values()) {
      const purge = pendingCleanup.some(item=>item.purge && matchesOfflineScope(item,previousScope));
      if (!purge && matchesOfflineScope(previousScope, nextScope)) continue;
      try {
        await clearOfflineUserData(previousScope.tenantId, previousScope.userId);
      } catch {
        setGlobalOfflineBlock();
        throw new OfflineIdentityCleanupError();
      }
    }
    deferredLogout=undefined;
    if(!stillCurrent())return;
    try {
      await prepareOfflineStorage(tenantId,offlineOwner(user),stillCurrent);
    } catch {
      setGlobalOfflineBlock();
      return; // Online access remains available when the protected cache cannot be opened.
    }
    if(!stillCurrent())return;
    try { sessionStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify({ tenantId, user, expiresAt })); } catch { /* Offline access is optional when browser storage is disabled. */ }
    offlineIdentityBlocked = false;
    try { sessionStorage.removeItem(OFFLINE_IDENTITY_BLOCKED_KEY); } catch { /* Offline access is optional when browser storage is disabled. */ }
    try {
      localStorage.setItem(OFFLINE_ACTIVE_SCOPE_KEY, JSON.stringify({...nextScope,expiresAt}));
      localStorage.removeItem(OFFLINE_PENDING_CLEANUP_KEY);
      localStorage.removeItem(OFFLINE_IDENTITY_BLOCKED_KEY);
      notifyOfflineScopeChange(nextScope);
    } catch { /* Online login works without local storage; offline access requires this marker. */ }
  });
  offlineIdentityUpdate = update.catch(() => undefined);
  return update;
}

function clearOfflineIdentity(): void {
  const previous = readStoredOfflineIdentity();
  try { sessionStorage.removeItem(OFFLINE_SESSION_KEY); } catch { /* Ignore disabled browser storage. */ }
  try { sessionStorage.removeItem(OFFLINE_IDENTITY_BLOCKED_KEY); } catch { /* Ignore disabled browser storage. */ }
  offlineIdentityBlocked = false;
  if (previous) {
    const scope = { tenantId: previous.tenantId, userId: offlineOwner(previous.user) };
    if (matchesOfflineScope(readActiveOfflineScope(), scope)) {
      try {
        localStorage.removeItem(OFFLINE_ACTIVE_SCOPE_KEY);
        localStorage.removeItem(OFFLINE_IDENTITY_BLOCKED_KEY);
        notifyOfflineScopeChange(null);
      } catch { /* A missing marker fails closed for offline restoration. */ }
    }
  }
}

function readOfflineIdentity(): { tenantId: string; user: AuthUser; expiresAt: string } | null {
  if (offlineIdentityBlocked) return null;
  try {
    if (localStorage.getItem(OFFLINE_IDENTITY_BLOCKED_KEY) === '1'
      || isSessionTransitionPending()
      || sessionStorage.getItem(OFFLINE_IDENTITY_BLOCKED_KEY) === '1') return null;
  } catch { return null; }
  const identity = readStoredOfflineIdentity();
  if (identity && !sessionIsCurrent(identity.expiresAt)) {
    // Older browser sessions lack a deadline. Require online verification
    // without deleting their previously queued work during the upgrade.
    if (identity.expiresAt) invalidateOfflineIdentity();
    return null;
  }
  const activeScope = readActiveOfflineScope();
  if(!identity)return null;
  const scope={tenantId:identity.tenantId,userId:offlineOwner(identity.user)};
  if(replacedSession(activeScope,scope,identity.expiresAt)){
    forgetTabIdentity();
    return null;
  }
  return matchesOfflineScope(activeScope,scope)?identity:null;
}

function readStoredOfflineIdentity(): { tenantId: string; user: AuthUser; expiresAt: string } | null {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(OFFLINE_SESSION_KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as { tenantId?: unknown; user?: unknown; expiresAt?: unknown };
    if (typeof record.tenantId !== 'string' || !record.user || typeof record.user !== 'object') return null;
    const user = record.user as Partial<AuthUser>;
    if ((user.generation !== undefined && (!Number.isSafeInteger(user.generation) || user.generation < 0)) || typeof user.id !== 'string' || typeof user.username !== 'string' || typeof user.displayName !== 'string'
      || !['admin', 'warehouse_manager', 'operator', 'viewer'].includes(user.role ?? '')) return null;
    return { tenantId: record.tenantId, user: user as AuthUser, expiresAt: typeof record.expiresAt === 'string' ? record.expiresAt : '' };
  } catch { return null; }
}

const icons: Record<Page, ReactNode> = {
  overview: <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/></svg>,
  inventory: <svg viewBox="0 0 24 24"><path d="m4 7 8-4 8 4-8 4-8-4Z"/><path d="M4 7v10l8 4 8-4V7M12 11v10"/></svg>,
  replenishment: <svg viewBox="0 0 24 24"><path d="M4 7h16v13H4zM7 4h10v3M8 11h8m-8 4h5"/><path d="m17 3 2 2-2 2"/></svg>,
  catalog: <svg viewBox="0 0 24 24"><path d="M4 5.5 12 2l8 3.5v13L12 22l-8-3.5v-13Z"/><path d="m4 5.5 8 3.6 8-3.6M12 9.1V22"/><path d="M8 3.8 16 7.4"/></svg>,
  customers: <svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1M17 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 5v1"/></svg>,
  receiving: <svg viewBox="0 0 24 24"><path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 16v4h16v-4"/></svg>,
  orders: <svg viewBox="0 0 24 24"><path d="M7 3h10l3 4v14H4V3h3Zm0 0v5h10V3M8 13h8m-8 4h6"/></svg>,
  activity: <svg viewBox="0 0 24 24"><path d="M3 12h4l3-8 5 16 3-8h3"/></svg>,
  reports: <svg viewBox="0 0 24 24"><path d="M4 19V5m0 14h16"/><path d="m7 15 4-4 3 2 5-6"/><path d="M16 7h3v3"/></svg>,
  modules: <svg viewBox="0 0 24 24"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg>,
  studio: <svg viewBox="0 0 24 24"><path d="M4 5h16M4 12h16M4 19h16"/><circle cx="9" cy="5" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="19" r="2"/></svg>,
  users: <svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1M17 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 5v1"/></svg>,
  account: <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5"/><path d="M4 21a8 8 0 0 1 16 0M18 5l1.2-1.2M6 5 4.8 3.8"/></svg>,
  accessRequests: <svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="m8 11 2.5 2.5L16 8m-8 9h8"/></svg>,
  jobs: <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h3"/><circle cx="17" cy="15" r="3"/></svg>,
  workflows: <svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a4 4 0 0 1 4 4v5.5M6 8.5v5a4 4 0 0 0 4 4h5.5"/></svg>,
  assistant: <svg viewBox="0 0 24 24"><path d="M5 5.5A3.5 3.5 0 0 1 8.5 2h7A3.5 3.5 0 0 1 19 5.5v9a3.5 3.5 0 0 1-3.5 3.5H11l-5 4v-4.7A3.5 3.5 0 0 1 5 14.5v-9Z"/><path d="M9 9h6m-6 4h4"/></svg>,
};

const helpTargets:Record<string,Page>={
  'product-names':'catalog',
  'qr-settings':'account',
  'order-confirmation':'orders',
  'brain-history':'assistant',
  'brain-provider':'assistant',
  users:'users','employee-csv':'users','reset-preview':'users','reset-user-password':'users','change-password':'account','warehouse-access':'accessRequests',
  catalog:'catalog',replenishment:'replenishment','purchase-orders':'catalog','advance-shipment-notices':'receiving',
  receiving:'receiving','report-receiving-discrepancy':'receiving','resolve-receiving-discrepancy':'receiving',
  'context-notes':'inventory',
  'barcode-labels':'inventory',
  quality:'receiving','quality-disposal':'receiving',putaway:'receiving','cycle-count':'inventory','handling-markers':'inventory',
  orders:'orders',returns:'orders','shipment-journal':'reports',reports:'reports',offline:'inventory','module-starter':'modules',workflows:'workflows',
};

function HelpMenu({locale,t,navigate}:{locale:Locale;t:(key:MessageKey)=>string;navigate:(page:Page)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [guides,setGuides]=useState<HelpTopic[]|null>(null);
  const [failed,setFailed]=useState(false);
  const [query,setQuery]=useState('');
  useEffect(()=>{
    if (!open) return;
    const controller=new AbortController();
    void get<HelpTopic[]>('/help?locale='+locale,controller.signal).then(result=>{
      if (!controller.signal.aborted) setGuides(result);
    }).catch(()=>{if (!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[open,locale]);
  const hits=searchGuides(guides??[],query);
  return <>
    <button type="button" className="help-open" aria-label={t('helpTitle')} title={t('helpTitle')} aria-haspopup="dialog"
      onClick={()=>{setOpen(true);dialog.current?.showModal();dialog.current?.querySelector('input')?.focus();}}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.5 2.6C12 12.5 12 13 12 14m0 3h.01"/></svg>
    </button>
    <dialog ref={dialog} className="help-dialog" aria-labelledby="help-title"
      onClose={()=>{setOpen(false);setGuides(null);setFailed(false);setQuery('');}}>
      <header><h2 id="help-title">{t('helpTitle')}</h2>
        <button type="button" className="help-close" aria-label={t('helpClose')} onClick={()=>dialog.current?.close()}>×</button>
      </header>
      <input type="search" value={query} aria-label={t('helpSearch')} placeholder={t('helpSearch')} maxLength={100}
        onChange={event=>setQuery(event.target.value)} />
      <p>{t('helpNote')}</p>
      <div className="help-results" key={query}>
        {failed ? <p role="alert">{t('helpUnavailable')}</p> : !guides ? <p role="status">{t('loading')}</p>
          : !hits.length ? <p role="status">{t('helpMissing')}</p> : hits.map(guide=>{
            const target=helpTargets[guide.id];
            return <details key={guide.id} data-guide={guide.id}>
              <summary>{guide.topic}{!guide.allowed && <small>{t('helpRole')}</small>}</summary>
              <p>{guide.instruction}</p>
              <p className="help-audience">{guide.audience}</p>
              {guide.allowed && (guide.id==='messages'||guide.id==='broadcasts') && <button className="small-button" type="button" onClick={()=>{
                dialog.current?.close();document.querySelector<HTMLButtonElement>('.mail-trigger')?.click();
              }}>{t('helpOpen')} · {locale==='de'?'Nachrichten':'Messages'}</button>}
              {guide.allowed && target && <button className="small-button" type="button" onClick={()=>{
                dialog.current?.close();navigate(target);
              }}>{t('helpOpen')} · {t(target)}</button>}
            </details>;
          })}
      </div>
    </dialog>
  </>;
}

const pages: Page[] = ['overview', 'inventory', 'replenishment', 'catalog', 'customers', 'receiving', 'orders', 'activity', 'reports', 'modules', 'studio', 'users', 'accessRequests', 'jobs', 'workflows', 'assistant'];

function initialLocale(): Locale {
  try {
    const savedLocale = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (savedLocale === 'de' || savedLocale === 'en') return savedLocale;
  } catch {
    // Language selection still works when browser storage is disabled.
  }
  return navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}

function intlLocale(locale: Locale): string {
  return locale === 'de' ? 'de-DE' : 'en-GB';
}

function useCopy(locale: Locale) {
  return useCallback((key: MessageKey) => translate(locale, key), [locale]);
}

function formatIntegerQuantity(value: string | number, locale: Locale): string {
  return new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 3 }).format(Number(value));
}

function formatExactDecimal(value: string, locale: Locale): string {
  const [whole = '0', fraction] = value.split('.');
  const integer = new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 0 }).format(BigInt(whole));
  if (!fraction) return integer;
  const decimalSeparator = new Intl.NumberFormat(intlLocale(locale)).formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.';
  return `${integer}${decimalSeparator}${fraction}`;
}

function formatTime(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatUtcDate(value: string, locale: Locale): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

function localizedText(value: Record<string, string>, locale: Locale): string {
  return value[locale] ?? value.en ?? Object.values(value)[0] ?? '';
}

function canEditWarehouse(warehouses: Warehouse[], warehouseId: string): boolean {
  return warehouses.some((warehouse) => warehouse.id === warehouseId && warehouse.accessLevel === 'edit');
}

export function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t = useCopy(locale);
  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // The selected language remains active for this session.
    }
  }, [locale]);
  const [page, setPage] = useState<Page>('overview');
  const menu = useRef<HTMLDialogElement>(null);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 920px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 920px)');
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  const navigate = (next: Page) => {
    menu.current?.close();
    setPage(next);
    window.scrollTo(0,0);
  };
  const [globalSearch, setGlobalSearch] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [authMode, setAuthMode] = useState<AuthMode>('checking');
  const [welcome, setWelcome] = useState(false);
  const [enrollment,setEnrollment] = useState<RequiredEnrollment | null>(null);
  useEffect(()=>{
    if (!enrollment) return;
    const timer = window.setTimeout(()=>{setEnrollment(null);setAuthError(t('otpExpired'));},300000);
    return ()=>window.clearTimeout(timer);
  },[enrollment,t]);
  const [authError, setAuthError] = useState('');
  const [bootstrapTokenRequired, setBootstrapTokenRequired] = useState(false);
  const [resetSetupRequired,setResetSetupRequired]=useState(false);
  const [authInvalidCredentials, setAuthInvalidCredentials] = useState(false);
  const [loginTransition, setLoginTransition] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [tenantId, setTenantId] = useState('');
  const [offlineStorageFailed,setOfflineStorageFailed] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [connectionState, setConnectionState] = useState<ConnectionState>('checking');
  const [offlineCounts, setOfflineCounts] = useState<OfflineCountEntry[]>([]);
  const [offlinePickOrders, setOfflinePickOrders] = useState<OfflinePickOrder[]>([]);
  const [offlinePicks, setOfflinePicks] = useState<OfflinePickEntry[]>([]);
  const [offlineReceiptOrders, setOfflineReceiptOrders] = useState<OfflineReceiptOrder[]>([]);
  const [offlineReceipts, setOfflineReceipts] = useState<OfflineReceiptEntry[]>([]);
  const [offlinePutawayTasks, setOfflinePutawayTasks] = useState<OfflinePutawayTask[]>([]);
  const [offlinePutaways, setOfflinePutaways] = useState<OfflinePutawayEntry[]>([]);
  const [syncingOfflineQueue, setSyncingOfflineQueue] = useState(false);
  const connectingRef = useRef(false);
  const snapshotRef = useRef<Snapshot | null>(null);
  const authTransitionTimer = useRef<number | null>(null);
  const sessionTransitionPendingRef = useRef(isSessionTransitionPending());

  const [expiresAt,setExpiresAt] = useState('');
  useEffect(() => {
    if (authMode !== 'authenticated' || !currentUser || !tenantId) return;
    return watchSession({
      expiresAt,
      async probe(signal) {
        if (isSessionTransitionPending()) return 'current';
        try {
          const session = await get<{tenantId:string;user:AuthUser;expiresAt:string}>('/auth/me',signal);
          return session.tenantId === tenantId && offlineOwner(session.user) === offlineOwner(currentUser) && session.expiresAt === expiresAt
            ? 'current' : 'changed';
        } catch (issue) {
          if (issue instanceof ApiError && issue.status === 401 && issue.code === 'UNAUTHENTICATED') return 'revoked';
          throw issue;
        }
      },
      end(reason) {
        if (reason === 'changed' || isSessionTransitionPending() || sessionTransitionPendingRef.current) {
          window.location.reload();
          return;
        }
        invalidateOfflineIdentity();
        setCsrfToken('');
        setSnapshot(null);
        setOfflineMode(false);
        setCurrentUser(null);
        setPage('overview');
        setAuthError(t('sessionEnded'));
        setAuthMode('login');
      },
    });
  }, [authMode,currentUser,tenantId,expiresAt,t]);

  useEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);
  useEffect(() => {
    let recoveryTimer: number | null = null;
    const clearRecoveryTimer = () => {
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
      recoveryTimer = null;
    };
    const scheduleRecovery = () => {
      clearRecoveryTimer();
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = null;
        if (isSessionTransitionPending()) scheduleRecovery();
        else finishTransition();
      }, sessionTransitionRecoveryDelay());
    };
    const pauseForTransition = () => {
      sessionTransitionPendingRef.current = true;
      setSnapshot(null);
      setOfflineMode(false);
      setAuthMode('checking');
      scheduleRecovery();
    };
    const finishTransition = () => {
      if (isSessionTransitionPending()) {
        pauseForTransition();
        return;
      }
      clearRecoveryTimer();
      sessionTransitionPendingRef.current = false;
      window.location.reload();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_TRANSITION_KEY) return;
      const transitionId = sessionTransitionId(event.newValue) ?? sessionTransitionId(event.oldValue);
      if (transitionId && ownedSessionTransitions.has(transitionId)) return;
      if (event.newValue !== null) pauseForTransition();
      else finishTransition();
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(OFFLINE_SCOPE_CHANNEL);
      channel.onmessage = (event: MessageEvent<OfflineScopeMessage>) => {
        const message = event.data;
        if (message?.kind !== 'session-transition' || ownedSessionTransitions.has(message.id)) return;
        if (message.phase === 'begin') pauseForTransition();
        else finishTransition();
      };
    } catch { /* Storage events remain available when BroadcastChannel is not supported. */ }
    window.addEventListener('storage', onStorage);
    if (sessionTransitionPendingRef.current) pauseForTransition();
    return () => {
      clearRecoveryTimer();
      window.removeEventListener('storage', onStorage);
      channel?.close();
    };
  }, []);
  useEffect(() => {
    if (!currentUser || !tenantId) return;
    const identity = { tenantId, userId: offlineOwner(currentUser) };
    let checkingLiveIdentity = false;
    let locked=false;
    const invalidateIfChanged = () => {
      if(locked)return;
      if (sessionTransitionPendingRef.current || isSessionTransitionPending()) {
        sessionTransitionPendingRef.current = true;
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('checking');
        return;
      }
      const scopeMatch = originScopeMatches(identity);
      const replaced=replacedSession(readActiveOfflineScope(),identity,expiresAt);
      const purged=scopeMatch===false && readPendingOfflineCleanupScopes().some(item=>item.purge&&matchesOfflineScope(item,identity));
      if(replaced||purged){
        // A disconnected tab cannot rely on a page reload to hide cached data.
        locked=true;
        forgetTabIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setPage('overview');
        setAuthError(t(replaced?'offlineIdentityChanged':'sessionEnded'));
        setAuthMode(replaced?'unavailable':'login');
        return;
      }
      if (scopeMatch === false) {
        window.location.reload();
        return;
      }
      if (scopeMatch === null && !checkingLiveIdentity) {
        checkingLiveIdentity = true;
        void get<{ tenantId: string; user: AuthUser; csrfToken: string }>('/auth/me')
          .then((session) => {
            if (!matchesOfflineScope({ tenantId: session.tenantId, userId: offlineOwner(session.user) }, identity)) {
              window.location.reload();
              return;
            }
            setCsrfToken(session.csrfToken, session.user.generation ?? 0);
          })
          .catch(() => window.location.reload())
          .finally(() => { checkingLiveIdentity = false; });
      }
    };
    const onStorage = (event: StorageEvent) => {
      if ([OFFLINE_ACTIVE_SCOPE_KEY, OFFLINE_IDENTITY_BLOCKED_KEY, null].includes(event.key)) invalidateIfChanged();
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') invalidateIfChanged(); };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(OFFLINE_SCOPE_CHANNEL);
      channel.onmessage = (event: MessageEvent<OfflineScopeMessage>) => {
        if (event.data?.kind !== 'scope' || event.data.sender === tabSender) return;
        invalidateIfChanged();
        if (!locked && !sessionTransitionPendingRef.current && !matchesOfflineScope(event.data.scope, identity)) window.location.reload();
      };
    } catch { /* Storage and focus checks remain available. */ }
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', invalidateIfChanged);
    window.addEventListener('pageshow',invalidateIfChanged);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', invalidateIfChanged);
      window.removeEventListener('pageshow',invalidateIfChanged);
      document.removeEventListener('visibilitychange', onVisibility);
      channel?.close();
    };
  }, [currentUser, tenantId, expiresAt, t]);
  useEffect(() => () => {
    if (authTransitionTimer.current !== null) window.clearTimeout(authTransitionTimer.current);
  }, []);

  const refresh = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const userRequest = currentUser?.role === 'admin' ? get<ManagedUser[]>('/users') : Promise.resolve([] as ManagedUser[]);
      const deadLetterRequest = currentUser?.role === 'admin' ? get<DeadLetter[]>('/outbox/dead-letters') : Promise.resolve([] as DeadLetter[]);
      const deadLetterJobsRequest = currentUser?.role === 'admin' ? get<BackgroundJobDeadLetter[]>('/background-jobs/dead-letters') : Promise.resolve([] as BackgroundJobDeadLetter[]);
      const connectorDeadLettersRequest = currentUser?.role === 'admin' ? get<ConnectorRunDeadLetter[]>('/bridge/connector-runs/dead-letters') : Promise.resolve([] as ConnectorRunDeadLetter[]);
      const connectorUnknownOutcomesRequest = currentUser?.role === 'admin' ? get<ConnectorRunUnknownOutcome[]>('/bridge/connector-runs/outcome-unknown') : Promise.resolve([] as ConnectorRunUnknownOutcome[]);
      const connectorStagingBatchesRequest = currentUser?.role === 'admin' ? get<ConnectorStagingBatch[]>('/bridge/connector-staging/batches') : Promise.resolve([] as ConnectorStagingBatch[]);
      const workflowsRequest = currentUser?.role === 'admin' ? get<WorkflowRecord[]>('/workflows') : Promise.resolve([] as WorkflowRecord[]);
      const canManageCatalog = currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager';
      const catalogRequest = canManageCatalog ? get<Catalog>('/catalog') : Promise.resolve(null as Catalog | null);
      const [dashboard, products, warehouses, locations, orders, movements, inventory, modules, layout, users, catalog, deadLetters, deadLetterJobs, connectorDeadLetters, connectorUnknownOutcomes, connectorStagingBatches, workflows, suppliers, customers, purchaseOrders, purchaseOrderDiscrepancies, advanceShipmentNotices, qualityInspections, putawayTasks, cycleCountAdjustments, accessRequests, accessRequestWarehouses] = await Promise.all([
        get<Dashboard>('/dashboard'), get<Product[]>('/products'), get<Warehouse[]>('/warehouses').then(sites=>stockWarehouses(sites,currentUser?.role)), get<Location[]>('/locations'),
        get<Order[]>('/orders'), get<Movement[]>('/movements'), get<InventoryRow[]>('/inventory'), get<ManagedModule[]>('/modules'), get<DashboardLayoutRevision>('/dashboard/layout'), userRequest, catalogRequest, deadLetterRequest, deadLetterJobsRequest, connectorDeadLettersRequest, connectorUnknownOutcomesRequest, connectorStagingBatchesRequest, workflowsRequest,
        get<Supplier[]>('/suppliers'), get<Customer[]>('/customers'), get<PurchaseOrder[]>('/purchase-orders'), get<PurchaseOrderDiscrepancy[]>('/purchase-order-discrepancies'), get<AdvanceShipmentNotice[]>('/advance-shipment-notices'), get<QualityInspection[]>('/quality-inspections'), get<PutawayTask[]>('/putaway-tasks'), get<CycleCountAdjustment[]>('/cycle-count-adjustments'),
        get<WarehouseAccessRequest[]>('/warehouse-access-requests'), get<WarehouseAccessRequestOption[]>('/warehouse-access-requests/warehouses'),
      ]);
      const nextSnapshot = { dashboard, products, warehouses, locations, orders, movements, inventory, modules, layout, users, catalog, deadLetters, deadLetterJobs, connectorDeadLetters, connectorUnknownOutcomes, connectorStagingBatches, workflows, suppliers, customers, purchaseOrders, purchaseOrderDiscrepancies, advanceShipmentNotices, qualityInspections, putawayTasks, cycleCountAdjustments, accessRequests, accessRequestWarehouses };
      setSnapshot(nextSnapshot);
      const cache=currentUser?cacheableOfflineInventory(nextSnapshot,currentUser.id):null;
      setOfflinePickOrders(cache?.pickOrders??[]);
      setOfflineReceiptOrders(cache?.receiptOrders??[]);
      setOfflinePutawayTasks(cache?.putawayTasks??[]);
      setConnectionState('connected');
      setOfflineMode(false);
      if (currentUser && tenantId && cache) {
        void saveOfflineSnapshot(tenantId, offlineOwner(currentUser), cache).catch(() => setOfflineStorageFailed(true));
        void Promise.all([listOfflineCounts(tenantId, offlineOwner(currentUser)), listOfflinePicks(tenantId, offlineOwner(currentUser)), listOfflineReceipts(tenantId, offlineOwner(currentUser)), listOfflinePutaway(tenantId, offlineOwner(currentUser))]).then(async ([counts, picks, receipts, putaways]) => {
          const submittedCounts = counts.filter((entry) => entry.status === 'submitted');
          const submittedPicks = picks.filter((entry) => entry.status === 'submitted');
          const submittedReceipts = receipts.filter((entry) => entry.status === 'submitted');
          const submittedPutaways = putaways.filter((entry) => entry.status === 'submitted');
          await Promise.all([
            ...submittedCounts.map((entry) => deleteOfflineCount(entry.id).catch(() => undefined)),
            ...submittedPicks.map((entry) => deleteOfflinePick(entry.id).catch(() => undefined)),
            ...submittedReceipts.map((entry) => deleteOfflineReceipt(entry.id).catch(() => undefined)),
            ...submittedPutaways.map((entry) => deleteOfflinePutaway(entry.id).catch(() => undefined)),
          ]);
          setOfflineCounts(counts.filter((entry) => entry.status !== 'submitted'));
          setOfflinePicks(picks.filter((entry) => entry.status !== 'submitted'));
          setOfflineReceipts(receipts.filter((entry) => entry.status !== 'submitted'));
          setOfflinePutaways(putaways.filter((entry) => entry.status !== 'submitted'));
        }).catch(() => undefined);
      }
      return true;
    } catch (issue) {
      if (issue instanceof ApiError && issue.status === 401) {
        if (sessionTransitionPendingRef.current || isSessionTransitionPending()) {
          window.location.reload();
          return false;
        }
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
      } else {
        const offlineIdentity = readOfflineIdentity();
        if (!currentUser || !tenantId || !offlineIdentity
          || !matchesOfflineScope({ tenantId: offlineIdentity.tenantId, userId: offlineOwner(offlineIdentity.user) }, { tenantId, userId: offlineOwner(currentUser) })) {
          setSnapshot(null);
          setOfflineMode(false);
          setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
          setAuthError(t('offlineIdentityChanged'));
          setAuthMode('unavailable');
          return false;
        }
        if (!snapshotRef.current && currentUser && tenantId) {
          try {
            const cached = await readOfflineSnapshot<OfflineInventoryCache>(tenantId, offlineOwner(currentUser));
            if (cached && Date.now() - cached.storedAt <= OFFLINE_SNAPSHOT_TTL_MS) {
              const restored=restoreStockAccess(cached.snapshot,currentUser);
              setSnapshot(toOfflineSnapshot(restored));
              setOfflinePickOrders(restored.pickOrders);
              setOfflineReceiptOrders(restored.receiptOrders);
              setOfflinePutawayTasks(restored.putawayTasks);
            }
            else if (cached) void deleteOfflineSnapshot(tenantId, offlineOwner(currentUser)).catch(() => undefined);
          } catch { /* Continue with the connection error if the local cache cannot be read. */ }
        }
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('inventory');
        setError(issue instanceof Error ? issue.message : 'The local API is unavailable.');
      }
      return false;
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [currentUser, t, tenantId]);

  useEffect(() => {
    let mounted = true;
    void withAuthFlowLock(async () => {
      if (sessionTransitionPendingRef.current || isSessionTransitionPending()) {
        sessionTransitionPendingRef.current = true;
        return;
      }
      try {
        const session = await get<{ user: AuthUser; tenantId: string; csrfToken: string; expiresAt: string }>('/auth/me').catch((issue: unknown) => {
          if (issue instanceof ApiError && issue.status === 401) return null;
          throw issue;
        });
        if (!mounted) return;
        if (session) {
          await saveOfflineIdentity(session.tenantId, session.user, session.expiresAt);
          setExpiresAt(session.expiresAt);
          setCsrfToken(session.csrfToken, session.user.generation ?? 0);
          setCurrentUser(session.user);
          setTenantId(session.tenantId);
          setConnectionState('connected');
          setAuthMode('authenticated');
          return;
        }
        invalidateOfflineIdentity();
        setCsrfToken('');
        const status = await get<{ tenantId: string; bootstrapRequired: boolean; bootstrapTokenRequired: boolean; resetSetupRequired?: boolean; sampleDataDefault?: boolean }>('/auth/status');
        if (!mounted) return;
        setTenantId(status.tenantId);
        setBootstrapTokenRequired(status.bootstrapTokenRequired);
        setResetSetupRequired(!!status.resetSetupRequired);
        setAuthMode(status.bootstrapRequired ? 'bootstrap' : 'login');
      } catch (issue) {
        if (!mounted) return;
        if (issue instanceof OfflineIdentityCleanupError) {
          setCsrfToken('');
          setCurrentUser(null);
          setSnapshot(null);
          setOfflineMode(false);
          setAuthError(t('offlineIdentityCleanupFailed'));
          setAuthMode('unavailable');
        } else if (issue instanceof ApiError && issue.status === 401) {
          invalidateOfflineIdentity();
          setCsrfToken('');
          setAuthMode('login');
        } else {
          const cachedIdentity = readOfflineIdentity();
          if (cachedIdentity) {
            try {
              const cached = await readOfflineSnapshot<OfflineInventoryCache>(cachedIdentity.tenantId, offlineOwner(cachedIdentity.user));
              if (cached && Date.now() - cached.storedAt <= OFFLINE_SNAPSHOT_TTL_MS) {
                setExpiresAt(cachedIdentity.expiresAt);
                setCurrentUser(cachedIdentity.user);
                setTenantId(cachedIdentity.tenantId);
                const restored=restoreStockAccess(cached.snapshot,cachedIdentity.user);
                setSnapshot(toOfflineSnapshot(restored));
                setOfflinePickOrders(restored.pickOrders);
                setOfflineReceiptOrders(restored.receiptOrders);
                setOfflinePutawayTasks(restored.putawayTasks);
                setPage('inventory');
                setOfflineMode(true);
                setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
                setLoading(false);
                setAuthMode('authenticated');
                return;
              }
              if (cached) void deleteOfflineSnapshot(cachedIdentity.tenantId, offlineOwner(cachedIdentity.user)).catch(() => undefined);
            } catch { /* Continue to the unavailable screen if the local cache cannot be read. */ }
          }
          setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
          setAuthError(issue instanceof Error ? issue.message : 'The local API is unavailable.');
          setAuthMode('unavailable');
        }
      }
    }).catch(() => {
      if (!mounted) return;
      setAuthError(t('authTransitionFailed'));
      setAuthMode('unavailable');
    });
    return () => { mounted = false; };
  }, [t]);

  useEffect(() => {
    if (authMode === 'authenticated' && !offlineMode) void refresh();
  }, [authMode, offlineMode, refresh]);

  const submitAuth = useCallback(async (form: AuthForm) => {
    try {
      await withAuthFlowLock(() => withSessionTransition(async () => {
        setAuthError('');
        setAuthInvalidCredentials(false);
        try {
          const status = await get<{ tenantId: string; bootstrapRequired: boolean; bootstrapTokenRequired: boolean; resetSetupRequired?: boolean; sampleDataDefault?: boolean }>(`/auth/status?tenantId=${encodeURIComponent(form.tenantId)}`);
          setBootstrapTokenRequired(status.bootstrapTokenRequired);
          setResetSetupRequired(!!status.resetSetupRequired);
          if (status.bootstrapRequired !== (form.displayName !== undefined)) {
            setAuthMode(status.bootstrapRequired ? 'bootstrap' : 'login');
            setAuthError(t('authModeChanged'));
            return;
          }
          const path = status.bootstrapRequired ? '/auth/bootstrap' : '/auth/login';
          const payload = status.bootstrapRequired
            ? { ...form, tenantId: status.tenantId, ...(form.bootstrapToken ? { bootstrapToken: form.bootstrapToken } : {}) }
            : { tenantId: status.tenantId, username: form.username, password: form.password, otp: form.otp, enrollmentProof: form.enrollmentProof };
          const session = await post<{ user: AuthUser; csrfToken: string; expiresAt: string } | {enrollment:{secret:string;proof:string}}>(path, payload);
          if ('enrollment' in session) {
            setCsrfToken('');
            setTenantId(status.tenantId);
            setAuthMode('login');
            setEnrollment({...session.enrollment,tenantId:status.tenantId,username:form.username});
            return;
          }
          setEnrollment(null);
          try {
            await saveOfflineIdentity(status.tenantId, session.user, session.expiresAt);
            setExpiresAt(session.expiresAt);
          } catch (issue) {
            setCsrfToken(session.csrfToken, session.user.generation ?? 0);
            await post('/auth/logout', {}).catch(() => undefined);
            setCsrfToken('');
            throw issue;
          }
          setCsrfToken(session.csrfToken, session.user.generation ?? 0);
          setCurrentUser(session.user);
          setTenantId(status.tenantId);
          setOfflineMode(false);
          setConnectionState('connected');
          setWelcome(status.bootstrapRequired);
          const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          setLoginTransition(!reduceMotion);
          if (authTransitionTimer.current !== null) window.clearTimeout(authTransitionTimer.current);
          if (reduceMotion) {
            setAuthMode('authenticated');
            return;
          }
          authTransitionTimer.current = window.setTimeout(() => {
            setAuthMode('authenticated');
            setLoginTransition(false);
            authTransitionTimer.current = null;
          }, 540);
        } catch (issue) {
          const invalidCredentials = issue instanceof ApiError && issue.code === 'AUTH_FAILED';
          if (issue instanceof ApiError && issue.code === 'TOTP_SETUP_EXPIRED') {
            setEnrollment(null);
            setAuthError(t('otpExpired'));
            return;
          }
          setAuthInvalidCredentials(invalidCredentials);
          setAuthError(issue instanceof OfflineIdentityCleanupError ? t('offlineIdentityCleanupFailed')
            : issue instanceof ApiError && issue.code === 'BOOTSTRAP_TOKEN_INVALID' ? t('setupKeyInvalid')
            : issue instanceof ApiError && issue.code === 'RESET_SETUP_CODE_INVALID'
              ? (locale==='de'?'Der Einrichtungscode ist ungültig oder abgelaufen. Gehe zurück und gib einen neuen Code vom Betreiber ein.':'The setup code is invalid or expired. Go back and enter a new code from the operator.')
            : issue instanceof ApiError && (issue.code === 'TOTP_REQUIRED' || issue.code === 'TOTP_INVALID') ? t('otpRequired')
            : invalidCredentials ? t('authInvalidCredentials')
            : issue instanceof Error ? issue.message : 'The request could not be completed.');
        }
      }));
    } catch {
      setAuthError(t('authTransitionFailed'));
    }
  }, [t]);

  const signOut = useCallback(async () => {
    if (offlineMode) return;
    try {
      await withAuthFlowLock(async () => {
      if (!currentUser || !tenantId) {
        window.location.reload();
        return;
      }
      let liveSession: { tenantId: string; user: AuthUser; csrfToken: string };
      try {
        liveSession = await get('/auth/me');
      } catch (issue) {
        if (issue instanceof ApiError && issue.status === 401) window.location.reload();
        else setError(issue instanceof Error ? issue.message : 'The active session could not be verified.');
        return;
      }
      if (!matchesOfflineScope({ tenantId: liveSession.tenantId, userId: offlineOwner(liveSession.user) }, { tenantId, userId: offlineOwner(currentUser) })) {
        window.location.reload();
        return;
      }
      setCsrfToken(liveSession.csrfToken, liveSession.user.generation ?? 0);
      const owner=offlineOwner(currentUser);
      const confirmDeferredCleanup=()=>window.confirm(locale==='de'
        ? 'Der Browser kann den Offline-Speicher nicht prüfen oder löschen. Nur die Serversitzung beenden? Lokale Daten können auf dem Gerät bleiben. Beim nächsten Zugriff auf den Speicher werden auch ungesendete Vorgänge gelöscht. Gib das Gerät bis zur Bereinigung nicht weiter.'
        : 'The browser cannot check or clear offline storage. End the server session anyway? Local data may remain on this device. Cleanup will delete unsent tasks when storage is available again. Keep the device private until cleanup succeeds.');
      const review=await reviewOfflineLogout(tenantId,owner).catch(()=>null);
      if (!review) {
        if (!confirmDeferredCleanup()) return;
      } else if (offlineStorageFailed || review.unreadable) {
        if (!window.confirm(locale === 'de'
          ? 'Der Offline-Speicher konnte nicht vollständig gelesen werden. Abmelden löscht auch ungelesene lokale Vorgänge. Trotzdem abmelden?'
          : 'Offline storage could not be fully read. Signing out will also delete unread local tasks. Sign out anyway?')) return;
      } else if (review.pending && !window.confirm(t('offlineLogoutWarning')+'\n\n'+review.pending)) return;
      await withSessionTransition(async () => {
        setError('');
        let deferred=!review;
        try {
          if(review)await clearOfflineUserData(tenantId,owner,review);
        } catch (issue) {
          if (issue instanceof OfflineQueueChangedError) {
            setError(locale === 'de'
              ? 'Die Offline-Warteschlange hat sich geändert. Prüfe die offenen Vorgänge und melde dich erneut ab.'
              : 'The offline queue changed. Check pending tasks before signing out again.');
            return;
          }
          if(!confirmDeferredCleanup())return;
          deferred=true;
        }
        const clearLocalSession = async () => {
          let cleanupRecorded=true;
          if(deferred){
            // A confirmed server logout must not re-enable the old cache on same-user login.
            deferredLogout={tenantId,userId:owner,purge:true};
            rememberOfflineScopesForCleanup([deferredLogout]);
            cleanupRecorded=readPendingOfflineCleanupScopes().some(item=>item.purge&&matchesOfflineScope(item,{tenantId,userId:owner}));
            try {sessionStorage.removeItem(OFFLINE_SESSION_KEY);} catch { /* Block restoration below. */ }
            setGlobalOfflineBlock();
          } else clearOfflineIdentity();
          setCsrfToken('');
          setCurrentUser(null);
          setSnapshot(null);
          setOfflineCounts([]);
          setOfflinePickOrders([]);
          setOfflinePicks([]);
          setOfflineReceiptOrders([]);
          setOfflineReceipts([]);
          setOfflinePutawayTasks([]);
          setOfflinePutaways([]);
          setOfflineMode(false);
          setConnectionState('checking');
          setAuthMode('login');
          setAuthError(!cleanupRecorded ? (locale==='de'
            ? 'Serversitzung beendet. Der Browser konnte die Bereinigung nicht vormerken. Gib das Gerät nicht weiter. Lösche die Websitedaten vor der nächsten Nutzung. Dabei gehen ungesendete Vorgänge verloren.'
            : 'Server session ended. The browser could not schedule cleanup. Keep the device private. Clear site data before using it again. This will discard unsent tasks.')
            : deferred ? (locale==='de'
            ? 'Serversitzung beendet. Lokale Daten können noch auf dem Gerät liegen. Behebe das Speicherproblem und melde dich erneut an, bevor du das Gerät weitergibst.'
            : 'Server session ended. Local data may remain on this device. Restore storage access and sign in again before sharing this device.') : '');
          setAuthInvalidCredentials(false);
          setLoginTransition(false);
          setPage('overview');
        };
        try {
          await post('/auth/logout', {});
          await clearLocalSession();
        } catch (issue) {
          if (issue instanceof ApiError && issue.status === 401) await clearLocalSession();
          else setError(issue instanceof Error ? issue.message : 'The request could not be completed.');
        }
      });
      });
    } catch {
      setError(t('authTransitionFailed'));
    }
  }, [currentUser, offlineMode, offlineStorageFailed, locale, t, tenantId]);

  useEffect(() => {
    if (!currentUser || !tenantId) {
      setOfflineStorageFailed(false);
      setOfflineCounts([]);
      setOfflinePicks([]);
      setOfflinePickOrders([]);
      setOfflineReceiptOrders([]);
      setOfflineReceipts([]);
      setOfflinePutawayTasks([]);
      setOfflinePutaways([]);
      return;
    }
    let active = true;
    void Promise.all([listOfflineCounts(tenantId, offlineOwner(currentUser)), listOfflinePicks(tenantId, offlineOwner(currentUser)), listOfflineReceipts(tenantId, offlineOwner(currentUser)), listOfflinePutaway(tenantId, offlineOwner(currentUser))]).then(([counts, picks, receipts, putaways]) => {
      if (active) {
        setOfflineCounts(counts);
        setOfflinePicks(picks);
        setOfflineReceipts(receipts);
        setOfflinePutaways(putaways);
      }
    }).catch(() => { if (active) setOfflineStorageFailed(true); });
    return () => { active = false; };
  }, [currentUser, tenantId]);

  const syncOfflineQueue = useCallback(async (scopeTenantId = tenantId, scopeUserId = (currentUser ? offlineOwner(currentUser) : undefined)) => {
    if (!scopeTenantId || !scopeUserId || connectingRef.current) return false;
    connectingRef.current = true;
    setSyncingOfflineQueue(true);
    try {
      let liveSession: { tenantId: string; user: AuthUser };
      try {
        liveSession = await get<{ tenantId: string; user: AuthUser; csrfToken: string }>('/auth/me');
      } catch (issue) {
        if (issue instanceof ApiError && issue.status === 401) {
          if (sessionTransitionPendingRef.current || isSessionTransitionPending()) {
            window.location.reload();
            return false;
          }
          invalidateOfflineIdentity();
          setCsrfToken('');
          setCurrentUser(null);
          setSnapshot(null);
          setOfflineMode(false);
          setAuthMode('login');
          return false;
        }
        throw issue;
      }
      if (!matchesOfflineScope({ tenantId: liveSession.tenantId, userId: offlineOwner(liveSession.user) }, { tenantId: scopeTenantId, userId: scopeUserId })) {
        window.location.reload();
        return false;
      }
      const sendInScope = async <T,>(path: string, body: unknown, key: string): Promise<T> => {
        if (originScopeMatches({ tenantId: scopeTenantId, userId: scopeUserId }) === false) {
          window.location.reload();
          throw new ApiError('The active account changed before offline sync.', 409, 'OFFLINE_SCOPE_CHANGED');
        }
        return postWithIdempotency<T>(path, body, key);
      };
      const [countEntries, pickEntries, receiptEntries, putawayEntries] = await Promise.all([
        listOfflineCounts(scopeTenantId, scopeUserId),
        listOfflinePicks(scopeTenantId, scopeUserId),
        listOfflineReceipts(scopeTenantId, scopeUserId),
        listOfflinePutaway(scopeTenantId, scopeUserId),
      ]);
      const countResult = countEntries.length > 0
        ? await syncOfflineCounts(countEntries,
          (entry) => sendInScope('/counts', entry.body, entry.idempotencyKey),
          async (entry) => { await saveOfflineCount(entry); },
        )
        : null;
      setOfflineCounts(await listOfflineCounts(scopeTenantId, scopeUserId));
      if (countResult?.unauthorized) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        return false;
      }
      if (countResult?.retryLater) {
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('inventory');
        return false;
      }
      const pickResult = pickEntries.length > 0
        ? await syncOfflinePicks(pickEntries,
          (entry) => sendInScope(`/orders/${encodeURIComponent(entry.body.orderId)}/pick`, {
            lines: entry.body.lines,
            locationScans: entry.body.locationScans,
          }, entry.idempotencyKey),
          async (entry) => { await saveOfflinePick(entry); },
        )
        : null;
      setOfflinePicks(await listOfflinePicks(scopeTenantId, scopeUserId));
      if (pickResult?.unauthorized) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        return false;
      }
      if (pickResult?.retryLater) {
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('inventory');
        return false;
      }
      const receiptResult = receiptEntries.length > 0
        ? await syncOfflineReceipts(receiptEntries,
          (entry) => sendInScope(`/purchase-orders/${encodeURIComponent(entry.body.orderId)}/lines/${encodeURIComponent(entry.body.lineId)}/receive`, {
            locationId: entry.body.locationId,
            locationScanCode: entry.body.locationScanCode,
            quantity: entry.body.quantity,
            lotCode: entry.body.lotCode,
            expiryDate: entry.body.expiryDate,
            barcode: entry.body.barcode,
            ...(entry.body.serialNumbers ? { serialNumbers: entry.body.serialNumbers } : {}),
          }, entry.idempotencyKey),
          async (entry) => { await saveOfflineReceipt(entry); },
        )
        : null;
      setOfflineReceipts(await listOfflineReceipts(scopeTenantId, scopeUserId));
      if (receiptResult?.unauthorized) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        return false;
      }
      if (receiptResult?.retryLater) {
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('receiving');
        return false;
      }
      const putawayResult = putawayEntries.length > 0
        ? await syncOfflinePutaways(putawayEntries,
          (entry) => sendInScope(`/putaway-tasks/${encodeURIComponent(entry.taskId)}/complete`, entry.body, entry.idempotencyKey),
          async (entry) => { await saveOfflinePutaway(entry); },
        )
        : null;
      setOfflinePutaways(await listOfflinePutaway(scopeTenantId, scopeUserId));
      if (putawayResult?.unauthorized) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        return false;
      }
      if (putawayResult?.retryLater) {
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('receiving');
        return false;
      }
      const refreshed = await refresh(true);
      if (!refreshed) return false;
      const [updatedCounts, updatedPicks, updatedReceipts, updatedPutaways] = await Promise.all([
        listOfflineCounts(scopeTenantId, scopeUserId),
        listOfflinePicks(scopeTenantId, scopeUserId),
        listOfflineReceipts(scopeTenantId, scopeUserId),
        listOfflinePutaway(scopeTenantId, scopeUserId),
      ]);
      await Promise.all([
        ...updatedCounts.filter((entry) => entry.status === 'submitted').map((entry) => deleteOfflineCount(entry.id).catch(() => undefined)),
        ...updatedPicks.filter((entry) => entry.status === 'submitted').map((entry) => deleteOfflinePick(entry.id).catch(() => undefined)),
        ...updatedReceipts.filter((entry) => entry.status === 'submitted').map((entry) => deleteOfflineReceipt(entry.id).catch(() => undefined)),
        ...updatedPutaways.filter((entry) => entry.status === 'submitted').map((entry) => deleteOfflinePutaway(entry.id).catch(() => undefined)),
      ]);
      setOfflineCounts(updatedCounts.filter((entry) => entry.status !== 'submitted'));
      setOfflinePicks(updatedPicks.filter((entry) => entry.status !== 'submitted'));
      setOfflineReceipts(updatedReceipts.filter((entry) => entry.status !== 'submitted'));
      setOfflinePutaways(updatedPutaways.filter((entry) => entry.status !== 'submitted'));
      return true;
    } catch (issue) {
      if (issue instanceof OfflineStorageError) { setOfflineStorageFailed(true); return false; }
      setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
      setOfflineMode(true);
      setPage('inventory');
      return false;
    } finally {
      connectingRef.current = false;
      setSyncingOfflineQueue(false);
    }
  }, [currentUser, refresh, tenantId]);

  useEffect(() => {
    if (authMode !== 'authenticated' || offlineMode || connectionState !== 'connected' || !currentUser || !tenantId) return;
    let active = true;
    void Promise.all([listOfflineCounts(tenantId, offlineOwner(currentUser)), listOfflinePicks(tenantId, offlineOwner(currentUser)), listOfflineReceipts(tenantId, offlineOwner(currentUser)), listOfflinePutaway(tenantId, offlineOwner(currentUser))]).then(([counts, picks, receipts, putaways]) => {
      if (active && (counts.some((entry) => entry.status === 'queued') || picks.some((entry) => entry.status === 'queued') || receipts.some((entry) => entry.status === 'queued') || putaways.some((entry) => entry.status === 'queued'))) {
        void syncOfflineQueue(tenantId, offlineOwner(currentUser));
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [authMode, connectionState, currentUser, offlineMode, syncOfflineQueue, tenantId]);

  const reconnect = useCallback(async () => {
    if (!navigator.onLine || connectingRef.current) {
      if (!navigator.onLine) setConnectionState('offline');
      return;
    }
    connectingRef.current = true;
    try {
      const session = await get<{ user: AuthUser; tenantId: string; csrfToken: string; expiresAt: string }>('/auth/me');
      // Check the original session before saving any response. An old request
      // can finish after a peer has rotated or revoked the shared cookie.
      if(!currentUser)return;
      const identity={tenantId,userId:offlineOwner(currentUser)};
      const stillCurrent=()=>sessionIsCurrent(expiresAt) && !offlineIdentityBlocked &&
        !sessionTransitionPendingRef.current && originScopeMatches(identity)!==false &&
        !replacedSession(readActiveOfflineScope(),identity,expiresAt);
      if (!stillCurrent())return;
      if (session.expiresAt!==expiresAt || offlineOwner(session.user)!==identity.userId || session.tenantId!==tenantId) {
        setSnapshot(null);
        window.location.reload();
        return;
      }
      await saveOfflineIdentity(session.tenantId, session.user, session.expiresAt,stillCurrent);
      if(!stillCurrent())return;
      setCsrfToken(session.csrfToken, session.user.generation ?? 0);
      setCurrentUser(session.user);
      // Only a successful queue refresh switches back to online mode.
      connectingRef.current = false;
      await syncOfflineQueue(session.tenantId, offlineOwner(session.user));
    } catch (issue) {
      if (issue instanceof OfflineIdentityCleanupError) {
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthError(t('offlineIdentityCleanupFailed'));
        setAuthMode('unavailable');
      } else if (issue instanceof ApiError && issue.status === 401) {
        if (sessionTransitionPendingRef.current || isSessionTransitionPending()) {
          window.location.reload();
          return;
        }
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
      } else {
        setConnectionState('server_unavailable');
        setOfflineMode(true);
        setPage('inventory');
      }
    } finally {
      connectingRef.current = false;
    }
  }, [currentUser, expiresAt, refresh, syncOfflineQueue, t, tenantId]);

  useEffect(() => {
    const handleOffline = () => {
      setConnectionState('offline');
      if (!currentUser || !tenantId) return;
      const offlineIdentity = readOfflineIdentity();
      if (!offlineIdentity || !matchesOfflineScope(
        { tenantId: offlineIdentity.tenantId, userId: offlineOwner(offlineIdentity.user) },
        { tenantId, userId: offlineOwner(currentUser) },
      )) {
        setSnapshot(null);
        setOfflineMode(false);
        setAuthError(t('offlineIdentityChanged'));
        setAuthMode('unavailable');
        return;
      }
      setOfflineMode(true);
      setPage('inventory');
    };
    const handleOnline = () => { void reconnect(); };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [currentUser, reconnect, t, tenantId]);

  useEffect(() => {
    if (authMode !== 'authenticated' || (!offlineMode && connectionState === 'connected')) return;
    const timer = window.setInterval(() => { void reconnect(); }, 20_000);
    return () => window.clearInterval(timer);
  }, [authMode, connectionState, offlineMode, reconnect]);

  const submitCycleCount = useCallback(async (body: OfflineCycleCountBody) => {
    if (!currentUser || !tenantId) return false;
    setError('');
    setNotice('');
    const idempotencyKey = crypto.randomUUID();
    const enqueue = async () => {
      try {
        const entry = createOfflineCountEntry({ tenantId, userId: offlineOwner(currentUser), body, idempotencyKey });
        await saveOfflineCount(entry);
        const entries = await listOfflineCounts(tenantId, offlineOwner(currentUser));
        setOfflineCounts(entries);
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('inventory');
        setNotice(t('countQueuedOffline'));
        return true;
      } catch (issue) {
        setError(issue instanceof Error ? issue.message : t('offlineStorageError'));
        return false;
      }
    };
    if (offlineMode || connectionState !== 'connected' || !navigator.onLine) return enqueue();
    try {
      await postWithIdempotency('/counts', body, idempotencyKey);
      setNotice(t('successCount'));
      await refresh(true);
      return true;
    } catch (issue) {
      if (issue instanceof ApiError && issue.status === 401) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        setError(issue.message);
        return false;
      }
      if (!(issue instanceof ApiError) || issue.status >= 500 || issue.status === 408 || issue.status === 429) {
        setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
        setOfflineMode(true);
        setPage('inventory');
        return enqueue();
      }
      setError(issue instanceof Error ? issue.message : t('requestFailed'));
      return false;
    }
  }, [connectionState, currentUser, offlineMode, refresh, t, tenantId]);

  const removeOfflineCount = useCallback(async (id: string) => {
    await deleteOfflineCount(id).catch(() => undefined);
    if (currentUser && tenantId) {
      const entries = await listOfflineCounts(tenantId, offlineOwner(currentUser)).catch(() => []);
      setOfflineCounts(entries);
    }
  }, [currentUser, tenantId]);

  const queueOfflinePick = useCallback(async (order: OfflinePickOrder, body: OfflinePickBody) => {
    if (!currentUser || !tenantId) return false;
    setError('');
    setNotice('');
    try {
      const entry = createOfflinePickEntry({
        tenantId,
        userId: offlineOwner(currentUser),
        orderNumber: order.orderNumber,
        warehouseCode: order.warehouseCode,
        body,
        idempotencyKey: crypto.randomUUID(),
      });
      await saveOfflinePick(entry);
      setOfflinePicks(await listOfflinePicks(tenantId, offlineOwner(currentUser)));
      setNotice(t('pickQueuedOffline'));
      return true;
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('offlineStorageError'));
      return false;
    }
  }, [currentUser, t, tenantId]);

  const removeOfflinePick = useCallback(async (id: string) => {
    await deleteOfflinePick(id).catch(() => undefined);
    if (currentUser && tenantId) setOfflinePicks(await listOfflinePicks(tenantId, offlineOwner(currentUser)).catch(() => []));
  }, [currentUser, tenantId]);

  const queueOfflineReceipt = useCallback(async (metadata: OfflineReceiptMetadata, body: OfflineReceiptBody, idempotencyKey = crypto.randomUUID()) => {
    if (!currentUser || !tenantId) return false;
    setError('');
    setNotice('');
    try {
      const entry = createOfflineReceiptEntry({
        tenantId,
        userId: offlineOwner(currentUser),
        orderNumber: metadata.orderNumber,
        warehouseCode: metadata.warehouseCode,
        sku: metadata.sku,
        body,
        idempotencyKey,
      });
      await saveOfflineReceipt(entry);
      setOfflineReceipts(await listOfflineReceipts(tenantId, offlineOwner(currentUser)));
      setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
      setOfflineMode(true);
      setPage('receiving');
      setNotice(t('receiptQueuedOffline'));
      return true;
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('offlineStorageError'));
      return false;
    }
  }, [currentUser, t, tenantId]);

  const removeOfflineReceipt = useCallback(async (id: string) => {
    await deleteOfflineReceipt(id).catch(() => undefined);
    if (currentUser && tenantId) setOfflineReceipts(await listOfflineReceipts(tenantId, offlineOwner(currentUser)).catch(() => []));
  }, [currentUser, tenantId]);

  const queueOfflinePutaway = useCallback(async (metadata: OfflinePutawayMetadata, body: OfflinePutawayBody, idempotencyKey = crypto.randomUUID()) => {
    if (!currentUser || !tenantId) return false;
    setError('');
    setNotice('');
    try {
      const entry = createOfflinePutawayEntry({ tenantId, userId: offlineOwner(currentUser), ...metadata, body, idempotencyKey });
      await saveOfflinePutaway(entry);
      setOfflinePutaways(await listOfflinePutaway(tenantId, offlineOwner(currentUser)));
      setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
      setOfflineMode(true);
      setPage('receiving');
      setNotice(t('putawayQueuedOffline'));
      return true;
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('offlineStorageError'));
      return false;
    }
  }, [currentUser, t, tenantId]);

  const savePutawayTask = useCallback(async (task: PutawayTask, body: OfflinePutawayBody) => {
    const idempotencyKey = crypto.randomUUID();
    const sourceWarehouseId = snapshot?.locations.find((location) => location.id === task.sourceLocationId)?.warehouseId;
    const metadata: OfflinePutawayMetadata = {
      taskId: task.id,
      sku: task.sku,
      lotCode: task.lotCode,
      warehouseCode: snapshot?.warehouses.find((warehouse) => warehouse.id === sourceWarehouseId)?.code ?? '',
    };
    if (offlineMode || connectionState !== 'connected' || !navigator.onLine) {
      return queueOfflinePutaway(metadata, body, idempotencyKey);
    }
    setError('');
    setNotice('');
    try {
      await postWithIdempotency(`/putaway-tasks/${encodeURIComponent(task.id)}/complete`, body, idempotencyKey);
      setNotice(t('putawayTaskSaved'));
      setConnectionState('connected');
      setOfflineMode(false);
      await refresh(true);
      return true;
    } catch (issue) {
      if (issue instanceof ApiError && issue.status === 401) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        setError(issue.message);
        return false;
      }
      if (!(issue instanceof ApiError) || issue.status >= 500 || issue.status === 408 || issue.status === 429) {
        return queueOfflinePutaway(metadata, body, idempotencyKey);
      }
      setError(issue instanceof Error ? issue.message : t('putawayTaskFailed'));
      return false;
    }
  }, [connectionState, offlineMode, queueOfflinePutaway, refresh, snapshot, t]);

  const removeOfflinePutaway = useCallback(async (id: string) => {
    await deleteOfflinePutaway(id).catch(() => undefined);
    if (currentUser && tenantId) setOfflinePutaways(await listOfflinePutaway(tenantId, offlineOwner(currentUser)).catch(() => []));
  }, [currentUser, tenantId]);

  const receivePurchaseOrderLine = useCallback(async (metadata: OfflineReceiptMetadata, body: OfflineReceiptBody) => {
    const idempotencyKey = crypto.randomUUID();
    if (offlineMode || connectionState !== 'connected' || !navigator.onLine) {
      return queueOfflineReceipt(metadata, body, idempotencyKey);
    }
    setError('');
    setNotice('');
    try {
      const { orderId, lineId, ...receiptBody } = body;
      await postWithIdempotency(`/purchase-orders/${encodeURIComponent(orderId)}/lines/${encodeURIComponent(lineId)}/receive`, receiptBody, idempotencyKey);
      setNotice(t('purchaseOrderReceiptSaved'));
      setConnectionState('connected');
      setOfflineMode(false);
      await refresh(true);
      return true;
    } catch (issue) {
      if (issue instanceof ApiError && issue.status === 401) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
        setError(issue.message);
        return false;
      }
      if (!(issue instanceof ApiError) || issue.status >= 500 || issue.status === 408 || issue.status === 429) {
        return queueOfflineReceipt(metadata, body, idempotencyKey);
      }
      setError(issue instanceof Error ? issue.message : 'The receipt could not be completed.');
      return false;
    }
  }, [connectionState, offlineMode, queueOfflineReceipt, refresh, t]);

  const runAction = useCallback(async (action: () => Promise<unknown>, success: string) => {
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(success);
      setConnectionState('connected');
      setOfflineMode(false);
      await refresh(true);
      return true;
    } catch (issue) {
      if (issue instanceof ApiError && issue.status === 401) {
        invalidateOfflineIdentity();
        setCsrfToken('');
        setCurrentUser(null);
        setSnapshot(null);
        setOfflineMode(false);
        setAuthMode('login');
      } else {
        if (!(issue instanceof ApiError) || issue.status >= 500 || issue.status === 408 || issue.status === 429) {
          setConnectionState(navigator.onLine ? 'server_unavailable' : 'offline');
          setOfflineMode(true);
          setPage('inventory');
        }
        setError(issue instanceof ApiError && issue.code==='PRODUCT_IN_USE' ? t('linkedProduct') :
          issue instanceof Error ? issue.message : 'The request could not be completed.');
      }
      return false;
    }
  }, [refresh,locale]);

  const activeLocationCount = snapshot?.locations.length ?? 0;
  const body = useMemo(() => {
    if (loading) return <Loading message={t('loading')} />;
    if (!snapshot) return <div className="empty-state"><span className="empty-icon">!</span><h2>{t('errorTitle')}</h2><p>{error}</p><button className="button button-primary" onClick={() => void refresh()}>{t('refresh')}</button></div>;
    switch (page) {
      case 'overview': return <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'inventory': return <InventoryPage snapshot={snapshot} t={t} onAction={runAction} onSubmitCount={submitCycleCount} onSyncOfflineQueue={() => syncOfflineQueue()} onRemoveOfflineCount={removeOfflineCount} offlineCounts={offlineCounts} syncingOfflineQueue={syncingOfflineQueue} offlineMode={offlineMode} query={globalSearch} onQueryChange={setGlobalSearch} locale={locale} canApproveCounts={!offlineMode && (currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager')} />;
      case 'replenishment': return <ReplenishmentPage suggestions={snapshot.dashboard.replenishmentSuggestions} count={snapshot.dashboard.replenishmentSuggestionCount} warehouses={snapshot.warehouses} canManageProcurement={currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager'} t={t} locale={locale} onOpenReceiving={() => setPage('receiving')} onAction={runAction} />;
      case 'catalog': return currentUser && ['admin', 'warehouse_manager'].includes(currentUser.role) && snapshot.catalog
        ? <CatalogPage key={JSON.stringify([tenantId,currentUser.id,currentUser.generation])} locale={locale} catalog={snapshot.catalog} suppliers={snapshot.suppliers} isCatalogAdmin={currentUser.role === 'admin'} canManageSharedData={snapshot.catalog.canManageSharedCatalog ?? false} t={t} onAction={runAction} />
        : <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'customers': return <CustomerPage customers={snapshot.customers} canManage={currentUser?.role === 'admin' || snapshot.catalog?.canManageSharedCatalog === true} t={t} onAction={runAction} />;
      case 'receiving': return offlineMode
        ? <OfflineReceivingPage orders={offlineReceiptOrders} entries={offlineReceipts} putawayTasks={offlinePutawayTasks} putawayEntries={offlinePutaways} t={t} onQueue={(order, line, body) => queueOfflineReceipt({ orderId: order.id, lineId: line.id, orderNumber: order.orderNumber, warehouseCode: order.warehouseCode, sku: line.sku }, body)} onQueuePutaway={(task, body) => queueOfflinePutaway({ taskId: task.id, sku: task.sku, lotCode: task.lotCode, warehouseCode: task.warehouseCode }, body)} onRemove={removeOfflineReceipt} onRemovePutaway={removeOfflinePutaway} onSync={() => syncOfflineQueue()} syncing={syncingOfflineQueue} locale={locale} />
        : <ReceivingPage snapshot={snapshot} t={t} locale={locale} onAction={runAction} onReceive={receivePurchaseOrderLine} onCompletePutaway={savePutawayTask} canManageProcurement={currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager'} canManageSharedData={currentUser?.role === 'admin' || snapshot.catalog?.canManageSharedCatalog === true} canReceiveStock={currentUser?.role !== 'viewer' && snapshot.warehouses.some((item) => item.accessLevel === 'edit')} canInspectQuality={(currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager') && snapshot.warehouses.some((item) => item.accessLevel === 'edit')} />;
      case 'orders': return offlineMode
        ? <OfflinePickPage inventory={snapshot.inventory} orders={offlinePickOrders} entries={offlinePicks} t={t} onQueue={queueOfflinePick} onRemove={removeOfflinePick} onSync={() => syncOfflineQueue()} syncing={syncingOfflineQueue} locale={locale} />
        : <OrdersPage snapshot={snapshot} warehouses={snapshot.warehouses} canFulfill={currentUser?.role !== 'viewer'} currentUser={currentUser} t={t} onAction={runAction} locale={locale} onManageCustomers={() => setPage('customers')} />;
      case 'activity': return <ActivityPage movements={snapshot.movements} t={t} locale={locale} />;
      case 'reports': return <ReportsPage warehouses={snapshot.warehouses} t={t} locale={locale}
        canValue={currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager'} />;
      case 'modules': return <ModulesPage modules={snapshot.modules} locale={locale} t={t} isAdmin={currentUser?.role === 'admin'} onAction={runAction} />;
      case 'studio': return currentUser?.role === 'admin'
        ? <StudioPage modules={snapshot.modules} revision={snapshot.layout} locale={locale} t={t} onSaved={async () => { await refresh(true); }} onShowDashboard={() => setPage('overview')} />
        : <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'users': return currentUser?.role === 'admin' ? <UsersPage users={snapshot.users} warehouses={snapshot.warehouses} currentUserId={currentUser?.id ?? ''} t={t} locale={locale} onAction={runAction} /> : <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'account': return currentUser ? <AccountPage locale={locale} onRenew={async deadline=>{setExpiresAt(deadline); await saveOfflineIdentity(tenantId,currentUser,deadline);}} currentUser={currentUser} t={t} onAction={runAction} /> : <Overview role={undefined} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'accessRequests': return currentUser ? <AccessRequestsPage requests={snapshot.accessRequests} warehouses={snapshot.accessRequestWarehouses} currentUser={currentUser} t={t} locale={locale} onAction={runAction} /> : null;
      case 'jobs': return currentUser?.role === 'admin' ? <DeadLettersPage events={snapshot.deadLetters} jobs={snapshot.deadLetterJobs} connectorRuns={snapshot.connectorDeadLetters} connectorUnknownOutcomes={snapshot.connectorUnknownOutcomes} stagingBatches={snapshot.connectorStagingBatches} t={t} locale={locale} onAction={runAction} onRefresh={() => void refresh(true)} /> : <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'workflows': return currentUser?.role === 'admin' ? <WorkflowsPage workflows={snapshot.workflows} t={t} onAction={runAction} /> : <Overview role={currentUser?.role} snapshot={snapshot} t={t} locale={locale} onPage={setPage} />;
      case 'assistant': return <Suspense fallback={<Loading message={t('loading')} />}><LazyAssistantPage t={t} locale={locale} isAdmin={currentUser?.role === 'admin'} canManageCatalog={snapshot.catalog?.canManageSharedCatalog === true} modules={snapshot.modules} onRefresh={() => void refresh(true)} /></Suspense>;
    }
  }, [page, snapshot, t, loading, locale, error, refresh, runAction, globalSearch, currentUser, offlineMode, submitCycleCount, offlineCounts, syncingOfflineQueue, syncOfflineQueue, removeOfflineCount, offlinePickOrders, offlinePicks, queueOfflinePick, removeOfflinePick, offlineReceiptOrders, offlineReceipts, queueOfflineReceipt, removeOfflineReceipt, offlinePutawayTasks, offlinePutaways, queueOfflinePutaway, removeOfflinePutaway, savePutawayTask, receivePurchaseOrderLine]);

  if (authMode === 'checking') return <div className="auth-screen"><Loading message={t('loading')} /></div>;
  if (authMode === 'login' && enrollment) return <EnrollmentGate t={t} enrollment={enrollment} error={authError}
    submit={submitAuth} cancel={()=>{setEnrollment(null);setAuthError('');}} />;
  if (authMode === 'unavailable') return <AuthGate onLocaleChange={setLocale} mode="unavailable" locale={locale} error={authError} tenantId={tenantId} bootstrapTokenRequired={bootstrapTokenRequired} resetSetupRequired={resetSetupRequired} onTenantIdChange={setTenantId} onSubmit={submitAuth} invalidCredentials={false} transitioning={false} />;
  if (authMode === 'bootstrap' || authMode === 'login') return <AuthGate onLocaleChange={setLocale} mode={authMode} locale={locale} error={authError} tenantId={tenantId} bootstrapTokenRequired={bootstrapTokenRequired} resetSetupRequired={resetSetupRequired} onTenantIdChange={setTenantId} onSubmit={submitAuth} invalidCredentials={authInvalidCredentials} transitioning={loginTransition} />;

  if (/^\/scanner\/?$/.test(location.pathname) && currentUser) {
    if (!snapshot) return body;
    return <Suspense fallback={<Loading message={t('loading')} />}>
      <Scanner key={JSON.stringify([tenantId,currentUser.id,currentUser.generation])}
        data={snapshot} locale={locale} account={currentUser.displayName} offline={offlineMode || connectionState!=='connected'}
        canCount={currentUser.role!=='viewer'} submit={submitCycleCount} signOut={()=>void signOut()}
        refresh={()=>void refresh(true)} sync={()=>void syncOfflineQueue()} syncing={syncingOfflineQueue}
        queued={offlineCounts} error={error} notice={notice} />
    </Suspense>;
  }
  const sidebar = <aside className="sidebar">
        <div className="brand"><div className="brand-mark"><BrandLogo mobileAlternate /></div><div><span className="brand-name">Squirrel</span><span className="brand-product">LEAFYPAW</span></div>
          <button type="button" className="menu-close" aria-label={locale === 'de' ? 'Menü schließen' : 'Close menu'} onClick={()=>menu.current?.close()}><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19"/></svg></button>
        </div>
        <div className="sidebar-scroll">
        <div className="sidebar-label">{t('workspace')}</div>
        <nav className="nav-list" aria-label={t('workspace')}>
          {pages.slice(0, 2).filter((item) => !offlineMode || item === 'inventory').map((item) => <NavItem key={item} page={item} active={page === item} icon={icons[item]} label={t(item)} onClick={() => navigate(item)} />)}
          {!offlineMode && <NavItem page="assistant" active={page === 'assistant'} icon={icons.assistant} label={t('assistant')} onClick={() => navigate('assistant')} />}
        </nav>
        <div className="sidebar-label sidebar-label-spaced">{t('operations')}</div>
        <nav className="nav-list" aria-label={t('operations')}>
          {offlineMode && (offlinePickOrders.length > 0 || offlinePicks.length > 0) && <NavItem page="orders" active={page === 'orders'} icon={icons.orders} label={t('orders')} count={offlinePicks.filter((entry) => entry.status !== 'submitted').length} onClick={() => navigate('orders')} />}
          {offlineMode && (offlineReceiptOrders.length > 0 || offlineReceipts.length > 0 || offlinePutawayTasks.length > 0 || offlinePutaways.length > 0) && <NavItem page="receiving" active={page === 'receiving'} icon={icons.receiving} label={t('receiving')} count={offlineReceipts.filter((entry) => entry.status !== 'submitted').length + offlinePutaways.filter((entry) => entry.status !== 'submitted').length} onClick={() => navigate('receiving')} />}
          {!offlineMode && pages.slice(2).filter((item) => item !== 'assistant').filter((item) => !['users', 'studio', 'jobs', 'workflows'].includes(item) || currentUser?.role === 'admin').filter((item) => item !== 'catalog' || currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager').map((item) => <NavItem key={item} page={item} active={page === item} icon={icons[item]} label={t(item)} count={item === 'orders' ? snapshot?.dashboard.openOrderCount : item === 'jobs' ? (snapshot?.deadLetters.length ?? 0) + (snapshot?.deadLetterJobs.length ?? 0) + (snapshot?.connectorDeadLetters.length ?? 0) + (snapshot?.connectorUnknownOutcomes.length ?? 0) : item === 'accessRequests' ? snapshot?.accessRequests.filter((request) => request.status === 'pending' && request.requesterId !== currentUser?.id).length : undefined} onClick={() => navigate(item)} />)}
        </nav>
        </div>
        <div className="sidebar-bottom">
          <div className="warehouse-card"><div className="warehouse-dot"/><div><strong>{t("tenantId")}</strong><span title={tenantId}>{tenantId}</span></div></div>
          <div className="profile"><button className={`profile-account ${page === 'account' ? 'active' : ''}`} onClick={() => navigate('account')} aria-label={t('account')} title={t('account')}><span className="avatar">{currentUser?.displayName.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</span><span className="profile-copy"><strong>{currentUser?.displayName}</strong><span>{currentUser?.role}</span></span></button><button className="sign-out-button" onClick={() => void signOut()} disabled={offlineMode} title={offlineMode ? t('signOutWhenOnline') : undefined}>{t('signOut')}</button></div>
        </div>
      </aside>;

  return (
    <div className="app-shell">
      {currentUser && !offlineMode && <PhoneApproval key={currentUser.id} tenant={tenantId} username={currentUser.username} de={locale==='de'} />}
      {compact ? <dialog className="mobile-menu" aria-label="Navigation" ref={menu}
        onClick={event => { if (event.target === event.currentTarget) menu.current?.close(); }}>{sidebar}</dialog> : sidebar}
      <main className="main-shell">
        <header className="topbar">
          {compact && <button className="menu-open" aria-haspopup="dialog" type="button" aria-label={locale === 'de' ? 'Menü öffnen' : 'Open menu'} onClick={()=>menu.current?.showModal()}><svg viewBox="0 0 24 24"><path d="M3 5h18M3 12h18M3 19h18"/></svg></button>}
          <picture className="mobile-app-logo" aria-hidden="true"><source media="(max-width: 620px)" srcSet="/squirrel-logo-hex-128.png" /><img src="/squirrel-logo-circle-128.png" alt="" /></picture>
          <div className="breadcrumb"><span>{t('workspace')}</span><span className="crumb-slash">/</span><strong>{t(page)}</strong></div>
          <div className="topbar-actions">
            <label className="global-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input aria-label={t('search')} placeholder={t('search')} value={globalSearch} onFocus={() => setPage('inventory')} onChange={(event) => { setGlobalSearch(event.target.value); setPage('inventory'); }} /></label>
            <div className={`connection-pill connection-${connectionState}`} role="status"><span className="connection-dot"/><span>{t(connectionState === 'connected' ? 'onlineLabel' : connectionState === 'offline' ? 'offlineLabel' : 'serverUnavailableLabel')}</span></div>
            {!offlineMode && currentUser && <Messages key={JSON.stringify([tenantId,currentUser.id,currentUser.role])} userId={currentUser.id} admin={currentUser.role==='admin'} locale={locale}/>}
            {!offlineMode && <HelpMenu key={currentUser?.id} locale={locale} t={t} navigate={navigate} />}
            <button className="locale-button" onClick={() => setLocale(locale === 'en' ? 'de' : 'en')} aria-label={t('changeLanguage')}>{locale === 'en' ? 'DE' : 'EN'}</button>
          </div>
        </header>

        <section className="page-content">
          {welcome && page==='overview' && currentUser?.role==='admin' && !offlineMode && snapshot &&
            <section className="setup-welcome" aria-labelledby="setup-ready">
              <div>
                <strong id="setup-ready">{locale==='de'?'Dein Konto ist eingerichtet.':'Your account is ready.'}</strong>
                <p>{snapshot.warehouses.length
                  ? (locale==='de'?'Öffne den Bestand, um deine Artikel zu sehen.':'Open inventory to see your products.')
                  : (locale==='de'?'Lege als Erstes ein Lager in den Stammdaten an.':'Create your first warehouse in Catalog.')}</p>
              </div>
              <button className="button button-primary" onClick={()=>navigate(snapshot.warehouses.length?'inventory':'catalog')}>
                {snapshot.warehouses.length?t('inventory'):t('catalog')}
              </button>
              <button className="button" onClick={()=>setWelcome(false)}>{locale==='de'?'Fertig':'Done'}</button>
              <details>
                <summary>{locale==='de'?'Erweitert · Apps und Zugriffsrechte':'Advanced · Apps and permissions'}</summary>
                <div>
                  <button className="button" onClick={()=>navigate('modules')}>{locale==='de'?'Module ansehen':'Review modules'}</button>
                  <button className="button" onClick={()=>navigate('users')}>{locale==='de'?'Benutzer und Lagerrechte':'Users and warehouse access'}</button>
                  <button className="button" onClick={()=>navigate('account')}>{locale==='de'?'Konto schützen':'Secure your account'}</button>
                </div>
              </details>
            </section>}
          {offlineMode && sessionIsCurrent(expiresAt) && <div role="status" className="notice offline-deadline">
            <span>{locale === 'de' ? 'Sitzungsende am ' : 'Session ends on '}
              <time dateTime={expiresAt}>{new Intl.DateTimeFormat(intlLocale(locale),{dateStyle:'short',timeStyle:'medium'}).format(new Date(expiresAt))}</time>.
              {locale === 'de' ? ' Stelle die Verbindung vorher wieder her. Beim Sitzungsende werden ungesendete Vorgänge gelöscht.' : ' Reconnect before then. Unsent tasks are deleted when the session ends.'}
            </span>
          </div>}
          {offlineStorageFailed && <div role="alert" className="notice notice-error">{locale === 'de' ? 'Geschützter Offline-Speicher nicht verfügbar. Ungesendete Vorgänge können fehlen. Prüfe die Browserdaten vor dem Abmelden.' : 'Protected offline storage is unavailable. Unsent tasks may be hidden. Check browser storage before signing out.'}</div>}
          {notice && <div role="status" className="notice notice-success"><span className="notice-check"><CheckIcon /></span>{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
          {error && snapshot && <div role="alert" className="notice notice-error"><span>!</span>{error}<button onClick={() => setError('')} aria-label="Dismiss">×</button></div>}
          {body}
          {snapshot && <div className="page-footer"><span><span className="footer-leaf"><LeafMark /></span> {t('demoNotice')}</span><span>{activeLocationCount} {t('locations')} · {t('today')}, {new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' }).format(new Date())}</span></div>}
        </section>
      </main>
    </div>
  );
}

function AuthGate({ mode, locale, onLocaleChange, error, tenantId, bootstrapTokenRequired, resetSetupRequired, onTenantIdChange, onSubmit, invalidCredentials, transitioning }: {
  mode: 'bootstrap' | 'login' | 'unavailable';
  onLocaleChange: (locale: Locale) => void;
  locale: Locale;
  error: string;
  tenantId: string;
  bootstrapTokenRequired: boolean;
  resetSetupRequired: boolean;
  onTenantIdChange: (tenantId: string) => void;
  onSubmit: (form: AuthForm) => Promise<void>;
  invalidCredentials: boolean;
  transitioning: boolean;
}) {
  const t = useCopy(locale);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [tenantRequiresBootstrapToken, setTenantRequiresBootstrapToken] = useState(bootstrapTokenRequired);
  const [resetSetup,setResetSetup]=useState(resetSetupRequired);
  useEffect(()=>setResetSetup(resetSetupRequired),[resetSetupRequired]);
  const [submitting, setSubmitting] = useState(false);
  const [bootstrapForTenant, setBootstrapForTenant] = useState(mode === 'bootstrap');
  const [tenantLookupError, setTenantLookupError] = useState('');
  const [otp, setOtp] = useState('');
  const [forgotPasswordHelp, setForgotPasswordHelp] = useState(false);

  useEffect(() => { setBootstrapForTenant(mode === 'bootstrap'); }, [mode]);
  useEffect(() => { setTenantRequiresBootstrapToken(bootstrapTokenRequired); }, [bootstrapTokenRequired]);

  const [adminStep, setAdminStep] = useState(false);
  const [sampleData, setSampleData] = useState<boolean | undefined>();
  const [confirmation,setConfirmation] = useState('');
  const [mismatch,setMismatch] = useState(false);
  const lookup = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{ title.current?.focus(); }, [adminStep,bootstrapForTenant]);

  const inspectTenant = async () => {
    const id = ++lookup.current;
    if (!tenantId.trim()) return;
    try {
      const status = await get<{ tenantId: string; bootstrapRequired: boolean; bootstrapTokenRequired: boolean; resetSetupRequired?: boolean; sampleDataDefault?: boolean }>(`/auth/status?tenantId=${encodeURIComponent(tenantId.trim())}`);
      if (id !== lookup.current) return;
      onTenantIdChange(status.tenantId);
      setBootstrapForTenant(status.bootstrapRequired);
      setTenantRequiresBootstrapToken(status.bootstrapTokenRequired);
      setResetSetup(!!status.resetSetupRequired);
      setTenantLookupError('');
      return status;
    } catch (issue) {
      if (id !== lookup.current) return;
      setTenantLookupError(issue instanceof Error ? issue.message : 'That workspace was not found.');
    }
  };

  if (mode === 'unavailable') {
    return <main className="auth-screen"><section className="auth-card">
      <div className="brand auth-brand"><div className="brand-mark"><BrandLogo /></div><div><span className="brand-name">leafypaw</span><span className="brand-product">SQUIRREL</span></div></div>
      <h1>{t('authUnavailable')}</h1><p>{error}</p>
      <button className="button button-primary auth-submit" onClick={() => window.location.reload()}>{t('retry')}</button>
    </section></main>;
  }

  const bootstrap = bootstrapForTenant;
  const workspaceStep = bootstrap && !adminStep;
  const de = locale === 'de';
  const tenantField = <label>{t('tenantId')}<input value={tenantId} onChange={(event) => {
    lookup.current++;
    onTenantIdChange(event.target.value);
    setResetSetup(false);
    setTenantRequiresBootstrapToken(false);
    setSampleData(undefined);
    setTenantLookupError('');
    setBootstrapToken('');
    setPassword('');
    setConfirmation('');
    setMismatch(false);
  }} onBlur={() => { if (!bootstrap) void inspectTenant(); }} autoComplete="organization" maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,79}" required /></label>;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || transitioning) return;
    setSubmitting(true);
    try {
      if (workspaceStep) {
        const status = await inspectTenant();
        if (status?.bootstrapRequired && (!status.bootstrapTokenRequired || bootstrapToken.length >= 32)) {
          setSampleData(previous => status.sampleDataDefault === undefined ? undefined : previous ?? status.sampleDataDefault);
          setAdminStep(true);
        }
        return;
      }
      if (bootstrap && password !== confirmation) {
        setMismatch(true);
        return;
      }
      await onSubmit({ tenantId: tenantId.trim(), username, password,
        ...(!bootstrap && otp ? {otp} : {}),
        ...(bootstrap ? { displayName: displayName.trim(), ...(sampleData === undefined ? {} : {sampleData}), ...(bootstrapToken ? {bootstrapToken} : {}) } : {}) });
    } finally {
      setOtp('');
      setSubmitting(false);
    }
  };

  return <main className={`auth-screen ${bootstrap ? 'auth-screen-setup' : 'auth-screen-login'} ${transitioning ? 'auth-screen-exit' : ''}`}>
    <section className={`auth-card ${bootstrap ? 'auth-card-setup' : ''}`} aria-labelledby="auth-heading">
      <div className="brand auth-brand"><div className="brand-mark"><BrandLogo /></div>
        <div><span className="brand-name">Squirrel</span><span className="brand-product">LEAFYPAW</span></div>
        <button type="button" className="locale-button" onClick={()=>onLocaleChange(de ? 'en' : 'de')} aria-label={t('changeLanguage')}>{de ? 'English' : 'Deutsch'}</button>
      </div>
      <div>
        {bootstrap && <div className="setup-progress">
          <div className="eyebrow">{de ? 'Einrichtung' : 'Setup'} · {adminStep ? 2 : 1} / 2</div>
          <div aria-hidden="true"><span /><span className={adminStep ? '' : 'pending'} /></div>
        </div>}
        <h1 id="auth-heading" ref={title} tabIndex={-1}>{forgotPasswordHelp && !bootstrap ? t('recoveryReset') : workspaceStep ? (de ? 'Willkommen bei Squirrel' : 'Welcome to Squirrel') : t(bootstrap ? 'setupTitle' : 'signInTitle')}</h1>
        <p>{forgotPasswordHelp && !bootstrap ? t('forgotPasswordHelp') : workspaceStep ? (de ? 'Dein Arbeitsbereich ist vorbereitet. Als Nächstes legst du dein Konto an und entscheidest, ob du Beispieldaten möchtest.' : 'Your workspace is ready. Next, create your account and choose whether to include sample data.') : t(bootstrap ? 'setupSubtitle' : 'signInSubtitle')}</p>
      </div>
      {forgotPasswordHelp && !bootstrap ? <RecoveryForm t={t} login={{username, tenantId, back: (name, tenant) => {
        setUsername(name); onTenantIdChange(tenant); setForgotPasswordHelp(false);
      }}} /> : <form className="auth-form" onSubmit={(event) => void submit(event)}>
        {!bootstrap && tenantField}
        {workspaceStep && <details className="setup-advanced" onInvalidCapture={event=>{event.currentTarget.open=true;}}>
          <summary>{de?'Erweitert':'Advanced'}</summary>
          <p>{de?'Ändere die Kennung nur, wenn du eine andere von deiner Organisation erhalten hast.':'Only change this ID if your organization gave you a different one.'}</p>
          {tenantField}
        </details>}
        {tenantLookupError && <div role="alert" className="auth-error">{tenantLookupError}</div>}
        {workspaceStep && tenantRequiresBootstrapToken && <label>
          {resetSetup ? (de?'Einmaliger Einrichtungscode':'One-time setup code') : t('bootstrapToken')}
          <input type="password" name="bootstrapToken" value={bootstrapToken} onChange={(event) => setBootstrapToken(resetSetup ? event.target.value.trim() : event.target.value)}
            autoComplete="off" minLength={resetSetup?64:32} maxLength={resetSetup?64:256} required />
          <small>{resetSetup ? (de?'Nach dem Zurücksetzen erhältst du vom Betreiber einen neuen Code. Er gilt 15 Minuten.':'After a reset, get a new code from the operator. It expires after 15 minutes.') : t('bootstrapTokenHint')}</small>
        </label>}
        {bootstrap && adminStep && <>
          <div className="setup-tenant"><span>{t('tenantId')}</span><strong>{tenantId}</strong></div>
          {sampleData !== undefined && <label className="setup-samples">
            <input type="checkbox" name="sampleData" checked={sampleData} disabled={submitting} onChange={event => setSampleData(event.target.checked)} />
            <span>{de ? 'Beispieldaten anlegen' : 'Include sample data'}
              <small>{sampleData
                ? (de ? 'Ein Lager, vier Artikel und ein reservierter Auftrag zum Ausprobieren.' : 'Try one warehouse, four products and a reserved order.')
                : (de ? 'Leerer Start. Du legst dein erstes Lager selbst an.' : 'Start empty and create your first warehouse yourself.')}</small>
            </span>
          </label>}
          <label>{t('displayName')}<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" pattern=".*\S.*" maxLength={120} required /></label>
        </>}
        {!workspaceStep && <>
          <label>{t('username')}<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" minLength={3} maxLength={48} pattern="[A-Za-z0-9._\-]{3,48}" required />
            {bootstrap && <small>{de ? '3–48 Zeichen aus A–Z, a–z, 0–9, Punkt, Bindestrich oder Unterstrich' : '3–48 characters using A–Z, a–z, 0–9, dots, hyphens or underscores'}</small>}
          </label>
          <label>{t('password')}<input className={`auth-password-input ${invalidCredentials ? 'auth-password-invalid' : ''}`} aria-invalid={invalidCredentials} type="password" value={password} onChange={(event) => {setPassword(event.target.value); setMismatch(false);}} autoComplete={bootstrap ? 'new-password' : 'current-password'} minLength={bootstrap ? 12 : 1} maxLength={128} required />
            {bootstrap && <small>{de ? 'Mindestens 12 Zeichen' : 'At least 12 characters'}</small>}
          </label>
          {bootstrap && <label>{de ? 'Passwort wiederholen' : 'Confirm password'}<input type="password" aria-invalid={mismatch} value={confirmation} onChange={event=>{setConfirmation(event.target.value);setMismatch(false);}} autoComplete="new-password" maxLength={128} required /></label>}
          {mismatch && <div role="alert" className="auth-error">{de ? 'Die Passwörter stimmen nicht überein.' : 'The passwords do not match.'}</div>}
        </>}
        {!bootstrap && <label>{t('otpLogin')}<input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={event => setOtp(event.target.value)} /></label>}
        {!bootstrap && <div className="auth-forgot-wrap"><button className="auth-forgot-link" type="button" onClick={() => { setPassword(''); setOtp(''); setForgotPasswordHelp(true); }}>{t('forgotPassword')}</button></div>}
        {error && <div role="alert" className="auth-error">{error}</div>}
        <div className="setup-actions">
          {bootstrap && adminStep && <button className="button" type="button" disabled={submitting || transitioning} onClick={()=>{setAdminStep(false);setMismatch(false);setPassword('');setConfirmation('');}}>{de ? 'Zurück' : 'Back'}</button>}
          <button className="button button-primary auth-submit" type="submit" disabled={submitting || transitioning}>{submitting ? t('loading') : workspaceStep ? (de ? 'Weiter' : 'Continue') : t(bootstrap ? 'createAccount' : 'signIn')}</button>
        </div>
      </form>}
      {!bootstrap && !forgotPasswordHelp && <DesktopLogin key={tenantId} tenant={tenantId} de={de} disabled={submitting || transitioning} />}
    </section>
  </main>;
}

function AccessRequestsPage({ requests, warehouses, currentUser, t, locale, onAction }: {
  requests: WarehouseAccessRequest[];
  warehouses: WarehouseAccessRequestOption[];
  currentUser: AuthUser;
  t: (key: MessageKey) => string;
  locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [requestLevels, setRequestLevels] = useState<Record<string, 'view' | 'edit'>>({});
  const [requestNote, setRequestNote] = useState('');
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({});
  const canReview = currentUser.role === 'admin' || currentUser.role === 'warehouse_manager';
  const ownRequests = requests.filter((request) => request.requesterId === currentUser.id);
  const pendingApprovals = requests.filter((request) => request.requesterId !== currentUser.id && request.status === 'pending');

  const submitRequest = (warehouse: WarehouseAccessRequestOption) => {
    const accessLevel = warehouse.accessLevel === 'view' ? 'edit' : requestLevels[warehouse.id] ?? 'view';
    void onAction(() => post('/warehouse-access-requests', {
      warehouseId: warehouse.id,
      accessLevel,
      note: requestNote,
    }), t('accessRequestSent')).then((saved) => {
      if (saved) setRequestNote('');
    });
  };

  const decide = (request: WarehouseAccessRequest, decision: 'approved' | 'denied') => {
    const reason = decisionReasons[request.id]?.trim();
    const validReason = reason && reason.length >= 3 ? reason : undefined;
    void onAction(() => post('/warehouse-access-requests/' + request.id + '/decision', {
      decision,
      ...(validReason ? { reason: validReason } : {}),
    }), t(decision === 'approved' ? 'accessRequestApproved' : 'accessRequestDenied')).then((saved) => {
      if (saved) setDecisionReasons((previous) => {
        const next = { ...previous };
        delete next[request.id];
        return next;
      });
    });
  };

  return <>
    <PageHeading eyebrow={t('accessRequestsEyebrow')} title={t('accessRequests')} subtitle={t('accessRequestsSubtitle')} />
    <section className="panel count-panel access-request-panel">
      <PanelHeader title={t('requestWarehouseAccess')} subtitle={t('requestWarehouseAccessHint')} />
      {currentUser.role === 'admin' ? <p className="access-request-note">{t('adminAlreadyHasAccess')}</p> : <>
        <label className="access-request-note-field">{t('accessRequestNote')}<textarea value={requestNote} onChange={(event) => setRequestNote(event.target.value)} maxLength={500} rows={2} /></label>
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th>{t('warehouse')}</th><th>{t('currentAccess')}</th><th>{t('requestedAccess')}</th><th>{t('requestStatus')}</th><th>{t('accountControls')}</th></tr></thead>
          <tbody>{warehouses.map((warehouse) => {
            const alreadyEditing = warehouse.accessLevel === 'edit';
            const isPending = warehouse.pendingAccessLevel !== null;
            const selectedLevel = warehouse.accessLevel === 'view' ? 'edit' : requestLevels[warehouse.id] ?? 'view';
            return <tr key={warehouse.id}>
              <td><strong>{warehouse.code}</strong><small>{warehouse.name}</small></td>
              <td>{warehouse.accessLevel === 'edit' ? t('editAccess') : warehouse.accessLevel === 'view' ? t('viewAccess') : t('noAccess')}</td>
              <td>{warehouse.accessLevel === 'view'
                ? t('editAccess')
                : <select aria-label={warehouse.code + ' ' + t('requestedAccess')} value={selectedLevel} onChange={(event) => setRequestLevels((previous) => ({ ...previous, [warehouse.id]: event.target.value as 'view' | 'edit' }))}>
                  <option value="view">{t('viewAccess')}</option>
                  <option value="edit">{t('editAccess')}</option>
                </select>}</td>
              <td>{alreadyEditing ? t('accessAlreadyFull') : isPending ? t('accessRequestPending') + ' · ' + (warehouse.pendingAccessLevel === 'edit' ? t('editAccess') : t('viewAccess')) : '—'}</td>
              <td>{!alreadyEditing && <button className="text-button" disabled={isPending} onClick={() => submitRequest(warehouse)}>{t(isPending ? 'accessRequestPending' : 'requestAccess')}</button>}</td>
            </tr>;
          })}</tbody>
        </table></div>
      </>}
    </section>

    {canReview && <section className="panel count-panel access-request-panel">
      <PanelHeader title={t('pendingAccessApprovals')} subtitle={t('pendingAccessApprovalsHint')} />
      {pendingApprovals.length === 0 ? <p className="access-request-note">{t('noPendingAccessApprovals')}</p> : <div className="table-scroll"><table className="data-table">
        <thead><tr><th>{t('displayName')}</th><th>{t('warehouse')}</th><th>{t('requestedAccess')}</th><th>{t('accessRequestNote')}</th><th>{t('decisionReason')}</th><th>{t('accountControls')}</th></tr></thead>
        <tbody>{pendingApprovals.map((request) => {
          const reason = decisionReasons[request.id] ?? '';
          return <tr key={request.id}>
            <td><strong>{request.requesterName}</strong></td>
            <td><strong>{request.warehouseCode}</strong><small>{request.warehouseName}</small></td>
            <td>{request.requestedAccessLevel === 'edit' ? t('editAccess') : t('viewAccess')}</td>
            <td>{request.note || '—'}</td>
            <td><input aria-label={request.requesterName + ' ' + t('decisionReason')} value={reason} onChange={(event) => setDecisionReasons((previous) => ({ ...previous, [request.id]: event.target.value }))} maxLength={240} placeholder={t('denyReasonRequired')} /></td>
            <td><div className="access-request-actions">
              <button className="text-button" onClick={() => decide(request, 'approved')}>{t('approveAccess')}</button>
              <button className="text-button" disabled={reason.trim().length < 3} onClick={() => decide(request, 'denied')}>{t('denyAccess')}</button>
            </div></td>
          </tr>;
        })}</tbody>
      </table></div>}
    </section>}

    <section className="panel count-panel access-request-panel">
      <PanelHeader title={t('myAccessRequests')} subtitle={t('myAccessRequestsHint')} />
      {ownRequests.length === 0 ? <p className="access-request-note">{t('noAccessRequests')}</p> : <div className="table-scroll"><table className="data-table">
        <thead><tr><th>{t('warehouse')}</th><th>{t('requestedAccess')}</th><th>{t('requestStatus')}</th><th>{t('when')}</th><th>{t('decisionReason')}</th></tr></thead>
        <tbody>{ownRequests.map((request) => <tr key={request.id}>
          <td><strong>{request.warehouseCode}</strong><small>{request.warehouseName}</small></td>
          <td>{request.requestedAccessLevel === 'edit' ? t('editAccess') : t('viewAccess')}</td>
          <td>{t(request.status === 'pending' ? 'accessRequestPending' : request.status === 'approved' ? 'accessRequestApprovedStatus' : 'accessRequestDeniedStatus')}</td>
          <td>{formatTime(request.decidedAt ?? request.createdAt, locale)}</td>
          <td>{request.status === 'pending'
            ? request.note || '—'
            : (request.decisionByName ?? '') + (request.decisionReason ? ' · ' + request.decisionReason : '')}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
  </>;
}

function RecoveryForm({ t, login }: {
  t: (key: MessageKey) => string;
  login?: { username: string; tenantId: string; back: (username: string, tenant: string) => void };
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ code: string | null } | null>(null);
  const [error, setError] = useState('');
  const [username, setUsername] = useState(login?.username ?? '');
  const [tenantId, setTenantId] = useState(login?.tenantId ?? '');
  const [disable, setDisable] = useState(false);
  const close = () => {
    setResult(null);
    setDisable(false);
    login?.back(username, tenantId);
  };
  if (result) return <div className="recovery-result" role="status">
    {result.code ? <>
      {login && <strong>{t('recoveryDone')}</strong>}
      <p>{t('recoverySave')}</p>
      <code className="recovery-secret" translate="no">{result.code}</code>
    </> : <p>{t('recoveryDisabled')}</p>}
    <button className="button button-primary" type="button" onClick={close}>{t(result.code ? 'recoverySaved' : 'recoveryClose')}</button>
  </div>;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    if (login && values.get('newPassword') !== values.get('repeatPassword')) {
      setError(t('passwordsDoNotMatch'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = login
        ? await post<{ code: string }>('/auth/recover', { tenantId: tenantId.trim(), username: username.trim(),
          code: values.get('code'), newPassword: values.get('newPassword') })
        : await post<{ code: string | null }>('/auth/recovery-code', {
          action: disable ? 'disable' : 'issue', currentPassword: values.get('currentPassword'),
        });
      form.reset();
      setResult(response);
    } catch (issue) {
      setError(t(issue instanceof ApiError && issue.status === 429 ? 'recoveryWait'
        : issue instanceof ApiError && issue.code === 'PASSWORD_UNCHANGED' ? 'recoveryDifferent'
        : login ? 'recoveryInvalid' : 'recoveryIssueFailed'));
    } finally { setBusy(false); }
  };
  return <form className="auth-form recovery-form" onSubmit={event => void submit(event)}>
    <fieldset disabled={busy}>
      {login ? <>
        <label>{t('tenantId')}<input value={tenantId} onChange={event => setTenantId(event.target.value)} required maxLength={80} autoComplete="organization" /></label>
        <label>{t('username')}<input value={username} onChange={event => setUsername(event.target.value)} required minLength={3} maxLength={48} autoComplete="username" /></label>
        <label>{t('recoveryTitle')}<input name="code" type="password" autoComplete="off" maxLength={96} required /></label>
        <label>{t('newPassword')}<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <label>{t('repeatNewPassword')}<input name="repeatPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <p>{t('recoveryWarning')}</p>
      </> : <>
        <label>{t('currentPassword')}<input name="currentPassword" type="password" autoComplete="current-password" maxLength={128} required /></label>
        <label className="recovery-disable"><input type="checkbox" checked={disable} onChange={event=>setDisable(event.target.checked)} />{t('recoveryDisable')}</label>
      </>}
      {error && <div role="alert" className="auth-error">{error}</div>}
      <button className="button button-primary" type="submit">{busy ? t('loading') : t(login ? 'recoveryReset' : disable ? 'recoveryDisable' : 'recoveryIssue')}</button>
      {login && <button className="auth-forgot-link" type="button" onClick={close}>{t('recoveryBack')}</button>}
    </fieldset>
  </form>;
}

type AccountSession = {
  handle: string; clientLabel: string | null; createdAt: string; expiresAt: string; current: boolean;
};

function AccountSessions({ t, locale, onAction }: {
  t: (key: MessageKey) => string; locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [rows, setRows] = useState<AccountSession[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setRows(null);
    setFailed(false);
    setPending('');
    void get<AccountSession[]>('/auth/sessions')
      .then(items => { if (active) setRows(items); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);

  const refresh = () => setRevision(value => value + 1);
  const revoke = async (handle: string) => {
    setBusy(true);
    try {
      await onAction(() => post('/auth/sessions/revoke', { handle }), t('remoteSessionEnded'));
    } finally {
      refresh();
      setBusy(false);
    }
  };
  return <section className="panel account-sessions">
    <PanelHeader title={t('activeSessions')} subtitle={t('sessionHints')} />
    <button className="text-button" type="button" disabled={busy || (!rows && !failed)} onClick={refresh}>{t('refresh')}</button>
    {failed ? <p role="alert">{t('sessionsLoadError')}</p> : !rows ? <p>{t('loading')}</p> :
      rows.map(row => <article className="account-session" key={row.handle}>
        <div>
          <strong>{row.clientLabel ?? t('unknownClient')}</strong>
          <small>{t('sessionStarted')} · {formatTime(row.createdAt, locale)}</small>
          <small>{t('sessionExpiry')} · {formatTime(row.expiresAt, locale)}</small>
        </div>
        {row.current ? <strong>{t('currentSession')}</strong> : pending === row.handle ?
          <div className="session-confirm">
            <p>{t('sessionEndWarning')}</p>
            <button type="button" disabled={busy} className="text-button session-cancel" onClick={() => setPending('')}>{t('sessionKeep')}</button>
            <button type="button" disabled={busy} className="button button-secondary small-button session-end" onClick={() => void revoke(row.handle)}>{t('sessionEndConfirm')}</button>
          </div> : <button type="button" disabled={busy} className="text-button session-select" onClick={() => setPending(row.handle)}>{t('sessionEnd')}</button>}
      </article>)}
  </section>;
}

function EnrollmentGate({t,enrollment,error,submit,cancel}: {
  t:(key:MessageKey)=>string; enrollment:RequiredEnrollment; error:string;
  submit:(form:AuthForm)=>Promise<void>; cancel:()=>void;
}) {
  const [busy,setBusy] = useState(false);
  async function confirm(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    try {
      await submit({tenantId:enrollment.tenantId,username:enrollment.username,
        password:String(data.get('password')),otp:String(data.get('otp')),enrollmentProof:enrollment.proof});
    } finally {
      form.querySelector<HTMLInputElement>('input[name=otp]')!.value='';
      setBusy(false);
    }
  }
  return <main className="auth-screen auth-screen-setup"><section className="auth-card" aria-labelledby="enroll-heading">
    <div className="brand auth-brand"><div className="brand-mark"><BrandLogo /></div><span className="brand-name">Squirrel</span></div>
    <h1 id="enroll-heading">{t('otpMandatory')}</h1>
    <p>{enrollment.tenantId} · {enrollment.username}</p>
    <p>{t('otpSetup')}</p>
    <code className="recovery-secret" translate="no">{enrollment.secret}</code>
    <form className="auth-form" onSubmit={event=>void confirm(event)}>
      <label className="recovery-disable"><input type="checkbox" required />{t('otpBackup')}</label>
      <label>{t('currentPassword')}<input type="password" name="password" autoComplete="current-password" maxLength={128} required /></label>
      <label>{t('otpCode')}<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></label>
      {error && <div role="alert" className="auth-error">{error}</div>}
      <button className="button button-primary" disabled={busy}>{t('otpEnable')}</button>
      <button className="text-button" type="button" disabled={busy} onClick={cancel}>{t('recoveryBack')}</button>
    </form>
  </section></main>;
}

function AuthenticatorPanel({ t, renew }: {
  t: (key: MessageKey) => string; renew: (deadline: string) => Promise<void>;
}) {
  const [state, setState] = useState<{ configured: boolean; enabled: boolean; required?: boolean } | null>(null);
  const [challenge, setChallenge] = useState<{ secret: string; proof: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    void get<{ configured: boolean; enabled: boolean }>('/auth/authenticator')
      .then(value => { if (active) setState(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!challenge) return;
    const timeout = window.setTimeout(() => { setChallenge(null); setFailed(true); }, 300000);
    return () => window.clearTimeout(timeout);
  }, [challenge]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !state?.configured) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setFailed(false);
    setNotice('');
    try {
      const currentPassword = data.get('currentPassword');
      if (!challenge && !state.enabled) {
        setChallenge(await post<{ secret: string; proof: string }>('/auth/authenticator', { action: 'begin', currentPassword }));
        return;
      }
      const result = await post<{ csrfToken: string; expiresAt: string }>('/auth/authenticator', {
        currentPassword, action: state.enabled ? 'disable' : 'enable', otp: data.get('otp'), proof: challenge?.proof,
      });
      setCsrfToken(result.csrfToken);
      form.reset();
      setChallenge(null);
      setState({ ...state, enabled: !state.enabled });
      setNotice(t('otpChanged'));
      await renew(result.expiresAt);
    } catch (issue) {
      if (issue instanceof ApiError && issue.code === 'TOTP_SETUP_EXPIRED') setChallenge(null);
      setFailed(true);
    } finally { setBusy(false); }
  }
  return <section className="panel account-recovery account-otp">
    <PanelHeader title={t('otpTitle')} subtitle={t(state?.required ? 'otpMandatory' : state?.enabled ? 'otpEnabled' : 'otpHint')} />
    {failed && <p className="auth-error" role="alert">{t('otpFailed')}</p>}
    {notice && <p role="status">{notice}</p>}
    {state && !state.required && (!state.configured ? <p>{t('otpUnavailable')}</p> :
      <form className="auth-form recovery-form" onSubmit={event => void submit(event)}>
        <fieldset disabled={busy}>
          <label>{t('currentPassword')}<input name="currentPassword" type="password" autoComplete="current-password" maxLength={128} required /></label>
          {challenge && <>
            <p>{t('otpSetup')}</p>
            <code className="recovery-secret" translate="no">{challenge.secret}</code>
            <label className="recovery-disable"><input type="checkbox" required />{t('otpBackup')}</label>
          </>}
          {(challenge || state.enabled) && <label>{t('otpCode')}<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></label>}
          <button type="submit" className="button button-primary">{t(state.enabled ? 'otpDisable' : challenge ? 'otpEnable' : 'otpBegin')}</button>
          {challenge && <button type="button" className="text-button" onClick={event => {
            event.currentTarget.form?.reset(); setChallenge(null); setFailed(false);
          }}>{t('recoveryClose')}</button>}
        </fieldset>
      </form>)}
  </section>;
}

function AccountPage({ currentUser, t, onAction, onRenew, locale }: {
  locale: Locale;
  onRenew: (deadline: string) => Promise<void>;
  currentUser: AuthUser;
  t: (key: MessageKey) => string;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [sessionRevision, setSessionRevision] = useState(0);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [formError, setFormError] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setFormError(t('passwordsDoNotMatch'));
      return;
    }
    setFormError('');
    void onAction(async () => {
      const session = await post<{ csrfToken: string; expiresAt: string }>('/auth/password', { currentPassword, newPassword });
      setCsrfToken(session.csrfToken);
      await onRenew(session.expiresAt);
      return session;
    }, t('passwordChanged')).then((saved) => {
      if (saved) { setSessionRevision(value => value + 1); setCurrentPassword(''); setNewPassword(''); setConfirmPassword(''); }
    });
  };

  return <>
    <PageHeading eyebrow="ACCOUNT SECURITY" title={t('account')} subtitle={t('accountSecuritySubtitle')} />
    <section className="panel count-panel account-panel">
      <PanelHeader title={t('changePassword')} subtitle={`${currentUser.displayName} · ${currentUser.username} · ${t('role')}: ${currentUser.role}`} />
      <form className="form-grid count-form" onSubmit={submit}>
        <label>{t('currentPassword')}<input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" maxLength={128} required /></label>
        <label>{t('newPassword')}<input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <label>{t('repeatNewPassword')}<input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        {formError && <p className="form-error" role="alert">{formError}</p>}
        <p className="inline-note password-session-note">{t('passwordChangeSessionHint')}</p>
        <button className="button button-primary form-submit" type="submit">{t('changePassword')}</button>
      </form>
    </section>
    <section className="panel account-recovery">
      <PanelHeader title={t('recoveryTitle')} subtitle={t('recoveryHint')} />
      <RecoveryForm key={sessionRevision} t={t} />
    </section>
    <AuthenticatorPanel t={t} renew={async deadline => {
      setSessionRevision(value => value + 1);
      await onRenew(deadline);
    }} />
    {currentUser.role==='admin' && <QrLoginSettings de={locale==='de'} />}
    <AccountSessions key={sessionRevision} t={t} locale={locale} onAction={onAction} />
  </>;
}

function PasswordResetControl({ userId, t, onAction }: {
  userId: string;
  t: (key: MessageKey) => string;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [formError, setFormError] = useState('');
  const detailsRef = useRef<HTMLDetailsElement>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setFormError(t('passwordsDoNotMatch'));
      return;
    }
    setFormError('');
    void onAction(() => post('/users/' + userId + '/password-reset', { newPassword }), t('passwordReset')).then((saved) => {
      if (saved) {
        setNewPassword('');
        setConfirmPassword('');
        detailsRef.current?.removeAttribute('open');
      }
    });
  };

  return <details className="password-reset-details" ref={detailsRef}>
    <summary>{t('resetPassword')}</summary>
    <form className="password-reset-form" onSubmit={submit}>
      <p className="inline-note">{t('passwordResetSessionHint')}</p>
      <label>{t('newPassword')}<input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /></label>
      <label>{t('repeatNewPassword')}<input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /></label>
      {formError && <p className="form-error" role="alert">{formError}</p>}
      <button className="text-button" type="submit">{t('resetPassword')}</button>
    </form>
  </details>;
}

function UsersPage({ users, warehouses, currentUserId, t, locale, onAction }: {
  users: ManagedUser[];
  warehouses: Warehouse[];
  currentUserId: string;
  t: (key: MessageKey) => string;
  locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AuthUser['role']>('operator');
  const [selectedRoles, setSelectedRoles] = useState<Record<string, AuthUser['role']>>({});
  const [grantDrafts, setGrantDrafts] = useState<Record<string, Record<string, WarehouseAccessChoice>>>({});
  const [newGrants, setNewGrants] = useState<Record<string, WarehouseAccessChoice>>({});
  const [tenantProvisioningEnabled, setTenantProvisioningEnabled] = useState(false);
  const [tenantId, setTenantId] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [tenantLocale, setTenantLocale] = useState<Locale>(locale);
  const [tenantTimezone, setTenantTimezone] = useState('Europe/Berlin');
  const [tenantAdminUsername, setTenantAdminUsername] = useState('');
  const [tenantAdminDisplayName, setTenantAdminDisplayName] = useState('');
  const [tenantAdminPassword, setTenantAdminPassword] = useState('');
  const [provisionedTenant, setProvisionedTenant] = useState<{ tenantId: string; adminUsername: string } | null>(null);

  useEffect(() => {
    let active = true;
    void get<{ enabled: boolean }>('/admin/tenants/provisioning')
      .then((status) => { if (active) setTenantProvisioningEnabled(status.enabled); })
      .catch(() => { if (active) setTenantProvisioningEnabled(false); });
    return () => { active = false; };
  }, []);

  const valueFor = (draft: Record<string, WarehouseAccessChoice> | undefined, grants: WarehouseGrant[], warehouseId: string): WarehouseAccessChoice =>
    draft?.[warehouseId] ?? grants.find((grant) => grant.warehouseId === warehouseId)?.accessLevel ?? 'none';
  const grantsFor = (draft: Record<string, WarehouseAccessChoice>, previous: WarehouseGrant[] = []): WarehouseGrant[] =>
    warehouses.flatMap((warehouse) => {
      const accessLevel = draft[warehouse.id] ?? previous.find((grant) => grant.warehouseId === warehouse.id)?.accessLevel ?? 'none';
      return accessLevel === 'none' ? [] : [{ warehouseId: warehouse.id, accessLevel }];
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onAction(() => post('/users', { displayName, username, password, role, warehouseGrants: grantsFor(newGrants) }), t('userCreated')).then((saved) => {
      if (saved) { setDisplayName(''); setUsername(''); setPassword(''); setNewGrants({}); }
    });
  };

  const submitTenant = (event: FormEvent) => {
    event.preventDefault();
    let created: { tenantId: string; adminUsername: string } | null = null;
    void onAction(async () => {
      created = await post<{ tenantId: string; name: string; adminUsername: string }>('/admin/tenants', {
        tenantId, name: tenantName, locale: tenantLocale, timezone: tenantTimezone,
        adminUsername: tenantAdminUsername, adminDisplayName: tenantAdminDisplayName, adminPassword: tenantAdminPassword,
      });
      return created;
    }, t('tenantProvisioned')).then((saved) => {
      if (!saved || !created) return;
      setProvisionedTenant(created);
      setTenantId(''); setTenantName(''); setTenantAdminUsername(''); setTenantAdminDisplayName(''); setTenantAdminPassword('');
    });
  };

  return <>
    <PageHeading eyebrow="ACCESS CONTROL" title={t('users')} subtitle={t('usersSubtitle')} />
    <EmployeeImport key={currentUserId} users={users} warehouses={warehouses} locale={locale} onAction={onAction} />
    {tenantProvisioningEnabled && <section className="panel count-panel">
      <PanelHeader title={t('tenantProvisioningTitle')} subtitle={t('tenantProvisioningSubtitle')} />
      <form className="form-grid count-form" onSubmit={submitTenant}>
        <label>{t('tenantId')}<input value={tenantId} onChange={(event) => setTenantId(event.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,79}" maxLength={80} required /></label>
        <label>{t('tenantName')}<input value={tenantName} onChange={(event) => setTenantName(event.target.value)} minLength={2} maxLength={120} required /></label>
        <label>{t('tenantLocale')}<select value={tenantLocale} onChange={(event) => setTenantLocale(event.target.value as Locale)}><option value="de">{t('localeGerman')}</option><option value="en">{t('localeEnglish')}</option></select></label>
        <label>{t('tenantTimezone')}<input value={tenantTimezone} onChange={(event) => setTenantTimezone(event.target.value)} maxLength={80} required /></label>
        <label>{t('tenantAdminUsername')}<input value={tenantAdminUsername} onChange={(event) => setTenantAdminUsername(event.target.value)} pattern="[A-Za-z0-9._\-]{3,48}" maxLength={48} autoComplete="off" required /></label>
        <label>{t('tenantAdminDisplayName')}<input value={tenantAdminDisplayName} onChange={(event) => setTenantAdminDisplayName(event.target.value)} maxLength={120} required /></label>
        <label>{t('tenantAdminPassword')}<input type="password" value={tenantAdminPassword} onChange={(event) => setTenantAdminPassword(event.target.value)} minLength={12} maxLength={128} autoComplete="new-password" required /></label>
        <button className="button button-primary form-submit" type="submit">{t('provisionTenant')}</button>
      </form>
      {provisionedTenant && <p className="inline-note" role="status">{t('tenantProvisionedNextStep')} <strong>{provisionedTenant.tenantId}</strong> · {t('tenantProvisionedAdmin')}: <strong>{provisionedTenant.adminUsername}</strong></p>}
    </section>}
    <section className="panel inventory-panel">
      <div className="table-scroll"><table className="data-table"><thead><tr><th>{t('displayName')}</th><th>{t('username')}</th><th>{t('role')}</th><th>{t('warehouseAccess')}</th><th>{t('active')}</th><th>{t('when')}</th><th>{t('accountControls')}</th></tr></thead>
        <tbody>{users.map((item) => {
          const selectedRole = selectedRoles[item.id] ?? item.role;
          const isCurrentUser = item.id === currentUserId;
          const grantDraft = grantDrafts[item.id];
          const accessCount = item.warehouseGrants.length;
          return <tr key={item.id}>
            <td><strong>{item.displayName}</strong>{isCurrentUser && <small className="current-account">{t('currentAccount')}</small>}</td>
            <td>{item.username}</td>
            <td><div className="user-role-editor"><select aria-label={t('role')} value={selectedRole} onChange={(event) => setSelectedRoles((previous) => ({ ...previous, [item.id]: event.target.value as AuthUser['role'] }))}><option value="warehouse_manager">warehouse_manager</option><option value="operator">operator</option><option value="viewer">viewer</option><option value="admin">admin</option></select><button className="text-button" disabled={isCurrentUser || selectedRole === item.role} onClick={() => void onAction(() => patch('/users/' + item.id, { role: selectedRole }), t('userUpdated'))}>{t('saveChanges')}</button></div></td>
            <td><details className="warehouse-access-details"><summary>{accessCount} / {warehouses.length} {t('warehouses')}</summary><div className="warehouse-access-editor">
              {warehouses.map((warehouse) => <label key={warehouse.id}>{warehouse.code}<select aria-label={`${warehouse.code} ${t('warehouseAccess')}`} value={valueFor(grantDraft, item.warehouseGrants, warehouse.id)} onChange={(event) => setGrantDrafts((previous) => ({ ...previous, [item.id]: { ...(previous[item.id] ?? {}), [warehouse.id]: event.target.value as WarehouseAccessChoice } }))}><option value="none">{t('noAccess')}</option><option value="view">{t('viewAccess')}</option><option value="edit">{t('editAccess')}</option></select></label>)}
              <button className="text-button" disabled={!grantDraft} onClick={() => void onAction(() => patch('/users/' + item.id, { warehouseGrants: grantsFor(grantDraft ?? {}, item.warehouseGrants) }), t('userUpdated')).then((saved) => {
                if (saved) setGrantDrafts((previous) => { const next = { ...previous }; delete next[item.id]; return next; });
              })}>{t('saveWarehouseAccess')}</button>
            </div></details></td>
            <td><span className={item.active ? 'user-active' : 'user-inactive'}>{item.active ? t('active') : t('inactive')}</span><button className="text-button user-toggle" disabled={isCurrentUser} onClick={() => void onAction(() => patch('/users/' + item.id, { active: !item.active }), t(item.active ? 'userDeactivated' : 'userActivated'))}>{t(item.active ? 'deactivateUser' : 'activateUser')}</button></td>
            <td>{formatTime(item.createdAt, locale)}</td>
            <td>{isCurrentUser ? <span className="user-account-note">{t('currentAccount')}</span> : <PasswordResetControl userId={item.id} t={t} onAction={onAction} />}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>
    <section className="panel count-panel"><PanelHeader title={t('createUser')} subtitle={t('usersSubtitle')} />
      <form className="form-grid count-form" onSubmit={submit}>
        <label>{t('displayName')}<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={120} required /></label>
        <label>{t('username')}<input value={username} onChange={(event) => setUsername(event.target.value)} pattern="[A-Za-z0-9._\-]{3,48}" required /></label>
        <label>{t('password')}<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} maxLength={128} autoComplete="new-password" required /></label>
        <label>{t('role')}<select value={role} onChange={(event) => setRole(event.target.value as AuthUser['role'])}><option value="warehouse_manager">warehouse_manager</option><option value="operator">operator</option><option value="viewer">viewer</option><option value="admin">admin</option></select></label>
        {warehouses.length > 0 && <fieldset className="warehouse-access-create"><legend>{t('warehouseAccess')}</legend>{warehouses.map((warehouse) => <label key={warehouse.id}>{warehouse.code}<select aria-label={`${warehouse.code} ${t('warehouseAccess')}`} value={newGrants[warehouse.id] ?? 'none'} onChange={(event) => setNewGrants((previous) => ({ ...previous, [warehouse.id]: event.target.value as WarehouseAccessChoice }))}><option value="none">{t('noAccess')}</option><option value="view">{t('viewAccess')}</option><option value="edit">{t('editAccess')}</option></select></label>)}</fieldset>}
        <button className="button button-primary form-submit" type="submit">{t('createUser')}</button>
      </form>
    </section>
    <WorkspaceResetPreview key={'preview-'+currentUserId} locale={locale} />
  </>;
}

const emptyTaxProfile: TaxProfile = { jurisdiction: '', source: '', version: '' };
const hasTaxFields = (profile: TaxProfile) => Object.values(profile).some(value => value.trim() !== '');

function AdvancedProductSettings({children,t}:{children:ReactNode;t:(key:MessageKey)=>string}) {
  return <details className="advanced-product" onInvalidCapture={event=>{
    // Reveal nested fields before the browser tries to focus a validation error.
    event.currentTarget.open=true;
    if(event.target instanceof HTMLElement) {
      const nested=event.target.closest('details');
      if(nested) nested.open=true;
    }
  }}>
    <summary>{t('advancedSettings')}<small>{t('advancedProductHint')}</small></summary>
    <div className="advanced-fields">{children}</div>
  </details>;
}

function TaxProfileFields({ value, onChange, t }: {
  value: TaxProfile; onChange: (profile: TaxProfile) => void; t: (key: MessageKey) => string;
}) {
  return <details className="tax-profile-fields">
    <summary>{t('taxProfileTitle')}{value.jurisdiction && ' · ' + value.jurisdiction}</summary>
    <p>{t('taxProfileHelp')}</p>
    {(['jurisdiction', 'source', 'version'] as const).map(field =>
      <label key={field}>{t(({ jurisdiction: 'taxJurisdiction', source: 'taxSource', version: 'taxVersion' } as const)[field])}
        <input value={value[field]} maxLength={field === 'source' ? 160 : 48} required={hasTaxFields(value)}
          onChange={event => onChange({ ...value, [field]: event.target.value })} />
      </label>)}
  </details>;
}

function CatalogPage({ catalog, suppliers, isCatalogAdmin, canManageSharedData, t, onAction, locale }: {
  locale:Locale;
  catalog: Catalog; t: (key: MessageKey) => string;
  suppliers: Supplier[];
  isCatalogAdmin: boolean;
  canManageSharedData: boolean;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [showArchived,setShowArchived]=useState(false);
  const names=useMemo(()=>indexTitles(catalog.products),[catalog.products]);
  const policy=catalog.productNamePolicy;
  const strict=policy?.allowDuplicates===false;
  const [savingPolicy,setSavingPolicy]=useState(false);
  const [purging,setPurging]=useState(false);
  const [sku, setSku] = useState('');
  const [productName, setProductName] = useState('');
  const [category, setCategory] = useState('');
  const [productTags, setProductTags] = useState('');
  const [uom, setUom] = useState('pcs');
  const [reorderPoint, setReorderPoint] = useState('0');
  const [safetyStock, setSafetyStock] = useState('0');
  const [maxStock, setMaxStock] = useState('');
  const [rotationPolicy, setRotationPolicy] = useState<'fefo' | 'fifo' | 'lifo'>('fefo');
  const [salePrice, setSalePrice] = useState('');
  const [taxProfile, setTaxProfile] = useState(emptyTaxProfile);
  const [taxRatePercent, setTaxRatePercent] = useState('');
  const [barcode, setBarcode] = useState('');
  const [internalBarcode, setInternalBarcode] = useState('');
  const [internalBarcodeError, setInternalBarcodeError] = useState('');
  const [unitVolumeCm3, setUnitVolumeCm3] = useState('');
  const [trackingMode, setTrackingMode] = useState<'none' | 'lot' | 'serial'>('lot');
  const [locationCode, setLocationCode] = useState('');
  const [locationName, setLocationName] = useState('');
  const [locationKind, setLocationKind] = useState<'receiving' | 'storage' | 'pick-face' | 'shipping' | 'quarantine' | 'zone' | 'aisle' | 'rack'>('storage');
  const editableWarehouses = catalog.warehouses.filter((warehouse) => warehouse.accessLevel === 'edit');
  const editableWarehouseIds = new Set(editableWarehouses.map((warehouse) => warehouse.id));
  const [locationWarehouseId, setLocationWarehouseId] = useState(editableWarehouses[0]?.id ?? '');
  const [locationParentId, setLocationParentId] = useState('');
  const [locationCapacityCm3, setLocationCapacityCm3] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const [warehouseName, setWarehouseName] = useState('');
  const [warehouseTimezone, setWarehouseTimezone] = useState('Europe/Berlin');
  const [productEdits, setProductEdits] = useState<Record<string, { version: number; name: string; category: string; tags: string; reorderPoint: string; safetyStock: string; maxStock: string; rotationPolicy: 'fefo' | 'fifo' | 'lifo'; barcode: string; internalBarcode: string; unitVolumeCm3: string; salePrice: string; taxRatePercent: string; taxProfile: TaxProfile }>>({});
  const [productSupplierOffers, setProductSupplierOffers] = useState<Record<string, ProductSupplierOffer[]>>({});
  const [productSupplierDrafts, setProductSupplierDrafts] = useState<Record<string, ProductSupplierInput[]>>({});
  const [productSupplierLoaded, setProductSupplierLoaded] = useState<Set<string>>(() => new Set());
  const [productSupplierLoading, setProductSupplierLoading] = useState<Set<string>>(() => new Set());
  const [productSupplierErrors, setProductSupplierErrors] = useState<Record<string, string>>({});
  const [locationEdits, setLocationEdits] = useState<Record<string, { name: string; parentId: string; capacityCm3: string }>>({});
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importContent, setImportContent] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [importPreview, setImportPreview] = useState<ProductImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importKey, setImportKey] = useState(() => crypto.randomUUID());
  const importFileRef = useRef<HTMLInputElement>(null);

  function discardProductDraft(id:string) {
    setProductEdits(current=>{
      const next={...current};
      delete next[id];
      return next;
    });
  }
  useEffect(() => {
    setLocationEdits({});
    if(!canManageSharedData) setProductEdits({});
  }, [catalog,canManageSharedData]);

  const supplierInputFromOffer = (offer: ProductSupplierOffer): ProductSupplierInput => ({
    supplierId: offer.supplierId, supplierSku: offer.supplierSku ?? null, unitCost: offer.unitCost,
    currencyCode: offer.currencyCode, orderMultiple: offer.orderMultiple,
    minimumOrderQuantity: offer.minimumOrderQuantity, leadTimeDays: offer.leadTimeDays, preferred: offer.preferred,
  });
  const loadProductSupplierOffers = async (productId: string) => {
    if (productSupplierLoaded.has(productId) || productSupplierLoading.has(productId)) return;
    setProductSupplierLoading((current) => new Set(current).add(productId));
    setProductSupplierErrors((current) => { const next = { ...current }; delete next[productId]; return next; });
    try {
      const offers = await get<ProductSupplierOffer[]>(`/products/${encodeURIComponent(productId)}/suppliers`);
      setProductSupplierOffers((current) => ({ ...current, [productId]: offers }));
      setProductSupplierDrafts((current) => ({ ...current, [productId]: offers.map(supplierInputFromOffer) }));
      setProductSupplierLoaded((current) => new Set(current).add(productId));
    } catch (issue) {
      setProductSupplierErrors((current) => ({ ...current, [productId]: issue instanceof Error ? issue.message : t('supplierOffersLoadFailed') }));
    } finally {
      setProductSupplierLoading((current) => { const next = new Set(current); next.delete(productId); return next; });
    }
  };
  const updateProductSupplierDraft = (productId: string, index: number, patchValue: Partial<ProductSupplierInput>) => {
    setProductSupplierDrafts((current) => ({
      ...current,
      [productId]: (current[productId] ?? []).map((offer, offerIndex) => offerIndex === index ? { ...offer, ...patchValue } : offer),
    }));
  };
  const saveProductSupplierDrafts = (product: Catalog['products'][number]) => {
    const suppliers = productSupplierDrafts[product.id] ?? [];
    void onAction(async () => {
      const result = await put<{ productId: string; productVersion: number; suppliers: ProductSupplierOffer[] }>(
        `/products/${encodeURIComponent(product.id)}/suppliers`, { expectedVersion: product.version, suppliers },
      );
      setProductSupplierOffers((current) => ({ ...current, [product.id]: result.suppliers }));
      setProductSupplierDrafts((current) => ({ ...current, [product.id]: result.suppliers.map(supplierInputFromOffer) }));
      setProductSupplierLoaded((current) => new Set(current).add(product.id));
    }, t('productSuppliersSaved'));
  };

  const submitProduct = (event: FormEvent) => {
    event.preventDefault();
    const form=event.currentTarget as HTMLFormElement;
    void onAction(() => post('/products', { sku, name: productName, category, tags: productTags.split(',').map((tag) => tag.trim()).filter(Boolean), uom, reorderPoint, safetyStock, maxStock: maxStock.trim() || null, rotationPolicy, barcode: barcode.trim() || undefined, internalBarcode: internalBarcode || undefined,
      unitVolumeCm3: unitVolumeCm3 ? Number(unitVolumeCm3) : undefined, salePrice: salePrice.trim() || undefined,
      trackingMode,
      taxProfile: hasTaxFields(taxProfile) ? taxProfile : undefined,
      taxRateBps: taxRatePercent.trim() ? Math.round(Number(taxRatePercent) * 100) : undefined }), t('productCreated')).then((saved) => {
      if(!saved) form.querySelector('details.advanced-product')?.setAttribute('open','');
      if (saved) { setSku(''); setProductName(''); setCategory(''); setProductTags(''); setUom('pcs'); setReorderPoint('0'); setSafetyStock('0'); setMaxStock(''); setRotationPolicy('fefo'); setBarcode(''); setInternalBarcode(''); setUnitVolumeCm3(''); setSalePrice(''); setTaxRatePercent(''); setTaxProfile(emptyTaxProfile); setTrackingMode('lot'); }
    });
  };
  const submitLocation = (event: FormEvent) => {
    event.preventDefault();
    void onAction(() => post('/locations', {
      code: locationCode, name: locationName, kind: locationKind, warehouseId: locationWarehouseId,
      parentId: locationParentId || null, capacityCm3: locationCapacityCm3 ? Number(locationCapacityCm3) : undefined,
    }), t('locationCreated')).then((saved) => {
      if (saved) { setLocationCode(''); setLocationName(''); setLocationKind('storage'); setLocationParentId(''); setLocationCapacityCm3(''); }
    });
  };
  const submitWarehouse = (event: FormEvent) => {
    event.preventDefault();
    void onAction(() => post('/warehouses', { code: warehouseCode, name: warehouseName, timezone: warehouseTimezone }), t('warehouseCreated')).then((saved) => {
      if (saved) { setWarehouseCode(''); setWarehouseName(''); setWarehouseTimezone('Europe/Berlin'); }
    });
  };
  const updateImportContent = (content: string) => {
    setImportContent(content);
    setImportPreview(null);
    setImportError('');
    setImportKey(crypto.randomUUID());
  };
  const previewProductImport = async () => {
    setImportBusy(true);
    setImportError('');
    try {
      const preview = await post<ProductImportPreview>('/bridge/products/import/preview', { format: importFormat, content: importContent });
      setImportPreview(preview);
    } catch (issue) {
      setImportError(issue instanceof Error ? issue.message : t('importFailed'));
    } finally {
      setImportBusy(false);
    }
  };
  const commitProductImport = async () => {
    if (!importPreview?.valid) return;
    const saved = await onAction(
      () => postWithIdempotency('/bridge/products/import', { format: importFormat, content: importContent }, importKey),
      t('importComplete'),
    );
    if (saved) {
      setImportContent('');
      setImportFileName('');
      setImportPreview(null);
      setImportKey(crypto.randomUUID());
      if (importFileRef.current) importFileRef.current.value = '';
    }
  };
  const kindName = (kind: string) => t(kind === 'receiving' ? 'locationReceiving' : kind === 'storage' ? 'locationStorage'
    : kind === 'pick-face' ? 'locationPickFace' : kind === 'shipping' ? 'locationShipping' : kind === 'zone' ? 'locationZone'
      : kind === 'aisle' ? 'locationAisle' : kind === 'rack' ? 'locationRack' : 'locationQuarantine');

  return <>
    <PageHeading eyebrow="WAREHOUSE · SETUP" title={t('catalogTitle')} subtitle={t('catalogSubtitle')} />
    {canManageSharedData && <AgentReviews locale={locale} onAction={onAction}/>}
    <div className="catalog-grid">
      <section className="panel catalog-panel">
        <PanelHeader title={t('products')} subtitle={t('productsSubtitle')} />
        {isCatalogAdmin&&policy&&<label className="catalog-title-policy">
          <input type="checkbox" checked={!strict} disabled={savingPolicy} onChange={event=>{
            const allowDuplicates=event.target.checked;
            setSavingPolicy(true);
            void onAction(()=>put('/admin/product-names',{allowDuplicates,revision:policy.revision}),
              locale==='de'?'Einstellung für Artikelnamen gespeichert.':'Product name setting saved.').finally(()=>setSavingPolicy(false));
          }}/>
          <span>{locale==='de'?'Doppelte Artikelnamen zulassen':'Allow duplicate product names'}
            <small>{locale==='de'?'Gilt für den gesamten Arbeitsbereich, auch bei Importen. Bestehende Artikel bleiben erhalten.':'Applies to this workspace, including imports. Existing products are kept.'}</small>
          </span>
        </label>}
        <button type="button" className="button button-secondary catalog-archive" aria-pressed={showArchived}
          onClick={()=>setShowArchived(!showArchived)}>
          {showArchived?t('products'):t('archivedProducts')} · {catalog.products.filter(p=>p.active===showArchived).length}
        </button>
        {showArchived && <h3>{t('archivedProducts')}</h3>}
        <div className="catalog-list">
          {catalog.products.filter(item=>item.active!==showArchived).map((item) => {
            const draft = productEdits[item.id] ?? { version: item.version, name: item.name, category: item.category, tags: item.tags.join(', '), reorderPoint: item.reorderPoint, safetyStock: item.safetyStock, maxStock: item.maxStock ?? '', rotationPolicy: item.rotationPolicy,
              barcode: item.barcode ?? '', internalBarcode: item.internalBarcode ?? '', unitVolumeCm3: item.unitVolumeCm3?.toString() ?? '',
              salePrice: item.salePriceMinor === null ? '' : (item.salePriceMinor / 100).toFixed(2),
              taxProfile: item.taxProfile ?? emptyTaxProfile,
              taxRatePercent: item.taxRateBps === null ? '' : (item.taxRateBps / 100).toString() };
            const changed = draft.name !== item.name || draft.category !== item.category || draft.tags !== item.tags.join(', ') || draft.reorderPoint !== item.reorderPoint || draft.safetyStock !== item.safetyStock || draft.maxStock !== (item.maxStock ?? '') || draft.rotationPolicy !== item.rotationPolicy
              || draft.barcode !== (item.barcode ?? '') || draft.internalBarcode !== (item.internalBarcode ?? '') || draft.unitVolumeCm3 !== (item.unitVolumeCm3?.toString() ?? '')
              || draft.salePrice !== (item.salePriceMinor === null ? '' : (item.salePriceMinor / 100).toFixed(2))
              || JSON.stringify(draft.taxProfile) !== JSON.stringify(item.taxProfile ?? emptyTaxProfile)
              || draft.taxRatePercent !== (item.taxRateBps === null ? '' : (item.taxRateBps / 100).toString());
            const stale = draft.version !== item.version;
            const supplierDraftsForItem = productSupplierDrafts[item.id] ?? [];
            const savedSupplierInputs = (productSupplierOffers[item.id] ?? []).map(supplierInputFromOffer);
            const supplierDraftChanged = JSON.stringify(supplierDraftsForItem) !== JSON.stringify(savedSupplierInputs);
            return <article className="catalog-item" key={item.id}>
              <div className="catalog-item-heading"><div><strong>{item.sku}</strong><small>{item.active ? t('active') : t('inactive')} · {t('unit')}: {item.uom} · {t('trackingMode')}: {t(item.trackingMode === 'serial' ? 'trackingSerial' : item.trackingMode === 'none' ? 'trackingNone' : 'trackingLot')} · {t('rotationPolicy')}: {t(item.rotationPolicy === 'fefo' ? 'rotationFEFO' : item.rotationPolicy === 'fifo' ? 'rotationFIFO' : 'rotationLIFO')}{item.barcode ? ` · ${t('barcode')}: ${item.barcode}` : ''}{item.unitVolumeCm3 ? ` · ${item.unitVolumeCm3} cm³/${item.uom}` : ''}</small></div>
                {canManageSharedData && <button type="button" className="text-button"
                  onClick={() => void onAction(() => patch(`/products/${encodeURIComponent(item.id)}`, { version: item.version, active: !item.active }), t(item.active ? 'productDeactivated' : 'productActivated'))}>
                  {t(item.active ? 'deactivateProduct' : 'activateProduct')}
                </button>}
              </div>
              {!item.active && isCatalogAdmin && canManageSharedData && <details className="catalog-purge" key={item.id+':'+item.version}>
                <summary>{t('purgeProduct')}</summary>
                <form onSubmit={async event=>{
                  event.preventDefault();
                  const confirmSku=new FormData(event.currentTarget).get('confirmSku');
                  if(purging || confirmSku!==item.sku) return;
                  setPurging(true);
                  try {
                    await onAction(()=>post('/products/'+encodeURIComponent(item.id)+'/purge',{version:item.version,confirmSku}),t('productPurged'));
                  } finally {setPurging(false);}
                }}>
                  <label>{t('confirmPurge')} <strong>{item.sku}</strong>
                    <input name="confirmSku" required autoComplete="off" onInput={e=>e.currentTarget.setCustomValidity(e.currentTarget.value===item.sku?'':t('confirmPurge'))}/>
                  </label>
                  <button disabled={purging} className="button" type="submit">{t('purgeProduct')}</button>
                </form>
              </details>}
              {item.tags.length > 0 && <div className="catalog-tags" aria-label={t('productTags')}>{item.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
              {canManageSharedData && <form className="catalog-edit-form" onSubmit={(event) => {
                event.preventDefault();
                if(stale || !changed) return;
                const form=event.currentTarget;
                void onAction(() => patch(`/products/${encodeURIComponent(item.id)}`, {
                  version: draft.version, name: draft.name, category: draft.category, reorderPoint: draft.reorderPoint,
                  safetyStock: draft.safetyStock, rotationPolicy: draft.rotationPolicy, tags: draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean), barcode: draft.barcode.trim() || null,
                  maxStock: draft.maxStock.trim() || null,
                  internalBarcode: draft.internalBarcode || null,
                  unitVolumeCm3: draft.unitVolumeCm3 ? Number(draft.unitVolumeCm3) : null,
                  salePrice: draft.salePrice.trim() || null,
                  taxProfile: hasTaxFields(draft.taxProfile) ? draft.taxProfile : null,
                  taxRateBps: draft.taxRatePercent.trim() ? Math.round(Number(draft.taxRatePercent) * 100) : null,
                }), t('productUpdated')).then(saved=>{
                  if(!saved) form.querySelector('details.advanced-product')?.setAttribute('open','');
                  else setProductEdits(current=>{
                    if(current[item.id]!==draft) return current;
                    const next={...current};
                    delete next[item.id];
                    return next;
                  });
                });
              }}>
                <ProductName label={t('productName')} current={item} value={draft.name} names={names} strict={strict} de={locale==='de'}
                  onChange={name=>setProductEdits(state=>({...state,[item.id]:{...draft,name}}))}/>
                <label>{t('category')}<input value={draft.category} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, category: event.target.value } }))} maxLength={80} required /></label>
                <label>{t('productTags')}<input value={draft.tags} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, tags: event.target.value } }))} maxLength={819} /><small>{t('productTagsHint')}</small></label>
                <label>{t('reorderPoint')}<input type="number" min="0" step="0.001" value={draft.reorderPoint} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, reorderPoint: event.target.value } }))} required /></label>
                <AdvancedProductSettings t={t}>
                  <label>{t('safetyStock')}<input type="number" min="0" step="0.001" value={draft.safetyStock} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, safetyStock: event.target.value } }))} required /><small>{t('safetyStockHint')}</small></label>
                  <label>{t('maxStock')}<input type="number" min="0" step="0.001" value={draft.maxStock} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, maxStock: event.target.value } }))} /><small>{t('maxStockHint')}</small></label>
                  <label>{t('rotationPolicy')}<select value={draft.rotationPolicy} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, rotationPolicy: event.target.value as 'fefo' | 'fifo' | 'lifo' } }))}><option value="fefo">{t('rotationFEFO')}</option><option value="fifo">{t('rotationFIFO')}</option><option value="lifo">{t('rotationLIFO')}</option></select><small>{t('rotationPolicyHint')}</small></label>
                  <label>{t('manufacturerBarcode')}<input value={draft.barcode} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, barcode: event.target.value } }))} maxLength={80} autoComplete="off" /></label>
                  <div className="internal-barcode-control">
                    <div className="internal-barcode-heading"><strong>{t('internalBarcode')}</strong><small>{t('internalBarcodeHint')}</small></div>
                    {draft.internalBarcode ? <div className="internal-barcode-preview"><InternalBarcodeSvg value={draft.internalBarcode} label={t('internalBarcode')} /><code>{draft.internalBarcode}</code><button className="button button-secondary small-button" type="button" onClick={() => downloadInternalBarcodeSvg(draft.internalBarcode)}>{t('downloadInternalLabel')}</button></div>
                      : <button className="button button-secondary small-button" type="button" onClick={() => {
                        try {
                          setProductEdits((state) => ({ ...state, [item.id]: { ...draft, internalBarcode: generateInternalBarcode(catalog.products.map((product) => product.internalBarcode)) } }));
                        } catch { setInternalBarcodeError(t('internalBarcodeGenerateFailed')); }
                      }}>{t('generateInternalCode')}</button>}
                    {internalBarcodeError && <small role="alert" className="form-error">{internalBarcodeError}</small>}
                  </div>
                  <label>{t('unitVolumeCm3')}<input type="number" min="1" step="1" value={draft.unitVolumeCm3} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, unitVolumeCm3: event.target.value } }))} /></label>
                  <label>{t('salePriceEur')}<input type="number" min="0" step="0.01" value={draft.salePrice} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, salePrice: event.target.value } }))} /></label>
                  <label>{t('taxRatePercent')}<input type="number" min="0" max="100" step="0.01" value={draft.taxRatePercent} onChange={(event) => setProductEdits((state) => ({ ...state, [item.id]: { ...draft, taxRatePercent: event.target.value } }))} /></label>
                  <TaxProfileFields t={t} value={draft.taxProfile} onChange={value => setProductEdits(state => ({ ...state, [item.id]: { ...draft, taxProfile: value } }))} />
                </AdvancedProductSettings>
                <button className="button button-secondary small-button" type="submit" disabled={!changed || stale}>{t('saveDetails')}</button>
                {stale && <div role="alert" className="draft-conflict">{t('newerProduct')}
                  <button type="button" className="text-button" onClick={()=>discardProductDraft(item.id)}>{t('discardProductDraft')}</button>
                </div>}
              </form>}
              {canManageSharedData && <details className="product-supplier-editor" onToggle={(event) => {
                if (event.currentTarget.open) void loadProductSupplierOffers(item.id);
              }}>
                <summary>{t('productSuppliers')} <small>{t('productSuppliersHint')}</small></summary>
                {productSupplierLoading.has(item.id) && <p className="catalog-help">{t('loading')}</p>}
                {productSupplierErrors[item.id] && <p className="form-error" role="alert">{productSupplierErrors[item.id]}</p>}
                {productSupplierLoaded.has(item.id) && <>
                  <div className="product-supplier-list">
                    {supplierDraftsForItem.map((offer, index) => <div className="product-supplier-row" key={`${item.id}-${index}`}>
                      <label>{t('suppliersTitle')}<select value={offer.supplierId} onChange={(event) => updateProductSupplierDraft(item.id, index, { supplierId: event.target.value })} required>
                        <option value="">{t('selectSupplier')}</option>
                        {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}
                          disabled={supplierDraftsForItem.some((candidate, otherIndex) => otherIndex !== index && candidate.supplierId === supplier.id)}>{supplier.name}</option>)}
                      </select></label>
                      <label>{t('supplierSku')}<input value={offer.supplierSku ?? ''} maxLength={80} onChange={(event) => updateProductSupplierDraft(item.id, index, { supplierSku: event.target.value || null })} /></label>
                      <label>{t('supplierUnitCost')}<input type="text" inputMode="decimal" value={offer.unitCost ?? ''} maxLength={16} placeholder="0.00" onChange={(event) => updateProductSupplierDraft(item.id, index, { unitCost: event.target.value || null })} /></label>
                      <label>{t('supplierCurrency')}<input value={offer.currencyCode ?? 'EUR'} maxLength={3} pattern="[A-Za-z]{3}" onChange={(event) => updateProductSupplierDraft(item.id, index, { currencyCode: event.target.value.toUpperCase() })} /></label>
                      <label>{t('supplierOrderMultiple')}<input type="number" min="0.001" step="0.001" value={offer.orderMultiple ?? '1'} onChange={(event) => updateProductSupplierDraft(item.id, index, { orderMultiple: event.target.value })} required /></label>
                      <label>{t('supplierMinimumQuantity')}<input type="number" min="0.001" step="0.001" value={offer.minimumOrderQuantity ?? '1'} onChange={(event) => updateProductSupplierDraft(item.id, index, { minimumOrderQuantity: event.target.value })} required /></label>
                      <label>{t('supplierLeadTime')}<input type="number" min="0" max="3650" step="1" value={offer.leadTimeDays ?? ''} onChange={(event) => updateProductSupplierDraft(item.id, index, { leadTimeDays: event.target.value === '' ? null : Number(event.target.value) })} /></label>
                      <label className="preferred-supplier-toggle"><input type="checkbox" checked={offer.preferred ?? false} onChange={(event) => {
                        const preferred = event.target.checked;
                        setProductSupplierDrafts((current) => ({
                          ...current,
                          [item.id]: (current[item.id] ?? []).map((candidate, candidateIndex) => ({ ...candidate, preferred: candidateIndex === index && preferred })),
                        }));
                      }} />{t('preferredSupplier')}</label>
                      <button className="text-button" type="button" onClick={() => setProductSupplierDrafts((current) => ({
                        ...current, [item.id]: (current[item.id] ?? []).filter((_candidate, candidateIndex) => candidateIndex !== index),
                      }))}>{t('removeSupplierOffer')}</button>
                    </div>)}
                    {supplierDraftsForItem.length === 0 && <p className="catalog-help">{t('noProductSuppliers')}</p>}
                  </div>
                  <div className="product-supplier-actions">
                    <button className="button button-secondary small-button" type="button" disabled={suppliers.length === 0 || supplierDraftsForItem.length >= 20}
                      onClick={() => setProductSupplierDrafts((current) => ({ ...current, [item.id]: [...(current[item.id] ?? []), {
                        supplierId: '', supplierSku: null, unitCost: null, currencyCode: 'EUR', orderMultiple: '1',
                        minimumOrderQuantity: '1', leadTimeDays: null, preferred: supplierDraftsForItem.length === 0,
                      }] }))}>{t('addSupplierOffer')}</button>
                    <button className="button button-primary small-button" type="button"
                      disabled={!supplierDraftChanged || supplierDraftsForItem.length > 20 || supplierDraftsForItem.some((offer) => !offer.supplierId)}
                      onClick={() => saveProductSupplierDrafts(item)}>{t('saveSupplierOffers')}</button>
                  </div>
                </>}
              </details>}
            </article>;
          })}
          {catalog.products.length === 0 && <p className="catalog-empty">{t('catalogEmptyProducts')}</p>}
        </div>
        {canManageSharedData && <div className="catalog-create-block">
          <h3>{t('addProduct')}</h3>
          <form className="catalog-create-form" onSubmit={submitProduct}>
            <label>{t('sku')}<input value={sku} onChange={(event) => setSku(event.target.value)} maxLength={48} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,47}" required /></label>
            <ProductName label={t('productName')} value={productName} names={names} strict={strict} de={locale==='de'} onChange={setProductName}/>
            <label>{t('category')}<input value={category} onChange={(event) => setCategory(event.target.value)} maxLength={80} required /></label>
            <label>{t('productTags')}<input value={productTags} onChange={(event) => setProductTags(event.target.value)} maxLength={819} /><small>{t('productTagsHint')}</small></label>
            <label>{t('unit')}<input value={uom} onChange={(event) => setUom(event.target.value)} maxLength={16} pattern="[A-Za-z0-9._\-]+" required /></label>
            <label>{t('trackingMode')}<select value={trackingMode} onChange={(event) => setTrackingMode(event.target.value as 'none' | 'lot' | 'serial')}><option value="none">{t('trackingNone')}</option><option value="lot">{t('trackingLot')}</option><option value="serial">{t('trackingSerial')}</option></select></label>
            <label>{t('reorderPoint')}<input type="number" min="0" step="0.001" value={reorderPoint} onChange={(event) => setReorderPoint(event.target.value)} required /></label>
            <AdvancedProductSettings t={t}>
              <label>{t('safetyStock')}<input type="number" min="0" step="0.001" value={safetyStock} onChange={(event) => setSafetyStock(event.target.value)} required /><small>{t('safetyStockHint')}</small></label>
              <label>{t('maxStock')}<input type="number" min="0" step="0.001" value={maxStock} onChange={(event) => setMaxStock(event.target.value)} /><small>{t('maxStockHint')}</small></label>
              <label>{t('rotationPolicy')}<select value={rotationPolicy} onChange={(event) => setRotationPolicy(event.target.value as 'fefo' | 'fifo' | 'lifo')}><option value="fefo">{t('rotationFEFO')}</option><option value="fifo">{t('rotationFIFO')}</option><option value="lifo">{t('rotationLIFO')}</option></select><small>{t('rotationPolicyHint')}</small></label>
              <label>{t('manufacturerBarcode')}<input value={barcode} onChange={(event) => setBarcode(event.target.value)} maxLength={80} autoComplete="off" /></label>
              <div className="internal-barcode-control">
                <div className="internal-barcode-heading"><strong>{t('internalBarcode')}</strong><small>{t('internalBarcodeHint')}</small></div>
                {internalBarcode ? <div className="internal-barcode-preview"><InternalBarcodeSvg value={internalBarcode} label={t('internalBarcode')} /><code>{internalBarcode}</code><button className="button button-secondary small-button" type="button" onClick={() => downloadInternalBarcodeSvg(internalBarcode)}>{t('downloadInternalLabel')}</button></div>
                  : <button className="button button-secondary small-button" type="button" onClick={() => {
                    try {
                      setInternalBarcodeError('');
                      setInternalBarcode(generateInternalBarcode(catalog.products.map((product) => product.internalBarcode)));
                    } catch { setInternalBarcodeError(t('internalBarcodeGenerateFailed')); }
                  }}>{t('generateInternalCode')}</button>}
                {internalBarcodeError && <small role="alert" className="form-error">{internalBarcodeError}</small>}
              </div>
              <label>{t('unitVolumeCm3')}<input type="number" min="1" step="1" value={unitVolumeCm3} onChange={(event) => setUnitVolumeCm3(event.target.value)} /></label>
              <label>{t('salePriceEur')}<input type="number" min="0" step="0.01" value={salePrice} onChange={(event) => setSalePrice(event.target.value)} /></label>
              <label>{t('taxRatePercent')}<input type="number" min="0" max="100" step="0.01" value={taxRatePercent} onChange={(event) => setTaxRatePercent(event.target.value)} /></label>
              <TaxProfileFields t={t} value={taxProfile} onChange={setTaxProfile} />
            </AdvancedProductSettings>
            <button className="button button-primary" type="submit">{t('addProduct')}</button>
          </form>
          <p className="catalog-help">{t('productIdentityNote')}</p>
        </div>}
        <div className="catalog-create-block bridge-transfer">
          <div className="bridge-transfer-heading"><div><h3>{t('bridgeTitle')}</h3><p className="catalog-help">{t('bridgeSubtitle')}</p></div>
            <div className="bridge-export-actions">
              <a className="button button-secondary small-button" href="/api/v1/bridge/products/export?format=csv" download="squirrel-products.csv">{t('exportCsv')}</a>
              <a className="button button-secondary small-button" href="/api/v1/bridge/products/export?format=json" download="squirrel-products.json">{t('exportJson')}</a>
            </div>
          </div>
          {canManageSharedData && <>
            <div className="bridge-import-form">
              <label>{t('importFormat')}<select value={importFormat} onChange={(event) => {
                setImportFormat(event.target.value as 'csv' | 'json');
                setImportPreview(null); setImportError(''); setImportKey(crypto.randomUUID());
              }}><option value="csv">CSV</option><option value="json">JSON</option></select></label>
              <label>{t('importFile')}<input ref={importFileRef} type="file" accept=".csv,.json,text/csv,application/json" onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (!file) return;
                setImportFileName(file.name);
                if (file.size > 120_000) { updateImportContent(''); setImportError(t('importFileTooLarge')); return; }
                if (file.name.toLowerCase().endsWith('.json')) setImportFormat('json');
                else if (file.name.toLowerCase().endsWith('.csv')) setImportFormat('csv');
                void file.text().then(updateImportContent).catch(() => setImportError(t('importFailed')));
              }} /></label>
            </div>
            <label className="bridge-content-label">{t('importContent')}<textarea value={importContent} onChange={(event) => updateImportContent(event.target.value)} rows={5} maxLength={120_000} spellCheck={false} /></label>
            {importFileName && <p className="catalog-help">{t('selectedFile')}: {importFileName}</p>}
            <div className="bridge-import-actions">
              <button className="button button-secondary" type="button" disabled={!importContent || importBusy} onClick={() => void previewProductImport()}>{importBusy ? t('previewingImport') : t('previewImport')}</button>
              <button className="button button-primary" type="button" disabled={!importPreview?.valid || importBusy} onClick={() => void commitProductImport()}>{t('commitImport')}</button>
            </div>
            {importError && <p className="bridge-import-error" role="alert">{importError}</p>}
            {importPreview && <div className="bridge-preview" aria-live="polite">
              <p>{t('importSummary').replace('{total}', String(importPreview.totalRows)).replace('{valid}', String(importPreview.validRows)).replace('{invalid}', String(importPreview.invalidRows))}</p>
              {importPreview.fileIssues.length > 0 && <ul>{importPreview.fileIssues.map((issue, index) => <li key={`file-${index}`}>{issue}</li>)}</ul>}
              {importPreview.rows.some((row) => !row.valid) && <ul>{importPreview.rows.filter((row) => !row.valid).map((row) => <li key={row.rowNumber}>{t('importRow').replace('{row}', String(row.rowNumber)).replace('{sku}', row.sku ?? '—')}: {row.issues.join(' ')}</li>)}</ul>}
            </div>}
          </>}
        </div>
      </section>

      <section className="panel catalog-panel">
        <PanelHeader title={t('locations')} subtitle={t('locationsSubtitle')} />
        <div className="catalog-create-block">
          <h3>{t('warehouses')}</h3>
          <div className="catalog-list">
            {catalog.warehouses.map((item) => <article className="catalog-item" key={item.id}>
              <div className="catalog-item-heading"><div><strong>{item.code}</strong><small>{item.name} · {item.timezone}</small></div></div>
            </article>)}
          </div>
          {isCatalogAdmin && <form className="catalog-create-form" onSubmit={submitWarehouse}>
            <label>{t('warehouseCode')}<input value={warehouseCode} onChange={(event) => setWarehouseCode(event.target.value)} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,31}" required /></label>
            <label>{t('warehouseName')}<input value={warehouseName} onChange={(event) => setWarehouseName(event.target.value)} maxLength={120} required /></label>
            <label>{t('timezone')}<input value={warehouseTimezone} onChange={(event) => setWarehouseTimezone(event.target.value)} maxLength={64} required /></label>
            <button className="button button-primary" type="submit">{t('addWarehouse')}</button>
          </form>}
        </div>
        <div className="catalog-list">
          {catalog.locations.map((item) => {
            const draft = locationEdits[item.id] ?? { name: item.name, parentId: item.parentId ?? '', capacityCm3: item.capacityCm3?.toString() ?? '' };
            const changed = draft.name !== item.name || draft.parentId !== (item.parentId ?? '')
              || draft.capacityCm3 !== (item.capacityCm3?.toString() ?? '');
            const parentOptions = catalog.locations.filter((candidate) => candidate.active
              && candidate.warehouseId === item.warehouseId
              && candidate.capacityCm3 === null
              && ['storage', 'pick-face', 'quarantine', 'zone', 'aisle', 'rack'].includes(candidate.kind)
              && candidate.id !== item.id && !candidate.path.startsWith(`${item.path} / `));
            return <article className="catalog-item" key={item.id}>
              <div className="catalog-item-heading"><div><strong>{item.warehouseCode} · {item.code}</strong><small>{kindName(item.kind)} · {item.hasChildren ? t('locationContainer') : item.parentId ? item.path : t('locationRoot')} · {item.active ? t('active') : t('inactive')}{item.capacityCm3 ? ` · ${t('capacity')}: ${item.capacityCm3} cm³` : ''}</small></div>
                {editableWarehouseIds.has(item.warehouseId) && <button type="button" className="text-button"
                  onClick={() => void onAction(() => patch(`/locations/${encodeURIComponent(item.id)}`, { version: item.version, active: !item.active }), t(item.active ? 'locationDeactivated' : 'locationActivated'))}>
                  {t(item.active ? 'deactivateLocation' : 'activateLocation')}
                </button>}
              </div>
              {editableWarehouseIds.has(item.warehouseId) && <form className="catalog-location-edit" onSubmit={(event) => {
                event.preventDefault();
                void onAction(() => patch(`/locations/${encodeURIComponent(item.id)}`, {
                  version: item.version, name: draft.name, parentId: draft.parentId || null,
                  capacityCm3: draft.capacityCm3 ? Number(draft.capacityCm3) : null,
                }), t('locationUpdated'));
              }}>
                <label>{t('locationName')}<input value={draft.name} onChange={(event) => setLocationEdits((state) => ({ ...state, [item.id]: { ...draft, name: event.target.value } }))} maxLength={120} required /></label>
                <label>{t('capacityCm3')}<input type="number" min="1" step="1" value={draft.capacityCm3} onChange={(event) => setLocationEdits((state) => ({ ...state, [item.id]: { ...draft, capacityCm3: event.target.value } }))} disabled={item.hasChildren || !['receiving', 'storage', 'pick-face', 'shipping', 'quarantine'].includes(item.kind)} /></label>
                <label>{t('locationParent')}<select value={draft.parentId} onChange={(event) => setLocationEdits((state) => ({ ...state, [item.id]: { ...draft, parentId: event.target.value } }))}>
                  <option value="">{t('locationRoot')}</option>
                  {parentOptions.map((parent) => <option key={parent.id} value={parent.id}>{parent.path} · {parent.name}</option>)}
                </select></label>
                <button className="button button-secondary small-button" type="submit" disabled={!changed}>{t('saveDetails')}</button>
              </form>}
            </article>;
          })}
          {catalog.locations.length === 0 && <p className="catalog-empty">{t('catalogEmptyLocations')}</p>}
        </div>
        {editableWarehouses.length > 0 && <div className="catalog-create-block">
          <h3>{t('addLocation')}</h3>
          <form className="catalog-create-form location-create-form" onSubmit={submitLocation}>
            <label>{t('locationCode')}<input value={locationCode} onChange={(event) => setLocationCode(event.target.value)} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,31}" required /></label>
            <label>{t('locationName')}<input value={locationName} onChange={(event) => setLocationName(event.target.value)} maxLength={120} required /></label>
            <label>{t('warehouse')}<select value={locationWarehouseId} onChange={(event) => { setLocationWarehouseId(event.target.value); setLocationParentId(''); }} required>
              {editableWarehouses.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
            </select></label>
            <label>{t('locationType')}<select value={locationKind} onChange={(event) => {
              const nextKind = event.target.value as typeof locationKind;
              setLocationKind(nextKind);
              if (!['receiving', 'storage', 'pick-face', 'shipping', 'quarantine'].includes(nextKind)) setLocationCapacityCm3('');
            }}><option value="zone">{kindName('zone')}</option><option value="aisle">{kindName('aisle')}</option><option value="rack">{kindName('rack')}</option><option value="receiving">{kindName('receiving')}</option><option value="storage">{kindName('storage')}</option><option value="pick-face">{kindName('pick-face')}</option><option value="shipping">{kindName('shipping')}</option><option value="quarantine">{kindName('quarantine')}</option></select></label>
            {['receiving', 'storage', 'pick-face', 'shipping', 'quarantine'].includes(locationKind) && <label>{t('capacityCm3')}<input type="number" min="1" step="1" value={locationCapacityCm3} onChange={(event) => setLocationCapacityCm3(event.target.value)} /></label>}
            <label>{t('locationParent')}<select value={locationParentId} onChange={(event) => setLocationParentId(event.target.value)}>
              <option value="">{t('locationRoot')}</option>
              {catalog.locations.filter((item) => item.active && item.capacityCm3 === null && item.warehouseId === locationWarehouseId && ['storage', 'pick-face', 'quarantine', 'zone', 'aisle', 'rack'].includes(item.kind))
                .map((item) => <option key={item.id} value={item.id}>{item.path} · {item.name}</option>)}
            </select></label>
            <button className="button button-primary" type="submit">{t('addLocation')}</button>
          </form>
          <p className="catalog-help">{t('locationIdentityNote')}</p>
        </div>}
      </section>
    </div>
  </>;
}

function BrandLogo({ mobileAlternate = false }: { mobileAlternate?: boolean }) {
  return <picture className="brand-logo" aria-hidden="true">
    {mobileAlternate && <source media="(max-width: 920px)" srcSet="/squirrel-logo-hex-128.png" />}
    <img src="/squirrel-logo-circle-128.png" alt="" />
  </picture>;
}

function LeafMark() {
  return <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M26.8 5.2C17.9 5.1 9.5 6.7 6.4 12.1c-2.8 4.9.9 10.5 5.3 10.8 5.7.4 10.2-5.8 15.1-17.7Z"/><path d="M7.1 25.9c3.2-5.2 7.3-9.2 13.2-12.5"/></svg>;
}

function NavItem({ page, active, icon, label, count, onClick }: { page: Page; active: boolean; icon: ReactNode; label: string; count?: number | undefined; onClick: () => void }) {
  return <button className={`nav-item ${active ? 'active' : ''}`} onClick={onClick} aria-current={active ? 'page' : undefined}><span className="nav-icon">{icon}</span><span>{label}</span>{(page === 'orders' || page === 'jobs') && count !== undefined && count > 0 && <span className="nav-count">{count}</span>}</button>;
}

function Loading({ message }: { message: string }) {
  return <div className="loading"><span className="spinner"/><span>{message}</span></div>;
}

function PageHeading({ eyebrow, title, subtitle, action }: { eyebrow?: string; title: string; subtitle: string; action?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;
}

function Overview({ role, snapshot, t, locale, onPage }: { role: AuthUser['role'] | undefined; snapshot: Snapshot; t: (key: MessageKey) => string; locale: Locale; onPage: (page: Page) => void }) {
  const editable = role !== undefined && role !== 'viewer' && snapshot.warehouses.some(site => site.accessLevel === 'edit');
  const scope = role === 'admin' ? t('activeCatalogDetail') : t('visibleInventoryDetail');
  const metrics = [
    { key: t('activeSkus'), value: String(snapshot.dashboard.productCount), detail: scope, tone: 'green', icon: icons.catalog },
    { key: t('unitsOnHand'), value: formatIntegerQuantity(snapshot.dashboard.onHand, locale), detail: `${formatIntegerQuantity(snapshot.dashboard.reserved, locale)} ${t('reservedShort')}`, tone: 'blue', icon: icons.inventory },
    { key: t('lowStock'), value: String(snapshot.dashboard.lowStockCount), detail: t('belowReorderPoint'), tone: 'amber', icon: <svg viewBox="0 0 24 24"><path d="M3 5l7 7 4-4 7 10m-7 0h7v-7"/></svg> },
    { key: t('openOrders'), value: String(snapshot.dashboard.openOrderCount), detail: t('awaitingFulfillment'), tone: 'violet', icon: icons.orders },
    { key: t('customersWithOrders'), value: String(snapshot.dashboard.customerCount), detail: t('customerCountDetail'), tone: 'green', icon: icons.customers },
    { key: t('pendingInspections'), value: String(snapshot.dashboard.pendingQualityCount), detail: t('pendingInspectionDetail'), tone: 'amber', icon: <svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 10l2 2 4-4"/></svg> },
    { key: t('openPurchaseOrders'), value: String(snapshot.dashboard.openPurchaseOrderCount), detail: t('awaitingReceipt'), tone: 'blue', icon: icons.receiving },
    { key: t('warehouseCount'), value: String(snapshot.dashboard.warehouseCount), detail: t('accessibleWarehousesDetail'), tone: 'violet', icon: <svg viewBox="0 0 24 24"><path d="M3 21V8l9-5 9 5v13H3Zm5 0V11h8v10m-8-6h8m-8 3h8"/></svg> },
  ];
  const inventory = snapshot.dashboard.inventory.filter((row) => row.locationKind === 'storage' || row.locationKind === 'pick-face').slice(0, 6);
  return <>
    <PageHeading eyebrow={locale === 'de' ? 'LAGER · ÜBERSICHT' : 'WAREHOUSE · OVERVIEW'} title={t('hello')} subtitle={t('overviewSubtitle')} action={<button className="button button-secondary" onClick={() => onPage('activity')}><svg viewBox="0 0 24 24"><path d="M3 12h4l3-8 5 16 3-8h3"/></svg>{t('viewActivity')}</button>} />
    <div className="metric-grid">{metrics.map((metric) => <article className="metric-card" key={metric.key}>
      <div aria-hidden="true" className={`metric-icon ${metric.tone}`}>{metric.icon}</div>
      <div className="metric-title">{metric.key}</div>
      <div className="metric-value">{metric.value}</div>
      <div className="metric-detail">{metric.detail}</div>
    </article>)}</div>
    <div className="content-grid overview-grid">
      <section className="panel stock-panel"><PanelHeader title={t('stockByLocation')} subtitle={t('stockByLocationSubtitle')} action={<button className="text-button" onClick={() => onPage('inventory')}>{t('seeInventory')} <span>→</span></button>} />
        <StockTable rows={inventory} inventory={snapshot.dashboard.inventory} t={t} locale={locale} compact /></section>
      <section className="panel movement-panel"><PanelHeader title={t('recentMovements')} subtitle={t('recentMovementsSubtitle')} />
        <MovementList movements={snapshot.dashboard.movements.slice(0, 5)} t={t} locale={locale} /></section>
    </div>
    <section className="panel replenishment-panel">
      <PanelHeader title={`${t('replenishmentTitle')} (${snapshot.dashboard.replenishmentSuggestionCount})`}
        subtitle={t('replenishmentSubtitle')}
        action={<button className="text-button" onClick={() => onPage('replenishment')}>{t('replenishmentViewAll')} <span>→</span></button>} />
      {snapshot.dashboard.replenishmentSuggestions.length > 0
        ? <>
      <ReplenishmentRows suggestions={snapshot.dashboard.replenishmentSuggestions.slice(0, 5)} t={t} locale={locale} />
          {snapshot.dashboard.replenishmentSuggestionCount > 5 && <button className="text-button replenishment-more" onClick={() => onPage('replenishment')}>{t('replenishmentViewAll')} <span>→</span></button>}
        </>
        : <p className="replenishment-empty">{t('replenishmentEmpty')}</p>}
    </section>
    {editable && <section className="quick-actions">
      <div><h2>{t('quickActions')}</h2></div>
      <ActionCard icon={icons.receiving} tone="green" title={t('receiveStock')} description={t('receiveShortcut')} onClick={() => onPage('receiving')} />
      <ActionCard icon={icons.inventory} tone="blue" title={t('putawayStock')} description={t('putawayShortcut')} onClick={() => onPage('receiving')} />
      <ActionCard icon={<svg viewBox="0 0 24 24"><path d="M5 4v16M10 4v16M15 4v16M20 4v16M2 16 22 8"/></svg>} tone="amber" title={t('countStock')} description={t('countShortcut')} onClick={() => onPage('inventory')} />
      <ActionCard icon={icons.orders} tone="violet" title={t('createOrder')} description={t('orderShortcut')} onClick={() => onPage('orders')} />
    </section>}
    <DashboardModuleGrid layout={snapshot.layout.layout} modules={snapshot.modules} locale={locale} t={t} />
  </>;
}

function PanelHeader({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return <div className="panel-header"><div><h2>{title}</h2><p>{subtitle}</p></div>{action}</div>;
}

function ReplenishmentPage({ suggestions, count, warehouses, canManageProcurement, t, locale, onOpenReceiving, onAction }: {
  suggestions: ReplenishmentSuggestion[];
  count: number;
  warehouses: Warehouse[];
  canManageProcurement: boolean;
  t: (key: MessageKey) => string;
  locale: Locale;
  onOpenReceiving: () => void;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const editableWarehouses = warehouses.filter((warehouse) => warehouse.accessLevel === 'edit');
  const [warehouseId, setWarehouseId] = useState(editableWarehouses[0]?.id ?? '');
  const createSuggestedOrder = (suggestion: ReplenishmentSuggestion) => {
    if (!suggestion.supplierId || !suggestion.orderQuantity || !warehouseId) return;
    const warehouse = editableWarehouses.find((item) => item.id === warehouseId);
    const details = `${suggestion.sku} · ${suggestion.productName}\n${t('suppliersTitle')}: ${suggestion.supplierName ?? '—'}\n${t('orderedQuantity')}: ${suggestion.orderQuantity} ${suggestion.uom}\n${t('warehouse')}: ${warehouse?.code ?? '—'}`;
    if (!window.confirm(`${t('confirmCreateSuggestedPurchaseOrder')}\n\n${details}\n\n${t('suggestedPurchaseOrderNoEmail')}`)) return;
    void onAction(() => post('/purchase-orders', {
      supplierId: suggestion.supplierId, warehouseId, lines: [{ sku: suggestion.sku, quantity: suggestion.orderQuantity }],
    }), t('purchaseOrderCreated'));
  };
  return <>
    <PageHeading eyebrow="PROCUREMENT · PLANNING" title={t('replenishmentTitle')} subtitle={t('replenishmentSubtitle')}
      action={<div className="replenishment-heading-actions">
        {canManageProcurement && editableWarehouses.length > 0 && <label>{t('warehouse')}<select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
          {editableWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
        </select></label>}
        <button className="button button-secondary" onClick={onOpenReceiving}>{t('replenishmentOpenReceiving')}</button>
      </div>} />
    {canManageProcurement && editableWarehouses.filter(w=>w.id===warehouseId).map(w=>
      <ReorderSchedule key={w.id} warehouseId={w.id} code={w.code} de={locale==='de'} onAction={onAction} />)}
    <section className="panel replenishment-panel replenishment-page-panel">
      <PanelHeader title={t('replenishmentAll')} subtitle={`${count} · ${t('replenishmentSuggested')}`} />
      {suggestions.length > 0 ? <ReplenishmentRows suggestions={suggestions} t={t} locale={locale}
        showSupplierDetails {...(canManageProcurement && editableWarehouses.length > 0 ? { onCreatePurchaseOrder: createSuggestedOrder } : {})} />
        : <p className="replenishment-empty">{t('replenishmentEmpty')}</p>}
    </section>
  </>;
}

type CustomerDraft = {
  name: string; email: string; phone: string; addressLine1: string; addressLine2: string;
  postalCode: string; city: string; region: string; country: string;
};

function CustomerPage({ customers, canManage, t, onAction }: {
  customers: Customer[]; canManage: boolean; t: (key: MessageKey) => string;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const blankDraft: CustomerDraft = { name: '', email: '', phone: '', addressLine1: '', addressLine2: '', postalCode: '', city: '', region: '', country: '' };
  const [createDraft, setCreateDraft] = useState<CustomerDraft>(blankDraft);
  const [edits, setEdits] = useState<Record<string, CustomerDraft>>({});
  const createKey = useRef(crypto.randomUUID());
  const fields: Array<{ key: keyof CustomerDraft; label: MessageKey; type?: string; maxLength: number }> = [
    { key: 'name', label: 'customerName', maxLength: 160 }, { key: 'email', label: 'customerEmail', type: 'email', maxLength: 254 },
    { key: 'phone', label: 'customerPhone', maxLength: 48 }, { key: 'addressLine1', label: 'addressLine1', maxLength: 180 },
    { key: 'addressLine2', label: 'addressLine2', maxLength: 180 }, { key: 'postalCode', label: 'postalCode', maxLength: 24 },
    { key: 'city', label: 'city', maxLength: 100 }, { key: 'region', label: 'region', maxLength: 100 },
    { key: 'country', label: 'country', maxLength: 80 },
  ];
  const draftFor = (customer: Customer): CustomerDraft => edits[customer.id] ?? {
    name: customer.name, email: customer.email ?? '', phone: customer.phone ?? '', addressLine1: customer.addressLine1 ?? '',
    addressLine2: customer.addressLine2 ?? '', postalCode: customer.postalCode ?? '', city: customer.city ?? '',
    region: customer.region ?? '', country: customer.country ?? '',
  };
  const setDraftField = (draft: CustomerDraft, key: keyof CustomerDraft, value: string) => ({ ...draft, [key]: value });
  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await onAction(() => postWithIdempotency('/customers', createDraft, createKey.current), t('customerCreated'));
    if (saved) { setCreateDraft(blankDraft); createKey.current = crypto.randomUUID(); }
  };
  const submitUpdate = async (event: FormEvent, customer: Customer) => {
    event.preventDefault();
    const draft = draftFor(customer);
    const payload = { version: customer.version, ...draft,
      email: draft.email.trim() || null, phone: draft.phone.trim() || null,
      addressLine1: draft.addressLine1.trim() || null, addressLine2: draft.addressLine2.trim() || null,
      postalCode: draft.postalCode.trim() || null, city: draft.city.trim() || null,
      region: draft.region.trim() || null, country: draft.country.trim() || null };
    const saved = await onAction(() => patch(`/customers/${encodeURIComponent(customer.id)}`, payload), t('customerUpdated'));
    if (saved) setEdits((previous) => { const next = { ...previous }; delete next[customer.id]; return next; });
  };
  const toggleActive = async (customer: Customer) => {
    const saved = await onAction(() => patch(`/customers/${encodeURIComponent(customer.id)}`, { version: customer.version, active: !customer.active }), t(customer.active ? 'customerDeactivated' : 'customerActivated'));
    if (saved) setEdits((previous) => { const next = { ...previous }; delete next[customer.id]; return next; });
  };
  const inputFields = (draft: CustomerDraft, onChange: (field: keyof CustomerDraft, value: string) => void) => fields.map((field) => <label key={field.key}>{t(field.label)}<input type={field.type ?? 'text'} value={draft[field.key]} onChange={(event) => onChange(field.key, event.target.value)} maxLength={field.maxLength} required={field.key === 'name'} /></label>);
  const addressText = (customer: Customer) => [customer.addressLine1, customer.addressLine2, [customer.postalCode, customer.city].filter(Boolean).join(' '), customer.region, customer.country].filter(Boolean).join(', ');

  return <>
    <PageHeading eyebrow="PARTNERS · CUSTOMER DATA" title={t('customersTitle')} subtitle={t('customersSubtitle')} />
    {canManage && <section className="panel customer-directory-panel">
      <PanelHeader title={t('addCustomer')} subtitle={t('customerProfileNote')} />
      <form className="customer-editor-form" onSubmit={(event) => void submitCreate(event)}>
        {inputFields(createDraft, (field, value) => { createKey.current = crypto.randomUUID(); setCreateDraft((previous) => setDraftField(previous, field, value)); })}
        <button className="button button-primary" type="submit">{t('addCustomer')}</button>
      </form>
    </section>}
    <section className="panel customer-directory-panel">
      <PanelHeader title={t('customers')} subtitle={`${customers.length} · ${t('customerDirectoryCount')}`} />
      <div className="customer-directory-list">
        {customers.map((customer) => {
          const draft = draftFor(customer);
          const changed = fields.some((field) => draft[field.key] !== (customer[field.key] ?? ''));
          return <article className="customer-record" key={customer.id}>
            <div className="customer-record-heading"><div><strong>{customer.name}</strong><small>{customer.email ?? '—'}{customer.phone ? ` · ${customer.phone}` : ''}{addressText(customer) ? ` · ${addressText(customer)}` : ''}</small></div>
              <span className={'status-badge ' + (customer.active ? 'accepted' : 'cancelled')}>{t(customer.active ? 'customerActive' : 'customerInactive')}</span></div>
            {canManage && <div className="customer-record-controls">
              <form className="customer-editor-form" onSubmit={(event) => void submitUpdate(event, customer)}>
                {inputFields(draft, (field, value) => setEdits((previous) => ({ ...previous, [customer.id]: setDraftField(draft, field, value) })))}
                <button className="button button-secondary small-button" type="submit" disabled={!changed}>{t('saveCustomer')}</button>
              </form>
              <button className="text-button" type="button" onClick={() => void toggleActive(customer)}>{t(customer.active ? 'deactivateCustomer' : 'activateCustomer')}</button>
            </div>}
          </article>;
        })}
        {customers.length === 0 && <p className="catalog-empty">{t('customerDirectoryEmpty')}</p>}
      </div>
    </section>
  </>;
}

function ReplenishmentRows({ suggestions, t, locale, showSupplierDetails = false, onCreatePurchaseOrder }: {
  suggestions: ReplenishmentSuggestion[];
  t: (key: MessageKey) => string;
  locale: Locale;
  showSupplierDetails?: boolean;
  onCreatePurchaseOrder?: (suggestion: ReplenishmentSuggestion) => void;
}) {
  return <div className="replenishment-list">{suggestions.map((suggestion) => <article className="replenishment-row" key={suggestion.productId}>
    <div className="replenishment-product"><strong>{suggestion.productName}</strong><span>{suggestion.sku} · {suggestion.uom}</span></div>
    <div className="replenishment-values">
      <span><small>{t('replenishmentAvailable')}</small>{formatIntegerQuantity(suggestion.available, locale)}</span>
      <span><small>{t('replenishmentIncoming')}</small>{formatIntegerQuantity(suggestion.incoming, locale)}</span>
      <span><small>{t('reorderPoint')}</small>{formatIntegerQuantity(suggestion.reorderPoint, locale)}</span>
      <span><small>{t('safetyStock')}</small>{formatIntegerQuantity(suggestion.safetyStock, locale)}</span>
      <span><small>{t('targetQuantity')}</small>{formatIntegerQuantity(suggestion.targetQuantity, locale)}</span>
      <strong><small>{t('replenishmentSuggested')}</small>{formatIntegerQuantity(suggestion.suggestedQuantity, locale)}</strong>
      {showSupplierDetails && suggestion.supplierName && <span><small>{t('preferredSupplier')}</small>{suggestion.supplierName}</span>}
      {showSupplierDetails && suggestion.orderQuantity && <strong><small>{t('supplierOrderQuantity')}</small>{formatIntegerQuantity(suggestion.orderQuantity, locale)}</strong>}
    </div>
    {showSupplierDetails && onCreatePurchaseOrder && suggestion.supplierId && suggestion.orderQuantity && <div className="replenishment-order-actions">
      {suggestion.supplierSku && <small>{t('supplierSku')}: {suggestion.supplierSku}</small>}
      <button className="button button-secondary small-button" type="button" onClick={() => onCreatePurchaseOrder(suggestion)}>{t('createSuggestedPurchaseOrder')}</button>
    </div>}
  </article>)}</div>;
}

function ActionCard({ icon, tone, title, description, onClick }: { icon: ReactNode; tone: string; title: string; description: string; onClick: () => void }) {
  return <button className="action-card" onClick={onClick}><span aria-hidden="true" className={`action-icon ${tone}`}>{icon}</span><span className="action-copy"><strong>{title}</strong><small>{description}</small></span><span className="action-arrow">→</span></button>;
}

function StockTable({ rows, inventory, t, locale, compact = false, notes }: { notes?:NoteActions; rows: InventoryRow[]; inventory: InventoryRow[]; t: (key: MessageKey) => string; locale: Locale; compact?: boolean }) {
  const low=useMemo(()=>lowStockProducts(inventory),[inventory]);
  return <div className="table-scroll"><table className={compact ? 'compact-table' : ''}><thead><tr><th>{t('product')}</th><th>{t('location')}</th><th>{t('lot')}</th><th>{t('onHand')}</th><th>{t('reserved')}</th><th>{t('available')}</th></tr></thead><tbody>
    {rows.map((row) => <tr key={`${row.productId}-${row.locationId}`}><td><div className="product-cell"><span className="product-thumbnail"><ProductIcon category={row.category} /></span><span><strong>{row.productName}</strong><small>{row.sku}</small><Markers locale={locale} markers={row.markers}/></span></div><ContextNotes row={row} locale={locale} actions={notes}/></td><td><span className="location-cell"><i/>{row.locationCode}<small>{row.warehouseCode}</small></span></td><td><div className="lot-stack">{row.lots.map((lot) => <span className={lot.expired ? 'lot-expired' : ''} key={lot.id}><strong>{lot.lotCode}</strong><Markers locale={locale} markers={lot.markers}/><small>{lot.expiryDate ? `${t('expiryDate')}: ${lot.expiryDate}` : t('noExpiry')}{Number(lot.pendingInspection) > 0 ? ` · ${t('qualityPending')}: ${lot.pendingInspection}` : ''}{lot.expired ? ` · ${t('expired')}` : ''}</small></span>)}{row.lots.length === 0 && '—'}</div></td><td className="number-cell">{formatIntegerQuantity(row.onHand, locale)} <small>{row.uom}</small></td><td className="number-cell muted-cell">{formatIntegerQuantity(row.reserved, locale)}</td><td><span title={low.has(row.productId) ? t('belowReorderPoint') : undefined} className={`quantity-pill ${low.has(row.productId) ? 'quantity-low' : ''}`}>{formatIntegerQuantity(row.available, locale)}</span></td></tr>)}
    {rows.length === 0 && <tr><td className="empty-row" colSpan={6}>{t('emptyInventory')}</td></tr>}
  </tbody></table></div>;
}

function movementEndpoint(location: string, warehouseCode?: string | null): string {
  return warehouseCode ? `${warehouseCode} · ${location}` : location;
}

function CheckIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4 10-10"/></svg>;
}

function ProductIcon({category}: {category:string}) {
  const path = category === 'Tools' ? 'M9 15 20 4M9 9l11 11M6 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'
    : category === 'Growing media' ? 'm3 8 9-5 9 5-9 5-9-5Zm0 4 9 5 9-5M3 16l9 5 9-5'
    : category === 'Propagation' ? 'M12 21v-8C12 6 5 6 3 6c0 6 4 8 9 8Zm0-3c0-6 5-8 9-8 0 6-4 8-9 8ZM6 21h12'
    : 'm3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5M12 12v10M7.5 4.5l9 5v4';
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={path}/></svg>;
}

function MovementIcon({kind}: {kind:string}) {
  const path = kind === 'shipment' ? 'M4 13v7h16v-7M12 15V3m-5 5 5-5 5 5'
    : kind === 'transfer' ? 'M3 7h17l-4-4M21 17H4l4 4'
    : kind === 'count_adjustment' ? 'M4 6h16M8 3v6M4 17h16m-5-3v6'
    : 'M4 13v7h16v-7M12 3v12m-5-5 5 5 5-5';
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={path}/></svg>;
}

function MovementList({ movements, t, locale }: { movements: Movement[]; t: (key: MessageKey) => string; locale: Locale }) {
  const kindLabel = (kind: string) => kind === 'receipt' ? t('typeReceipt') : kind === 'transfer' ? t('typeTransfer') : kind === 'shipment' ? t('typeShipment') : kind === 'count_adjustment' ? t('typeCount') : t('typeOpening');
  return <div className="movement-list">{movements.map((item) => <div className="movement-row" key={item.id}><span className={`movement-type-icon ${item.kind}`}><MovementIcon kind={item.kind} /></span><div className="movement-copy"><strong>{item.sku} <span>·</span> {kindLabel(item.kind)}</strong><small>{item.productName}{item.lotCode ? ` · ${t('lotCode')}: ${item.lotCode}` : ''} · {formatTime(item.createdAt, locale)} · {item.actorName}</small></div><div className="movement-amount"><strong>{item.direction === 'internal' ? '⇄ ' : item.direction === 'out' ? '−' : '+'}{formatIntegerQuantity(item.quantity, locale)}</strong><small>{movementEndpoint(item.source, item.sourceWarehouseCode)} → {movementEndpoint(item.destination, item.destinationWarehouseCode)}</small></div></div>)}{movements.length === 0 && <div className="empty-list">{t('noData')}</div>}</div>;
}

function InventoryPage({ snapshot, t, onAction, onSubmitCount, onSyncOfflineQueue, onRemoveOfflineCount, offlineCounts, syncingOfflineQueue, offlineMode, query, onQueryChange, locale, canApproveCounts }: {
  snapshot: Snapshot;
  t: (key: MessageKey) => string;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
  onSubmitCount: (body: OfflineCycleCountBody) => Promise<boolean>;
  onSyncOfflineQueue: () => Promise<boolean>;
  onRemoveOfflineCount: (id: string) => Promise<void>;
  offlineCounts: OfflineCountEntry[];
  syncingOfflineQueue: boolean;
  offlineMode: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  locale: Locale;
  canApproveCounts: boolean;
}) {
  const [markerFilter,setMarkerFilter]=useState('');
  const [location, setLocation] = useState('all');
  const [countSku, setCountSku] = useState(snapshot.products[0]?.sku ?? '');
  const countLocations = snapshot.locations.filter((item) => ['storage', 'pick-face', 'quarantine'].includes(item.kind)
    && canEditWarehouse(snapshot.warehouses, item.warehouseId));
  const [countLocation, setCountLocation] = useState(() => countLocations[0]?.id ?? '');
  const [countLocationScanCode, setCountLocationScanCode] = useState('');
  const [countLotId, setCountLotId] = useState(() => snapshot.inventory.find((row) => row.sku === snapshot.products[0]?.sku && row.locationId === countLocation)?.lots[0]?.id ?? '');
  const [counted, setCounted] = useState('');
  const [countedSerials, setCountedSerials] = useState('');
  const [countReason, setCountReason] = useState(t('countReasonPlaceholder'));
  const [countDecisionReasons, setCountDecisionReasons] = useState<Record<string, string>>({});
  const countLots = snapshot.inventory.find((row) => row.sku === countSku && row.locationId === countLocation)?.lots ?? [];
  const selectedCountLot = countLots.find((lot) => lot.id === countLotId);
  const countTrackingMode = snapshot.products.find((item) => item.sku === countSku)?.tracking_mode ?? 'lot';
  const pendingCountAdjustments = snapshot.cycleCountAdjustments.filter((adjustment) => adjustment.status === 'pending');
  const rows = snapshot.inventory.filter((row) => {
    const q = query.toLowerCase();
    return matchesHandling(row,markerFilter) && (location === 'all' || row.locationId === location) && `${row.sku} ${row.productName} ${row.warehouseCode} ${row.locationCode} ${row.lots.map((lot) => lot.lotCode).join(' ')}`.toLowerCase().includes(q);
  });
  const submitCount = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedCountLot) return;
    const saved = await onSubmitCount({
      sku: countSku, locationId: countLocation, locationScanCode: countLocationScanCode.trim(),
      lotId: countLotId, countedQuantity: counted, reason: countReason,
      expectedBalanceVersion: selectedCountLot.version,
      ...(countTrackingMode === 'serial' ? { serialNumbers: parseSerialList(countedSerials) } : {}),
    });
    if (saved) { setCounted(''); setCountedSerials(''); setCountLocationScanCode(''); }
  };
  const decideCount = async (count: CycleCountAdjustment, decision: 'approved' | 'rejected') => {
    const reason = countDecisionReasons[count.id]?.trim() ?? '';
    if (decision === 'rejected' && reason.length < 3) return;
    const success = await onAction(() => post(`/cycle-count-adjustments/${encodeURIComponent(count.id)}/decision`, {
      decision, ...(reason ? { reason } : {}),
    }), t(decision === 'approved' ? 'countApproved' : 'countRejected'));
    if (success) setCountDecisionReasons((current) => ({ ...current, [count.id]: '' }));
  };
  return <>
    <PageHeading eyebrow="WAREHOUSE · CONTROL" title={t('inventoryTitle')} subtitle={t('inventorySubtitle')} action={<button className="button button-secondary" onClick={() => window.dispatchEvent(new CustomEvent('squirrel-search', { detail: '' }))}><svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 17 6l3 6M4 12l3 6a7 7 0 0 0 11.5-3"/></svg>{t('refresh')}</button>} />
    {!offlineMode && <LabelStudio products={snapshot.products} inventory={snapshot.inventory} locale={locale}/>}
    <section className="panel inventory-panel">
      <HandlingToolbar locale={locale} inventory={snapshot.inventory} editable={!offlineMode && snapshot.catalog?.canManageSharedCatalog===true}
        filter={markerFilter} onFilter={setMarkerFilter} save={onAction}/>
      <div className="table-toolbar"><label className="table-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder={t('searchInventory')} /></label><label className="select-wrap"><span className="sr-only">{t('allLocations')}</span><select value={location} onChange={(event) => setLocation(event.target.value)}><option value="all">{t('allLocations')}</option>{snapshot.locations.map((item) => <option key={item.id} value={item.id}>{item.warehouseCode} · {item.path}</option>)}</select><svg viewBox="0 0 20 20"><path d="m6 8 4 4 4-4"/></svg></label></div><StockTable rows={rows} inventory={snapshot.inventory} t={t} locale={locale} {...(!offlineMode && snapshot.catalog ? {notes:{shared:snapshot.catalog.canManageSharedCatalog===true,location:id=>canEditWarehouse(snapshot.warehouses,id),save:onAction}}:{})} /></section>
    {countLocations.length > 0 && <section className="panel count-panel"><PanelHeader title={t('countTitle')} subtitle={t('countSubtitle')} /><form className="form-grid count-form" onSubmit={submitCount}>
      <label>{t('product')}<select value={countSku} onChange={(event) => { const sku = event.target.value; setCountSku(sku); setCountLotId(snapshot.inventory.find((row) => row.sku === sku && row.locationId === countLocation)?.lots[0]?.id ?? ''); setCounted(''); setCountedSerials(''); }} required>{snapshot.products.map((item) => <option key={item.id} value={item.sku}>{item.sku} · {item.name}</option>)}</select></label>
      <label>{t('location')}<select value={countLocation} onChange={(event) => { const locationId = event.target.value; setCountLocation(locationId); setCountLocationScanCode(''); setCountLotId(snapshot.inventory.find((row) => row.sku === countSku && row.locationId === locationId)?.lots[0]?.id ?? ''); setCounted(''); setCountedSerials(''); }} required>{countLocations.map((item) => <option key={item.id} value={item.id}>{item.warehouseCode} · {item.path} · {item.name}</option>)}</select></label>
      <CameraScanInput label={t('locationScan')} value={countLocationScanCode} onChange={setCountLocationScanCode} maxLength={80} t={t} required />
      <label>{t('lot')}<select value={countLotId} onChange={(event) => { setCountLotId(event.target.value); setCounted(''); setCountedSerials(''); }} required disabled={countLots.length === 0}><option value="">{t('selectLot')}</option>{countLots.map((lot) => <option key={lot.id} value={lot.id}>{lot.lotCode}{lot.expiryDate ? ` · ${lot.expiryDate}` : ''}</option>)}</select></label>
      <label>{t('countedQuantity')}<input type="number" min="0" step={countTrackingMode === 'serial' ? '1' : '0.001'} value={counted} onChange={(event) => setCounted(event.target.value)} required /></label>
      {countTrackingMode === 'serial' && <label className="serial-list-field">{t('serialNumbers')}<textarea value={countedSerials} onChange={(event) => setCountedSerials(event.target.value)} rows={3} maxLength={120_000} placeholder={t('countSerialHint')} required={Number(counted) > 0} /></label>}
      <label>{t('reason')}<input value={countReason} onChange={(event) => setCountReason(event.target.value)} minLength={3} maxLength={240} required /></label>
      <button className="button button-primary form-submit" type="submit"><CheckIcon />{t(offlineMode ? 'queueCount' : 'postCount')}</button>
    </form></section>}
    {offlineCounts.length > 0 && <section className="panel offline-queue-panel">
      <PanelHeader title={t('offlineQueueTitle')} subtitle={t('offlineQueueSubtitle')} action={<button className="button button-secondary" disabled={!navigator.onLine || syncingOfflineQueue} onClick={() => void onSyncOfflineQueue()}>{syncingOfflineQueue ? t('syncingOffline') : t('syncOffline')}</button>} />
      <div className="offline-queue-list">{offlineCounts.map((entry) => <article className="offline-queue-row" key={entry.id}>
        <div><strong>{entry.body.sku} · {entry.body.countedQuantity}</strong><span>{entry.body.locationScanCode} · {formatTime(entry.createdAt, locale)}</span>{entry.lastError && <small>{entry.lastError}</small>}</div>
        <div className={`offline-count-status offline-count-${entry.status}`}><span>{t(entry.status === 'queued' ? 'offlineCountQueued' : entry.status === 'needs_review' ? 'offlineCountReview' : 'offlineCountSubmitted')}</span>{(entry.status === 'needs_review' || entry.status === 'submitted') && <button className="text-button" onClick={() => void onRemoveOfflineCount(entry.id)}>{t('removeOfflineCount')}</button>}</div>
      </article>)}</div>
    </section>}
    {canApproveCounts && <section className="panel count-review-panel">
      <PanelHeader title={t('countReviewTitle')} subtitle={t('countReviewSubtitle')} />
      {pendingCountAdjustments.length === 0 ? <p className="empty-note">{t('countNoPending')}</p> : <div className="review-list">
        {pendingCountAdjustments.map((count) => {
          const canDecide = canEditWarehouse(snapshot.warehouses, count.warehouseId);
          return <article className="review-card" key={count.id}>
            <div className="review-card-copy">
              <strong>{count.sku} · {count.productName}</strong>
              <span>{count.warehouseCode} · {count.locationCode} · {count.lotCode}{count.expiryDate ? ` · ${count.expiryDate}` : ''}</span>
              <span>{t('countExpected')}: {count.expectedQuantity} → {count.countedQuantity} ({t('countVariance')}: {count.variance})</span>
              <span>{count.reason} · {count.createdBy} · {formatTime(count.createdAt, locale)}</span>
              {count.countedSerialNumbers.length > 0 && <small>{t('countedSerials')}: {count.countedSerialNumbers.join(', ')}</small>}
              {count.missingSerialNumbers.length > 0 && <small>{t('missingSerials')}: {count.missingSerialNumbers.join(', ')}</small>}
              {count.gainedSerialNumbers.length > 0 && <small>{t('gainedSerials')}: {count.gainedSerialNumbers.join(', ')}</small>}
              {count.movementIds.length > 1 && <small>{t('countMovements')}: {count.movementIds.join(', ')}</small>}
            </div>
            {canDecide && <div className="review-card-actions">
              <label className="sr-only" htmlFor={`count-reason-${count.id}`}>{t('countRejectionReason')}</label>
              <input id={`count-reason-${count.id}`} value={countDecisionReasons[count.id] ?? ''}
                onChange={(event) => setCountDecisionReasons((current) => ({ ...current, [count.id]: event.target.value}))}
                placeholder={t('countRejectionReason')} minLength={3} maxLength={240} />
              <button className="button button-primary" onClick={() => void decideCount(count, 'approved')}>{t('countApprove')}</button>
              <button className="button button-secondary" disabled={(countDecisionReasons[count.id] ?? '').trim().length < 3}
                onClick={() => void decideCount(count, 'rejected')}>{t('countReject')}</button>
            </div>}
          </article>;
        })}
      </div>}
    </section>}
  </>;
}

type AsnPackageDraft = {
  draftId: string;
  code: string;
  type: AdvanceShipmentPackageType;
  parentDraftId: string;
  contents: Record<string, string>;
};
type AsnDraft = {
  expectedArrival: string;
  trackingReference: string;
  quantities: Record<string, string>;
  packages: AsnPackageDraft[];
};

function AdvanceShipmentNotices({ snapshot, t, locale, onAction, canManageProcurement }: {
  snapshot: Snapshot; t: (key: MessageKey) => string; locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>; canManageProcurement: boolean;
}) {
  const [drafts, setDrafts] = useState<Record<string, AsnDraft>>({});
  const [packagingOpenByOrder, setPackagingOpenByOrder] = useState<Record<string, boolean>>({});
  const requestKeys = useRef(new Map<string, { fingerprint: string; key: string }>());
  const keyFor = (operation: string, body: unknown) => {
    const fingerprint = JSON.stringify(body);
    const existing = requestKeys.current.get(operation);
    if (existing?.fingerprint === fingerprint) return existing.key;
    const key = crypto.randomUUID();
    requestKeys.current.set(operation, { fingerprint, key });
    return key;
  };
  const draftFor = (order: PurchaseOrder): AsnDraft => drafts[order.id] ?? {
    expectedArrival: order.expectedDate ?? '', trackingReference: '', quantities: {}, packages: [],
  };
  const update = (order: PurchaseOrder, patch: Partial<AsnDraft>) => setDrafts((all) => ({ ...all, [order.id]: { ...draftFor(order), ...patch } }));
  const updatePackage = (order: PurchaseOrder, draftId: string, patch: Partial<AsnPackageDraft>) => {
    update(order, { packages: draftFor(order).packages.map((item) => item.draftId === draftId ? { ...item, ...patch } : item) });
  };
  const orderLinesForDraft = (order: PurchaseOrder, draft: AsnDraft) => order.lines
    .filter((line) => Number(line.outstanding) > 0 && Number(draft.quantities[line.id]) > 0);
  const quantityMilli = (value: string) => {
    const quantity = Number(value);
    return Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity * 1000) : 0;
  };
  const packageDraftDepth = (packages: AsnPackageDraft[], draftId: string, visiting = new Set<string>()): number => {
    if (visiting.has(draftId)) return 9;
    const item = packages.find((candidate) => candidate.draftId === draftId);
    if (!item) return 9;
    if (!item.parentDraftId) return 1;
    const next = new Set(visiting);
    next.add(draftId);
    return 1 + packageDraftDepth(packages, item.parentDraftId, next);
  };
  const packageSubtreeHeight = (packages: AsnPackageDraft[], draftId: string, visiting = new Set<string>()): number => {
    if (visiting.has(draftId)) return 9;
    const children = packages.filter((candidate) => candidate.parentDraftId === draftId);
    if (children.length === 0) return 1;
    const next = new Set(visiting);
    next.add(draftId);
    return 1 + Math.max(...children.map((child) => packageSubtreeHeight(packages, child.draftId, next)));
  };
  const packagingIsComplete = (order: PurchaseOrder, draft: AsnDraft) => {
    if (draft.packages.length === 0) return true;
    const expectedLines = orderLinesForDraft(order, draft);
    if (expectedLines.length === 0) return false;
    const expectedById = new Map(expectedLines.map((line) => [line.id, quantityMilli(draft.quantities[line.id] ?? '')]));
    const totals = new Map<string, number>();
    let hasInvalidQuantity = false;
    let assignmentCount = 0;
    for (const item of draft.packages) {
      const hasChildren = draft.packages.some((child) => child.parentDraftId === item.draftId);
      const contentEntries = Object.entries(item.contents).filter(([, value]) => value.trim() !== '');
      assignmentCount += contentEntries.length;
      if (hasChildren && contentEntries.length > 0) hasInvalidQuantity = true;
      for (const [lineId, rawQuantity] of contentEntries) {
        const quantity = quantityMilli(rawQuantity);
        if (!expectedById.has(lineId) || quantity <= 0 || !Number.isSafeInteger((totals.get(lineId) ?? 0) + quantity)) {
          hasInvalidQuantity = true;
          continue;
        }
        totals.set(lineId, (totals.get(lineId) ?? 0) + quantity);
      }
    }
    if (assignmentCount > 1000 || hasInvalidQuantity || expectedLines.some((line) => totals.get(line.id) !== expectedById.get(line.id))) return false;
    if ([...totals.keys()].some((lineId) => !expectedById.has(lineId))) return false;
    const packageCodes = draft.packages.map((item) => item.code.trim().toLowerCase());
    if (packageCodes.some((code) => !code || code.length > 80) || new Set(packageCodes).size !== packageCodes.length) return false;
    return draft.packages.every((item, index) => packageDraftDepth(draft.packages, item.draftId) <= 8
      && (!item.parentDraftId || draft.packages.slice(0, index).some((parent) => parent.draftId === item.parentDraftId)));
  };
  const submit = (event: FormEvent, order: PurchaseOrder) => {
    event.preventDefault();
    const draft = draftFor(order);
    const lines = orderLinesForDraft(order, draft).map((line) => ({
      purchaseOrderLineId: line.id, expectedQuantity: (draft.quantities[line.id] ?? '').trim(),
    }));
    if (!lines.length || !packagingIsComplete(order, draft)) return;
    const packages = draft.packages.map((item) => {
      const parent = draft.packages.find((candidate) => candidate.draftId === item.parentDraftId);
      const hasChildren = draft.packages.some((child) => child.parentDraftId === item.draftId);
      return {
        code: item.code.trim(), type: item.type,
        ...(parent ? { parentPackageCode: parent.code.trim() } : {}),
        contents: hasChildren ? [] : orderLinesForDraft(order, draft)
          .filter((line) => quantityMilli(item.contents[line.id] ?? '') > 0)
          .map((line) => ({ purchaseOrderLineId: line.id, quantity: (item.contents[line.id] ?? '').trim() })),
      };
    });
    const body = {
      ...(draft.expectedArrival ? { expectedArrival: draft.expectedArrival } : {}),
      ...(draft.trackingReference.trim() ? { trackingReference: draft.trackingReference.trim() } : {}),
      lines, ...(packages.length ? { packages } : {}),
    };
    const operation = `asn:create:${order.id}`;
    void onAction(() => postWithIdempotency(
      `/purchase-orders/${encodeURIComponent(order.id)}/advance-shipment-notices`, body, keyFor(operation, body),
    ), t('asnCreated')).then((ok) => {
      if (ok) {
        requestKeys.current.delete(operation);
        setPackagingOpenByOrder((all) => { const next = { ...all }; delete next[order.id]; return next; });
        setDrafts((all) => { const next = { ...all }; delete next[order.id]; return next; });
      }
    });
  };
  const act = (notice: AdvanceShipmentNotice, action: 'arrive' | 'cancel') => {
    const reason = action === 'cancel' ? window.prompt(t('asnCancelReasonPrompt')) : null;
    if (action === 'cancel' && reason === null) return;
    const body = {
      expectedVersion: notice.version, ...(action === 'cancel' && reason?.trim() ? { reason: reason.trim().slice(0, 240) } : {}),
    };
    const operation = `asn:${action}:${notice.id}`;
    void onAction(() => postWithIdempotency(
      `/advance-shipment-notices/${encodeURIComponent(notice.id)}/${action}`, body, keyFor(operation, body),
    ), t(action === 'arrive' ? 'asnArrived' : 'asnCancelled')).then((ok) => {
      if (ok) requestKeys.current.delete(operation);
    });
  };
  const statusLabel = (status: AdvanceShipmentNotice['status']) => t(`asnStatus_${status}` as MessageKey);
  const packageTypeLabel = (packageType: AdvanceShipmentPackageType) => t(`asnPackageType_${packageType}` as MessageKey);
  return <section className="panel asn-panel">
    <PanelHeader title={t('asnTitle')} subtitle={t('asnSubtitle')} />
    <p className="asn-stock-note">{t('asnNoStockEffect')}</p>
    {snapshot.purchaseOrders.filter((order) => canManageProcurement && canEditWarehouse(snapshot.warehouses, order.warehouseId) && ['open', 'partially_received'].includes(order.status) && order.lines.some((line) => Number(line.outstanding) > 0)).map((order) => {
      const draft = draftFor(order);
      const lines = orderLinesForDraft(order, draft);
      const canSubmit = lines.length > 0 && packagingIsComplete(order, draft);
      const codeKeys = draft.packages.map((item) => item.code.trim().toLowerCase());
      const hasDuplicatePackageCode = codeKeys.some((code, index) => code !== '' && codeKeys.indexOf(code) !== index);
      return <details className="asn-create" key={order.id}><summary>{t('asnCreateFor')} · {order.orderNumber} · {order.supplierName}</summary>
        <form className="asn-form" onSubmit={(event) => submit(event, order)}>
          <label>{t('asnExpectedArrival')}<input type="date" value={draft.expectedArrival} onChange={(event) => update(order, { expectedArrival: event.target.value })} /></label>
          <label>{t('asnTrackingReference')}<input maxLength={120} value={draft.trackingReference} onChange={(event) => update(order, { trackingReference: event.target.value })} /></label>
          <div className="asn-line-inputs">{order.lines.filter((line) => Number(line.outstanding) > 0).map((line) => <label key={line.id}><span>{line.sku} · {line.name}<small>{t('outstandingQuantity')}: {line.outstanding} {line.uom}</small></span><input aria-label={`${t('asnExpectedQuantity')} ${line.sku}`} type="number" min="0.001" max={line.outstanding} step="0.001" placeholder={t('asnExpectedQuantity')} value={draft.quantities[line.id] ?? ''} onChange={(event) => update(order, { quantities: { ...draft.quantities, [line.id]: event.target.value } })} /></label>)}</div>
          <details className="asn-packaging" open={packagingOpenByOrder[order.id] ?? false} onToggle={(event) => {
            const isOpen = event.currentTarget.open;
            setPackagingOpenByOrder((all) => all[order.id] === isOpen ? all : { ...all, [order.id]: isOpen });
          }}>
            <summary>{t('asnPackagingTitle')}</summary>
            <p>{t('asnPackagingHelp')}</p>
            {draft.packages.map((item, index) => {
              const hasChildren = draft.packages.some((child) => child.parentDraftId === item.draftId);
              const packageContents = lines.map((line) => ({ line, quantity: item.contents[line.id] ?? '' }));
              const parentOptions = draft.packages.slice(0, index).filter((parent) =>
                packageDraftDepth(draft.packages, parent.draftId) + packageSubtreeHeight(draft.packages, item.draftId) <= 8);
              return <article className="asn-package-editor" key={item.draftId}>
                <div className="asn-package-fields">
                  <label>{t('asnPackageCode')}<input required maxLength={80} value={item.code} onChange={(event) => updatePackage(order, item.draftId, { code: event.target.value })} /></label>
                  <label>{t('asnPackageType')}<select value={item.type} onChange={(event) => updatePackage(order, item.draftId, { type: event.target.value as AdvanceShipmentPackageType })}>
                    {(['pallet', 'carton', 'crate', 'bag', 'envelope', 'other'] as AdvanceShipmentPackageType[]).map((type) => <option value={type} key={type}>{packageTypeLabel(type)}</option>)}
                  </select></label>
                  <label>{t('asnParentPackage')}<select value={item.parentDraftId} onChange={(event) => {
                    const parentDraftId = event.target.value;
                    update(order, { packages: draft.packages.map((candidate) => candidate.draftId === item.draftId
                      ? { ...candidate, parentDraftId, ...(parentDraftId ? { contents: {} } : {}) }
                      : candidate.draftId === parentDraftId ? { ...candidate, contents: {} } : candidate) });
                  }}>
                    <option value="">{t('asnRootPackage')}</option>
                    {parentOptions.map((parent, parentIndex) => <option value={parent.draftId} key={parent.draftId}>{parent.code.trim() || `${t('asnPackageCode')} ${parentIndex + 1}`}</option>)}
                  </select></label>
                  <button className="button button-secondary asn-package-remove" type="button" onClick={() => update(order, { packages: draft.packages.filter((candidate) => candidate.draftId !== item.draftId).map((candidate) => candidate.parentDraftId === item.draftId ? { ...candidate, parentDraftId: '', contents: {} } : candidate) })}>{t('asnRemovePackage')}</button>
                </div>
                {!hasChildren && <div className="asn-package-content-fields">
                  <strong>{t('asnPackageContents')}</strong>
                  {packageContents.length === 0 ? <small>{t('asnExpectedQuantity')}</small> : packageContents.map(({ line, quantity }) => <label key={line.id}>
                    <span>{line.sku} · {line.name}<small>{t('asnExpectedQuantity')}: {draft.quantities[line.id]} {line.uom}</small></span>
                    <input type="number" min="0.001" max={draft.quantities[line.id]} step="0.001" aria-label={`${t('asnPackageContents')} ${item.code} ${line.sku}`} value={quantity}
                      onChange={(event) => updatePackage(order, item.draftId, { contents: { ...item.contents, [line.id]: event.target.value } })} />
                  </label>)}
                </div>}
              </article>;
            })}
            {hasDuplicatePackageCode && <small className="asn-validation-error">{t('asnDuplicatePackageCode')}</small>}
            {draft.packages.length > 0 && <div className="asn-package-allocation">{lines.map((line) => {
              const allocated = draft.packages.reduce((sum, item) => sum + quantityMilli(item.contents[line.id] ?? ''), 0);
              const complete = allocated === quantityMilli(draft.quantities[line.id] ?? '');
              return <span className={complete ? 'complete' : 'incomplete'} key={line.id}>{line.sku}: {t('asnAllocated')} {formatIntegerQuantity(allocated / 1000, locale)} / {draft.quantities[line.id]} {line.uom}</span>;
            })}</div>}
            <button className="button button-secondary" type="button" disabled={draft.packages.length >= 100} onClick={() => {
              const usedCodes = new Set(draft.packages.map((item) => item.code.trim().toLowerCase()));
              let codeNumber = draft.packages.length + 1;
              while (usedCodes.has(`pack-${codeNumber}`)) codeNumber += 1;
              setPackagingOpenByOrder((all) => ({ ...all, [order.id]: true }));
              update(order, { packages: [...draft.packages, {
                draftId: crypto.randomUUID(), code: `PACK-${codeNumber}`, type: 'carton', parentDraftId: '', contents: {},
              }] });
            }}>{t('asnAddPackage')}</button>
          </details>
          <button className="button button-secondary" type="submit" disabled={!canSubmit}>{t('asnCreate')}</button>
        </form>
      </details>;
    })}
    {snapshot.advanceShipmentNotices.length === 0 ? <p className="empty-row">{t('asnEmpty')}</p> : <div className="asn-list">{[...snapshot.advanceShipmentNotices].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((notice) => {
      const canAct = canManageProcurement && canEditWarehouse(snapshot.warehouses, notice.warehouseId) && notice.status === 'announced';
      const childrenByParent = new Map<string, typeof notice.packages>();
      for (const item of notice.packages) {
        const key = item.parentPackageCode?.toLowerCase() ?? '';
        childrenByParent.set(key, [...(childrenByParent.get(key) ?? []), item]);
      }
      const packageTree: Array<{ item: typeof notice.packages[number]; depth: number }> = [];
      const appendPackageChildren = (parentCode: string, depth: number): void => {
        for (const item of (childrenByParent.get(parentCode.toLowerCase()) ?? []).sort((a, b) => a.code.localeCompare(b.code))) {
          packageTree.push({ item, depth });
          appendPackageChildren(item.code, depth + 1);
        }
      };
      appendPackageChildren('', 0);
      return <article className="asn-card" key={notice.id}>
        <header><div><strong>{notice.orderNumber} · {notice.supplierName}</strong><span>{notice.warehouseCode} · {t('asnCreatedAt')}: {formatTime(notice.createdAt, locale)}</span></div><span className={`asn-status ${notice.status}`}>{statusLabel(notice.status)}</span></header>
        <div className="asn-meta"><span>{t('asnExpectedArrival')}: <strong>{notice.expectedArrival ?? '—'}</strong></span><span>{t('asnTrackingReference')}: <strong>{notice.trackingReference || '—'}</strong></span></div>
        <div className="asn-snapshot-lines">{notice.lines.map((line) => <div key={line.id}><strong>{line.sku} · {line.productName}</strong><span>{t('asnExpectedQuantity')}: {line.expectedQuantity} {line.uom}</span></div>)}</div>
        {packageTree.length > 0 && <section className="asn-package-tree"><h4>{t('asnPackageSnapshotTitle')}</h4>{packageTree.map(({ item, depth }) => <article key={item.id} style={{ marginInlineStart: `${Math.min(depth, 7) * 14}px` }}>
          <div><strong>{item.code}</strong><span>{packageTypeLabel(item.type)}{item.parentPackageCode ? ` · ${t('asnPackageInside')} ${item.parentPackageCode}` : ''}</span></div>
          {item.contents.map((content) => <small key={content.purchaseOrderLineId}>{t('asnPackageContains')}: {content.sku} · {content.quantity} {content.uom}</small>)}
        </article>)}</section>}
        {notice.cancellationReason && <p className="asn-cancel-reason">{t('asnCancellationReason')}: {notice.cancellationReason}</p>}
        {notice.status === 'arrived' && notice.arrivedAt && <small className="asn-event-time">{t('asnArrivedAt')}: {formatTime(notice.arrivedAt, locale)}</small>}
        {notice.status === 'cancelled' && notice.cancelledAt && <small className="asn-event-time">{t('asnCancelledAt')}: {formatTime(notice.cancelledAt, locale)}</small>}
        {canAct && <div className="asn-actions"><button className="button button-secondary" type="button" onClick={() => act(notice, 'arrive')}>{t('asnMarkArrived')}</button><button className="button button-secondary" type="button" onClick={() => act(notice, 'cancel')}>{t('asnCancel')}</button></div>}
      </article>;
    })}</div>}
  </section>;
}

function ReceivingPage({ snapshot, t, locale, onAction, onReceive, onCompletePutaway, canManageProcurement, canManageSharedData, canReceiveStock, canInspectQuality }: {
  snapshot: Snapshot;
  t: (key: MessageKey) => string;
  locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
  onReceive: (metadata: OfflineReceiptMetadata, body: OfflineReceiptBody) => Promise<boolean>;
  onCompletePutaway: (task: PutawayTask, body: OfflinePutawayBody) => Promise<boolean>;
  canManageProcurement: boolean;
  canManageSharedData: boolean;
  canReceiveStock: boolean;
  canInspectQuality: boolean;
}) {
  const inspections=useReceivingPage('quality-inspections',snapshot.qualityInspections,locale);
  const putaways=useReceivingPage('putaway-tasks',snapshot.putawayTasks,locale);
  const receivingLocations = snapshot.locations.filter((item) => item.kind === 'receiving'
    && canEditWarehouse(snapshot.warehouses, item.warehouseId));
  const movableLocations = snapshot.locations.filter((item) => ['receiving', 'storage', 'pick-face'].includes(item.kind)
    && canEditWarehouse(snapshot.warehouses, item.warehouseId));
  const [receiptSku, setReceiptSku] = useState(snapshot.products[0]?.sku ?? '');
  const [receiptLocation, setReceiptLocation] = useState(() => receivingLocations.find((item) => item.kind === 'receiving')?.id ?? receivingLocations[0]?.id ?? '');
  const [receiptLocationScanCode, setReceiptLocationScanCode] = useState('');
  const [receiptQuantity, setReceiptQuantity] = useState('');
  const [receiptBarcode, setReceiptBarcode] = useState('');
  const [receiptSerials, setReceiptSerials] = useState('');
  const [receiptLotCode, setReceiptLotCode] = useState('');
  const [receiptExpiryDate, setReceiptExpiryDate] = useState('');
  const [receiptReason, setReceiptReason] = useState(t('reasonPlaceholder'));
  const [transferSku, setTransferSku] = useState(snapshot.products[0]?.sku ?? '');
  const initialSource = movableLocations.find((item) => item.kind === 'receiving')?.id ?? movableLocations[0]?.id ?? '';
  const [source, setSource] = useState(initialSource);
  const [destination, setDestination] = useState(() => {
    const sourceWarehouseId = movableLocations.find((item) => item.id === initialSource)?.warehouseId;
    return movableLocations.find((item) => item.warehouseId === sourceWarehouseId && item.id !== initialSource && ['storage', 'pick-face'].includes(item.kind))?.id
      ?? movableLocations.find((item) => item.warehouseId === sourceWarehouseId && item.id !== initialSource)?.id ?? '';
  });
  const [transferQuantity, setTransferQuantity] = useState('');
  const [transferSerials, setTransferSerials] = useState('');
  const [transferSourceLocationScanCode, setTransferSourceLocationScanCode] = useState('');
  const [transferLocationScanCode, setTransferLocationScanCode] = useState('');
  const [transferReason, setTransferReason] = useState(t('transferReasonDefault'));
  const [supplierName, setSupplierName] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [purchaseSupplierId, setPurchaseSupplierId] = useState(snapshot.suppliers[0]?.id ?? '');
  const [purchaseWarehouseId, setPurchaseWarehouseId] = useState(snapshot.warehouses.find((item) => item.accessLevel === 'edit')?.id ?? '');
  const [expectedDate, setExpectedDate] = useState('');
  const [purchaseLines, setPurchaseLines] = useState<Array<{ sku: string; quantity: string }>>([{ sku: snapshot.products[0]?.sku ?? '', quantity: '' }]);
  const [editingPurchaseOrderId, setEditingPurchaseOrderId] = useState<string | null>(null);
  const [purchaseOrderEdits, setPurchaseOrderEdits] = useState<Record<string, {
    supplierId: string; warehouseId: string; expectedDate: string;
    lines: Array<{ lineId?: string; sku: string; quantity: string }>;
  }>>({});
  const [receiptDrafts, setReceiptDrafts] = useState<Record<string, { locationId: string; locationScanCode: string; quantity: string; lotCode: string; expiryDate: string; barcode: string; serialNumbers: string }>>({});
  const [discrepancyDrafts, setDiscrepancyDrafts] = useState<Record<string, { kind: PurchaseOrderDiscrepancyKind; observedQuantity: string; note: string }>>({});
  const [discrepancyResolutionDrafts, setDiscrepancyResolutionDrafts] = useState<Record<string, { action: PurchaseOrderDiscrepancyResolutionAction | ''; note: string }>>({});
  const [discrepancyFilter, setDiscrepancyFilter] = useState<'open' | 'all'>('open');
  const openDiscrepancies = snapshot.purchaseOrderDiscrepancies.filter((discrepancy) => discrepancy.status === 'open');
  const visibleDiscrepancies = snapshot.purchaseOrderDiscrepancies
    .filter((discrepancy) => discrepancyFilter === 'all' || discrepancy.status === 'open')
    .sort((left, right) => right.reportedAt.localeCompare(left.reportedAt));
  const receiptSubmitting = useRef(new Set<string>());
  const barcodesForSku = (sku: string) => {
    const catalogProduct = snapshot.catalog?.products.find((item) => item.sku === sku);
    const listedProduct = snapshot.products.find((item) => item.sku === sku);
    return [catalogProduct?.barcode ?? listedProduct?.barcode, catalogProduct?.internalBarcode ?? listedProduct?.internalBarcode]
      .filter((value): value is string => Boolean(value));
  };
  const trackingModeForSku = (sku: string) => snapshot.products.find((item) => item.sku === sku)?.tracking_mode ?? 'lot';
  const trackingModeForProduct = (productId: string, sku: string) => snapshot.catalog?.products.find((item) => item.id === productId)?.trackingMode
    ?? trackingModeForSku(sku);
  const poReceivingLocations = (warehouseId: string) => snapshot.locations.filter((item) => item.kind === 'receiving'
    && item.warehouseId === warehouseId && canEditWarehouse(snapshot.warehouses, item.warehouseId));
  const quarantineLocations = snapshot.locations.filter((item) => item.kind === 'quarantine'
    && canEditWarehouse(snapshot.warehouses, item.warehouseId));
  const warehouseForLocation = (locationId: string) => snapshot.locations.find((item) => item.id === locationId)?.warehouseId
    ?? snapshot.catalog?.locations.find((item) => item.id === locationId)?.warehouseId;
  const warehouseCodeFor = (locationId:string) => {
    const id=warehouseForLocation(locationId);
    return snapshot.warehouses.find(site=>site.id===id)?.code;
  };
  const receivingLocationsFor = (locationId: string) => receivingLocations.filter((item) => item.warehouseId === warehouseForLocation(locationId));
  const quarantineLocationsFor = (locationId: string) => quarantineLocations.filter((item) => item.warehouseId === warehouseForLocation(locationId));
  const transferDestinations = (sourceId: string, sku = transferSku) => {
    const sourceLocation = snapshot.locations.find((item) => item.id === sourceId);
    return snapshot.locations.filter((item) => item.id !== sourceId
      && canEditWarehouse(snapshot.warehouses, item.warehouseId)
      && (item.warehouseId === sourceLocation?.warehouseId
        ? ['storage', 'pick-face', 'quarantine', 'shipping'].includes(item.kind)
        : sourceLocation !== undefined && sourceLocation.kind !== 'receiving' && ['storage', 'pick-face'].includes(item.kind))
      && !(trackingModeForSku(sku) === 'serial' && item.kind === 'shipping'));
  };
  const [qualityDrafts, setQualityDrafts] = useState<Record<string, { acceptedQuantity: string; heldQuantity: string; rejectedQuantity: string; acceptedSerialNumbers: string; heldSerialNumbers: string; rejectedSerialNumbers: string; reason: string; sourceLocationScanCode: string; quarantineLocationId: string; locationScanCode: string }>>({});
  const [releaseDrafts, setReleaseDrafts] = useState<Record<string, { acceptedQuantity: string; rejectedQuantity: string; acceptedSerialNumbers: string; rejectedSerialNumbers: string; reason: string; sourceLocationScanCode: string; receivingLocationId: string; locationScanCode: string }>>({});
  const [disposalDrafts, setDisposalDrafts] = useState<Record<string, { quantity: string; serialNumbers: string; reason: string; sourceLocationScanCode: string }>>({});
  const [putawayDrafts, setPutawayDrafts] = useState<Record<string, { destinationLocationId: string; sourceLocationScanCode: string; locationScanCode: string; quantity: string; serialNumbers: string; reason: string }>>({});

  const putawayDestinations = (task: PutawayTask) => snapshot.locations.filter((location) => location.warehouseId === warehouseForLocation(task.sourceLocationId)
    && canEditWarehouse(snapshot.warehouses, location.warehouseId)
    && (task.expired ? location.kind === 'quarantine' : ['storage', 'pick-face'].includes(location.kind)));
  const putawayDraftFor = (task: PutawayTask) => {
    const destinations = putawayDestinations(task);
    const suggested = task.suggestedDestinationId && destinations.some((location) => location.id === task.suggestedDestinationId)
      ? task.suggestedDestinationId : destinations[0]?.id ?? '';
    return putawayDrafts[task.id] ?? { destinationLocationId: suggested, sourceLocationScanCode: '', locationScanCode: '', quantity: task.remaining, serialNumbers: task.serialNumbers.join('\n'), reason: '' };
  };
  const updatePutawayDraft = (task: PutawayTask, patch: Partial<ReturnType<typeof putawayDraftFor>>) => {
    setPutawayDrafts((drafts) => ({ ...drafts, [task.id]: { ...putawayDraftFor(task), ...patch } }));
  };
  const submitPutawayTask = (event: FormEvent, task: PutawayTask) => {
    event.preventDefault();
    const draft = putawayDraftFor(task);
    const { serialNumbers: serialText, reason, ...draftBody } = draft;
    void onCompletePutaway(task, {
      ...draftBody, sourceLocationScanCode: draft.sourceLocationScanCode.trim(), locationScanCode: draft.locationScanCode.trim(),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(task.serialNumbers.length > 0 ? { serialNumbers: parseSerialList(serialText) } : {}),
    }).then((saved) => {
      if (saved) setPutawayDrafts((drafts) => { const next = { ...drafts }; delete next[task.id]; return next; });
    });
  };

  const submitReceipt = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await onAction(() => post('/receipts', { sku: receiptSku, barcode: receiptBarcode.trim() || undefined,
      locationId: receiptLocation, locationScanCode: receiptLocationScanCode.trim(), quantity: receiptQuantity, lotCode: receiptLotCode,
      ...(trackingModeForSku(receiptSku) === 'serial' ? { serialNumbers: parseSerialList(receiptSerials) } : {}),
      expiryDate: receiptExpiryDate || undefined, reason: receiptReason }), t('successReceipt'));
    if (saved) { setReceiptQuantity(''); setReceiptBarcode(''); setReceiptSerials(''); setReceiptLocationScanCode(''); }
  };
  const submitTransfer = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await onAction(() => post('/transfers', {
      sku: transferSku, sourceLocationId: source, sourceLocationScanCode: transferSourceLocationScanCode.trim(),
      destinationLocationId: destination,
      locationScanCode: transferLocationScanCode.trim(), quantity: transferQuantity, reason: transferReason,
      ...(trackingModeForSku(transferSku) === 'serial' ? { serialNumbers: parseSerialList(transferSerials) } : {}),
    }), t('successTransfer'));
    if (saved) { setTransferQuantity(''); setTransferSerials(''); setTransferSourceLocationScanCode(''); setTransferLocationScanCode(''); }
  };
  const submitSupplier = (event: FormEvent) => {
    event.preventDefault();
    void onAction(async () => {
      const supplier = await post<Supplier>('/suppliers', {
        name: supplierName, email: supplierEmail || undefined, phone: supplierPhone || undefined,
      });
      setPurchaseSupplierId(supplier.id);
    }, t('supplierCreated')).then((saved) => {
      if (saved) { setSupplierName(''); setSupplierEmail(''); setSupplierPhone(''); }
    });
  };
  const submitPurchaseOrder = (event: FormEvent) => {
    event.preventDefault();
    void onAction(() => post('/purchase-orders', {
      supplierId: purchaseSupplierId,
      warehouseId: purchaseWarehouseId,
      expectedDate: expectedDate || undefined,
      lines: purchaseLines,
    }), t('purchaseOrderCreated')).then((saved) => {
      if (saved) { setExpectedDate(''); setPurchaseLines([{ sku: snapshot.products[0]?.sku ?? '', quantity: '' }]); }
    });
  };
  const purchaseOrderEditDefaults = (order: PurchaseOrder) => ({
    supplierId: order.supplierId, warehouseId: order.warehouseId, expectedDate: order.expectedDate ?? '',
    lines: order.lines.map((line) => ({ lineId: line.id, sku: line.sku, quantity: line.ordered })),
  });
  const purchaseOrderEditFor = (order: PurchaseOrder) => purchaseOrderEdits[order.id] ?? purchaseOrderEditDefaults(order);
  const startPurchaseOrderEdit = (order: PurchaseOrder) => {
    setPurchaseOrderEdits((drafts) => ({ ...drafts, [order.id]: purchaseOrderEditDefaults(order) }));
    setEditingPurchaseOrderId(order.id);
  };
  const updatePurchaseOrderEdit = (order: PurchaseOrder, patch: Partial<ReturnType<typeof purchaseOrderEditFor>>) => {
    setPurchaseOrderEdits((drafts) => ({ ...drafts, [order.id]: { ...(drafts[order.id] ?? purchaseOrderEditDefaults(order)), ...patch } }));
  };
  const updatePurchaseOrderEditLine = (order: PurchaseOrder, index: number, patch: Partial<ReturnType<typeof purchaseOrderEditFor>['lines'][number]>) => {
    setPurchaseOrderEdits((drafts) => {
      const draft = drafts[order.id] ?? purchaseOrderEditDefaults(order);
      return { ...drafts, [order.id]: { ...draft, lines: draft.lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line) } };
    });
  };
  const submitPurchaseOrderEdit = (event: FormEvent, order: PurchaseOrder) => {
    event.preventDefault();
    const draft = purchaseOrderEditFor(order);
    void onAction(() => patchWithIdempotency(`/purchase-orders/${order.id}`, {
      expectedVersion: order.version, supplierId: draft.supplierId, warehouseId: draft.warehouseId,
      expectedDate: draft.expectedDate || null, lines: draft.lines,
    }), t('purchaseOrderUpdated')).then((saved) => {
      if (saved) {
        setEditingPurchaseOrderId(null);
        setPurchaseOrderEdits((drafts) => { const next = { ...drafts }; delete next[order.id]; return next; });
      }
    });
  };
  const discardPurchaseOrderEdit = (orderId: string) => {
    setEditingPurchaseOrderId(null);
    setPurchaseOrderEdits((drafts) => { const next = { ...drafts }; delete next[orderId]; return next; });
  };
  const updatePurchaseLine = (index: number, patch: Partial<{ sku: string; quantity: string }>) => {
    setPurchaseLines((lines) => lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line));
  };
  const draftFor = (lineId: string, warehouseId: string) => receiptDrafts[lineId] ?? {
    locationId: poReceivingLocations(warehouseId)[0]?.id ?? '', locationScanCode: '', quantity: '', lotCode: '', expiryDate: '', barcode: '', serialNumbers: '',
  };
  const updateReceiptDraft = (lineId: string, warehouseId: string, patch: Partial<{ locationId: string; locationScanCode: string; quantity: string; lotCode: string; expiryDate: string; barcode: string; serialNumbers: string }>) => {
    setReceiptDrafts((drafts) => ({ ...drafts, [lineId]: { ...draftFor(lineId, warehouseId), ...patch } }));
  };
  const submitPurchaseReceipt = async (event: FormEvent, order: PurchaseOrder, line: PurchaseOrder['lines'][number]) => {
    event.preventDefault();
    const requestKey = `${order.id}::${line.id}`;
    if (receiptSubmitting.current.has(requestKey)) return;
    receiptSubmitting.current.add(requestKey);
    const draft = draftFor(line.id, order.warehouseId);
    try {
      const saved = await onReceive({ orderId: order.id, lineId: line.id, orderNumber: order.orderNumber, warehouseCode: order.warehouseCode, sku: line.sku }, {
        orderId: order.id, lineId: line.id, locationId: draft.locationId, locationScanCode: draft.locationScanCode.trim(),
        quantity: draft.quantity, lotCode: draft.lotCode,
        ...(trackingModeForProduct(line.productId, line.sku) === 'serial' ? { serialNumbers: parseSerialList(draft.serialNumbers) } : {}),
        ...(draft.barcode.trim() ? { barcode: draft.barcode.trim() } : {}),
        ...(draft.expiryDate ? { expiryDate: draft.expiryDate } : {}),
      });
      if (saved) updateReceiptDraft(line.id, order.warehouseId, { locationScanCode: '', quantity: '', lotCode: '', expiryDate: '', barcode: '', serialNumbers: '' });
    } finally {
      receiptSubmitting.current.delete(requestKey);
    }
  };
  const discrepancyDraftFor = (lineId: string) => discrepancyDrafts[lineId] ?? {
    kind: 'shortage' as const, observedQuantity: '', note: '',
  };
  const updateDiscrepancyDraft = (lineId: string, patch: Partial<ReturnType<typeof discrepancyDraftFor>>) => {
    setDiscrepancyDrafts((drafts) => ({ ...drafts, [lineId]: { ...discrepancyDraftFor(lineId), ...patch } }));
  };
  const submitPurchaseDiscrepancy = (event: FormEvent, order: PurchaseOrder, line: PurchaseOrder['lines'][number]) => {
    event.preventDefault();
    const draft = discrepancyDraftFor(line.id);
    void onAction(() => postWithIdempotency(
      `/purchase-orders/${encodeURIComponent(order.id)}/lines/${encodeURIComponent(line.id)}/discrepancies`,
      { kind: draft.kind, observedQuantity: draft.observedQuantity, note: draft.note.trim() }, crypto.randomUUID(),
    ), t('discrepancyReported')).then((saved) => {
      if (saved) setDiscrepancyDrafts((drafts) => { const next = { ...drafts }; delete next[line.id]; return next; });
    });
  };
  const resolvePurchaseDiscrepancy = (event: FormEvent, discrepancy: PurchaseOrderDiscrepancy) => {
    event.preventDefault();
    const draft = discrepancyResolutionDrafts[discrepancy.id] ?? { action: '', note: '' };
    const resolutionNote = draft.note.trim();
    if (!draft.action) return;
    void onAction(() => postWithIdempotency(
      `/purchase-orders/${encodeURIComponent(discrepancy.purchaseOrderId)}/discrepancies/${encodeURIComponent(discrepancy.id)}/resolve`,
      { expectedVersion: discrepancy.version, resolutionAction: draft.action, resolutionNote }, crypto.randomUUID(),
    ), t('discrepancyResolved')).then((saved) => {
      if (saved) setDiscrepancyResolutionDrafts((drafts) => { const next = { ...drafts }; delete next[discrepancy.id]; return next; });
    });
  };
  const cancelPurchaseOrder = (order: PurchaseOrder) => {
    if (!window.confirm(`${t('confirmCancelPurchaseOrder')} ${order.orderNumber}?`)) return;
    void onAction(() => post(`/purchase-orders/${order.id}/cancel`, { expectedVersion: order.version }), t('purchaseOrderCancelled'));
  };
  const qualityDraftFor = (inspection: QualityInspection) => qualityDrafts[inspection.id] ?? {
    acceptedQuantity: inspection.pending, heldQuantity: '0', rejectedQuantity: '0', acceptedSerialNumbers: '', heldSerialNumbers: '', rejectedSerialNumbers: '', reason: '',
    sourceLocationScanCode: '', locationScanCode: '',
    quarantineLocationId: quarantineLocationsFor(inspection.receiptLocationId)[0]?.id ?? '',
  };
  const updateQualityDraft = (inspection: QualityInspection, patch: Partial<ReturnType<typeof qualityDraftFor>>) => {
    setQualityDrafts((drafts) => ({ ...drafts, [inspection.id]: { ...qualityDraftFor(inspection), ...patch } }));
  };
  const releaseDraftFor = (inspection: QualityInspection) => releaseDrafts[inspection.id] ?? {
    acceptedQuantity: inspection.held, rejectedQuantity: '0', acceptedSerialNumbers: '', rejectedSerialNumbers: '', reason: '',
    sourceLocationScanCode: '', locationScanCode: '',
    receivingLocationId: receivingLocationsFor(inspection.receiptLocationId)[0]?.id ?? '',
  };
  const updateReleaseDraft = (inspection: QualityInspection, patch: Partial<ReturnType<typeof releaseDraftFor>>) => {
    setReleaseDrafts((drafts) => ({ ...drafts, [inspection.id]: { ...releaseDraftFor(inspection), ...patch } }));
  };
  const disposalDraftFor = (inspection: QualityInspection) => disposalDrafts[inspection.id] ?? {
    quantity: inspection.rejectedRemaining, serialNumbers: '', reason: '', sourceLocationScanCode: '',
  };
  const updateDisposalDraft = (inspection: QualityInspection, patch: Partial<ReturnType<typeof disposalDraftFor>>) => {
    setDisposalDrafts((drafts) => ({ ...drafts, [inspection.id]: { ...disposalDraftFor(inspection), ...patch } }));
  };
  const submitQualityInspection = (event: FormEvent, inspection: QualityInspection) => {
    event.preventDefault();
    const draft = qualityDraftFor(inspection);
    void onAction(() => post(`/quality-inspections/${inspection.id}/inspect`, {
      acceptedQuantity: draft.acceptedQuantity, heldQuantity: draft.heldQuantity, rejectedQuantity: draft.rejectedQuantity,
      ...(inspection.serialUnits.length > 0 ? {
        acceptedSerialNumbers: parseSerialList(draft.acceptedSerialNumbers),
        heldSerialNumbers: parseSerialList(draft.heldSerialNumbers),
        rejectedSerialNumbers: parseSerialList(draft.rejectedSerialNumbers),
      } : {}),
      reason: draft.reason, sourceLocationScanCode: draft.sourceLocationScanCode.trim(),
      quarantineLocationId: draft.quarantineLocationId || undefined, locationScanCode: draft.locationScanCode.trim(),
    }), t('qualityDecisionSaved'));
  };
  const submitQualityRelease = (event: FormEvent, inspection: QualityInspection) => {
    event.preventDefault();
    const draft = releaseDraftFor(inspection);
    void onAction(() => post(`/quality-inspections/${inspection.id}/release`, {
      acceptedQuantity: draft.acceptedQuantity, rejectedQuantity: draft.rejectedQuantity,
      ...(inspection.serialUnits.length > 0 ? {
        acceptedSerialNumbers: parseSerialList(draft.acceptedSerialNumbers),
        rejectedSerialNumbers: parseSerialList(draft.rejectedSerialNumbers),
      } : {}),
      reason: draft.reason, sourceLocationScanCode: draft.sourceLocationScanCode.trim(),
      receivingLocationId: draft.receivingLocationId || undefined, locationScanCode: draft.locationScanCode.trim(),
    }), t('qualityHoldResolved'));
  };
  const submitRejectedQualityDisposal = (event: FormEvent, inspection: QualityInspection) => {
    event.preventDefault();
    const draft = disposalDraftFor(inspection);
    void onAction(() => post(`/quality-inspections/${inspection.id}/dispose-rejected`, {
      quantity: draft.quantity,
      ...(inspection.serialUnits.length > 0 ? { serialNumbers: parseSerialList(draft.serialNumbers) } : {}),
      reason: draft.reason,
      sourceLocationScanCode: draft.sourceLocationScanCode.trim(),
    }), t('qualityRejectedDisposed')).then((saved) => {
      if (saved) setDisposalDrafts((drafts) => { const next = { ...drafts }; delete next[inspection.id]; return next; });
    });
  };
  const purchaseStatusLabel = (status: PurchaseOrder['status']) => status === 'cancelled'
    ? t('purchaseOrderCancelledStatus') : status === 'received'
      ? t('purchaseOrderComplete') : status === 'partially_received' ? t('purchaseOrderPartial') : t('purchaseOrderOpen');
  const qualityStatusLabel = (status: QualityInspection['status']) => t(`qualityStatus_${status}` as MessageKey);
  const editableWarehouses = snapshot.warehouses.filter((item) => item.accessLevel === 'edit');
  return <>
    <PageHeading eyebrow="WAREHOUSE · INBOUND" title={t('inboundTitle')} subtitle={t('inboundSubtitle')} />
    <section className="panel procurement-panel">
      <PanelHeader title={t('procurementTitle')} subtitle={t('procurementSubtitle')} />
      {canManageProcurement && (canManageSharedData || editableWarehouses.length > 0) && <div className="procurement-create-grid">
        {canManageSharedData && <form className="procurement-form" onSubmit={submitSupplier}>
          <h3>{t('suppliersTitle')}</h3>
          <p>{t('suppliersSubtitle')}</p>
          <label>{t('supplierName')}<input value={supplierName} onChange={(event) => setSupplierName(event.target.value)} maxLength={160} required /></label>
          <div className="split-fields"><label>{t('supplierEmail')}<input type="email" value={supplierEmail} onChange={(event) => setSupplierEmail(event.target.value)} maxLength={254} /></label><label>{t('supplierPhone')}<input type="tel" value={supplierPhone} onChange={(event) => setSupplierPhone(event.target.value)} maxLength={48} /></label></div>
          <button className="button button-secondary" type="submit">{t('addSupplier')}</button>
          {snapshot.suppliers.length > 0 && <div className="supplier-list">{snapshot.suppliers.map((supplier) => <div key={supplier.id}><strong>{supplier.name}</strong><span>{[supplier.email, supplier.phone].filter(Boolean).join(' · ') || '—'}</span></div>)}</div>}
        </form>}
        {editableWarehouses.length > 0 && <form className="procurement-form" onSubmit={submitPurchaseOrder}>
          <h3>{t('createPurchaseOrder')}</h3>
          <label>{t('suppliersTitle')}<select value={purchaseSupplierId} onChange={(event) => setPurchaseSupplierId(event.target.value)} required>
            <option value="" disabled>{t('noSuppliers')}</option>{snapshot.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select></label>
          <label>{t('warehouse')}<select value={purchaseWarehouseId} onChange={(event) => setPurchaseWarehouseId(event.target.value)} required>
            {editableWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
          </select></label>
          <label>{t('expectedDate')}<input type="date" value={expectedDate} onChange={(event) => setExpectedDate(event.target.value)} /></label>
          <div className="purchase-order-line-editors">{purchaseLines.map((line, index) => <div className="purchase-order-line-editor" key={index}>
            <label>{t('product')}<select value={line.sku} onChange={(event) => updatePurchaseLine(index, { sku: event.target.value })} required>
              {snapshot.products.map((product) => <option key={product.id} value={product.sku}>{product.sku} · {product.name}</option>)}
            </select></label>
            <label>{t('orderedQuantity')}<input type="number" min="0.001" step="0.001" value={line.quantity} onChange={(event) => updatePurchaseLine(index, { quantity: event.target.value })} required /></label>
            <button className="text-button" type="button" aria-label={t('removeOrderLine')} disabled={purchaseLines.length < 2} onClick={() => setPurchaseLines((lines) => lines.filter((_item, lineIndex) => lineIndex !== index))}>{t('removeOrderLine')}</button>
          </div>)}</div>
          <div className="procurement-form-actions">
            <button className="button button-secondary" type="button" disabled={purchaseLines.length >= 50 || snapshot.products.length === 0} onClick={() => setPurchaseLines((lines) => [...lines, { sku: snapshot.products[0]?.sku ?? '', quantity: '' }])}>{t('addOrderLine')}</button>
            <button className="button button-primary" type="submit" disabled={editableWarehouses.length === 0 || snapshot.suppliers.length === 0 || snapshot.products.length === 0}>{t('createPurchaseOrder')}</button>
          </div>
        </form>}
      </div>}
      <div className="purchase-orders-list">
        <h3>{t('purchaseOrder')}</h3>
        {snapshot.purchaseOrders.length === 0 ? <p className="empty-row">{t('noPurchaseOrders')}</p> : snapshot.purchaseOrders.map((order) => {
          const isEditing = editingPurchaseOrderId === order.id;
          const edit = purchaseOrderEditFor(order);
          const hasReceived = order.lines.some((line) => Number(line.received) > 0);
          const canEditThisOrder = canManageProcurement && canEditWarehouse(snapshot.warehouses, order.warehouseId)
            && ['open', 'partially_received'].includes(order.status);
          return <article className="purchase-order-card" key={order.id}>
            <header><div><strong>{order.orderNumber}</strong><span>{order.supplierName} · {order.warehouseCode}{order.expectedDate ? ` · ${order.expectedDate}` : ''}</span></div><div className="purchase-order-header-actions">
              <span className={`purchase-order-status ${order.status}`}>{purchaseStatusLabel(order.status)}</span>
              {canEditThisOrder && !isEditing && <button className="button button-secondary purchase-order-cancel" type="button" onClick={() => startPurchaseOrderEdit(order)}>{t('editPurchaseOrder')}</button>}
              {canEditThisOrder && isEditing && <button className="button button-secondary purchase-order-cancel" type="button" onClick={() => discardPurchaseOrderEdit(order.id)}>{t('discardPurchaseOrderEdit')}</button>}
              {canEditThisOrder && !isEditing && <button className="button button-secondary purchase-order-cancel" type="button" onClick={() => cancelPurchaseOrder(order)}>{t('cancelPurchaseOrder')}</button>}
            </div></header>
            {isEditing ? <form className="purchase-order-edit-form" onSubmit={(event) => submitPurchaseOrderEdit(event, order)}>
              <div className="purchase-order-edit-fields">
                <label>{t('suppliersTitle')}<select value={edit.supplierId} disabled={hasReceived} onChange={(event) => updatePurchaseOrderEdit(order, { supplierId: event.target.value })} required>
                  {snapshot.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                </select></label>
                <label>{t('warehouse')}<select value={edit.warehouseId} disabled={hasReceived} onChange={(event) => updatePurchaseOrderEdit(order, { warehouseId: event.target.value })} required>
                  {editableWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
                </select></label>
                <label>{t('expectedDate')}<input type="date" value={edit.expectedDate} onChange={(event) => updatePurchaseOrderEdit(order, { expectedDate: event.target.value })} /></label>
              </div>
              <div className="purchase-order-line-editors">{edit.lines.map((line, index) => {
                const original = order.lines.find((candidate) => candidate.id === line.lineId);
                const received = Number(original?.received ?? 0);
                return <div className="purchase-order-line-editor" key={line.lineId ?? `new-${index}`}>
                  <label>{t('product')}<select value={line.sku} disabled={received > 0} onChange={(event) => updatePurchaseOrderEditLine(order, index, { sku: event.target.value })} required>
                    {snapshot.products.map((product) => <option key={product.id} value={product.sku}>{product.sku} · {product.name}</option>)}
                  </select></label>
                  <label>{t('orderedQuantity')}<input type="number" min={received > 0 ? received : 0.001} step="0.001" value={line.quantity} onChange={(event) => updatePurchaseOrderEditLine(order, index, { quantity: event.target.value })} required /></label>
                  <button className="text-button" type="button" aria-label={t('removeOrderLine')} disabled={edit.lines.length < 2 || received > 0} onClick={() => updatePurchaseOrderEdit(order, { lines: edit.lines.filter((_item, lineIndex) => lineIndex !== index) })}>{t('removeOrderLine')}</button>
                </div>;
              })}</div>
              <div className="procurement-form-actions">
                <button className="button button-secondary" type="button" disabled={edit.lines.length >= 50 || snapshot.products.length === 0} onClick={() => updatePurchaseOrderEdit(order, { lines: [...edit.lines, { sku: snapshot.products[0]?.sku ?? '', quantity: '' }] })}>{t('addOrderLine')}</button>
                <button className="button button-primary" type="submit" disabled={snapshot.suppliers.length === 0 || editableWarehouses.length === 0 || snapshot.products.length === 0}>{t('savePurchaseOrder')}</button>
              </div>
            </form> : <div className="purchase-order-lines">{order.lines.map((line) => {
              const draft = draftFor(line.id, order.warehouseId);
              const discrepancyDraft = discrepancyDraftFor(line.id);
              const canReportDiscrepancy = canReceiveStock && canEditWarehouse(snapshot.warehouses, order.warehouseId) && order.status !== 'cancelled';
              return <div className="purchase-order-line" key={line.id}>
                <div className="purchase-order-line-summary"><strong>{line.sku} · {line.name}</strong><span>{t('orderedQuantity')}: {line.ordered} · {t('receivedQuantity')}: {line.received} · {order.status === 'cancelled' ? t('purchaseOrderCancelledQuantity') : t('outstandingQuantity')}: {line.outstanding} {line.uom}</span></div>
                <div className="purchase-order-line-work">
                  {order.status !== 'cancelled' && canReceiveStock && canEditWarehouse(snapshot.warehouses, order.warehouseId) && Number(line.outstanding) > 0 && poReceivingLocations(order.warehouseId).length > 0 && <form className="purchase-receive-form" onSubmit={(event) => submitPurchaseReceipt(event, order, line)}>
                    {(snapshot.catalog?.products.find((product) => product.id === line.productId)?.barcode || snapshot.catalog?.products.find((product) => product.id === line.productId)?.internalBarcode) && <CameraScanInput label={t('barcodeScan')} value={draft.barcode} onChange={(barcode) => updateReceiptDraft(line.id, order.warehouseId, { barcode })} maxLength={80} t={t} required />}
                    <input aria-label={t('receiveLine')} type="number" min={trackingModeForProduct(line.productId, line.sku) === 'serial' ? '1' : '0.001'} max={line.outstanding} step={trackingModeForProduct(line.productId, line.sku) === 'serial' ? '1' : '0.001'} placeholder={t('receiveLine')} value={draft.quantity} onChange={(event) => updateReceiptDraft(line.id, order.warehouseId, { quantity: event.target.value })} required />
                    {trackingModeForProduct(line.productId, line.sku) === 'serial' && <textarea aria-label={t('serialNumbers')} className="serial-list-input" rows={2} placeholder={t('serialNumbersHint')} value={draft.serialNumbers} onChange={(event) => updateReceiptDraft(line.id, order.warehouseId, { serialNumbers: event.target.value })} required />}
                    <select aria-label={t('destination')} value={draft.locationId} onChange={(event) => updateReceiptDraft(line.id, order.warehouseId, { locationId: event.target.value, locationScanCode: '' })} required>{poReceivingLocations(order.warehouseId).map((location) => <option key={location.id} value={location.id}>{location.warehouseCode} · {location.path}</option>)}</select>
                    <CameraScanInput label={t('locationScan')} value={draft.locationScanCode} onChange={(locationScanCode) => updateReceiptDraft(line.id, order.warehouseId, { locationScanCode })} maxLength={80} t={t} required />
                    <input aria-label={t('lotCode')} placeholder={t('lotCode')} value={draft.lotCode} onChange={(event) => updateReceiptDraft(line.id, order.warehouseId, { lotCode: event.target.value })} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,63}" required />
                    <input aria-label={t('expiryDate')} type="date" value={draft.expiryDate} onChange={(event) => updateReceiptDraft(line.id, order.warehouseId, { expiryDate: event.target.value })} />
                    <button className="button button-secondary" type="submit">{t('receiveLine')}</button>
                  </form>}
                  {canReportDiscrepancy && <details className="purchase-discrepancy-entry">
                    <summary>{t('reportDiscrepancy')}</summary>
                    <p>{t('discrepancyNoStockEffect')}</p>
                    <form className="discrepancy-report-form" onSubmit={(event) => submitPurchaseDiscrepancy(event, order, line)}>
                      <label>{t('discrepancyKind')}<select value={discrepancyDraft.kind} onChange={(event) => updateDiscrepancyDraft(line.id, { kind: event.target.value as PurchaseOrderDiscrepancyKind })}>
                        {(['shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other'] as const).map((kind) => <option key={kind} value={kind}>{t(`discrepancyKind_${kind}` as MessageKey)}</option>)}
                      </select></label>
                      <label>{t('discrepancyObserved')}<input type="number" min="0" step="0.001" value={discrepancyDraft.observedQuantity} onChange={(event) => updateDiscrepancyDraft(line.id, { observedQuantity: event.target.value })} required /></label>
                      <label>{t('discrepancyNote')}<input value={discrepancyDraft.note} onChange={(event) => updateDiscrepancyDraft(line.id, { note: event.target.value })} minLength={3} maxLength={240} required /></label>
                      <button className="button button-secondary" type="submit">{t('reportDiscrepancy')}</button>
                    </form>
                  </details>}
                </div>
              </div>;
            })}</div>}
          </article>;
        })}
      </div>
    </section>
    <AdvanceShipmentNotices snapshot={snapshot} t={t} locale={locale} onAction={onAction} canManageProcurement={canManageProcurement} />
    <section className="panel discrepancy-history-panel">
      <PanelHeader title={t('discrepancyHistoryTitle')} subtitle={t('discrepancyHistorySubtitle')}
        action={<div className="discrepancy-filter" role="group" aria-label={t('discrepancyFilterLabel')}>
          <button type="button" aria-pressed={discrepancyFilter === 'open'} onClick={() => setDiscrepancyFilter('open')}>
            <span>{t('discrepancyFilterOpen')}</span><span className="discrepancy-filter-count">{openDiscrepancies.length}</span>
          </button>
          <button type="button" aria-pressed={discrepancyFilter === 'all'} onClick={() => setDiscrepancyFilter('all')}>
            <span>{t('discrepancyFilterAll')}</span><span className="discrepancy-filter-count">{snapshot.purchaseOrderDiscrepancies.length}</span>
          </button>
        </div>} />
      {visibleDiscrepancies.length === 0
        ? <p className="empty-row discrepancy-history-empty">{discrepancyFilter === 'open' && snapshot.purchaseOrderDiscrepancies.length > 0 ? t('discrepancyOpenEmpty') : t('discrepancyHistoryEmpty')}</p>
        : <div className="discrepancy-history-list">{visibleDiscrepancies.map((discrepancy) => {
            const canResolve = discrepancy.status === 'open' && canManageProcurement
              && canEditWarehouse(snapshot.warehouses, discrepancy.warehouseId);
            return <article className="discrepancy-history-card" key={discrepancy.id}>
              <header className="discrepancy-history-header">
                <div><strong>{t(`discrepancyKind_${discrepancy.kind}` as MessageKey)}</strong><small>{t('discrepancyReportedAt')}: {formatTime(discrepancy.reportedAt, locale)}</small></div>
                <span className={`discrepancy-status ${discrepancy.status}`}>{t(`discrepancyStatus_${discrepancy.status}` as MessageKey)}</span>
              </header>
              <div className="discrepancy-snapshot-grid">
                <span><small>{t('discrepancyOrder')}</small><strong>{discrepancy.orderNumber}</strong></span>
                <span><small>{t('discrepancyPosition')}</small><strong>{discrepancy.lineNumber}</strong></span>
                <span><small>{t('discrepancySku')}</small><strong>{discrepancy.sku}</strong></span>
                <span><small>{t('discrepancyWarehouse')}</small><strong>{discrepancy.warehouseCode}</strong></span>
              </div>
              <p className="discrepancy-history-quantities"><span>{t('discrepancyExpected')}: <strong>{discrepancy.expectedAtReport}</strong></span><span>{t('discrepancyObserved')}: <strong>{discrepancy.observedQuantity}</strong></span></p>
              <p className="discrepancy-history-note">{discrepancy.note}</p>
              {discrepancy.status === 'resolved' && <p className="discrepancy-history-resolution"><strong>{t('discrepancyResolutionAction')}:</strong> {discrepancy.resolutionAction ? t(`discrepancyAction_${discrepancy.resolutionAction}` as MessageKey) : t('discrepancyAction_unclassified')}</p>}
              {discrepancy.resolutionNote && <p className="discrepancy-history-resolution"><strong>{t('discrepancyResolution')}:</strong> {discrepancy.resolutionNote}</p>}
              {canResolve && <form className="discrepancy-resolution-form" onSubmit={(event) => resolvePurchaseDiscrepancy(event, discrepancy)}>
                <label>{t('discrepancyResolutionAction')}<select value={(discrepancyResolutionDrafts[discrepancy.id] ?? { action: '', note: '' }).action} onChange={(event) => setDiscrepancyResolutionDrafts((drafts) => ({ ...drafts, [discrepancy.id]: { ...(drafts[discrepancy.id] ?? { action: '', note: '' }), action: event.target.value as PurchaseOrderDiscrepancyResolutionAction | '' } }))} required>
                  <option value="">{t('selectResolutionAction')}</option>
                  {(['supplier_credit', 'replacement', 'refund', 'no_action', 'other'] as const).map((action) => <option key={action} value={action}>{t(`discrepancyAction_${action}` as MessageKey)}</option>)}
                </select></label>
                <label>{t('discrepancyResolution')}<input value={(discrepancyResolutionDrafts[discrepancy.id] ?? { action: '', note: '' }).note} onChange={(event) => setDiscrepancyResolutionDrafts((drafts) => ({ ...drafts, [discrepancy.id]: { ...(drafts[discrepancy.id] ?? { action: '', note: '' }), note: event.target.value } }))} minLength={3} maxLength={240} required /></label>
                <button className="button button-secondary" type="submit">{t('resolveDiscrepancy')}</button>
              </form>}
            </article>;
          })}</div>}
    </section>
    <section className="panel quality-panel">
      <PanelHeader title={t('qualityTitle')} subtitle={t('qualitySubtitle')} />
      {inspections.controls}
      {inspections.items.length>0 && <div className="quality-list">{inspections.items.map((inspection) => {
          const draft = qualityDraftFor(inspection);
          const releaseDraft = releaseDraftFor(inspection);
          return <article className="quality-card" key={inspection.id}>
            <header className="quality-card-header">
              <div><strong>{warehouseCodeFor(inspection.receiptLocationId)??'—'} · {inspection.sku} · {inspection.productName}</strong>
                <span>{inspection.orderNumber ? `${inspection.orderNumber} · ` : ''}{inspection.lotCode}{inspection.expiryDate ? ` · ${t('expiryDate')}: ${inspection.expiryDate}` : ''}</span>
              </div>
              <span className={`quality-status ${inspection.status}`}>{qualityStatusLabel(inspection.status)}</span>
            </header>
            <div className="quality-quantities">
              <span>{t('qualityTotal')}: <strong>{inspection.quantity}</strong></span>
              <span>{t('qualityPending')}: <strong>{inspection.pending}</strong></span>
              <span>{t('qualityAccepted')}: <strong>{inspection.accepted}</strong></span>
              <span>{t('qualityHeld')}: <strong>{inspection.held}</strong></span>
              <span>{t('qualityRejected')}: <strong>{inspection.rejected}</strong></span>
              <span>{t('qualityDisposed')}: <strong>{inspection.disposed}</strong></span>
              <span>{t('qualityRejectedRemaining')}: <strong>{inspection.rejectedRemaining}</strong></span>
              <span>{t('location')}: <strong>{inspection.receiptLocation}</strong>{inspection.quarantineLocation ? ` · ${t('locationQuarantine')}: ${inspection.quarantineLocation}` : ''}</span>
            </div>
            {inspection.serialUnits.some((unit) => unit.status === 'pending') && <p className="quality-reason"><strong>{t('pendingSerials')}:</strong> {inspection.serialUnits.filter((unit) => unit.status === 'pending').map((unit) => unit.serialNumber).join(', ')}</p>}
            {inspection.serialUnits.some((unit) => unit.status === 'held') && <p className="quality-reason"><strong>{t('heldSerials')}:</strong> {inspection.serialUnits.filter((unit) => unit.status === 'held').map((unit) => unit.serialNumber).join(', ')}</p>}
            {inspection.serialUnits.some((unit) => unit.status === 'rejected' || unit.status === 'disposed') && <p className="quality-reason"><strong>{t('qualityRejectedSerials')}:</strong> {inspection.serialUnits.filter((unit) => unit.status === 'rejected' || unit.status === 'disposed').map((unit) => `${unit.serialNumber}${unit.status === 'disposed' ? ` (${t('qualityDisposed')})` : ''}`).join(', ')}</p>}
            {inspection.reason && <p className="quality-reason">{t('qualityReason')}: {inspection.reason}</p>}
            {canInspectQuality && canEditWarehouse(snapshot.warehouses, warehouseForLocation(inspection.receiptLocationId) ?? '') && inspection.status === 'pending' && <form className="quality-form" onSubmit={(event) => submitQualityInspection(event, inspection)}>
              <label>{t('qualityAccepted')}<input type="number" min="0" max={inspection.pending} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={draft.acceptedQuantity} onChange={(event) => updateQualityDraft(inspection, { acceptedQuantity: event.target.value })} required /></label>
              <label>{t('qualityHold')}<input type="number" min="0" max={inspection.pending} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={draft.heldQuantity} onChange={(event) => updateQualityDraft(inspection, { heldQuantity: event.target.value })} required /></label>
              <label>{t('qualityRejected')}<input type="number" min="0" max={inspection.pending} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={draft.rejectedQuantity} onChange={(event) => updateQualityDraft(inspection, { rejectedQuantity: event.target.value })} required /></label>
              {inspection.serialUnits.length > 0 && <>
                <label className="serial-list-field">{t('acceptedSerialNumbers')}<textarea value={draft.acceptedSerialNumbers} onChange={(event) => updateQualityDraft(inspection, { acceptedSerialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} /></label>
                <label className="serial-list-field">{t('heldSerialNumbers')}<textarea value={draft.heldSerialNumbers} onChange={(event) => updateQualityDraft(inspection, { heldSerialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} /></label>
                <label className="serial-list-field">{t('rejectedSerialNumbers')}<textarea value={draft.rejectedSerialNumbers} onChange={(event) => updateQualityDraft(inspection, { rejectedSerialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} /></label>
              </>}
              <label className="quality-reason-field">{t('qualityReason')}<input value={draft.reason} onChange={(event) => updateQualityDraft(inspection, { reason: event.target.value })} minLength={3} maxLength={240} required /></label>
              <CameraScanInput label={t('sourceLocationScan')} value={draft.sourceLocationScanCode} onChange={(sourceLocationScanCode) => updateQualityDraft(inspection, { sourceLocationScanCode })} maxLength={80} t={t} required />
              <label>{t('locationQuarantine')}<select value={draft.quarantineLocationId} onChange={(event) => updateQualityDraft(inspection, { quarantineLocationId: event.target.value, locationScanCode: '' })} required={Number(draft.heldQuantity) > 0 || Number(draft.rejectedQuantity) > 0}>
                <option value="">{t('qualityNoQuarantine')}</option>{quarantineLocationsFor(inspection.receiptLocationId).map((location) => <option key={location.id} value={location.id}>{location.warehouseCode} · {location.path} · {location.name}</option>)}
              </select></label>
              {(Number(draft.heldQuantity) > 0 || Number(draft.rejectedQuantity) > 0) && <CameraScanInput label={t('locationScan')} value={draft.locationScanCode} onChange={(locationScanCode) => updateQualityDraft(inspection, { locationScanCode })} maxLength={80} t={t} required />}
              <button className="button button-secondary" type="submit">{t('qualityInspect')}</button>
            </form>}
            {canInspectQuality && canEditWarehouse(snapshot.warehouses, warehouseForLocation(inspection.receiptLocationId) ?? '') && Number(inspection.held) > 0 && <form className="quality-form" onSubmit={(event) => submitQualityRelease(event, inspection)}>
              <label>{t('qualityAcceptFromHold')}<input type="number" min="0" max={inspection.held} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={releaseDraft.acceptedQuantity} onChange={(event) => updateReleaseDraft(inspection, { acceptedQuantity: event.target.value })} required /></label>
              <label>{t('qualityRejectFromHold')}<input type="number" min="0" max={inspection.held} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={releaseDraft.rejectedQuantity} onChange={(event) => updateReleaseDraft(inspection, { rejectedQuantity: event.target.value })} required /></label>
              {inspection.serialUnits.length > 0 && <>
                <label className="serial-list-field">{t('acceptedSerialNumbers')}<textarea value={releaseDraft.acceptedSerialNumbers} onChange={(event) => updateReleaseDraft(inspection, { acceptedSerialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} /></label>
                <label className="serial-list-field">{t('rejectedSerialNumbers')}<textarea value={releaseDraft.rejectedSerialNumbers} onChange={(event) => updateReleaseDraft(inspection, { rejectedSerialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} /></label>
              </>}
              <label className="quality-reason-field">{t('qualityReason')}<input value={releaseDraft.reason} onChange={(event) => updateReleaseDraft(inspection, { reason: event.target.value })} minLength={3} maxLength={240} required /></label>
              <CameraScanInput label={t('sourceLocationScan')} value={releaseDraft.sourceLocationScanCode} onChange={(sourceLocationScanCode) => updateReleaseDraft(inspection, { sourceLocationScanCode })} maxLength={80} t={t} required />
              <label>{t('receivingLocation')}<select value={releaseDraft.receivingLocationId} onChange={(event) => updateReleaseDraft(inspection, { receivingLocationId: event.target.value, locationScanCode: '' })} required={Number(releaseDraft.acceptedQuantity) > 0}>
                <option value="">{t('qualityNoReceiving')}</option>{receivingLocationsFor(inspection.receiptLocationId).map((location) => <option key={location.id} value={location.id}>{location.warehouseCode} · {location.path} · {location.name}</option>)}
              </select></label>
              {Number(releaseDraft.acceptedQuantity) > 0 && <CameraScanInput label={t('locationScan')} value={releaseDraft.locationScanCode} onChange={(locationScanCode) => updateReleaseDraft(inspection, { locationScanCode })} maxLength={80} t={t} required />}
              <button className="button button-secondary" type="submit">{t('qualityResolveHold')}</button>
            </form>}
            {canInspectQuality && canEditWarehouse(snapshot.warehouses, warehouseForLocation(inspection.receiptLocationId) ?? '')
              && Number(inspection.rejectedRemaining) > 0 && inspection.quarantineLocation && <form className="quality-form" onSubmit={(event) => submitRejectedQualityDisposal(event, inspection)}>
              <label>{t('qualityRejectRemaining')}<input type="number" min="0.001" max={inspection.rejectedRemaining} step={inspection.serialUnits.length > 0 ? '1' : '0.001'} value={disposalDraftFor(inspection).quantity} onChange={(event) => updateDisposalDraft(inspection, { quantity: event.target.value })} required /></label>
              {inspection.serialUnits.length > 0 && <label className="serial-list-field">{t('qualityRejectedSerials')}<textarea value={disposalDraftFor(inspection).serialNumbers} onChange={(event) => updateDisposalDraft(inspection, { serialNumbers: event.target.value })} rows={2} placeholder={t('serialNumbersHint')} required /></label>}
              <label className="quality-reason-field">{t('qualityDisposeReason')}<input value={disposalDraftFor(inspection).reason} onChange={(event) => updateDisposalDraft(inspection, { reason: event.target.value })} minLength={3} maxLength={240} required /></label>
              <CameraScanInput label={t('sourceLocationScan')} value={disposalDraftFor(inspection).sourceLocationScanCode} onChange={(sourceLocationScanCode) => updateDisposalDraft(inspection, { sourceLocationScanCode })} maxLength={80} t={t} required />
              <button className="button button-secondary" type="submit">{t('qualityDispose')}</button>
            </form>}
            {!canInspectQuality && (['pending', 'held'].includes(inspection.status) || Number(inspection.rejectedRemaining) > 0) && <p className="quality-review-note">{t('qualityReviewerRequired')}</p>}
          </article>;
        })}</div>}
    </section>
    <section className="panel putaway-task-panel">
      <PanelHeader title={t('putawayTasksTitle')} subtitle={t('putawayTasksSubtitle')} />
      {putaways.controls}
      {putaways.items.length>0 && <div className="quality-list">{putaways.items.map((task) => {
          const draft = putawayDraftFor(task);
          const destinations = putawayDestinations(task);
          return <article className="quality-card" key={task.id}>
            <header className="quality-card-header">
              <div><strong>{warehouseCodeFor(task.sourceLocationId)??'—'} · {task.sku} · {task.productName}</strong>
                <span>{task.lotCode}{task.expiryDate ? ` · ${t('expiryDate')}: ${task.expiryDate}` : ''} · {task.sourceLocation}</span>
              </div>
              <span className={`quality-status ${task.expired ? 'rejected' : 'pending'}`}>{t('putawayRemaining')}: {task.remaining}</span>
            </header>
            <p className="quality-reason"><strong>{t('putawaySuggested')}:</strong> {task.suggestedDestination ?? t('putawayNoSuggestion')} · {t(`putawayReason_${task.suggestionType}` as MessageKey)}</p>
            {canReceiveStock && canEditWarehouse(snapshot.warehouses, warehouseForLocation(task.sourceLocationId) ?? '') && <form className="putaway-task-form" onSubmit={(event) => submitPutawayTask(event, task)}>
              <CameraScanInput label={t('sourceLocationScan')} value={draft.sourceLocationScanCode} onChange={(sourceLocationScanCode) => updatePutawayDraft(task, { sourceLocationScanCode })} maxLength={80} t={t} required />
              <label>{t('destination')}<select value={draft.destinationLocationId} onChange={(event) => updatePutawayDraft(task, { destinationLocationId: event.target.value, locationScanCode: '' })} required>
                {destinations.map((location) => <option key={location.id} value={location.id}>{location.warehouseCode} · {location.path} · {location.name}</option>)}
              </select></label>
              <CameraScanInput label={t('locationScan')} value={draft.locationScanCode} onChange={(locationScanCode) => updatePutawayDraft(task, { locationScanCode })} maxLength={80} t={t} required />
              <label>{t('quantity')}<input type="number" min={task.serialNumbers.length > 0 ? '1' : '0.001'} max={task.remaining} step={task.serialNumbers.length > 0 ? '1' : '0.001'} value={draft.quantity} onChange={(event) => updatePutawayDraft(task, { quantity: event.target.value })} required /></label>
              {task.serialNumbers.length > 0 && <label className="serial-list-field">{t('serialNumbers')}<textarea value={draft.serialNumbers} onChange={(event) => updatePutawayDraft(task, { serialNumbers: event.target.value })} rows={3} placeholder={t('serialNumbersHint')} required /></label>}
              <label>{t('reason')}<input value={draft.reason} onChange={(event) => updatePutawayDraft(task, { reason: event.target.value })} maxLength={240} placeholder={t('putawayReasonPlaceholder')} /></label>
              <button className="button button-secondary" type="submit" disabled={destinations.length === 0}>{t('putawayCompleteTask')}</button>
            </form>}
          </article>;
        })}</div>}
    </section>
    <div className="inbound-columns">
      <section className="panel operation-panel"><div className="operation-banner receipt-banner"><span className="large-operation-icon">↓</span><div><span className="eyebrow">INBOUND · 01</span><h2>{t('receiveTitle')}</h2><p>{t('receiveDescription')}</p></div></div>
        <form className="stacked-form" onSubmit={submitReceipt}>
          <label>{t('product')}<select value={receiptSku} onChange={(event) => { setReceiptSku(event.target.value); setReceiptBarcode(''); setReceiptSerials(''); }} required>{snapshot.products.map((item) => <option key={item.id} value={item.sku}>{item.sku} · {item.name}</option>)}</select></label>
          {barcodesForSku(receiptSku).length > 0 && <CameraScanInput label={t('barcodeScan')} value={receiptBarcode} onChange={setReceiptBarcode} maxLength={80} t={t} required />}
          <div className="split-fields"><label>{t('quantity')}<input type="number" min={trackingModeForSku(receiptSku) === 'serial' ? '1' : '0.001'} step={trackingModeForSku(receiptSku) === 'serial' ? '1' : '0.001'} value={receiptQuantity} onChange={(event) => setReceiptQuantity(event.target.value)} placeholder="0.000" required /></label><label>{t('destination')}<select value={receiptLocation} onChange={(event) => { setReceiptLocation(event.target.value); setReceiptLocationScanCode(''); }} required>{receivingLocations.map((item) => <option key={item.id} value={item.id}>{item.warehouseCode} · {item.path}</option>)}</select></label></div>
          {trackingModeForSku(receiptSku) === 'serial' && <label className="serial-list-field">{t('serialNumbers')}<textarea value={receiptSerials} onChange={(event) => setReceiptSerials(event.target.value)} rows={3} maxLength={120_000} placeholder={t('serialNumbersHint')} required /></label>}
          <CameraScanInput label={t('locationScan')} value={receiptLocationScanCode} onChange={setReceiptLocationScanCode} maxLength={80} t={t} required />
          <div className="split-fields"><label>{t('lotCode')}<input value={receiptLotCode} onChange={(event) => setReceiptLotCode(event.target.value)} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,63}" required /></label><label>{t('expiryDate')}<input type="date" value={receiptExpiryDate} onChange={(event) => setReceiptExpiryDate(event.target.value)} /></label></div>
          <label>{t('reason')}<input value={receiptReason} onChange={(event) => setReceiptReason(event.target.value)} minLength={3} maxLength={240} required /></label>
          <button className="button button-primary full-button" type="submit" disabled={!canReceiveStock || receivingLocations.length === 0}>{t('postReceipt')}<span>→</span></button>
        </form>
      </section>
      <section className="panel operation-panel"><div className="operation-banner putaway-banner"><span className="large-operation-icon">⇄</span><div><span className="eyebrow">WAREHOUSE · 02</span><h2>{t('putawayTitle')}</h2><p>{t('putawayDescription')}</p></div></div>
        <form className="stacked-form" onSubmit={submitTransfer}>
          <label>{t('product')}<select value={transferSku} onChange={(event) => { const nextSku = event.target.value; setTransferSku(nextSku); setTransferSerials(''); const nextDestinations = transferDestinations(source, nextSku); if (!nextDestinations.some((item) => item.id === destination)) setDestination(nextDestinations[0]?.id ?? ''); }} required>{snapshot.products.map((item) => <option key={item.id} value={item.sku}>{item.sku} · {item.name}</option>)}</select></label>
          <div className="split-fields"><label>{t('source')}<select value={source} onChange={(event) => { const nextSource = event.target.value; setSource(nextSource); setTransferSourceLocationScanCode(''); setTransferLocationScanCode(''); setTransferSerials(''); const nextDestinations = transferDestinations(nextSource); const nextWarehouse = warehouseForLocation(nextSource); const preferred = nextDestinations.find((item) => item.warehouseId === nextWarehouse && ['storage', 'pick-face'].includes(item.kind))?.id ?? nextDestinations.find((item) => ['storage', 'pick-face'].includes(item.kind))?.id ?? nextDestinations[0]?.id ?? ''; setDestination(preferred); }} required>{movableLocations.map((item) => <option key={item.id} value={item.id}>{item.warehouseCode} · {item.path}</option>)}</select></label><label>{t('destination')}<select value={destination} onChange={(event) => { setDestination(event.target.value); setTransferLocationScanCode(''); setTransferSerials(''); }} required>{transferDestinations(source).map((item) => <option key={item.id} value={item.id}>{item.warehouseCode} · {item.path}</option>)}</select></label></div>
          <CameraScanInput label={t('sourceLocationScan')} value={transferSourceLocationScanCode} onChange={setTransferSourceLocationScanCode} maxLength={80} t={t} required />
          <CameraScanInput label={t('locationScan')} value={transferLocationScanCode} onChange={setTransferLocationScanCode} maxLength={80} t={t} required />
          <label>{t('quantity')}<input type="number" min={trackingModeForSku(transferSku) === 'serial' ? '1' : '0.001'} step={trackingModeForSku(transferSku) === 'serial' ? '1' : '0.001'} value={transferQuantity} onChange={(event) => setTransferQuantity(event.target.value)} placeholder="0.000" required /></label>
          {trackingModeForSku(transferSku) === 'serial' && <label className="serial-list-field">{t('serialNumbers')}<textarea value={transferSerials} onChange={(event) => setTransferSerials(event.target.value)} rows={3} maxLength={120_000} placeholder={t('serialNumbersHint')} required /></label>}
          <label>{t('reason')}<input value={transferReason} onChange={(event) => setTransferReason(event.target.value)} minLength={3} maxLength={240} required /></label>
          <button className="button button-secondary full-button" type="submit" disabled={!canReceiveStock || transferDestinations(source).length === 0}>{t('move')}<span>→</span></button>
        </form>
      </section>
    </div>
    <section className="panel guidance-panel"><div className="guidance-icon">i</div><div><strong>{t('receiptControlTitle')}</strong><p>{t('purchaseOrderControlNote')}</p></div><span className="guidance-step">01 / 02</span></section>
  </>;
}

function OfflinePickPage({ inventory, orders, entries, t, onQueue, onRemove, onSync, syncing, locale }: {
  inventory: InventoryRow[];
  orders: OfflinePickOrder[];
  entries: OfflinePickEntry[];
  t: (key: MessageKey) => string;
  onQueue: (order: OfflinePickOrder, body: OfflinePickBody) => Promise<boolean>;
  onRemove: (id: string) => Promise<void>;
  onSync: () => Promise<boolean>;
  syncing: boolean;
  locale: Locale;
}) {
  const [quantities, setQuantities] = useState<Record<string, Record<string, string>>>({});
  const [serials, setSerials] = useState<Record<string, Record<string, string>>>({});
  const [scans, setScans] = useState<Record<string, Record<string, string>>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const defaultQuantity = (line: OfflinePickOrder['lines'][number]) => Math.min(Number(line.toPick), line.trackingMode === 'serial' ? 1000 : Number.POSITIVE_INFINITY);
  const selectedQuantity = (order: OfflinePickOrder, line: OfflinePickOrder['lines'][number]) => quantities[order.id]?.[line.id] ?? String(defaultQuantity(line));
  const neededLocations = (order: OfflinePickOrder) => {
    const ids = new Set<string>();
    for (const line of order.lines) {
      if (line.trackingMode === 'serial') {
        const serialNumbers = parseSerialList(serials[order.id]?.[line.id] ?? '');
        for (const serialNumber of serialNumbers) {
          const source = line.pickSources.find((candidate) => candidate.serialNumbers.some((serial) => serial.toUpperCase() === serialNumber.toUpperCase()));
          if (source) ids.add(source.locationId);
        }
        continue;
      }
      let remaining = Math.max(0, Math.round(Number(selectedQuantity(order, line)) * 1000));
      for (const source of line.pickSources) {
        if (remaining <= 0) break;
        const available = Math.max(0, Math.round(Number(source.remaining) * 1000));
        const allocated = Math.min(remaining, available);
        if (allocated > 0) ids.add(source.locationId);
        remaining -= allocated;
      }
    }
    if (ids.size > 0) ids.add(order.pickDestinationId);
    return [...ids];
  };

  const submit = async (event: FormEvent<HTMLFormElement>, order: OfflinePickOrder) => {
    event.preventDefault();
    setErrors((previous) => ({ ...previous, [order.id]: '' }));
    const lines: OfflinePickBody['lines'] = [];
    for (const line of order.lines) {
      const quantity = Number(selectedQuantity(order, line));
      if (!Number.isFinite(quantity) || quantity < 0 || quantity > Number(line.toPick) || Number(quantity.toFixed(3)) !== quantity
        || (line.trackingMode === 'serial' && quantity > 0 && (!Number.isInteger(quantity) || quantity > 1000))) {
        setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickQuantityError') }));
        return;
      }
      if (quantity > 0 && line.trackingMode === 'serial') {
        const serialNumbers = parseSerialList(serials[order.id]?.[line.id] ?? '');
        const available = new Set(line.pickSources.flatMap((source) => source.serialNumbers.map((serial) => serial.toUpperCase())));
        if (serialNumbers.length !== quantity
          || new Set(serialNumbers.map((serial) => serial.toUpperCase())).size !== serialNumbers.length
          || serialNumbers.some((serial) => !available.has(serial.toUpperCase()))) {
          setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickSerialNumbersError') }));
          return;
        }
        lines.push({ lineId: line.id, quantity: quantity.toFixed(3), serialNumbers });
      } else if (quantity > 0) {
        lines.push({ lineId: line.id, quantity: quantity.toFixed(3) });
      }
    }
    if (lines.length === 0) {
      setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickQuantityError') }));
      return;
    }

    const locationIds = new Set<string>();
    for (const line of order.lines) {
      if (line.trackingMode === 'serial') {
        if (Number(selectedQuantity(order, line)) <= 0) continue;
        for (const serialNumber of parseSerialList(serials[order.id]?.[line.id] ?? '')) {
          const source = line.pickSources.find((candidate) => candidate.serialNumbers.some((serial) => serial.toUpperCase() === serialNumber.toUpperCase()));
          if (!source) {
            setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickSerialNumbersError') }));
            return;
          }
          locationIds.add(source.locationId);
        }
        continue;
      }
      let remaining = Math.round(Number(selectedQuantity(order, line)) * 1000);
      for (const source of line.pickSources) {
        if (remaining <= 0) break;
        const available = Math.max(0, Math.round(Number(source.remaining) * 1000));
        const allocated = Math.min(remaining, available);
        if (allocated > 0) locationIds.add(source.locationId);
        remaining -= allocated;
      }
      if (remaining > 0) {
        setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickQuantityError') }));
        return;
      }
    }
    if (locationIds.size === 0 || !order.pickDestinationId || !order.pickDestinationCode) {
      setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickQuantityError') }));
      return;
    }
    locationIds.add(order.pickDestinationId);
    const requiredScans = [...locationIds].map((locationId) => {
      const source = order.lines.flatMap((line) => line.pickSources).find((item) => item.locationId === locationId);
      const expectedCode = locationId === order.pickDestinationId ? order.pickDestinationCode : source?.locationCode ?? '';
      return { locationId, expectedCode, locationScanCode: (scans[order.id]?.[locationId] ?? '').trim() };
    });
    if (requiredScans.some((scan) => !scan.locationScanCode)) {
      setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickScansRequired') }));
      return;
    }
    if (requiredScans.some((scan) => scan.locationScanCode !== scan.expectedCode)) {
      setErrors((previous) => ({ ...previous, [order.id]: t('offlinePickScanMismatch') }));
      return;
    }
    const locationScans = requiredScans.map(({ locationId, locationScanCode }) => ({ locationId, locationScanCode }));
    const saved = await onQueue(order, { orderId: order.id, lines, locationScans });
    if (saved) setErrors((previous) => ({ ...previous, [order.id]: '' }));
  };

  const queuedOrderIds = new Set(entries.filter((entry) => entry.status !== 'needs_review').map((entry) => entry.body.orderId));
  const statusLabel = (status: OfflinePickEntry['status']) => status === 'needs_review'
    ? t('offlinePickReview') : status === 'submitted' ? t('offlinePickSubmitted') : t('offlinePickQueued');

  return <>
    <PageHeading eyebrow="OFFLINE · PICKING" title={t('offlinePickTitle')} subtitle={t('offlinePickSubtitle')} action={<button className="button button-secondary" type="button" onClick={() => void onSync()} disabled={!navigator.onLine || syncing}>{syncing ? t('syncingOffline') : t('syncOffline')}<span>↻</span></button>} />
    <div className="audit-note"><span>⌁</span><p>{t('offlinePickValidationNote')}</p></div>
    <section className="offline-pick-list">
      {orders.filter((order) => !queuedOrderIds.has(order.id)).map((order) => {
        const locationIds = neededLocations(order);
        return <article className="panel offline-pick-card" key={order.id}>
          <div className="offline-pick-heading"><div><strong>{order.orderNumber}</strong><small>{order.warehouseCode} · {t(`pickTask_${order.pickTaskStatus}`)}</small></div><span className="reference-code">{order.pickDestinationCode}</span></div>
          <form onSubmit={(event) => void submit(event, order)}>
            <div className="offline-pick-lines">{order.lines.map((line) => <div className="serial-pick-line" key={line.id}>
              <PickMarkers inventory={inventory} sku={line.sku} site={order.warehouseId} lots={line.lotCodes??[]} locale={locale}/>
              <label className="fulfillment-quantity"><span>{line.sku}<small>{line.name} · {t('toPick')}: {formatIntegerQuantity(line.toPick, locale)}</small></span><input type="number" min="0" max={line.trackingMode === 'serial' ? Math.min(Number(line.toPick), 1000) : line.toPick} step={line.trackingMode === 'serial' ? '1' : '0.001'} value={selectedQuantity(order, line)} onChange={(event) => {
                setQuantities((previous) => ({ ...previous, [order.id]: { ...previous[order.id], [line.id]: event.target.value } }));
                setScans((previous) => ({ ...previous, [order.id]: {} }));
              }} /></label>
              {line.trackingMode === 'serial' && <div className="serial-pick-entry">
                <label className="serial-list-field">{t('serialNumbers')}<textarea value={serials[order.id]?.[line.id] ?? ''} onChange={(event) => {
                  setSerials((previous) => ({ ...previous, [order.id]: { ...previous[order.id], [line.id]: event.target.value } }));
                  setScans((previous) => ({ ...previous, [order.id]: {} }));
                }} rows={2} maxLength={120_000} placeholder={t('serialNumbersHint')} required={Number(selectedQuantity(order, line)) > 0} /></label>
                <details><summary>{t('trackingSerial')} · {line.pickSources.reduce((sum, source) => sum + source.serialNumbers.length, 0)}</summary><small>{line.pickSources.flatMap((source) => source.serialNumbers).join(', ')}</small></details>
              </div>}
            </div>)}</div>
            <div className="pick-location-scans">{locationIds.map((locationId) => {
              const source = order.lines.flatMap((line) => line.pickSources).find((item) => item.locationId === locationId);
              const isDestination = locationId === order.pickDestinationId;
              const code = isDestination ? order.pickDestinationCode : source?.locationCode ?? locationId;
              return <CameraScanInput key={locationId} label={isDestination ? t('locationScan') : t('sourceLocationScan')} description={`${order.warehouseCode} · ${code}`} value={scans[order.id]?.[locationId] ?? ''} onChange={(value) => setScans((previous) => ({ ...previous, [order.id]: { ...previous[order.id], [locationId]: value } }))} maxLength={80} t={t} required />;
            })}</div>
            {errors[order.id] && <small className="offline-pick-error" role="alert">{errors[order.id]}</small>}
            <button className="button button-primary small-button" type="submit">{t('queueOfflinePick')}<span>→</span></button>
          </form>
        </article>;
      })}
      {orders.length === 0 && <div className="panel empty-orders">{t('offlinePickNoTasks')}</div>}
      {orders.length > 0 && orders.every((order) => queuedOrderIds.has(order.id)) && <div className="panel empty-orders">{t('offlinePickAllQueued')}</div>}
    </section>
    {entries.length > 0 && <section className="panel offline-queue-panel">
      <div className="section-title"><div><h2>{t('offlinePickQueueTitle')}</h2><p>{t('offlinePickQueueSubtitle')}</p></div><span className="queue-count">{entries.length}</span></div>
      <div className="offline-queue-list">{entries.map((entry) => <article className="offline-queue-row" key={entry.id}>
        <div><strong>{entry.orderNumber} · {entry.warehouseCode}</strong><small>{formatTime(entry.createdAt, locale)} · {statusLabel(entry.status)}</small>{entry.lastError && <small className="offline-pick-error">{entry.lastError}</small>}</div>
        {entry.status === 'needs_review' && <button className="text-button" type="button" onClick={() => void onRemove(entry.id)}>{t('removeOfflinePick')}</button>}
      </article>)}</div>
    </section>}
  </>;
}

function OfflineReceivingPage({ orders, entries, putawayTasks, putawayEntries, t, onQueue, onQueuePutaway, onRemove, onRemovePutaway, onSync, syncing, locale }: {
  orders: OfflineReceiptOrder[];
  entries: OfflineReceiptEntry[];
  putawayTasks: OfflinePutawayTask[];
  putawayEntries: OfflinePutawayEntry[];
  t: (key: MessageKey) => string;
  onQueue: (order: OfflineReceiptOrder, line: OfflineReceiptOrder['lines'][number], body: OfflineReceiptBody) => Promise<boolean>;
  onQueuePutaway: (task: OfflinePutawayTask, body: OfflinePutawayBody) => Promise<boolean>;
  onRemove: (id: string) => Promise<void>;
  onRemovePutaway: (id: string) => Promise<void>;
  onSync: () => Promise<boolean>;
  syncing: boolean;
  locale: Locale;
}) {
  const [drafts, setDrafts] = useState<Record<string, { locationId: string; locationScanCode: string; quantity: string; lotCode: string; expiryDate: string; barcode: string; serialNumbers: string }>>({});
  const [putawayDrafts, setPutawayDrafts] = useState<Record<string, { destinationLocationId: string; sourceLocationScanCode: string; locationScanCode: string; quantity: string; serialNumbers: string; reason: string }>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submitting = useRef(new Set<string>());
  const putawayDraftFor = (task: OfflinePutawayTask) => {
    const suggested = task.destinations.find((destination) => destination.id === task.suggestedDestinationId)?.id ?? task.destinations[0]?.id ?? '';
    const draft = putawayDrafts[task.id] ?? { destinationLocationId: suggested, sourceLocationScanCode: '', locationScanCode: '', quantity: task.remaining, serialNumbers: '', reason: '' };
    return Number(draft.quantity) > Number(task.remaining) ? { ...draft, quantity: task.remaining } : draft;
  };
  const updatePutawayDraft = (task: OfflinePutawayTask, patch: Partial<ReturnType<typeof putawayDraftFor>>) => {
    setPutawayDrafts((previous) => ({ ...previous, [task.id]: { ...putawayDraftFor(task), ...patch } }));
  };
  const submitPutaway = async (event: FormEvent, task: OfflinePutawayTask) => {
    event.preventDefault();
    const draft = putawayDraftFor(task);
    const destination = task.destinations.find((item) => item.id === draft.destinationLocationId);
    const quantity = Number(draft.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > Number(task.remaining) || Number(quantity.toFixed(3)) !== quantity
      || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(draft.quantity)) {
      setErrors((previous) => ({ ...previous, [task.id]: t('offlinePutawayQuantityError') }));
      return;
    }
    if (!draft.sourceLocationScanCode.trim() || draft.sourceLocationScanCode.trim() !== task.sourceLocationCode) {
      setErrors((previous) => ({ ...previous, [task.id]: t('offlinePutawaySourceScanError') }));
      return;
    }
    if (!destination || !draft.locationScanCode.trim() || draft.locationScanCode.trim() !== destination.code) {
      setErrors((previous) => ({ ...previous, [task.id]: t('offlinePutawayDestinationScanError') }));
      return;
    }
    const serialNumbers = parseSerialList(draft.serialNumbers);
    if (task.serialNumbers.length > 0 && (!Number.isInteger(quantity) || serialNumbers.length !== quantity
      || new Set(serialNumbers).size !== serialNumbers.length || serialNumbers.some((serial) => !task.serialNumbers.includes(serial)))) {
      setErrors((previous) => ({ ...previous, [task.id]: t('offlinePutawaySerialError') }));
      return;
    }
    if (submitting.current.has(task.id)) return;
    submitting.current.add(task.id);
    try {
      const saved = await onQueuePutaway(task, {
        destinationLocationId: destination.id,
        sourceLocationScanCode: draft.sourceLocationScanCode.trim(),
        locationScanCode: draft.locationScanCode.trim(),
        quantity: quantity.toFixed(3),
        ...(task.serialNumbers.length > 0 ? { serialNumbers } : {}),
        ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}),
      });
      if (saved) {
        setErrors((previous) => ({ ...previous, [task.id]: '' }));
        setPutawayDrafts((previous) => ({
          ...previous,
          [task.id]: { ...(previous[task.id] ?? draft), serialNumbers: '' },
        }));
      }
    } finally {
      submitting.current.delete(task.id);
    }
  };
  const draftFor = (order: OfflineReceiptOrder, line: OfflineReceiptOrder['lines'][number]) => {
    const key = `${order.id}::${line.id}`;
    return drafts[key] ?? { locationId: order.receivingLocations[0]?.id ?? '', locationScanCode: '', quantity: line.outstanding, lotCode: '', expiryDate: '', barcode: '', serialNumbers: '' };
  };
  const updateDraft = (order: OfflineReceiptOrder, line: OfflineReceiptOrder['lines'][number], patch: Partial<ReturnType<typeof draftFor>>) => {
    const key = `${order.id}::${line.id}`;
    setDrafts((previous) => ({ ...previous, [key]: { ...draftFor(order, line), ...patch } }));
  };
  const submit = async (event: FormEvent, order: OfflineReceiptOrder, line: OfflineReceiptOrder['lines'][number]) => {
    event.preventDefault();
    const key = `${order.id}::${line.id}`;
    const draft = draftFor(order, line);
    const location = order.receivingLocations.find((item) => item.id === draft.locationId);
    const quantity = Number(draft.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > Number(line.outstanding) || Number(quantity.toFixed(3)) !== quantity
      || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(draft.quantity)) {
      setErrors((previous) => ({ ...previous, [key]: t('offlineReceiptQuantityError') }));
      return;
    }
    if (!location || !draft.locationScanCode.trim() || draft.locationScanCode.trim() !== location.code) {
      setErrors((previous) => ({ ...previous, [key]: t('offlineReceiptLocationError') }));
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(draft.lotCode)) {
      setErrors((previous) => ({ ...previous, [key]: t('offlineReceiptLotError') }));
      return;
    }
    const expectedBarcodes = line.barcodes ?? (line.barcode ? [line.barcode] : []);
    if (expectedBarcodes.length > 0 && !expectedBarcodes.includes(draft.barcode.trim())) {
      setErrors((previous) => ({ ...previous, [key]: t('offlineReceiptBarcodeError') }));
      return;
    }
    const serialNumbers = parseSerialList(draft.serialNumbers);
    if (line.trackingMode === 'serial' && (!Number.isInteger(quantity) || serialNumbers.length !== quantity || new Set(serialNumbers).size !== serialNumbers.length)) {
      setErrors((previous) => ({ ...previous, [key]: t('offlineReceiptSerialError') }));
      return;
    }
    if (submitting.current.has(key)) return;
    submitting.current.add(key);
    try {
      const saved = await onQueue(order, line, {
        orderId: order.id,
        lineId: line.id,
        locationId: location.id,
        locationScanCode: draft.locationScanCode.trim(),
        quantity: quantity.toFixed(3),
        lotCode: draft.lotCode,
        ...(draft.expiryDate ? { expiryDate: draft.expiryDate } : {}),
        ...(draft.barcode.trim() ? { barcode: draft.barcode.trim() } : {}),
        ...(line.trackingMode === 'serial' ? { serialNumbers } : {}),
      });
      if (saved) setErrors((previous) => ({ ...previous, [key]: '' }));
    } finally {
      submitting.current.delete(key);
    }
  };

  const availablePutawayTasks = availableOfflinePutawayTasks(putawayTasks, putawayEntries);
  const putawayStatusLabel = (status: OfflinePutawayEntry['status']) => status === 'needs_review'
    ? t('offlinePutawayReview') : status === 'submitted' ? t('offlinePutawaySubmitted') : t('offlinePutawayQueued');
  const queuedLineKeys = new Set(entries.filter((entry) => entry.status !== 'needs_review').map((entry) => `${entry.body.orderId}::${entry.body.lineId}`));
  const statusLabel = (status: OfflineReceiptEntry['status']) => status === 'needs_review'
    ? t('offlineReceiptReview') : status === 'submitted' ? t('offlineReceiptSubmitted') : t('offlineReceiptQueued');

  return <>
    <PageHeading eyebrow="OFFLINE · RECEIVING" title={t('offlineReceiptTitle')} subtitle={t('offlineReceiptSubtitle')} action={<button className="button button-secondary" type="button" onClick={() => void onSync()} disabled={!navigator.onLine || syncing}>{syncing ? t('syncingOffline') : t('syncOffline')}<span>↻</span></button>} />
    <div className="audit-note"><span>⌁</span><p>{t('offlineReceiptValidationNote')}</p></div>
    <section className="offline-putaway-section">
      <div className="section-title"><div><h2>{t('offlinePutawayTitle')}</h2><p>{t('offlinePutawaySubtitle')}</p></div></div>
      <div className="audit-note"><span>⌁</span><p>{t('offlinePutawayValidationNote')}</p></div>
      <div className="offline-pick-list">
        {availablePutawayTasks.map((task) => {
          const draft = putawayDraftFor(task);
          return <article className="panel offline-pick-card" key={task.id}>
            <div className="offline-pick-heading"><div><strong>{task.sku} · {task.productName}</strong><small>{task.warehouseCode} · {task.lotCode} · {task.sourceLocation}</small></div><span className="reference-code">{t('putawayRemaining')}: {formatIntegerQuantity(task.remaining, locale)}</span></div>
            {task.serialNumbers.length > 0 && <details><summary>{t('offlinePutawaySerialsAvailable')} · {task.serialNumbers.length}</summary><small>{task.serialNumbers.join(', ')}</small></details>}
            <form className="offline-putaway-form" onSubmit={(event) => void submitPutaway(event, task)}>
              <CameraScanInput label={t('sourceLocationScan')} description={task.sourceLocationCode} value={draft.sourceLocationScanCode} onChange={(sourceLocationScanCode) => updatePutawayDraft(task, { sourceLocationScanCode })} maxLength={80} t={t} required />
              <label>{t('destination')}<select value={draft.destinationLocationId} onChange={(event) => updatePutawayDraft(task, { destinationLocationId: event.target.value, locationScanCode: '' })} required>{task.destinations.map((destination) => <option key={destination.id} value={destination.id}>{destination.warehouseCode} · {destination.code} · {destination.name}</option>)}</select></label>
              <CameraScanInput label={t('locationScan')} description={task.destinations.find((destination) => destination.id === draft.destinationLocationId)?.code ?? ''} value={draft.locationScanCode} onChange={(locationScanCode) => updatePutawayDraft(task, { locationScanCode })} maxLength={80} t={t} required />
              <label>{t('quantity')}<input type="number" min={task.serialNumbers.length > 0 ? '1' : '0.001'} max={task.remaining} step={task.serialNumbers.length > 0 ? '1' : '0.001'} value={draft.quantity} onChange={(event) => updatePutawayDraft(task, { quantity: event.target.value })} required /></label>
              {task.serialNumbers.length > 0 && <label className="serial-list-field">{t('serialNumbers')}<textarea value={draft.serialNumbers} onChange={(event) => updatePutawayDraft(task, { serialNumbers: event.target.value })} rows={2} maxLength={120_000} placeholder={t('serialNumbersHint')} required /></label>}
              <label>{t('reason')}<input value={draft.reason} onChange={(event) => updatePutawayDraft(task, { reason: event.target.value })} maxLength={240} placeholder={t('putawayReasonPlaceholder')} /></label>
              {errors[task.id] && <small className="offline-pick-error" role="alert">{errors[task.id]}</small>}
              <button className="button button-primary small-button" type="submit" disabled={task.destinations.length === 0}>{t('queueOfflinePutaway')}<span>→</span></button>
            </form>
          </article>;
        })}
        {putawayTasks.length === 0 && <div className="panel empty-orders">{t('offlinePutawayNoTasks')}</div>}
        {putawayTasks.length > 0 && availablePutawayTasks.length === 0 && <div className="panel empty-orders">{t('offlinePutawayAllQueued')}</div>}
      </div>
      {putawayEntries.length > 0 && <section className="panel offline-queue-panel">
        <div className="section-title"><div><h2>{t('offlinePutawayQueueTitle')}</h2><p>{t('offlinePutawayQueueSubtitle')}</p></div><span className="queue-count">{putawayEntries.length}</span></div>
        <div className="offline-queue-list">{putawayEntries.map((entry) => <article className="offline-queue-row" key={entry.id}>
          <div><strong>{entry.sku} · {entry.lotCode}</strong><small>{entry.warehouseCode} · {formatTime(entry.createdAt, locale)} · {putawayStatusLabel(entry.status)}</small>{entry.lastError && <small className="offline-pick-error">{entry.lastError}</small>}</div>
          {entry.status === 'needs_review' && <button className="text-button" type="button" onClick={() => void onRemovePutaway(entry.id)}>{t('removeOfflinePutaway')}</button>}
        </article>)}</div>
      </section>}
    </section>
    <section className="offline-pick-list">
      {orders.flatMap((order) => order.lines.map((line) => ({ order, line, key: `${order.id}::${line.id}` })))
        .filter(({ key }) => !queuedLineKeys.has(key)).map(({ order, line, key }) => {
          const draft = draftFor(order, line);
          return <article className="panel offline-pick-card" key={key}>
            <div className="offline-pick-heading"><div><strong>{order.orderNumber} · {line.sku}</strong><small>{order.warehouseCode} · {line.name} · {t('outstandingQuantity')}: {formatIntegerQuantity(line.outstanding, locale)}</small></div><span className="reference-code">{line.uom}</span></div>
            <form className="offline-receipt-form" onSubmit={(event) => void submit(event, order, line)}>
              <label>{t('destination')}<select value={draft.locationId} onChange={(event) => updateDraft(order, line, { locationId: event.target.value, locationScanCode: '' })} required>{order.receivingLocations.map((location) => <option key={location.id} value={location.id}>{order.warehouseCode} · {location.code}</option>)}</select></label>
              <CameraScanInput label={t('locationScan')} value={draft.locationScanCode} onChange={(locationScanCode) => updateDraft(order, line, { locationScanCode })} maxLength={80} t={t} required />
              <div className="split-fields"><label>{t('quantity')}<input type="number" min={line.trackingMode === 'serial' ? '1' : '0.001'} max={line.outstanding} step={line.trackingMode === 'serial' ? '1' : '0.001'} value={draft.quantity} onChange={(event) => updateDraft(order, line, { quantity: event.target.value })} required /></label><label>{t('lotCode')}<input value={draft.lotCode} onChange={(event) => updateDraft(order, line, { lotCode: event.target.value })} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]{0,63}" required /></label></div>
              {line.trackingMode === 'serial' && <label className="serial-list-field">{t('serialNumbers')}<textarea value={draft.serialNumbers} onChange={(event) => updateDraft(order, line, { serialNumbers: event.target.value })} rows={3} maxLength={120_000} placeholder={t('serialNumbersHint')} required /></label>}
              <div className="split-fields"><label>{t('expiryDate')}<input type="date" value={draft.expiryDate} onChange={(event) => updateDraft(order, line, { expiryDate: event.target.value })} /></label>{(line.barcodes?.length ?? (line.barcode ? 1 : 0)) > 0 && <CameraScanInput label={t('barcodeScan')} value={draft.barcode} onChange={(barcode) => updateDraft(order, line, { barcode })} maxLength={80} t={t} required />}</div>
              {errors[key] && <small className="offline-pick-error" role="alert">{errors[key]}</small>}
              <button className="button button-primary small-button" type="submit">{t('queueOfflineReceipt')}<span>→</span></button>
            </form>
          </article>;
        })}
      {orders.length === 0 && <div className="panel empty-orders">{t('offlineReceiptNoOrders')}</div>}
      {orders.length > 0 && orders.every((order) => order.lines.every((line) => queuedLineKeys.has(`${order.id}::${line.id}`))) && <div className="panel empty-orders">{t('offlineReceiptAllQueued')}</div>}
    </section>
    {entries.length > 0 && <section className="panel offline-queue-panel">
      <div className="section-title"><div><h2>{t('offlineReceiptQueueTitle')}</h2><p>{t('offlineReceiptQueueSubtitle')}</p></div><span className="queue-count">{entries.length}</span></div>
      <div className="offline-queue-list">{entries.map((entry) => <article className="offline-queue-row" key={entry.id}>
        <div><strong>{entry.orderNumber} · {entry.sku} · {entry.body.quantity}</strong><small>{entry.warehouseCode} · {formatTime(entry.createdAt, locale)} · {statusLabel(entry.status)}</small>{entry.lastError && <small className="offline-pick-error">{entry.lastError}</small>}</div>
        {entry.status === 'needs_review' && <button className="text-button" type="button" onClick={() => void onRemove(entry.id)}>{t('removeOfflineReceipt')}</button>}
      </article>)}</div>
    </section>}
  </>;
}

function OrdersPage({ snapshot, warehouses, canFulfill, currentUser, t, onAction, locale, onManageCustomers }: { snapshot: Snapshot; warehouses: Warehouse[]; canFulfill: boolean; currentUser: AuthUser | null; t: (key: MessageKey) => string; onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>; locale: Locale; onManageCustomers: () => void }) {
  const editableWarehouses = warehouses.filter((warehouse) => warehouse.accessLevel === 'edit');
  const [customerId, setCustomerId] = useState(snapshot.customers.find((item) => item.active)?.id ?? '');
  const [orderLines, setOrderLines] = useState(() => [{ id: crypto.randomUUID(), sku: snapshot.products[0]?.sku ?? '', quantity: '' }]);
  const [allowBackorder, setAllowBackorder] = useState(false);
  const [warehouseId, setWarehouseId] = useState(editableWarehouses[0]?.id ?? '');
  const [busyOrder, setBusyOrder] = useState('');
  const [filter, setFilter] = useState<'all' | 'open' | 'shipped'>('all');
  const [pickQuantities, setPickQuantities] = useState<Record<string, string>>({});
  const [pickSerials, setPickSerials] = useState<Record<string, string>>({});
  const [pickLocationScans, setPickLocationScans] = useState<Record<string, string>>({});
  const [packageDrafts, setPackageDrafts] = useState<Record<string, { packageCode: string; lines: Record<string, { quantity: string; serialNumbers: string }> }>>({});
  const [selectedPackages, setSelectedPackages] = useState<Record<string, string[]>>({});
  const [voidReasons, setVoidReasons] = useState<Record<string, string>>({});
  const [pickAssignees, setPickAssignees] = useState<Record<string, PickAssignee[]>>({});
  const [loadingAssignees, setLoadingAssignees] = useState<string[]>([]);
  const [assigneeLoadErrors, setAssigneeLoadErrors] = useState<Record<string, string>>({});
  const cancelKeys = useRef(new Map<string, string>());
  const backorderKeys = useRef(new Map<string, string>());
  const returnKeys = useRef(new Map<string, string>());
  const packageKeys = useRef(new Map<string, string>());
  const shipKeys = useRef(new Map<string, string>());
  const voidPackageKeys = useRef(new Map<string, string>());
  const [returnDrafts, setReturnDrafts] = useState<Record<string, { quantity: string; locationId: string; locationScanCode: string; barcode: string; reason: string; serialNumbers: string }>>({});
  const canAssignPickTasks = currentUser?.role === 'admin' || currentUser?.role === 'warehouse_manager';
  const visibleOrders = snapshot.orders.filter((order) => filter === 'all' || (filter === 'open' ? !['shipped', 'cancelled'].includes(order.status) : order.status === 'shipped'));
  const formatMoney = (minor: number | null, currency: string) => {
    if (minor === null) return '—';
    const formatter = new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency });
    const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(minor / (10 ** digits));
  };
  const updateOrderLine = (lineId: string, patch: Partial<{ sku: string; quantity: string }>) => {
    setOrderLines((previous) => previous.map((line) => line.id === lineId ? { ...line, ...patch } : line));
  };
  const addOrderLine = () => setOrderLines((previous) => previous.length >= 20 ? previous : [
    ...previous, { id: crypto.randomUUID(), sku: snapshot.products[0]?.sku ?? '', quantity: '' },
  ]);
  const removeOrderLine = (lineId: string) => setOrderLines((previous) => previous.length <= 1
    ? previous : previous.filter((line) => line.id !== lineId));
  const submitOrder = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await onAction(() => post('/orders', {
      customerId, warehouseId, lines: orderLines.map(({ sku, quantity }) => ({ sku, quantity })), allowBackorder,
    }), t('successOrder'));
    if (saved) {
      setOrderLines([{ id: crypto.randomUUID(), sku: snapshot.products[0]?.sku ?? '', quantity: '' }]);
      setAllowBackorder(false);
    }
  };
  const quantityToPick = (line: Order['lines'][number]) => Math.max(0, Number(line.reserved) - Number(line.picked) + Number(line.shipped));
  const defaultPickQuantity = (line: Order['lines'][number]) => Math.min(quantityToPick(line), line.trackingMode === 'serial' ? 1000 : Number.POSITIVE_INFINITY);
  const trackingModeForOrderSku = (sku: string) => snapshot.products.find((product) => product.sku === sku)?.tracking_mode ?? 'lot';
  const pickScanKey = (orderId: string, locationId: string) => `${orderId}:${locationId}`;
  const pickScanLocationIds = (order: Order) => {
    const locationIds = new Set<string>();
    for (const line of order.lines) {
      if (line.trackingMode === 'serial') {
        const serialNumbers = parseSerialList(pickSerials[line.id] ?? '');
        for (const serialNumber of serialNumbers) {
          const source = line.pickSources.find((candidate) => candidate.serialNumbers.some((serial) => serial.toUpperCase() === serialNumber.toUpperCase()));
          if (source) locationIds.add(source.locationId);
        }
        continue;
      }
      let remaining = Math.max(0, Math.round(Number(pickQuantities[line.id] ?? defaultPickQuantity(line)) * 1000));
      for (const source of line.pickSources) {
        if (remaining <= 0) break;
        const available = Math.max(0, Math.round(Number(source.remaining) * 1000));
        const picked = Math.min(remaining, available);
        if (picked > 0) locationIds.add(source.locationId);
        remaining -= picked;
      }
    }
    if ([...locationIds].length > 0 && order.pickDestinationId) locationIds.add(order.pickDestinationId);
    return [...locationIds];
  };
  const pickSerialsComplete = (order: Order) => order.lines.every((line) => {
    const quantity = Number(pickQuantities[line.id] ?? defaultPickQuantity(line));
    if (quantity <= 0 || line.trackingMode !== 'serial') return true;
    const serialNumbers = parseSerialList(pickSerials[line.id] ?? '');
    const available = new Set(line.pickSources.flatMap((source) => source.serialNumbers.map((serial) => serial.toUpperCase())));
    return Number.isInteger(quantity) && serialNumbers.length === quantity
      && new Set(serialNumbers.map((serial) => serial.toUpperCase())).size === serialNumbers.length
      && serialNumbers.every((serial) => available.has(serial.toUpperCase()));
  });
  const pickScansComplete = (order: Order) => {
    const locationIds = pickScanLocationIds(order);
    return Boolean(pickSerialsComplete(order) && order.pickDestinationId && locationIds.length > 0
      && locationIds.every((locationId) => Boolean(pickLocationScans[pickScanKey(order.id, locationId)]?.trim())));
  };
  const orderStatusLabel = (order: Order) => {
    if (order.status === 'cancelled') return t('cancelledStatus');
    if (order.status === 'backordered') return t('backorderedStatus');
    if (order.status === 'partially_picked') return t('partiallyPickedStatus');
    if (order.status === 'picked') return t('pickedStatus');
    if (order.status === 'partially_shipped') return t('partiallyShippedStatus');
    if (order.status === 'shipped') return t('shippedStatus');
    return t('reservedStatus');
  };
  const loadPickAssignees = async (targetWarehouseId: string) => {
    if (Object.hasOwn(pickAssignees, targetWarehouseId) || loadingAssignees.includes(targetWarehouseId)) return;
    setLoadingAssignees((previous) => [...previous, targetWarehouseId]);
    setAssigneeLoadErrors((previous) => ({ ...previous, [targetWarehouseId]: '' }));
    try {
      const users = await get<PickAssignee[]>(`/warehouses/${encodeURIComponent(targetWarehouseId)}/pick-assignees`);
      setPickAssignees((previous) => ({ ...previous, [targetWarehouseId]: users }));
    } catch (issue) {
      setAssigneeLoadErrors((previous) => ({ ...previous, [targetWarehouseId]: issue instanceof Error ? issue.message : t('pickAssigneesUnavailable') }));
    } finally {
      setLoadingAssignees((previous) => previous.filter((id) => id !== targetWarehouseId));
    }
  };
  const assignPickTask = async (order: Order, assignedUserId: string) => {
    if (!order.pickTask) return;
    setBusyOrder(order.id);
    try {
      await onAction(() => patch(`/orders/${encodeURIComponent(order.id)}/pick-task`, {
        assignedUserId: assignedUserId || null, expectedVersion: order.pickTask!.version,
      }), t('pickTaskAssignmentSaved'));
    } finally { setBusyOrder(''); }
  };
  const pick = async (order: Order) => {
    const lines = order.lines.map((line) => ({
      lineId: line.id,
      quantity: pickQuantities[line.id] ?? String(defaultPickQuantity(line)),
      ...(line.trackingMode === 'serial' ? { serialNumbers: parseSerialList(pickSerials[line.id] ?? '') } : {}),
    })).filter((line) => Number(line.quantity) > 0);
    const locationIds = pickScanLocationIds(order);
    if (lines.length === 0 || !pickScansComplete(order)) return;
    const locationScans = locationIds.map((locationId) => ({
      locationId, locationScanCode: (pickLocationScans[pickScanKey(order.id, locationId)] ?? '').trim(),
    }));
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => post('/orders/' + order.id + '/pick', { lines, locationScans }), t('pickSaved'));
      if (saved) {
        setPickQuantities((previous) => {
          const next = { ...previous };
          for (const line of order.lines) delete next[line.id];
          return next;
        });
        setPickSerials((previous) => {
          const next = { ...previous };
          for (const line of order.lines) delete next[line.id];
          return next;
        });
        setPickLocationScans((previous) => {
          const next = { ...previous };
          for (const locationId of locationIds) delete next[pickScanKey(order.id, locationId)];
          return next;
        });
      }
    } finally { setBusyOrder(''); }
  };
  const packagesForOrder = (order: Order) => order.packages ?? [];
  const packageDraftFor = (order: Order) => packageDrafts[order.id] ?? {
    packageCode: `${order.orderNumber}-P${packagesForOrder(order).length + 1}`,
    lines: {},
  };
  const packageLineDraftFor = (order: Order, lineId: string) => packageDraftFor(order).lines[lineId] ?? { quantity: '', serialNumbers: '' };
  const updatePackageDraft = (order: Order, patch: { packageCode?: string; lineId?: string; line?: Partial<{ quantity: string; serialNumbers: string }> }) => {
    setPackageDrafts((previous) => {
      const current = previous[order.id] ?? { packageCode: `${order.orderNumber}-P${packagesForOrder(order).length + 1}`, lines: {} };
      return {
        ...previous,
        [order.id]: {
          ...current,
          ...(patch.packageCode === undefined ? {} : { packageCode: patch.packageCode }),
          ...(patch.lineId === undefined ? {} : { lines: { ...current.lines, [patch.lineId]: { ...(current.lines[patch.lineId] ?? { quantity: '', serialNumbers: '' }), ...patch.line } } }),
        },
      };
    });
  };
  const pack = async (event: FormEvent, order: Order) => {
    event.preventDefault();
    const draft = packageDraftFor(order);
    const lines = order.lines.map((line) => {
      const lineDraft = draft.lines[line.id];
      if (!lineDraft || !lineDraft.quantity || Number(lineDraft.quantity) <= 0) return null;
      return {
        lineId: line.id,
        quantity: lineDraft.quantity,
        ...(line.trackingMode === 'serial' ? { serialNumbers: parseSerialList(lineDraft.serialNumbers) } : {}),
      };
    }).filter((line): line is NonNullable<typeof line> => line !== null);
    if (lines.length === 0) return;
    const payload = { packageCode: draft.packageCode, lines };
    const requestId = `${order.id}:${JSON.stringify(payload)}`;
    const key = packageKeys.current.get(requestId) ?? crypto.randomUUID();
    packageKeys.current.set(requestId, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/packages`, payload, key), t('packageCreated'));
      if (saved) {
        packageKeys.current.delete(requestId);
        setPackageDrafts((previous) => { const next = { ...previous }; delete next[order.id]; return next; });
        setSelectedPackages((previous) => { const next = { ...previous }; delete next[order.id]; return next; });
      }
    } finally { setBusyOrder(''); }
  };
  const packageIdsToShip = (order: Order) => {
    const packedIds = new Set(packagesForOrder(order).filter((item) => item.status === 'packed').map((item) => item.id));
    return (selectedPackages[order.id] ?? []).filter((id) => packedIds.has(id));
  };
  const ship = async (order: Order) => {
    const packageIds = packageIdsToShip(order);
    if (packageIds.length === 0) return;
    const requestId = `${order.id}:${[...packageIds].sort().join(',')}`;
    const key = shipKeys.current.get(requestId) ?? crypto.randomUUID();
    shipKeys.current.set(requestId, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/ship`, { packageIds }, key), t('successShip'));
      if (saved) {
        shipKeys.current.delete(requestId);
        setSelectedPackages((previous) => ({ ...previous, [order.id]: (previous[order.id] ?? packageIds).filter((id) => !packageIds.includes(id)) }));
      }
    } finally { setBusyOrder(''); }
  };
  const voidPackage = async (order: Order, packageId: string) => {
    const reason = (voidReasons[packageId] ?? '').trim();
    if (reason.length < 3) return;
    const requestId = `${order.id}:${packageId}:${reason}`;
    const key = voidPackageKeys.current.get(requestId) ?? crypto.randomUUID();
    voidPackageKeys.current.set(requestId, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/packages/${encodeURIComponent(packageId)}/void`, { reason }, key), t('packageVoided'));
      if (saved) {
        voidPackageKeys.current.delete(requestId);
        setVoidReasons((previous) => ({ ...previous, [packageId]: '' }));
      }
    } finally { setBusyOrder(''); }
  };
  const cancel = async (order: Order) => {
    const key = cancelKeys.current.get(order.id) ?? crypto.randomUUID();
    cancelKeys.current.set(order.id, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/cancel`, {}, key), t('orderCancelled'));
      if (saved) cancelKeys.current.delete(order.id);
    } finally { setBusyOrder(''); }
  };
  const reserveBackorder = async (order: Order) => {
    const key = backorderKeys.current.get(order.id) ?? crypto.randomUUID();
    backorderKeys.current.set(order.id, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/backorders/reserve`, {}, key), t('backorderChecked'));
      if (saved) backorderKeys.current.delete(order.id);
    } finally { setBusyOrder(''); }
  };
  const updateReturnDraft = (key: string, patch: Partial<{ quantity: string; locationId: string; locationScanCode: string; barcode: string; reason: string; serialNumbers: string }>) => {
    const orderId = key.slice(0, key.indexOf(':'));
    const order = snapshot.orders.find((candidate) => candidate.id === orderId);
    const firstReceivingLocation = snapshot.locations.find((location) => location.warehouseId === order?.warehouseId && location.kind === 'receiving')?.id ?? '';
    setReturnDrafts((previous) => ({
      ...previous,
      [key]: { quantity: '', locationId: firstReceivingLocation, locationScanCode: '', barcode: '', reason: '', serialNumbers: '', ...previous[key], ...patch },
    }));
  };
  const receiveReturn = async (event: FormEvent, order: Order, line: Order['lines'][number], lot: Order['lines'][number]['returnLots'][number]) => {
    event.preventDefault();
    const formKey = `${order.id}:${line.id}:${lot.lotId}`;
    const firstReceivingLocation = snapshot.locations.find((location) => location.warehouseId === order.warehouseId && location.kind === 'receiving')?.id ?? '';
    const draft = returnDrafts[formKey] ?? { quantity: '', locationId: firstReceivingLocation, locationScanCode: '', barcode: '', reason: '', serialNumbers: '' };
    const payload = {
      lineId: line.id, lotId: lot.lotId, locationId: draft.locationId,
      locationScanCode: draft.locationScanCode.trim(), quantity: draft.quantity, reason: draft.reason.trim(),
      ...((line.barcodes?.length ?? (line.barcode ? 1 : 0)) > 0 ? { barcode: draft.barcode.trim() } : {}),
      ...(line.trackingMode === 'serial' ? { serialNumbers: parseSerialList(draft.serialNumbers) } : {}),
    };
    const requestKey = `${formKey}:${JSON.stringify(payload)}`;
    const key = returnKeys.current.get(requestKey) ?? crypto.randomUUID();
    returnKeys.current.set(requestKey, key);
    setBusyOrder(order.id);
    try {
      const saved = await onAction(() => postWithIdempotency(`/orders/${encodeURIComponent(order.id)}/returns`, payload, key), t('returnReceived'));
      if (saved) {
        returnKeys.current.delete(requestKey);
        setReturnDrafts((previous) => ({ ...previous, [formKey]: { quantity: '', locationId: '', locationScanCode: '', barcode: '', reason: '', serialNumbers: '' } }));
      }
    } finally { setBusyOrder(''); }
  };
  return <>
    <PageHeading eyebrow="FULFILLMENT · OUTBOUND" title={t('ordersTitle')} subtitle={t('ordersSubtitle')} />
    {editableWarehouses.length > 0 && <section className="panel order-create-panel"><div className="order-form-intro"><span className="large-operation-icon order-plus">＋</span><div><h2>{t('createOrder')}</h2><p>{t('placeOrder')}</p></div></div><form className="order-form" onSubmit={submitOrder}>
      <div className="form-grid order-form-header">
        <label>{t('customer')}<select value={customerId} onChange={(event) => setCustomerId(event.target.value)} required><option value="">{t('selectCustomer')}</option>{snapshot.customers.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}{item.city ? ` · ${item.city}` : ''}</option>)}</select></label>
        <label>{t('warehouse')}<select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} required>{editableWarehouses.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
      </div>
      <div className="order-lines-editor">
        {orderLines.map((line, index) => <div className="form-grid order-entry-row" key={line.id}>
          <label>{t('productLine')} {index + 1}<select value={line.sku} onChange={(event) => updateOrderLine(line.id, { sku: event.target.value })} required>
            <option value="">{t('selectProduct')}</option>{snapshot.products.map((item) => <option key={item.id} value={item.sku}>{item.sku} · {item.name}</option>)}
          </select></label>
          <label>{t('quantity')}<input type="number" min={trackingModeForOrderSku(line.sku) === 'serial' ? '1' : '0.001'} step={trackingModeForOrderSku(line.sku) === 'serial' ? '1' : '0.001'} value={line.quantity} onChange={(event) => updateOrderLine(line.id, { quantity: event.target.value })} placeholder="0.000" required /></label>
          <button className="text-button order-line-remove" type="button" aria-label={`${t('removeOrderLine')} ${index + 1}`} disabled={orderLines.length <= 1} onClick={() => removeOrderLine(line.id)}>{t('removeOrderLine')}</button>
        </div>)}
        <button className="button button-secondary small-button order-add-line" type="button" disabled={orderLines.length >= 20} onClick={addOrderLine}>{t('addOrderLine')}<span>＋</span></button>
      </div>
      <div className="order-form-footer">
        <label className="backorder-option"><input type="checkbox" checked={allowBackorder} onChange={(event) => setAllowBackorder(event.target.checked)} /><span><strong>{t('allowBackorder')}</strong><small>{t('allowBackorderHint')}</small></span></label>
        <button className="button button-primary form-submit" type="submit" disabled={snapshot.products.length === 0}>{t('placeOrder')}<span>→</span></button>
      </div>
    </form></section>}
    {snapshot.customers.every((item) => !item.active) && <section className="panel customer-empty-order"><p>{t('noActiveCustomers')}</p><button className="button button-secondary" type="button" onClick={onManageCustomers}>{t('goToCustomers')}</button></section>}
    <div className="orders-heading"><div><h2>{t('allOrders')}</h2><p>{snapshot.orders.length} {t('allOrdersCount')}</p></div><div className="order-filter" role="group" aria-label={t('allOrders')}><button className={filter === 'all' ? 'filter-active' : ''} onClick={() => setFilter('all')}>{t('allOrders')} <b>{snapshot.orders.length}</b></button><button className={filter === 'open' ? 'filter-active' : ''} onClick={() => setFilter('open')}>{t('openOrdersTab')} <b>{snapshot.dashboard.openOrderCount}</b></button><button className={filter === 'shipped' ? 'filter-active' : ''} onClick={() => setFilter('shipped')}>{t('shippedOrdersTab')}</button></div></div>
    <section className="order-list">{visibleOrders.map((order) => {
      const hasUnpicked = order.lines.some((line) => quantityToPick(line) > 0);
      const hasPickedToShip = order.lines.some((line) => Number(line.shippable) > 0);
      const task = order.pickTask;
      const pickAssigneeList = pickAssignees[order.warehouseId] ?? [];
      const canWorkPickTask = !task?.assignedUserId || task.assignedUserId === currentUser?.id;
      const pickTaskStatusLabel = task ? t(`pickTask_${task.status}` as MessageKey) : '';
      const receivingLocations = snapshot.locations.filter((location) => location.warehouseId === order.warehouseId && location.kind === 'receiving');
      const orderPackages = packagesForOrder(order);
      const packableLines = order.lines.filter((line) => Number(line.packable ?? 0) > 0);
      const selectedPackageIds = packageIdsToShip(order);
      return <article className="panel order-card" key={order.id}>
        <div className="order-card-top"><div className="order-card-id"><span className="order-doc-icon"><svg viewBox="0 0 24 24"><path d="M7 3h10l3 4v14H4V3h3Zm0 0v5h10V3M8 13h8m-8 4h6"/></svg></span><div><strong>{order.orderNumber}</strong><small>{order.customerName} · {order.warehouseCode} · {formatTime(order.createdAt, locale)}</small></div></div><span className={'status-badge ' + order.status}>{orderStatusLabel(order)}</span></div>
        {task && <div className="pick-task-summary"><div><strong>{t('pickTask')}</strong><span className={`pick-task-state ${task.status}`}>{pickTaskStatusLabel}</span></div><small>{task.assignedUserName ? `${t('pickAssignedTo')}: ${task.assignedUserName}` : t('pickTaskUnassigned')}</small>
          {canAssignPickTasks && !['completed', 'cancelled'].includes(task.status) && canEditWarehouse(warehouses, order.warehouseId) && <label className="pick-task-assign">{t('pickAssignPicker')}<select value={task.assignedUserId ?? ''} disabled={busyOrder === order.id || loadingAssignees.includes(order.warehouseId)} onFocus={() => void loadPickAssignees(order.warehouseId)} onChange={(event) => void assignPickTask(order, event.target.value)}>
            <option value="">{t('pickTaskUnassigned')}</option>
            {task.assignedUserId && !pickAssigneeList.some((user) => user.id === task.assignedUserId) && <option value={task.assignedUserId}>{task.assignedUserName ?? t('pickAssigneeInactive')}</option>}
            {pickAssigneeList.map((user) => <option key={user.id} value={user.id}>{user.displayName}</option>)}
          </select>{loadingAssignees.includes(order.warehouseId) && <small>{t('loading')}</small>}{assigneeLoadErrors[order.warehouseId] && <small className="form-error">{assigneeLoadErrors[order.warehouseId]}</small>}</label>}
        </div>}
        <div className="order-line-items">{order.lines.map((line) => <div className="order-line" key={line.id}>
          <span className="mini-product">{line.sku.slice(0, 2)}</span><span className="order-line-name"><strong>{line.name}</strong><small>{line.sku}{line.lots.length ? ` · ${line.lots.map((lot) => `${lot.lotCode}${lot.expiryDate ? ` (${lot.expiryDate})` : ''}`).join(', ')}` : ''}{line.returnLots.some((lot) => Number(lot.returned) > 0) ? ` · ${line.returnLots.filter((lot) => Number(lot.returned) > 0).map((lot) => `${lot.lotCode}: ${t('returnedQuantity')} ${formatIntegerQuantity(lot.returned, locale)}`).join(', ')}` : ''}</small></span>
          <span className="order-line-qty">{formatIntegerQuantity(line.requested, locale)} {t('requestedLabel')}{Number(line.backordered) > 0 && <small className="backordered-quantity">{formatIntegerQuantity(line.backordered, locale)} {t('backorderedLabel')}</small>}</span>
          <span className="order-line-reserved">{formatIntegerQuantity(line.reserved, locale)} {t('reservedLabel')}</span>
          <span className="order-line-picked">{formatIntegerQuantity(line.picked, locale)} {t('pickedLabel')}</span>
          <span className="order-line-shipped">{formatIntegerQuantity(line.shipped, locale)} {t('shippedLabel')}</span>
        </div>)}</div>
        <div className="order-financial-summary">
          {order.financialsConfigured
            ? <><span>{t('netAmount')}: {formatMoney(order.netMinor, order.currencyCode)} · {t('taxAmount')}: {formatMoney(order.taxMinor, order.currencyCode)} · <strong>{t('grossAmount')}: {formatMoney(order.grossMinor, order.currencyCode)}</strong></span><small>{t('pricingEstimate')}</small></>
            : <span>{t('pricingNotConfigured')}</span>}
        </div>
        <OrderConfirmation order={order} locale={locale} editable={canFulfill && canEditWarehouse(warehouses,order.warehouseId)}/>
        {order.status !== 'cancelled' && <details className="order-pricing">
          <summary>{t('pricingBreakdown')}</summary>
          <p>{t('pricingScope')}</p>
          {order.lines.map(line => line.taxProfile && <p key={line.id} className="tax-profile-evidence">
            <strong>{line.sku}</strong> · {line.taxProfile.jurisdiction} · {line.taxRateBps! / 100} % · {line.taxProfile.source} · {t('taxVersion')} {line.taxProfile.version}
          </p>)}
          {(['requested', 'shipped', 'returned', 'retained'] as const).map(basis => {
            if ((basis === 'returned' || basis === 'retained') && !hasReceivedReturns(order)) return null;
            const preview = orderPricing(order, basis);
            const title = t(({ requested: 'pricingOrdered', shipped: 'pricingShipped',
              returned: 'pricingReturned', retained: 'pricingRetained' } as const)[basis]);
            if (!preview) return <p key={basis}><strong>{title}</strong> · {basis === 'shipped' && order.lines.every(line => Number(line.shipped) === 0)
              ? t('pricingNoShipment') : t('pricingNotConfigured')}</p>;
            const money = (minor: number) => formatMoney(minor, preview.currency);
            return <section key={basis}>
              <header><strong>{title}</strong>
                <button type="button" className="text-button" aria-label={title + ' CSV'} onClick={() =>
                  saveCsv(pricingCsv(preview), 'squirrel-' + order.orderNumber + '-' + basis + '.csv')}>CSV ↓</button>
              </header>
              <div className="pricing-scroll"><table aria-label={title}>
                <thead><tr><th>{t('taxRatePercent')}</th><th>{t('netAmount')}</th><th>{t('taxAmount')}</th><th>{t('grossAmount')}</th></tr></thead>
                <tbody>{preview.groups.map(group => <tr key={group.rate}>
                  <th scope="row">{(group.rate / 100).toLocaleString(intlLocale(locale))} %</th>
                  <td>{money(group.netMinor)}</td><td>{money(group.taxMinor)}</td><td>{money(group.grossMinor)}</td>
                </tr>)}</tbody>
                <tfoot><tr><th scope="row">{t('pricingTotal')}</th><td>{money(preview.total.netMinor)}</td>
                  <td>{money(preview.total.taxMinor)}</td><td>{money(preview.total.grossMinor)}</td></tr></tfoot>
              </table></div>
            </section>;
          })}
        </details>}
        {canFulfill && !['cancelled', 'shipped'].includes(order.status) && canEditWarehouse(warehouses, order.warehouseId) && order.lines.some((line) => Number(line.backordered) > 0) && <div className="fulfillment-control order-backorder-control">
          <div className="fulfillment-control-heading"><strong>{t('backorderedStatus')}</strong><small>{t('backorderNote')}</small></div>
          <button className="button button-secondary small-button" type="button" disabled={busyOrder === order.id} onClick={() => void reserveBackorder(order)}>{busyOrder === order.id ? '…' : t('reserveBackorder')}<span>→</span></button>
        </div>}
        {canFulfill && canEditWarehouse(warehouses, order.warehouseId) && order.lines.some((line) => line.returnLots.some((lot) => Number(lot.returnable) > 0 && (line.trackingMode !== 'serial' || lot.serialNumbers.length > 0))) && <div className="fulfillment-control customer-return-control">
          <div className="fulfillment-control-heading"><strong>{t('customerReturns')}</strong><small>{t('customerReturnsNote')}</small></div>
          {order.lines.flatMap((line) => line.returnLots.filter((lot) => Number(lot.returnable) > 0 && (line.trackingMode !== 'serial' || lot.serialNumbers.length > 0)).map((lot) => {
            const formKey = `${order.id}:${line.id}:${lot.lotId}`;
            const draft = returnDrafts[formKey] ?? { quantity: '', locationId: receivingLocations[0]?.id ?? '', locationScanCode: '', barcode: '', reason: '', serialNumbers: '' };
            return <form className="customer-return-form" key={formKey} onSubmit={(event) => void receiveReturn(event, order, line, lot)}>
              <div className="customer-return-lot"><strong>{line.sku} · {lot.lotCode}</strong><small>{t('returnableQuantity')}: {formatIntegerQuantity(lot.returnable, locale)}{lot.expiryDate ? ` · ${lot.expiryDate}` : ''}{line.trackingMode === 'serial' ? ` · ${t('returnableSerialNumbers')}: ${lot.serialNumbers.join(', ')}` : ''}</small></div>
              <div className="split-fields"><label>{t('quantity')}<input type="number" min={line.trackingMode === 'serial' ? '1' : '0.001'} max={Number(lot.returnable)} step={line.trackingMode === 'serial' ? '1' : '0.001'} value={draft.quantity} onChange={(event) => updateReturnDraft(formKey, { quantity: event.target.value })} readOnly={line.trackingMode === 'serial'} required /></label>
                <label>{t('returnReceivingLocation')}<select value={draft.locationId} onChange={(event) => updateReturnDraft(formKey, { locationId: event.target.value, locationScanCode: '' })} required><option value="">{t('selectLocation')}</option>{receivingLocations.map((location) => <option key={location.id} value={location.id}>{location.warehouseCode} · {location.path}</option>)}</select></label></div>
              {line.trackingMode === 'serial' && <label className="serial-list-field">{t('serialNumbers')}<textarea value={draft.serialNumbers} onChange={(event) => { const serialNumbers = event.target.value; const count = parseSerialList(serialNumbers).length; updateReturnDraft(formKey, { serialNumbers, quantity: count > 0 ? String(count) : '' }); }} rows={3} maxLength={120_000} placeholder={t('serialNumbersHint')} required /></label>}
              <div className="split-fields"><CameraScanInput label={t('locationScan')} value={draft.locationScanCode} onChange={(locationScanCode) => updateReturnDraft(formKey, { locationScanCode })} maxLength={80} t={t} required />
                {(line.barcodes?.length ?? (line.barcode ? 1 : 0)) > 0 && <CameraScanInput label={t('productBarcodeScan')} value={draft.barcode} onChange={(barcode) => updateReturnDraft(formKey, { barcode })} maxLength={120} t={t} required />}</div>
              <label>{t('returnReason')}<input value={draft.reason} onChange={(event) => updateReturnDraft(formKey, { reason: event.target.value })} minLength={3} maxLength={240} required /></label>
              <button className="button button-secondary small-button" type="submit" disabled={busyOrder === order.id || receivingLocations.length === 0}>{busyOrder === order.id ? '…' : t('receiveReturn')}<span>→</span></button>
            </form>;
          }))}
          {receivingLocations.length === 0 && <small>{t('returnReceivingLocationMissing')}</small>}
        </div>}
        {canFulfill && order.status !== 'cancelled' && canEditWarehouse(warehouses, order.warehouseId) && hasUnpicked && <div className="fulfillment-control">
          <div className="fulfillment-control-heading"><strong>{t('pickStock')}</strong><small>{t('pickSubtitle')}</small></div>
          {order.lines.filter((line) => quantityToPick(line) > 0).map((line) => <div className="serial-pick-line" key={line.id}>
            <PickMarkers inventory={snapshot.inventory} sku={line.sku} site={order.warehouseId} lots={line.lots.map(l=>l.lotCode)} locale={locale}/>
            <label className="fulfillment-quantity"><span>{line.sku}<small>{t('toPick')}: {formatIntegerQuantity(String(quantityToPick(line)), locale)}</small></span><input type="number" min="0" max={line.trackingMode === 'serial' ? Math.min(quantityToPick(line), 1000) : quantityToPick(line)} step={line.trackingMode === 'serial' ? '1' : '0.001'} value={pickQuantities[line.id] ?? String(defaultPickQuantity(line))} onChange={(event) => {
              setPickQuantities((previous) => ({ ...previous, [line.id]: event.target.value }));
              setPickLocationScans((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${order.id}:`))));
            }} /></label>
            {line.trackingMode === 'serial' && <div className="serial-pick-entry">
              <label className="serial-list-field">{t('serialNumbers')}<textarea value={pickSerials[line.id] ?? ''} onChange={(event) => {
                setPickSerials((previous) => ({ ...previous, [line.id]: event.target.value }));
                setPickLocationScans((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${order.id}:`))));
              }} rows={2} maxLength={120_000} placeholder={t('serialNumbersHint')} required={Number(pickQuantities[line.id] ?? quantityToPick(line)) > 0} /></label>
              <details><summary>{t('trackingSerial')} · {line.pickSources.reduce((sum, source) => sum + source.serialNumbers.length, 0)}</summary><small>{line.pickSources.flatMap((source) => source.serialNumbers).join(', ')}</small></details>
            </div>}
          </div>)}
          <div className="pick-location-scans">{pickScanLocationIds(order).map((locationId) => {
            const location = snapshot.locations.find((item) => item.id === locationId);
            const scanKey = pickScanKey(order.id, locationId);
            const isDestination = locationId === order.pickDestinationId;
            return <CameraScanInput key={locationId} label={isDestination ? t('locationScan') : t('sourceLocationScan')} description={`${location?.warehouseCode} · ${location?.path ?? location?.code ?? locationId}`} value={pickLocationScans[scanKey] ?? ''} onChange={(value) => setPickLocationScans((previous) => ({ ...previous, [scanKey]: value }))} maxLength={80} t={t} required />;
          })}</div>
          {task?.assignedUserId && !canWorkPickTask && <small className="pick-task-blocked">{t('pickAssignedToOther')}</small>}
          <button className="button button-secondary small-button" type="button" disabled={busyOrder === order.id || !pickScansComplete(order) || !canWorkPickTask} onClick={() => void pick(order)}>{busyOrder === order.id ? '…' : t('confirmPick')}<span>→</span></button>
        </div>}
        {canFulfill && canEditWarehouse(warehouses, order.warehouseId) && (hasPickedToShip || orderPackages.length > 0) && <section className="fulfillment-control order-packing-control">
          <div className="fulfillment-control-heading"><strong>{t('packingTitle')}</strong><small>{t('packingSubtitle')}</small></div>
          {packableLines.length > 0 && order.status !== 'cancelled' && <form className="order-package-form" onSubmit={(event) => void pack(event, order)}>
            <label>{t('packageCode')}<input value={packageDraftFor(order).packageCode} onChange={(event) => updatePackageDraft(order, { packageCode: event.target.value })} maxLength={120} required /></label>
            <div className="order-package-lines">{packableLines.map((line) => {
              const draft = packageLineDraftFor(order, line.id);
              return <div className="order-package-line" key={line.id}>
                <label>{line.sku}<small>{t('packagePackable')}: {formatIntegerQuantity(line.packable ?? '0', locale)}</small><input type="number" min="0" max={line.trackingMode === 'serial' ? Math.min(Number(line.packable ?? 0), 1000) : Number(line.packable ?? 0)} step={line.trackingMode === 'serial' ? '1' : '0.001'} value={draft.quantity} readOnly={line.trackingMode === 'serial'} onChange={(event) => updatePackageDraft(order, { lineId: line.id, line: { quantity: event.target.value } })} /></label>
                {line.trackingMode === 'serial' && <div className="order-package-serials"><label>{t('serialNumbers')}<textarea value={draft.serialNumbers} onChange={(event) => {
                  const serialNumbers = event.target.value;
                  const count = parseSerialList(serialNumbers).length;
                  updatePackageDraft(order, { lineId: line.id, line: { serialNumbers, quantity: count > 0 ? String(count) : '' } });
                }} rows={2} maxLength={120_000} placeholder={t('serialNumbersHint')} required={Number(draft.quantity) > 0} /></label>
                  <details><summary>{t('packageAvailableSerials')} · {(line.packableSerialNumbers ?? []).length}</summary><small>{(line.packableSerialNumbers ?? []).join(', ')}</small></details>
                </div>}
              </div>;
            })}</div>
            <button className="button button-secondary small-button" type="submit" disabled={busyOrder === order.id}>{busyOrder === order.id ? '…' : t('createPackage')}<span>＋</span></button>
          </form>}
          <div className="order-package-list">
            <h3>{t('packageList')}</h3>
            {orderPackages.map((packageItem) => <article className={`order-package-card package-${packageItem.status}`} key={packageItem.id}>
              <div className="order-package-top"><div><strong>{packageItem.code}</strong><span className={`package-status package-status-${packageItem.status}`}>{t(`packageStatus_${packageItem.status}` as MessageKey)}</span><small>{formatTime(packageItem.createdAt, locale)}</small></div>
                {packageItem.status === 'packed' && <label className="package-select"><input type="checkbox" aria-label={`${t('selectPackage')} ${packageItem.code}`} checked={selectedPackageIds.includes(packageItem.id)} onChange={(event) => {
                  const next = new Set(packageIdsToShip(order));
                  if (event.target.checked) next.add(packageItem.id); else next.delete(packageItem.id);
                  setSelectedPackages((previous) => ({ ...previous, [order.id]: [...next] }));
                }} /><span>{t('selectPackage')}</span></label>}
              </div>
              <ul>{packageItem.lines.map((line) => <li key={line.lineId}><strong>{line.sku}</strong> · {formatIntegerQuantity(line.quantity, locale)}{line.serialNumbers.length > 0 && <small>{t('serialNumbers')}: {line.serialNumbers.join(', ')}</small>}</li>)}</ul>
              {packageItem.status === 'void' && packageItem.voidReason && <small className="package-void-reason">{t('packageVoidReason')}: {packageItem.voidReason}</small>}
              {packageItem.status === 'packed' && <div className="package-void-control"><label>{t('packageVoidReason')}<input value={voidReasons[packageItem.id] ?? ''} onChange={(event) => setVoidReasons((previous) => ({ ...previous, [packageItem.id]: event.target.value }))} minLength={3} maxLength={240} /></label><button className="text-button" type="button" disabled={busyOrder === order.id || (voidReasons[packageItem.id] ?? '').trim().length < 3} onClick={() => void voidPackage(order, packageItem.id)}>{t('voidPackage')}</button></div>}
            </article>)}
            {orderPackages.length === 0 && <p className="package-empty">{t('packageEmpty')}</p>}
          </div>
          {selectedPackageIds.length > 0 && <button className="button button-primary small-button" type="button" disabled={busyOrder === order.id} onClick={() => void ship(order)}>{busyOrder === order.id ? '…' : `${t('shipSelectedPackages')} · ${selectedPackageIds.length}`}<span>→</span></button>}
        </section>}
        {canFulfill && ['reserved', 'backordered'].includes(order.status) && canEditWarehouse(warehouses, order.warehouseId) && <div className="fulfillment-control order-cancel-control">
          <div className="fulfillment-control-heading"><strong>{t('cancelOrder')}</strong><small>{t('cancelOrderNote')}</small></div>
          <button className="button button-secondary small-button" type="button" disabled={busyOrder === order.id} onClick={() => void cancel(order)}>{busyOrder === order.id ? '…' : t('cancelOrder')}</button>
        </div>}
      </article>;
    })}{visibleOrders.length === 0 && <div className="panel empty-orders">{t('noOrders')}</div>}</section>
  </>;
}
function ActivityPage({ movements, t, locale }: { movements: Movement[]; t: (key: MessageKey) => string; locale: Locale }) {
  const rows = movements;
  const kindLabel = (kind: string) => kind === 'receipt' ? t('typeReceipt') : kind === 'transfer' ? t('typeTransfer') : kind === 'shipment' ? t('typeShipment') : kind === 'count_adjustment' ? t('typeCount') : t('typeOpening');
  return <>
    <PageHeading eyebrow={t('activityEyebrow')} title={t('activityTitle')} subtitle={t('activitySubtitle')} action={<button className="button button-secondary" onClick={() => downloadCsv(rows)}><svg viewBox="0 0 24 24"><path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 16v4h16v-4"/></svg>{t('exportCsv')}</button>} />
    <section className="panel activity-panel"><div className="activity-toolbar"><div className="activity-count"><span className="activity-pulse"/> {rows.length} {t(rows.length === 1 ? 'movementRecordOne' : 'movementRecordMany')}</div><span className="activity-period">{t('activityNewestFirst')}</span></div><div className="table-scroll"><table><thead><tr><th>{t('movement')}</th><th>{t('product')}</th><th>{t('lot')}</th><th>{t('quantity')}</th><th>{t('from')}</th><th>{t('to')}</th><th>{t('reference')}</th><th>{t('actor')}</th><th>{t('when')}</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><span className={`activity-kind ${row.kind}`}>{kindLabel(row.kind)}</span></td><td><div className="plain-product"><strong>{row.productName}</strong><small>{row.sku}</small></div></td><td>{row.lotCode ?? '—'}{row.expiryDate ? <small className="movement-expiry">{row.expiryDate}</small> : null}</td><td className="number-cell">{formatIntegerQuantity(row.quantity, locale)}</td><td>{movementEndpoint(row.source, row.sourceWarehouseCode)}</td><td>{movementEndpoint(row.destination, row.destinationWarehouseCode)}</td><td><span className="reference-code">{row.reference ?? '—'}</span></td><td>{row.actorName}</td><td>{formatTime(row.createdAt, locale)}</td></tr>)}{rows.length === 0 && <tr><td colSpan={9} className="empty-row">{t('noData')}</td></tr>}</tbody></table></div></section>
    <div className="audit-note"><span>⌁</span><p><strong>{t('ledgerIntegrity')}</strong> {t('ledgerIntegrityNote')}</p></div>
  </>;
}

function ReportsPage({ warehouses, t, locale, canValue }: { warehouses: Warehouse[]; t: (key: MessageKey) => string; locale: Locale; canValue:boolean }) {
  const [selectedReport, setSelectedReport] = useState<'movements' | 'capacity' | 'recall' | 'sales' | 'valuation'>('movements');
  return <>
    <nav className="report-tabs" aria-label={t('reportsViewsLabel')}>
      <button type="button" aria-pressed={selectedReport === 'movements'} onClick={() => setSelectedReport('movements')}>{t('reportsMovementsTab')}</button>
      <button type="button" aria-pressed={selectedReport === 'sales'} onClick={() => setSelectedReport('sales')}>{t('salesTitle')}</button>
      {canValue && <button type="button" aria-pressed={selectedReport === 'valuation'} onClick={() => setSelectedReport('valuation')}>{t('valuationTitle')}</button>}
      <button type="button" aria-pressed={selectedReport === 'capacity'} onClick={() => setSelectedReport('capacity')}>{t('reportsCapacityTab')}</button>
      <button type="button" aria-pressed={selectedReport === 'recall'} onClick={() => setSelectedReport('recall')}>{t('reportsRecallTraceTab')}</button>
    </nav>
    {selectedReport === 'movements'
      ? <MovementReportsPage warehouses={warehouses} t={t} locale={locale} />
      : selectedReport === 'sales' ? <SalesReportPage warehouses={warehouses} t={t} locale={locale} />
      : selectedReport === 'valuation' && canValue ? <ValuationPage warehouses={warehouses} t={t} locale={locale} />
      : selectedReport === 'capacity'
        ? <CapacityUtilizationPage warehouses={warehouses} t={t} locale={locale} />
        : <RecallTracePage t={t} locale={locale} />}
  </>;
}

type RecallTraceSearch = { mode: 'lot'; sku: string; lotCode: string } | { mode: 'serial'; serialNumber: string; sku?: string };

function recallTraceUrl(search: RecallTraceSearch, cursor?: string): string {
  const params = new URLSearchParams();
  if (search.mode === 'serial') {
    params.set('serialNumber', search.serialNumber);
    if (search.sku) params.set('sku', search.sku);
  }
  else { params.set('sku', search.sku); params.set('lotCode', search.lotCode); }
  params.set('limit', '50');
  if (cursor) params.set('cursor', cursor);
  return `/reports/recall-trace?${params.toString()}`;
}

function RecallTracePage({ t, locale }: { t: (key: MessageKey) => string; locale: Locale }) {
  const [mode, setMode] = useState<'lot' | 'serial'>('lot');
  const [sku, setSku] = useState('');
  const [lotCode, setLotCode] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [search, setSearch] = useState<RecallTraceSearch | null>(null);
  const [trace, setTrace] = useState<RecallTrace | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(0);
  const invalidateRequests = () => {
    requestId.current += 1;
    setLoading(false);
    setLoadingMore(false);
  };

  const submitSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextSearch: RecallTraceSearch = mode === 'serial'
      ? { mode, serialNumber: serialNumber.trim(), ...(sku.trim() ? { sku: sku.trim() } : {}) }
      : { mode, sku: sku.trim(), lotCode: lotCode.trim() };
    const selectorValues = nextSearch.mode === 'serial'
      ? [nextSearch.serialNumber, ...(nextSearch.sku ? [nextSearch.sku] : [])]
      : [nextSearch.sku, nextSearch.lotCode];
    if (selectorValues.some((value) => /[\u0000-\u001f\u007f]/.test(value))) {
      invalidateRequests();
      setError(t('recallTraceInvalidCharacters'));
      setTrace(null);
      setSearch(null);
      return;
    }
    if ((nextSearch.mode === 'serial' && !nextSearch.serialNumber)
      || (nextSearch.mode === 'lot' && (!nextSearch.sku || !nextSearch.lotCode))) {
      invalidateRequests();
      setError(t('recallTraceRequired'));
      setTrace(null);
      setSearch(null);
      return;
    }
    const currentRequest = ++requestId.current;
    setSearch(nextSearch);
    setTrace(null);
    setLoadingMore(false);
    setLoading(true);
    setError('');
    try {
      const result = await get<RecallTrace>(recallTraceUrl(nextSearch));
      if (requestId.current === currentRequest) setTrace(result);
    } catch (requestError) {
      if (requestId.current === currentRequest) {
        setError(requestError instanceof ApiError && requestError.status === 404 ? t('recallTraceNotFound')
          : requestError instanceof ApiError && requestError.code === 'AMBIGUOUS_RECALL_TRACE_SERIAL' ? t('recallTraceAmbiguousSerial')
            : t('recallTraceLoadFailed'));
      }
    } finally {
      if (requestId.current === currentRequest) setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!search || !trace?.nextCursor || loadingMore) return;
    const currentRequest = requestId.current;
    setLoadingMore(true);
    setError('');
    try {
      const result = await get<RecallTrace>(recallTraceUrl(search, trace.nextCursor));
      if (requestId.current === currentRequest) {
        setTrace((current) => current ? { ...result, events: [...current.events, ...result.events] } : result);
      }
    } catch (requestError) {
      if (requestId.current === currentRequest) {
        setError(requestError instanceof ApiError && requestError.status === 404 ? t('recallTraceNotFound')
          : requestError instanceof ApiError && requestError.code === 'AMBIGUOUS_RECALL_TRACE_SERIAL' ? t('recallTraceAmbiguousSerial')
            : t('recallTraceLoadFailed'));
      }
    } finally {
      if (requestId.current === currentRequest) setLoadingMore(false);
    }
  };

  const stateLabel = (state: NonNullable<RecallTrace['serial']>['state']) => t(`recallTraceState_${state}` as MessageKey);
  const locationKindKeys: Record<string, MessageKey> = {
    receiving: 'locationReceiving', storage: 'locationStorage', 'pick-face': 'locationPickFace',
    shipping: 'locationShipping', quarantine: 'locationQuarantine', zone: 'locationZone', aisle: 'locationAisle', rack: 'locationRack',
  };
  const locationKindLabel = (kind: string) => t(locationKindKeys[kind] ?? 'recallTraceUnknownLocationType');
  const qualityLabel = (status: string) => t(`recallTraceQuality_${status}` as MessageKey);
  const movementLabel = (kind: string) => kind === 'receipt' ? t('typeReceipt')
    : kind === 'transfer' ? t('typeTransfer')
      : kind === 'shipment' ? t('typeShipment')
        : kind === 'count_adjustment' ? t('typeCount') : t('typeOpening');
  const endpoint = (warehouseCode: string | null, locationCode: string | null) => warehouseCode
    ? `${warehouseCode} · ${locationCode ?? t('recallTraceNotRecorded')}` : t('recallTraceNotRecorded');

  return <>
    <PageHeading eyebrow={t('reportEyebrow')} title={t('recallTraceTitle')} subtitle={t('recallTraceSubtitle')} />
    <form className="panel report-filters recall-trace-search" onSubmit={submitSearch} aria-busy={loading || loadingMore}>
      <label>{t('recallTraceSearchBy')}<select value={mode} onChange={(event) => setMode(event.target.value as 'lot' | 'serial')}>
        <option value="lot">{t('recallTraceByLot')}</option>
        <option value="serial">{t('recallTraceBySerial')}</option>
      </select></label>
      {mode === 'lot' ? <>
        <label>{t('recallTraceSku')}<input value={sku} onChange={(event) => setSku(event.target.value)} maxLength={48} autoComplete="off" /></label>
        <label>{t('recallTraceLotCode')}<input value={lotCode} onChange={(event) => setLotCode(event.target.value)} maxLength={64} autoComplete="off" /></label>
      </> : <>
        <label>{t('recallTraceSerialNumber')}<input value={serialNumber} onChange={(event) => setSerialNumber(event.target.value)} maxLength={120} autoComplete="off" /></label>
        <label>{t('recallTraceSkuOptional')}<input value={sku} onChange={(event) => setSku(event.target.value)} maxLength={48} autoComplete="off" /></label>
      </>}
      <button className="button button-primary" type="submit" disabled={loading || loadingMore}>
        {loading ? t('recallTraceSearching') : t('recallTraceSearch')}<span>→</span>
      </button>
    </form>
    {error && <div className="form-error" role="alert">{error}</div>}
    {loading && <div className="panel report-loading" role="status" aria-live="polite">{t('recallTraceSearching')}</div>}
    {trace && <>
      <section className="panel recall-trace-overview">
        <div className="recall-trace-heading"><div><span className="recall-trace-eyebrow">{trace.product.sku} · {t(`recallTraceTrackingMode_${trace.product.trackingMode}` as MessageKey)}</span><h2>{trace.product.name}</h2></div>
          <div className={`recall-trace-expiry ${trace.lot.expired ? 'expired' : ''}`}>
            <span>{t('recallTraceLot')}: <strong>{trace.lot.lotCode}</strong></span>
            <span>{trace.lot.expiryDate ? `${t('recallTraceExpiry')}: ${trace.lot.expiryDate} · ${t(trace.lot.expired ? 'recallTraceExpired' : 'recallTraceNotExpired')}` : t('recallTraceExpiryUnknown')}</span>
          </div>
        </div>
        {trace.serial && <dl className="recall-trace-serial">
          <div><dt>{t('recallTraceSerialState')}</dt><dd><span className={`recall-trace-state ${trace.serial.state}`}>{stateLabel(trace.serial.state)}</span></dd></div>
          <div><dt>{t('recallTraceCurrentLocation')}</dt><dd>{trace.serial.currentWarehouseCode ? `${trace.serial.currentWarehouseCode} · ${trace.serial.currentLocationCode ?? t('recallTraceNotRecorded')}` : t('recallTraceNotRecorded')}</dd></div>
          <div><dt>{t('recallTraceQualityStatus')}</dt><dd>{trace.serial.qualityStatus ? qualityLabel(trace.serial.qualityStatus) : t('recallTraceNotRecorded')}</dd></div>
          <div><dt>{t('recallTraceReservedFor')}</dt><dd>{trace.serial.reservationOrderNumber ?? t('recallTraceNotRecorded')}</dd></div>
        </dl>}
      </section>
      <section className="report-kind-grid recall-trace-totals" aria-label={t('recallTraceStockTotals')}>
        <article className="panel report-kind-card"><span>{t('recallTraceOnHand')}</span><strong>{formatIntegerQuantity(trace.stockTotals.onHand, locale)} {trace.product.uom}</strong></article>
        <article className="panel report-kind-card"><span>{t('recallTraceReserved')}</span><strong>{formatIntegerQuantity(trace.stockTotals.reserved, locale)} {trace.product.uom}</strong></article>
        <article className="panel report-kind-card"><span>{t('recallTracePendingInspection')}</span><strong>{formatIntegerQuantity(trace.stockTotals.pendingInspection, locale)} {trace.product.uom}</strong></article>
        <article className="panel report-kind-card"><span>{t('recallTraceAvailable')}</span><strong>{formatIntegerQuantity(trace.stockTotals.available, locale)} {trace.product.uom}</strong></article>
      </section>
      <section className="panel activity-panel recall-trace-stock">
        <div className="activity-toolbar"><strong>{t('recallTraceStockByLocation')}</strong><span className="activity-period">{trace.stock.length} {t('recallTraceLocations')}</span></div>
        <div className="table-scroll"><table><thead><tr>
          <th scope="col">{t('recallTraceWarehouseLocation')}</th><th scope="col">{t('recallTraceLocationType')}</th><th scope="col">{t('recallTraceOnHand')}</th>
          <th scope="col">{t('recallTraceReserved')}</th><th scope="col">{t('recallTracePendingInspection')}</th><th scope="col">{t('recallTraceAvailable')}</th>
        </tr></thead><tbody>
          {trace.stock.map((row) => <tr key={row.locationId}>
            <td><div className="capacity-location-cell"><strong>{row.warehouseCode} · {row.locationCode}</strong><small>{row.warehouseName} · {row.locationName}</small></div></td>
            <td>{locationKindLabel(row.locationKind)}</td><td className="number-cell">{formatIntegerQuantity(row.onHand, locale)} {trace.product.uom}</td>
            <td className="number-cell">{formatIntegerQuantity(row.reserved, locale)} {trace.product.uom}</td>
            <td className="number-cell">{formatIntegerQuantity(row.pendingInspection, locale)} {trace.product.uom}</td>
            <td className="number-cell">{formatIntegerQuantity(row.available, locale)} {trace.product.uom}</td>
          </tr>)}
          {trace.stock.length === 0 && <tr><td colSpan={6} className="empty-row">{t('recallTraceNoStock')}</td></tr>}
        </tbody></table></div>
      </section>
      <section className="panel activity-panel recall-trace-events">
        <div className="activity-toolbar"><strong>{t('recallTraceEvents')}</strong><span className="activity-period">{formatIntegerQuantity(trace.events.length, locale)} / {formatIntegerQuantity(trace.totalEvents, locale)} {t('recallTraceEventsLoaded')}</span></div>
        <div className="table-scroll"><table><thead><tr>
          <th scope="col">{t('recallTraceEvent')}</th><th scope="col">{t('recallTraceQuantity')}</th><th scope="col">{t('recallTraceSource')} / {t('recallTraceDestination')}</th>
          <th scope="col">{t('recallTraceDetails')}</th><th scope="col">{t('recallTraceWhen')}</th>
        </tr></thead><tbody>
          {trace.events.map((row) => <tr key={row.id}>
            <td><span className={`activity-kind ${row.kind}`}>{movementLabel(row.kind)}</span><small className="recall-trace-reason">{row.reason}</small></td>
            <td className="number-cell">{formatIntegerQuantity(row.quantity, locale)} {trace.product.uom}</td>
            <td><div className="recall-trace-endpoints"><span>{t('recallTraceSource')}: {endpoint(row.sourceWarehouseCode, row.sourceLocationCode)}</span><span>{t('recallTraceDestination')}: {endpoint(row.destinationWarehouseCode, row.destinationLocationCode)}</span></div></td>
            <td><div className="recall-trace-details">
              {row.reference && <small>{t('recallTraceReference')}: {row.reference}</small>}
              {row.purchaseOrderNumber && <small>{row.purchaseOrderNumber}{row.supplierName ? ` · ${t('recallTraceSupplier')}: ${row.supplierName}` : ''}</small>}
              {row.customerOrderNumber && <small>{row.customerOrderNumber}{row.customerName ? ` · ${t('recallTraceCustomer')}: ${row.customerName}` : ''}</small>}
              {row.returnReason && <small>{t('recallTraceReturnReason')}: {row.returnReason}</small>}
              {row.qualityStatus && <small>{t('recallTraceQualityStatus')}: {qualityLabel(row.qualityStatus)}</small>}
              {trace.selector === 'lot' && row.serialCount > 0 && <small>{formatIntegerQuantity(row.serialCount, locale)} {t('recallTraceSerialCount')}</small>}
              {!row.reference && !row.purchaseOrderNumber && !row.customerOrderNumber && !row.returnReason && !row.qualityStatus && row.serialCount === 0 && <small>{t('recallTraceNotRecorded')}</small>}
            </div></td>
            <td>{formatTime(row.createdAt, locale)}</td>
          </tr>)}
          {trace.events.length === 0 && <tr><td colSpan={5} className="empty-row">{t('recallTraceNoEvents')}</td></tr>}
        </tbody></table></div>
        {trace.nextCursor && <div className="recall-trace-more" aria-live="polite"><button className="button button-secondary" type="button" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? t('recallTraceLoadingMore') : t('recallTraceLoadMore')}
        </button>{loadingMore && <span role="status">{t('recallTraceLoadingMore')}</span>}</div>}
      </section>
      <div className="capacity-report-note recall-trace-note" role="note">{t('recallTraceScopeNote')}</div>
    </>}
  </>;
}

function capacityReportUrl(path: string, warehouseId: string): string {
  const query = new URLSearchParams();
  if (warehouseId) query.set('warehouseId', warehouseId);
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

function CapacityUtilizationPage({ warehouses, t, locale }: { warehouses: Warehouse[]; t: (key: MessageKey) => string; locale: Locale }) {
  const [filters, setFilters] = useState('');
  const [appliedWarehouseId, setAppliedWarehouseId] = useState('');
  const [report, setReport] = useState<CapacityReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoadingReport(true);
    setError('');
    setReport(null);
    void get<CapacityReport>(capacityReportUrl('/reports/capacity', appliedWarehouseId))
      .then((result) => { if (active) setReport(result); })
      .catch(() => { if (active) setError(t('capacityReportLoadFailed')); })
      .finally(() => { if (active) setLoadingReport(false); });
    return () => { active = false; };
  }, [appliedWarehouseId, t]);

  return <>
    <PageHeading eyebrow={t('reportEyebrow')} title={t('capacityReportTitle')} subtitle={t('capacityReportSubtitle')}
      action={report ? <a className="button button-secondary" href={capacityReportUrl('/api/v1/reports/capacity/export', appliedWarehouseId)} download>
        <svg viewBox="0 0 24 24"><path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 16v4h16v-4"/></svg>{t('capacityReportExport')}
      </a> : undefined} />
    <form className="panel report-filters" onSubmit={(event) => { event.preventDefault(); setAppliedWarehouseId(filters); }}>
      <label>{t('warehouse')}<select value={filters} onChange={(event) => setFilters(event.target.value)}>
        <option value="">{t('reportAllWarehouses')}</option>
        {warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
      </select></label>
      <button className="button button-primary" type="submit" disabled={loadingReport}>{loadingReport ? t('loading') : t('reportApply')}<span>→</span></button>
    </form>
    {error && <div className="form-error" role="alert">{error}</div>}
    {loadingReport && <div className="panel report-loading">{t('loading')}</div>}
    {report && <>
      <section className="report-kind-grid" aria-label={t('capacityReportTitle')}>
        <article className="panel report-kind-card"><span>{t('capacityReportLocations')}</span><strong>{formatIntegerQuantity(report.summary.locationCount, locale)}</strong></article>
        <article className="panel report-kind-card"><span>{t('capacityReportComplete')}</span><strong>{formatIntegerQuantity(report.summary.completeLocationCount, locale)}</strong></article>
        <article className="panel report-kind-card"><span>{t('capacityReportUnknown')}</span><strong>{formatIntegerQuantity(report.summary.unknownVolumeLocationCount, locale)}</strong></article>
        <article className="panel report-kind-card"><span>{t('capacityReportOver')}</span><strong>{formatIntegerQuantity(report.summary.overCapacityLocationCount, locale)}</strong></article>
      </section>
      <div className="capacity-report-note" role="note">{t('capacityReportNote')}</div>
      <section className="panel activity-panel report-daily-panel capacity-report-panel">
        <div className="activity-toolbar"><strong>{t('capacityReportTitle')}</strong><span className="activity-period">{formatIntegerQuantity(report.locations.length, locale)} · {t('capacityReportLocations')}</span></div>
        <div className="table-scroll"><table><thead><tr>
          <th>{t('capacityReportLocation')}</th><th>{t('capacityReportCapacity')}</th><th>{t('capacityReportKnownOccupied')}</th>
          <th>{t('capacityReportKnownUtilization')}</th><th>{t('capacityReportKnownRemainingMax')}</th><th>{t('capacityReportStatus')}</th>
        </tr></thead><tbody>
          {report.locations.map((location) => {
            const meterWidth = Math.min(100, Math.max(0, Number(location.knownUtilizationPercent)));
            return <tr key={location.locationId}>
              <td><div className="capacity-location-cell"><strong>{location.locationCode}</strong><small>{location.locationName}</small><small>{location.warehouseCode} · {location.warehouseName}</small></div></td>
              <td className="number-cell">{formatExactDecimal(location.capacityCm3, locale)} cm³</td>
              <td className="number-cell">{formatExactDecimal(location.knownOccupiedCm3, locale)} cm³</td>
              <td className="number-cell"><div className="capacity-utilization-value">{formatExactDecimal(location.knownUtilizationPercent, locale)}%</div>
                <div className="capacity-utilization-meter" aria-hidden="true"><span style={{ width: `${meterWidth}%` }} /></div>
                {location.unknownItems.length > 0 && <small className="capacity-known-only">{t('capacityReportKnownOnly')}</small>}
              </td>
              <td className="number-cell">{formatExactDecimal(location.knownRemainingMaxCm3, locale)} cm³</td>
              <td><div className="capacity-status-cell"><span className={`capacity-status ${location.status}`}>{t(`capacityReportStatus_${location.status}` as MessageKey)}</span>
                {location.unknownItems.length > 0 && <details className="capacity-unknown-items"><summary>{formatIntegerQuantity(location.unknownItems.length, locale)} {t('capacityReportUnknownItems')}</summary>
                  <ul>{location.unknownItems.map((item) => <li key={item.sku}><strong>{item.sku}</strong> · {item.name} · {formatIntegerQuantity(item.quantity, locale)} {item.uom}</li>)}</ul>
                </details>}
              </div></td>
            </tr>;
          })}
          {report.locations.length === 0 && <tr><td colSpan={6} className="empty-row">{t('capacityReportNoRows')}</td></tr>}
        </tbody></table></div>
      </section>
    </>}
  </>;
}

type MovementReportRange = { from: string; to: string; warehouseId: string };

function initialMovementReportRange(): MovementReportRange {
  const to = new Date();
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - 29);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), warehouseId: '' };
}

function movementReportUrl(path: string, range: MovementReportRange): string {
  const query = new URLSearchParams({ from: range.from, to: range.to });
  if (range.warehouseId) query.set('warehouseId', range.warehouseId);
  return `${path}?${query.toString()}`;
}

function ReportRangeForm({ warehouses, t, initial, onApply, loadingReport }: {
  warehouses: Warehouse[]; t: (key: MessageKey) => string; initial: MovementReportRange;
  onApply: (range: MovementReportRange) => void; loadingReport: boolean;
}) {
  const [filters, setFilters] = useState(initial);
  return (
    <form className="panel report-filters" onSubmit={(event) => { event.preventDefault(); onApply({ ...filters }); }}>
      <label>{t('reportFrom')}<input type="date" value={filters.from} onChange={(event) => setFilters((current) => ({ ...current, from: event.target.value }))} required /></label>
      <label>{t('reportTo')}<input type="date" value={filters.to} onChange={(event) => setFilters((current) => ({ ...current, to: event.target.value }))} required /></label>
      <label>{t('warehouse')}<select value={filters.warehouseId} onChange={(event) => setFilters((current) => ({ ...current, warehouseId: event.target.value }))}>
        <option value="">{t('reportAllWarehouses')}</option>
        {warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}
      </select></label>
      <button className="button button-primary" type="submit" disabled={loadingReport}>{loadingReport ? t('loading') : t('reportApply')}<span>→</span></button>
      <small>{t('reportRangeHint')}</small>
    </form>
  );
}

type SalesSummary = {
  lineCount: number;
  totals: Array<{ currency: string; missing: number; amounts: { net: string; tax: string; gross: string } | null }>;
};

type StockValuation = {
  asOfUtc:string|null;
  generatedAt:string; missing:number; subtotals:{currency:string;valueMinor:string}[];
  lines:{warehouse:string;sku:string;quantity:string;unit:string;currency:string|null;unitCostMinor:string|null;
    valueMinor:string|null;status:'no_receipt'|'no_cost'|'unit_changed'|'estimated';
    source:{order:string;receivedAt:string}|null}[];
};

function ValuationPage({ warehouses, t, locale }: { warehouses:Warehouse[]; t:(key:MessageKey)=>string; locale:Locale }) {
  const [site,setSite] = useState('');
  const [asOf,setAsOf] = useState('');
  const [revision,setRevision] = useState(0);
  const [report,setReport] = useState<StockValuation|null>(null);
  const [failed,setFailed] = useState<MessageKey|null>(null);
  const [page,setPage] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(null);
    setPage(0);
    setReport(null);
    const query = new URLSearchParams();
    if (site) query.set('warehouseId',site);
    if (asOf) query.set('asOf',asOf);
    void get<StockValuation>('/reports/valuation?' + query.toString())
      .then(data => { if (active) setReport(data); })
      .catch(issue => { if (active) setFailed(issue instanceof ApiError && issue.code==='VALUATION_HISTORY_INCOMPLETE'
        ? 'valuationMismatch' : 'valuationFailed'); });
    return () => { active = false; };
  },[site,asOf,revision]);
  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(report)], {type:'application/json'}));
    link.download = 'squirrel-valuation'+(report?.asOfUtc ? '-'+report.asOfUtc : '')+'.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),1000);
  }
  return <>
    <PageHeading eyebrow={t('reportEyebrow')} title={t('valuationTitle')} subtitle={t('valuationHint')}
      action={report && <button className="button button-secondary" onClick={download}>{t('exportJson')}</button>} />
    <form className="panel report-filters" onSubmit={event=>{
      event.preventDefault();
      const filters = new FormData(event.currentTarget);
      setSite(String(filters.get('site') ?? ''));
      setAsOf(String(filters.get('asOf') ?? ''));
      setRevision(n=>n+1);
    }}>
      <label>{t('warehouse')}<select name="site" defaultValue="">
        <option value="">{t('reportAllWarehouses')}</option>
        {warehouses.map(w=><option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
      </select></label>
      <label>{t('valuationDate')}<input type="date" name="asOf" min="0001-01-01"
        max={new Date(Date.now()-86400000).toISOString().slice(0,10)} /></label>
      <button className="button button-primary" disabled={!report && !failed}>{t('reportApply')}</button>
      <small>{t('valuationDateHint')}</small>
    </form>
    {failed ? <p role="alert" className="form-error">{t(failed)}</p> : !report ? <p>{t('loading')}</p> :
      <section className="valuation-report">
        <p>{site ? warehouses.find(w=>w.id===site)?.code : t('reportAllWarehouses')} · {report.asOfUtc
          ? t('valuationDate')+' '+report.asOfUtc : formatTime(report.generatedAt,locale)}</p>
        <div className="report-kind-grid">
          {report.subtotals.map(row=><article key={row.currency} className="panel report-kind-card">
            <span>{t('valuationSubtotal')} · {row.currency}</span><strong>{salesMoney(row.valueMinor,row.currency,locale)}</strong>
          </article>)}
          <article className="panel report-kind-card"><span>{t('valuationMissing')}</span><strong>{report.missing}</strong></article>
        </div>
        <div className="panel table-scroll"><table><thead><tr>
          {(['warehouse','sku','onHand','valuationCost','valuationValue','reference'] as const).map(key=><th key={key}>{t(key)}</th>)}
        </tr></thead><tbody>
          {report.lines.slice(page*50,page*50+50).map(row=><tr key={JSON.stringify([row.warehouse,row.sku])}>
            <td>{row.warehouse}</td><td>{row.sku}</td><td>{formatExactDecimal(row.quantity,locale)} {row.unit}</td>
            <td>{row.currency && row.unitCostMinor ? salesMoney(row.unitCostMinor,row.currency,locale) : '—'}</td>
            <td>{row.status !== 'estimated' ? t(row.status) : salesMoney(row.valueMinor!,row.currency!,locale)}</td>
            <td>{row.source ? row.source.order+' · '+formatTime(row.source.receivedAt,locale) : '—'}</td>
          </tr>)}
          {!report.lines.length && <tr><td colSpan={6}>{t('noData')}</td></tr>}
        </tbody></table></div>
        {report.lines.length>50 && <div className="report-filters">
          <button className="button button-secondary" disabled={!page} onClick={()=>setPage(page-1)}>{t('valuationPrev')}</button>
          <span>{page+1} / {Math.ceil(report.lines.length/50)}</span>
          <button className="button button-secondary" disabled={(page+1)*50>=report.lines.length} onClick={()=>setPage(page+1)}>{t('valuationNext')}</button>
        </div>}
      </section>}
  </>;
}

function SalesReportPage({ warehouses, t, locale }: { warehouses: Warehouse[]; t: (key: MessageKey) => string; locale: Locale }) {
  const [applied, setApplied] = useState(initialMovementReportRange);
  const [report, setReport] = useState<SalesSummary | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setReport(null);
    void get<SalesSummary>(movementReportUrl('/reports/sales', applied))
      .then(result => { if (active) setReport(result); })
      .catch(issue => { if (active) setError(t(issue instanceof ApiError && issue.code === 'SALES_REPORT_TOO_LARGE'
        ? 'salesTooLarge' : 'reportLoadFailed')); });
    return () => { active = false; };
  }, [applied, t]);

  return <>
    <PageHeading eyebrow={t('reportEyebrow')} title={t('salesTitle')} subtitle={t('salesDescription')}
      action={report?.lineCount ? <a className="button button-secondary" download
        href={movementReportUrl('/api/v1/reports/sales/export', applied)}>{t('reportExport')}</a> : undefined} />
    <ReportRangeForm warehouses={warehouses} t={t} initial={applied} onApply={setApplied} loadingReport={!report && !error} />
    {error && <div className="form-error" role="alert">{error}</div>}
    {report && <section className="sales-summary">
      <p>{t('salesLines')} · {report.lineCount}</p>
      {report.totals.map(({ currency, amounts, missing }) => <div key={currency}>
        {amounts ? <div className="report-kind-grid">
          {(['net', 'tax', 'gross'] as const).map(key => <article key={key} className="panel report-kind-card">
            <span>{t(({ net: 'netAmount', tax: 'taxAmount', gross: 'grossAmount' } as const)[key])} · {currency}</span>
            <strong>{salesMoney(amounts[key], currency, locale)}</strong>
          </article>)}
        </div> : <p className="capacity-report-note">{currency} · {t('salesMissing')} {missing}</p>}
      </div>)}
      <p className="capacity-report-note">{t('salesNote')}</p>
      {report.lineCount > 0 && <details className="panel">
        <summary>{t('journalTitle')}</summary>
        <p>{t('journalHint')}</p>
        {report.totals.every(row => row.amounts) ? <a className="button button-secondary" download
          href={movementReportUrl('/api/v1/reports/sales/journal', applied)}>{t('journalDownload')}</a>
          : <p>{t('journalMissing')}</p>}
      </details>}
    </section>}
  </>;
}

function MovementReportsPage({ warehouses, t, locale }: { warehouses: Warehouse[]; t: (key: MessageKey) => string; locale: Locale }) {
  const [applied, setApplied] = useState(initialMovementReportRange);
  const [report, setReport] = useState<MovementReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoadingReport(true);
    setError('');
    setReport(null);
    void get<MovementReport>(movementReportUrl('/reports/movements', applied))
      .then((result) => { if (active) setReport(result); })
      .catch(() => { if (active) setError(t('reportLoadFailed')); })
      .finally(() => { if (active) setLoadingReport(false); });
    return () => { active = false; };
  }, [applied, t]);

  const kindLabel = (kind: string) => kind === 'receipt' ? t('typeReceipt')
    : kind === 'transfer' ? t('typeTransfer')
      : kind === 'shipment' ? t('typeShipment')
        : kind === 'count_adjustment' ? t('typeCount') : t('typeOpening');

  return <>
    <PageHeading eyebrow={t('reportEyebrow')} title={t('reportTitle')} subtitle={t('reportSubtitle')}
    action={report ? <a className="button button-secondary" href={movementReportUrl('/api/v1/reports/movements/export', applied)} download>
        <svg viewBox="0 0 24 24"><path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 16v4h16v-4"/></svg>{t('reportExport')}
      </a> : undefined} />
    <ReportRangeForm warehouses={warehouses} t={t} initial={applied} onApply={setApplied} loadingReport={loadingReport} />
    {error && <div className="form-error" role="alert">{error}</div>}
    {loadingReport && <div className="panel report-loading">{t('loading')}</div>}
    {report && <>
      <section className="report-kind-grid" aria-label={t('reportByKind')}>
        {report.byKind.map((row) => <article className="panel report-kind-card" key={`${row.kind}-${row.uom}`}>
          <span>{kindLabel(row.kind)} · {row.uom}</span><strong>{formatIntegerQuantity(row.movementCount, locale)}</strong><small>{t('reportQuantity')}: {formatIntegerQuantity(row.quantity, locale)} {row.uom}</small>
        </article>)}
        {report.byKind.length === 0 && <div className="panel report-empty">{t('reportNoRows')}</div>}
      </section>
      <section className="panel activity-panel report-daily-panel">
        <div className="activity-toolbar"><strong>{t('reportDaily')}</strong><span className="activity-period">{report.from} → {report.to} UTC</span></div>
        <div className="table-scroll"><table><thead><tr><th>{t('reportDate')}</th><th>{t('reportKind')}</th><th>{t('reportUnit')}</th><th>{t('reportCount')}</th><th>{t('reportQuantity')}</th></tr></thead><tbody>
          {report.daily.map((row) => <tr key={`${row.date}-${row.kind}-${row.uom}`}><td>{formatUtcDate(row.date, locale)}</td><td>{kindLabel(row.kind)}</td><td>{row.uom}</td><td className="number-cell">{formatIntegerQuantity(row.movementCount, locale)}</td><td className="number-cell">{formatIntegerQuantity(row.quantity, locale)} {row.uom}</td></tr>)}
          {report.daily.length === 0 && <tr><td colSpan={5} className="empty-row">{t('reportNoRows')}</td></tr>}
        </tbody></table></div>
      </section>
    </>}
  </>;
}

function newWorkflow(t: (key: MessageKey) => string): WorkflowDefinition {
  return {
    schemaVersion: 1,
    id: `workflow-${crypto.randomUUID().slice(0, 8)}`,
    name: t('workflowNew'),
    trigger: { eventType: 'inventory.count.post' },
    steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: t('workflowDefaultTitle'), message: t('workflowDefaultMessage') }],
  };
}

function scalarType(value: JsonScalar): 'string' | 'number' | 'boolean' | 'null' {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  return 'boolean';
}

type DraftView = {id:string; current:boolean; brainTone:string|null; suggestion:string|null; originalMessage:string|null; delivery:string; actionDigest:string; enabled:boolean; workflowId:string; workflowVersion:number; createdAt:string; recipient:string; subject:string; message:string};

function WorkflowDrafts({t}:{t:(key:MessageKey)=>string}) {
  const [drafts,setDrafts]=useState<DraftView[]>([]);
  const [confirm,setConfirm]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [rewriteError,setRewriteError]=useState(false);
  async function decide(draft:DraftView,decision:'send'|'reject'|'suggest'|'apply'|'discard') {
    if (busy || (decision==='send' && confirm!==draft.actionDigest)) return;
    setBusy(true);
    setFailed(false);
    try {
      setRewriteError(decision==='suggest');
      const endpoint=decision==='send'||decision==='reject'?'/decision':'/rewrite';
      await post('/workflow-email-drafts/'+encodeURIComponent(draft.id)+endpoint,{decision,actionDigest:draft.actionDigest});
    } catch {setFailed(true);}
    finally {setConfirm(null);setBusy(false);reload(v=>v+1);}
  }

  const [revision,reload]=useState(0);
  const [status,setStatus]=useState<'loading'|'ready'|'error'>('loading');
  useEffect(()=>{
    const controller=new AbortController();
    setStatus('loading');
    void get<DraftView[]>('/workflow-email-drafts',controller.signal).then(rows=>{
      if (!controller.signal.aborted) {setDrafts(rows);setStatus('ready');}
    }).catch(()=>{if (!controller.signal.aborted) setStatus('error');});
    return ()=>controller.abort();
  },[revision]);
  return <section className="panel workflow-drafts">
    <div className="workflow-section-heading">
      <h3>{t('flowDrafts')}</h3>
      <button className="small-button" type="button" disabled={busy || status==='loading'} onClick={()=>{setConfirm(null);setFailed(false);reload(v=>v+1);}}>{t('flowRefresh')}</button>
    </div>
    <p className="workflow-help">{t('flowLocalOnly')}</p>
    {failed && <p role="alert">{t(rewriteError?'flowRewriteError':'flowDecisionError')}</p>}
    {status==='loading' ? <p>{t('loading')}</p> : status==='error' ? <p role="alert">{t('flowDraftError')}</p>
      : drafts.length===0 ? <p>{t('flowNoDrafts')}</p> : drafts.map(draft=><details key={draft.id}>
        <summary>{draft.subject} · {draft.recipient}</summary>
        <p>{draft.workflowId} · v{draft.workflowVersion} · {new Date(draft.createdAt).toLocaleString()}</p>
        <div style={{whiteSpace:'pre-wrap'}}>{draft.message}</div>
        {draft.originalMessage && <details><summary>{t('flowOriginal')}</summary><div style={{whiteSpace:'pre-wrap'}}>{draft.originalMessage}</div></details>}
        {draft.brainTone && draft.current && !draft.originalMessage && ['pending','draft'].includes(draft.delivery) &&
          <section className="workflow-brain-review">
            <strong>{t('flowBrain')} · {t(draft.brainTone==='formal'?'flowFormal':draft.brainTone==='friendly'?'flowFriendly':'flowConcise')}</strong>
            {draft.suggestion ? <>
              <p>{t('flowReviewHint')}</p>
              <div style={{whiteSpace:'pre-wrap'}}>{draft.suggestion}</div>
              <div className="workflow-add-actions">
                <button type="button" className="small-button" disabled={busy} onClick={()=>void decide(draft,'apply')}>{t('flowApply')}</button>
                <button type="button" className="small-button" disabled={busy} onClick={()=>void decide(draft,'discard')}>{t('flowDiscard')}</button>
              </div>
            </> : <>
              <p>{t('flowLocalHint')}</p>
              <button type="button" className="small-button" disabled={busy} onClick={()=>void decide(draft,'suggest')}>{t('flowSuggest')}</button>
            </>}
          </section>}
        <p><strong>{t(draft.delivery==='pending'?'flowPending':draft.delivery==='accepted'?'flowAccepted':draft.delivery==='rejected'?'flowRejected':draft.delivery==='sending' || draft.delivery==='unknown'?'flowUncertain':'flowDraft')}</strong></p>
        {draft.delivery==='pending' && <div className="workflow-add-actions">
          {draft.suggestion ? null : !draft.current || !draft.enabled ? <p>{t('flowDisabled')}</p> : confirm===draft.actionDigest ? <>
            <button type="button" className="button button-primary" disabled={busy} onClick={()=>void decide(draft,'send')}>{t('flowSendNow')} · {draft.recipient}</button>
            <button type="button" className="small-button" disabled={busy} onClick={()=>setConfirm(null)}>{t('workflowKeep')}</button>
          </> : <button type="button" className="small-button" disabled={busy} onClick={()=>setConfirm(draft.actionDigest)}>{t('flowSend')}</button>}
          <button type="button" className="small-button" disabled={busy} onClick={()=>void decide(draft,'reject')}>{t('flowRejectMail')}</button>
        </div>}

      </details>)}
  </section>;
}

function WorkflowsPage({ workflows, t, onAction }: {
  workflows: WorkflowRecord[];
  t: (key: MessageKey) => string;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [opened,setOpened]=useState<WorkflowRecord|null>(null);
  const selectedId=opened?.id ?? null;
  const [confirmArchive,setConfirmArchive]=useState(false);
  const [definition, setDefinition] = useState<WorkflowDefinition>(() => newWorkflow(t));
  const [active, setActive] = useState(false);
  const preset = workflowEventPreset(definition.trigger);
  const [customDetails, setSampleDetails] = useState<string | null>(null);
  const example = preset?.details ?? ('eventType' in definition.trigger ? {} : { source: 'scheduler', workflowId: definition.id });
  const sampleDetails = customDetails ?? JSON.stringify(example, null, 2);
  const [plan, setPlan] = useState<WorkflowPlan | null>(null);
  const [localError, setLocalError] = useState('');
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  const selectWorkflow = (workflow: WorkflowRecord) => {
    setSampleDetails(null);
    setOpened(workflow);
    setConfirmArchive(false);
    setDefinition({ schemaVersion: workflow.schemaVersion, id: workflow.id, name: workflow.name, trigger: workflow.trigger, steps: workflow.steps });
    setActive(workflow.active);
    setPlan(null);
    setLocalError('');
  };
  const startNew = () => {
    setOpened(null);
    setConfirmArchive(false);
    setSampleDetails(null);
    setDefinition(newWorkflow(t));
    setActive(false);
    setPlan(null);
    setLocalError('');
  };
  const archive=async()=>{
    if (!opened || saving || !confirmArchive) return;
    setSaving(true);
    try {
      const ok=await onAction(()=>post('/workflows/'+encodeURIComponent(opened.id)+'/archive',{
        expectedVersion:opened.version,confirmArchive:true,
      }),t('workflowArchived'));
      if (ok) startNew();
    } finally {setSaving(false);setConfirmArchive(false);}
  };
  const updateStep = (index: number, step: WorkflowStep) => {
    setDefinition((current) => ({ ...current, steps: current.steps.map((item, itemIndex) => itemIndex === index ? step : item) }));
    setPlan(null);
  };
  const addStep = (kind: WorkflowStep['kind'], at=definition.steps.length) => {
    if (definition.steps.length >= 20) return;
    let suffix = definition.steps.length + 1;
    let id = `${kind}-${suffix}`;
    while (definition.steps.some((step) => step.id === id)) { suffix += 1; id = `${kind}-${suffix}`; }
    const orderPreset=preset?.aggregateType==='order'||preset?.aggregateType==='purchase_order';
    const step: WorkflowStep = kind === 'condition'
      ? preset?.aggregateType === 'inventory_movement'
        ? { id, kind, field: 'event.payload.details.variance', operator: 'not_equals', value: '0' }
        : orderPreset
          ? {id,kind,field:'event.payload.details.warehouseCode',operator:'equals',value:preset.details.warehouseCode}
        : preset
          ? { id, kind, field: 'event.payload.details.category', operator: 'equals', value: preset.details.category }
          : 'eventType' in definition.trigger
            ? { id, kind, field: 'event.eventType', operator: 'equals', value: definition.trigger.eventType }
            : { id, kind, field: 'event.aggregateType', operator: 'equals', value: 'workflow_schedule' }
      : kind === 'approval'
        ? { id, kind, message: t('workflowDefaultApproval'), expiresAfterMinutes: 1440 }
        : kind === 'brain_rewrite' ? {id,kind,tone:'concise'}
        : kind === 'email_send' ? {id,kind}
        : kind === 'email_draft'
          ? {id,kind,recipient:'',subject:t(orderPreset?'flowOrderSubject':'flowDefaultSubject'),message:t(orderPreset?'flowOrderBody':'flowDefaultBody')}
          : { id, kind, severity: 'notice', title: t('workflowDefaultTitle'), message: t('workflowDefaultMessage') };
    setDefinition((current) => ({ ...current, steps: [...current.steps.slice(0,at),step,...current.steps.slice(at)] }));
    setPlan(null);
  };
  const moveNode = (index:number,target:number) => {
    if (index===target || !definition.steps[index]) return;
    if (target < 0 || target >= definition.steps.length) return;
    setDefinition((current) => {
      const steps = [...current.steps];
      steps.splice(target,0,...steps.splice(index,1));
      return { ...current, steps };
    });
    setPlan(null);
  };

  const moveStep=(index:number,direction:-1|1)=>moveNode(index,index+direction);
  const previewVersion=useRef(0);
  useEffect(()=>{previewVersion.current++;setPlan(null);},[definition,sampleDetails]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (confirmArchive || saving) return;
    setLocalError('');
    setPlan(null);
    if (definition.steps.length === 0) { setLocalError(t('workflowEmptySteps')); return; }
    setSaving(true);
    const captured: { value: WorkflowRecord | null } = { value: null };
    const existing = opened;
    const ok = await onAction(async () => {
      const result = existing
        ? await put<WorkflowRecord>(`/workflows/${encodeURIComponent(existing.id)}`, { expectedVersion: existing.version, definition, active })
        : await post<WorkflowRecord>('/workflows', { definition, active });
      captured.value = result;
      return result;
    }, existing ? t('workflowSaved') : t('workflowCreated'));
    if (ok && captured.value) selectWorkflow(captured.value);
    setSaving(false);
  };

  const preview = async () => {
    setLocalError('');
    let details: unknown;
    try { details = JSON.parse(sampleDetails); }
    catch { setLocalError(t('workflowDryRunError')); return; }
    if (!details || typeof details !== 'object' || Array.isArray(details)) { setLocalError(t('workflowDryRunError')); return; }
    setPreviewing(true);
    const version=previewVersion.current;
    const captured: { value: WorkflowPlan | null } = { value: null };
    const ok = await onAction(async () => {
      const result = await post<{ plan: WorkflowPlan }>('/workflows/dry-run/sample', { definition, details });
      captured.value = result.plan;
      return result;
    }, t('workflowDryRunSuccess'));
    if (ok && version===previewVersion.current) setPlan(captured.value);
    setPreviewing(false);
  };

  return <>
    <PageHeading eyebrow={t('systemOperations')} title={t('workflowsTitle')} subtitle={t('workflowsSubtitle')}
      action={<button className="button button-primary" disabled={saving} onClick={startNew}><span aria-hidden="true">＋</span>{t('workflowCreate')}</button>} />
    <div className="workflow-layout">
      <section className="panel workflow-library">
        <PanelHeader title={`${t('workflows')} · ${workflows.length}`} subtitle={t('workflowSelect')} />
        <div className="workflow-list">
          {workflows.map((workflow) => <button key={workflow.id} disabled={saving} className={`workflow-list-item ${selectedId === workflow.id ? 'selected' : ''}`} onClick={() => selectWorkflow(workflow)} aria-label={`${workflow.name}, ${workflow.active ? t('active') : t('inactive')}, version ${workflow.version}`}>
            <span className={`workflow-state-dot ${workflow.active ? 'enabled' : ''}`} />
            <span className="workflow-list-copy"><strong>{workflow.name}</strong><small>{workflow.id}</small></span>
            <span className="workflow-version">v{workflow.version}</span>
          </button>)}
          {workflows.length === 0 && <p className="workflow-empty">{t('workflowNoWorkflows')}</p>}
        </div>
      </section>

      <form className="panel workflow-editor" onSubmit={(event) => void save(event)}>
        <PanelHeader title={selectedId ? definition.name : t('workflowNew')} subtitle={selectedId ? `${selectedId} · ${t('workflowVersion')} ${opened?.version ?? '—'}` : t('workflowSelect')} />
        <div className="workflow-editor-body">
          {opened && <div className="workflow-archive">
            {confirmArchive ? <>
              <div role="alert"><strong>{opened.name} · v{opened.version}</strong><p>{t('workflowArchiveHint')}</p></div>
              <button type="button" className="small-button" disabled={saving} onClick={()=>setConfirmArchive(false)}>{t('workflowKeep')}</button>
              <button type="button" className="small-button workflow-archive-confirm" disabled={saving} onClick={()=>void archive()}>{t('workflowArchiveConfirm')}</button>
            </> : <button type="button" className="small-button" disabled={saving} onClick={()=>setConfirmArchive(true)}>{t('workflowArchive')}</button>}
          </div>}
          <div className="workflow-fields">
            <label>{t('workflowId')}<input value={definition.id} onChange={(event) => setDefinition((current) => ({ ...current, id: event.target.value }))} pattern="[a-z0-9][a-z0-9._\-]{0,99}" maxLength={100} disabled={selectedId !== null} required /></label>
            <label>{t('workflowName')}<input value={definition.name} onChange={(event) => setDefinition((current) => ({ ...current, name: event.target.value }))} maxLength={120} required /></label>
            <label className="workflow-toggle"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /><span>{t('workflowActive')}</span></label>
          </div>

          <section className="workflow-subsection" id="workflow-trigger">
            <h3>{t('workflowTrigger')}</h3>
            <datalist id="workflow-fields">
              <option value="event.aggregateType" />
              {Object.keys(example).map(field => <option key={field} value={'event.payload.details.' + field} />)}
            </datalist>
            <div className="workflow-fields">
              <label>{t('workflowTrigger')}<select value={'eventType' in definition.trigger ? 'event' : definition.trigger.type} onChange={(event) => {
                const trigger = event.target.value === 'interval' ? { type: 'interval' as const, everyMinutes: 60 }
                  : event.target.value === 'cron' ? { type: 'cron' as const, expression: '0 9 * * 1-5', timeZone: 'UTC' }
                    : { eventType: 'inventory.count.post' };
                setDefinition((current) => ({ ...current, trigger })); setPlan(null);
              }}>
                <option value="event">{t('workflowEventTrigger')}</option><option value="interval">{t('workflowIntervalTrigger')}</option><option value="cron">{t('workflowCronTrigger')}</option>
              </select></label>
              {'eventType' in definition.trigger
                ? <>
                  <label>{t('flowPreset')}<select id="workflow-event-preset" value={preset?.eventType ?? ''} onChange={event => {
                    setDefinition({ ...definition, trigger: { eventType: event.target.value } });
                    setPlan(null);
                  }}>
                    {workflowEventPresets.map(item => <option key={item.eventType} value={item.eventType}>{t(item.label)}</option>)}
                    <option value="">{t('flowCustom')}</option>
                  </select></label>
                  <label>{t('workflowEventType')}<input value={definition.trigger.eventType} onChange={event => {
                    setDefinition({ ...definition, trigger: { eventType: event.target.value } });
                    setPlan(null);
                  }} placeholder={t('workflowEventPlaceholder')} maxLength={120} required /></label>
                </>
                 : definition.trigger.type === 'interval'
                  ? <label>{t('workflowEveryMinutes')}<input type="number" min={1} max={10080} value={definition.trigger.everyMinutes} onChange={(event) => { setDefinition((current) => ({ ...current, trigger: { type: 'interval', everyMinutes: Number(event.target.value) } })); setPlan(null); }} required /></label>
                  : <>
                    <label>{t('workflowCronExpression')}<input value={definition.trigger.expression} onChange={(event) => { setDefinition((current) => ({ ...current, trigger: { type: 'cron', expression: event.target.value, timeZone: 'type' in current.trigger && current.trigger.type === 'cron' ? current.trigger.timeZone ?? 'UTC' : 'UTC' } })); setPlan(null); }} maxLength={120} required /></label>
                    <label>{t('workflowTimeZone')}<input value={definition.trigger.timeZone ?? 'UTC'} onChange={(event) => { setDefinition((current) => ({ ...current, trigger: { type: 'cron', expression: 'type' in current.trigger && current.trigger.type === 'cron' ? current.trigger.expression : '0 9 * * 1-5', timeZone: event.target.value } })); setPlan(null); }} placeholder="Europe/Berlin" maxLength={100} required /></label>
                  </>}
            </div>
            {(!('eventType' in definition.trigger)) && <p className="workflow-help">{t('workflowScheduleNote')}</p>}
          </section>

          <section className="workflow-subsection">
            <div className="workflow-section-heading"><h3>{t('workflowSteps')} · {definition.steps.length}/20</h3>
              <div className="workflow-add-actions"><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('condition')}>{t('workflowAddCondition')}</button><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('approval')}>{t('workflowAddApproval')}</button><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('notification')}>{t('workflowAddNotification')}</button><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('email_draft')}>{t('flowDraft')}</button><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('brain_rewrite')}>{t('flowBrain')}</button><button type="button" className="button button-secondary" disabled={definition.steps.length >= 20} onClick={() => addStep('email_send')}>{t('flowSend')}</button></div>
            </div>
            <WorkflowGraph key={definition.id+':'+definition.steps.length} definition={definition} plan={plan} t={t} insert={addStep} move={moveNode}/>
            <div className="workflow-step-list">
              {definition.steps.map((step, index) => <article className="workflow-step-card" id={'workflow-step-'+index} key={index}>
                <div className="workflow-step-top"><div><span className="workflow-step-index">{index + 1}</span><strong>{step.kind === 'condition' ? t('workflowCondition') : step.kind === 'approval' ? t('workflowApproval') : step.kind === 'brain_rewrite' ? t('flowBrain') : step.kind === 'email_send' ? t('flowSend') : step.kind === 'email_draft' ? t('flowDraft') : t('workflowNotification')}</strong></div>
                  <div className="workflow-step-actions"><button type="button" className="small-button" aria-label={t('workflowMoveUp')} title={t('workflowMoveUp')} disabled={index === 0} onClick={() => moveStep(index, -1)}>↑</button><button type="button" className="small-button" aria-label={t('workflowMoveDown')} title={t('workflowMoveDown')} disabled={index === definition.steps.length - 1} onClick={() => moveStep(index, 1)}>↓</button><button type="button" className="small-button workflow-remove" aria-label={t('workflowRemove')} title={t('workflowRemove')} onClick={() => { setDefinition((current) => ({ ...current, steps: current.steps.filter((_, itemIndex) => itemIndex !== index) })); setPlan(null); }}>×</button></div>
                </div>
                <label className="workflow-step-id">{t('workflowStepId')}<input value={step.id} onChange={(event) => updateStep(index, { ...step, id: event.target.value })} maxLength={80} required /></label>
                {step.kind === 'condition' && <div className="workflow-fields workflow-condition-fields">
                  <label>{t('workflowFieldPath')}<input list="workflow-fields" value={step.field} onChange={(event) => updateStep(index, { ...step, field: event.target.value })} placeholder={t('workflowFieldPlaceholder')} maxLength={120} required /></label>
                  <label>{t('workflowOperator')}<select value={step.operator} onChange={(event) => updateStep(index, { ...step, operator: event.target.value as typeof step.operator })}>
                    <option value="equals">{t('workflowCompareEquals')}</option><option value="not_equals">{t('workflowCompareNotEquals')}</option><option value="greater_than">{t('workflowCompareGreater')}</option><option value="greater_or_equal">{t('workflowCompareAtLeast')}</option><option value="less_than">{t('workflowCompareLess')}</option><option value="less_or_equal">{t('workflowCompareAtMost')}</option><option value="contains">{t('workflowCompareContains')}</option>
                  </select></label>
                  <label>{t('workflowValueType')}<select value={scalarType(step.value)} onChange={(event) => {
                    const kind = event.target.value;
                    const value: JsonScalar = kind === 'number' ? 0 : kind === 'boolean' ? false : kind === 'null' ? null : '';
                    updateStep(index, { ...step, value });
                  }}><option value="string">{t('workflowString')}</option><option value="number">{t('workflowNumber')}</option><option value="boolean">{t('workflowBoolean')}</option><option value="null">{t('workflowNull')}</option></select></label>
                  {typeof step.value === 'string' && <label>{t('workflowValue')}<input value={step.value} onChange={(event) => updateStep(index, { ...step, value: event.target.value })} maxLength={500} /></label>}
                  {typeof step.value === 'number' && <label>{t('workflowValue')}<input type="number" value={step.value} onChange={(event) => updateStep(index, { ...step, value: Number(event.target.value) })} /></label>}
                  {typeof step.value === 'boolean' && <label>{t('workflowValue')}<select value={String(step.value)} onChange={(event) => updateStep(index, { ...step, value: event.target.value === 'true' })}><option value="true">true</option><option value="false">false</option></select></label>}
                  {step.value === null && <label>{t('workflowValue')}<input value="null" disabled /></label>}
                </div>}
                {step.kind === 'approval' && <div className="workflow-fields"><label>{t('workflowApprovalMessage')}<input value={step.message} onChange={(event) => updateStep(index, { ...step, message: event.target.value })} maxLength={2000} required /></label><label>{t('workflowExpiresAfter')}<input type="number" min={1} max={10080} value={step.expiresAfterMinutes} onChange={(event) => updateStep(index, { ...step, expiresAfterMinutes: Number(event.target.value) })} required /></label></div>}
                {step.kind === 'brain_rewrite' && <div className="workflow-fields">
                  <label>{t('flowTone')}<select value={step.tone} onChange={event=>updateStep(index,{...step,tone:event.target.value as typeof step.tone})}>
                    <option value="concise">{t('flowConcise')}</option><option value="friendly">{t('flowFriendly')}</option><option value="formal">{t('flowFormal')}</option>
                  </select></label>
                  <p className="workflow-help">{t('flowBrainHint')}</p>
                </div>}
                {step.kind === 'email_send' && <p className="workflow-help">{t('flowSendHint')}</p>}
                {step.kind === 'email_draft' && <div className="workflow-fields">
                  <label>{t('flowRecipient')}<input type="email" required maxLength={254} value={step.recipient} onChange={event=>updateStep(index,{...step,recipient:event.target.value})} /></label>
                  <label>{t('flowSubject')}<input required maxLength={160} value={step.subject} onChange={event=>updateStep(index,{...step,subject:event.target.value})} /></label>
                  <label className="workflow-wide-field">{t('workflowMessage')}<textarea required maxLength={4000} value={step.message} onChange={event=>updateStep(index,{...step,message:event.target.value})} /></label>
                  <p className="workflow-wide-field workflow-help">{t('flowDraftHint')} {Object.keys(example).filter(key=>workflowDraftFields.has(key)).map(key=>'{{'+key+'}}').join(' ')}</p>
                </div>}
                {step.kind === 'notification' && <div className="workflow-fields"><label>{t('workflowSeverity')}<select value={step.severity} onChange={(event) => updateStep(index, { ...step, severity: event.target.value as typeof step.severity })}><option value="info">info</option><option value="notice">notice</option><option value="warning">warning</option><option value="critical">critical</option></select></label><label>{t('workflowNotificationTitle')}<input value={step.title} onChange={(event) => updateStep(index, { ...step, title: event.target.value })} maxLength={120} required /></label><label className="workflow-wide-field">{t('workflowMessage')}<textarea value={step.message} onChange={(event) => updateStep(index, { ...step, message: event.target.value })} maxLength={2000} required /></label></div>}
              </article>)}
            </div>
          </section>

          <div className="workflow-editor-actions"><button className="button button-primary" type="submit" disabled={saving || confirmArchive}>{saving ? t('loading') : t('workflowSave')}</button></div>

          <section className="workflow-subsection workflow-preview">
            <div className="workflow-section-heading"><div><h3>{t('workflowDryRun')}</h3><p className="workflow-help">{t('workflowDryRunHint')}</p></div><button type="button" className="button button-secondary" onClick={() => void preview()} disabled={previewing}>{previewing ? t('loading') : t('workflowRunDryRun')}</button></div>
            <label>{t('workflowSampleDetails')}<textarea className="workflow-json-input" value={sampleDetails} onChange={(event) => { setSampleDetails(event.target.value); setPlan(null); }} spellCheck={false} /></label>
            {customDetails !== null && <button className="small-button" type="button" onClick={() => {setSampleDetails(null); setLocalError(''); setPlan(null);}}>{t('flowReload')}</button>}
            {localError && <p role="alert" className="workflow-local-error">{localError}</p>}
            {plan && <div className="workflow-plan"><div><strong>{t('workflowStatus')}</strong><span className={`workflow-plan-status ${plan.status}`}>{plan.status}</span></div><pre>{JSON.stringify(plan, null, 2)}</pre></div>}
          </section>
        </div>
      </form>
    </div>
    <WorkflowDrafts t={t} />
  </>;
}

function DeadLettersPage({ events, jobs, connectorRuns, connectorUnknownOutcomes, stagingBatches, t, locale, onAction, onRefresh }: {
  events: DeadLetter[];
  jobs: BackgroundJobDeadLetter[];
  connectorRuns: ConnectorRunDeadLetter[];
  connectorUnknownOutcomes: ConnectorRunUnknownOutcome[];
  stagingBatches: ConnectorStagingBatch[];
  t: (key: MessageKey) => string;
  locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
  onRefresh: () => void;
}) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [reviewedRun,setReviewedRun]=useState<string|null>(null);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [stagingRows, setStagingRows] = useState<ConnectorStagingRow[]>([]);
  const [stagingRowsLoading, setStagingRowsLoading] = useState<string | null>(null);
  const [stagingRowsError, setStagingRowsError] = useState('');
  const [stagingMappings, setStagingMappings] = useState<Record<string, ConnectorStagingMapping>>({});
  const [stagingPreviews, setStagingPreviews] = useState<Record<string, ProductImportPreview>>({});
  const [stagingPreviewLoading, setStagingPreviewLoading] = useState<string | null>(null);
  const [stagingCommitLoading, setStagingCommitLoading] = useState<string | null>(null);
  const defaultStagingMapping: ConnectorStagingMapping = {
    sku: 'sku', name: 'name', category: 'category', uom: 'uom', reorderPoint: 'reorderPoint', safetyStock: 'safetyStock', maxStock: 'maxStock', barcode: 'barcode', tags: 'tags', unitVolumeCm3: 'unitVolumeCm3',
  };

  const toggleStagingRows = async (batchId: string) => {
    setStagingRowsError('');
    if (expandedBatchId === batchId) {
      setExpandedBatchId(null);
      setStagingRows([]);
      return;
    }
    setStagingRowsLoading(batchId);
    try {
      const rows = await get<ConnectorStagingRow[]>(`/bridge/connector-staging/batches/${encodeURIComponent(batchId)}/rows`);
      setStagingRows(rows);
      setExpandedBatchId(batchId);
      setStagingMappings((previous) => ({ ...previous, [batchId]: previous[batchId] ?? { ...defaultStagingMapping } }));
    } catch (issue) {
      setStagingRowsError(issue instanceof Error ? issue.message : t('connectorStagingUnavailable'));
    } finally {
      setStagingRowsLoading(null);
    }
  };
  const previewStagingBatch = async (batchId: string) => {
    setStagingRowsError('');
    setStagingPreviewLoading(batchId);
    try {
      const preview = await post<ProductImportPreview>(`/bridge/connector-staging/batches/${encodeURIComponent(batchId)}/preview`, stagingMappings[batchId] ?? defaultStagingMapping);
      setStagingPreviews((previous) => ({ ...previous, [batchId]: preview }));
    } catch (issue) {
      setStagingRowsError(issue instanceof Error ? issue.message : t('connectorStagingUnavailable'));
    } finally {
      setStagingPreviewLoading(null);
    }
  };
  return <>
    <PageHeading eyebrow={t('systemOperations')} title={t('deadLettersTitle')} subtitle={t('deadLettersSubtitle')}
      action={<button className="button button-secondary" onClick={onRefresh}><svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 17 6l3 6M4 12l3 6a7 7 0 0 0 11.5-3"/></svg>{t('refresh')}</button>} />
    <section className="panel activity-panel">
      <PanelHeader title={`${t('deadLetters')} · ${events.length}`} subtitle={t('deadLetterTableSubtitle')} />
      <div className="table-scroll"><table><thead><tr>
        <th>{t('eventType')}</th><th>{t('resource')}</th><th>{t('attempts')}</th><th>{t('failureDetails')}</th><th>{t('when')}</th><th>{t('replayReason')}</th><th />
      </tr></thead><tbody>
        {events.map((event) => {
          const reason = reasons[event.id] ?? '';
          return <tr key={event.id}>
            <td><div className="plain-product"><strong>{event.eventType}</strong><small>{event.id}</small></div></td>
            <td><div className="plain-product"><strong>{event.aggregateType}</strong><small>{event.aggregateId}</small></div></td>
            <td className="number-cell">{event.attempts}</td>
            <td><details><summary>{t('showDetails')}</summary><code>{event.lastError || t('noErrorDetails')}</code></details></td>
            <td>{formatTime(event.occurredAt, locale)}</td>
            <td><label className="sr-only" htmlFor={`replay-reason-${event.id}`}>{t('replayReason')}</label><input id={`replay-reason-${event.id}`} value={reason}
              onChange={(inputEvent) => setReasons((previous) => ({ ...previous, [event.id]: inputEvent.target.value }))}
              placeholder={t('replayReasonPlaceholder')} minLength={3} maxLength={240} /></td>
            <td><button className="button button-secondary" disabled={reason.trim().length < 3 || replayingId !== null}
              onClick={() => {
                setReplayingId(event.id);
                void onAction(() => post(`/outbox/dead-letters/${encodeURIComponent(event.id)}/replay`, { reason }), t('outboxReplayed'))
                  .then((saved) => { if (saved) setReasons((previous) => ({ ...previous, [event.id]: '' })); })
                  .finally(() => setReplayingId(null));
              }}>{replayingId === event.id ? t('replaying') : t('replay')}</button></td>
          </tr>;
        })}
        {events.length === 0 && <tr><td colSpan={7} className="empty-row">{t('deadLettersEmpty')}</td></tr>}
      </tbody></table></div>
    </section>
    <section className="panel activity-panel">
      <PanelHeader title={`${t('jobDeadLetters')} · ${jobs.length}`} subtitle={t('jobDeadLetterTableSubtitle')} />
      <div className="table-scroll"><table><thead><tr>
        <th>{t('jobType')}</th><th>{t('target')}</th><th>{t('attempts')}</th><th>{t('failureDetails')}</th><th>{t('scheduledFor')}</th><th>{t('lastFailure')}</th><th>{t('replayReason')}</th><th />
      </tr></thead><tbody>
        {jobs.map((job) => {
          const reasonKey = `job:${job.id}`;
          const reason = reasons[reasonKey] ?? '';
          return <tr key={job.id}>
            <td><div className="plain-product"><strong>{job.jobType}</strong><small>{job.id}</small></div></td>
            <td><div className="plain-product"><strong>{job.targetId}</strong>{job.workflowVersion !== null && <small>{t('workflowVersion')} {job.workflowVersion}</small>}</div></td>
            <td className="number-cell">{job.attempts}</td>
            <td><details><summary>{t('showDetails')}</summary><code>{job.lastError || t('noErrorDetails')}</code></details></td>
            <td>{formatTime(job.scheduledAt, locale)}</td>
            <td>{formatTime(job.failedAt, locale)}</td>
            <td><label className="sr-only" htmlFor={`job-replay-reason-${job.id}`}>{t('replayReason')}</label><input id={`job-replay-reason-${job.id}`} value={reason}
              onChange={(inputEvent) => setReasons((previous) => ({ ...previous, [reasonKey]: inputEvent.target.value }))}
              placeholder={t('replayReasonPlaceholder')} minLength={3} maxLength={240} /></td>
            <td><button className="button button-secondary" disabled={reason.trim().length < 3 || replayingId !== null}
              onClick={() => {
                setReplayingId(reasonKey);
                void onAction(() => post(`/background-jobs/dead-letters/${encodeURIComponent(job.id)}/replay`, { reason }), t('jobReplayed'))
                  .then((saved) => { if (saved) setReasons((previous) => ({ ...previous, [reasonKey]: '' })); })
                  .finally(() => setReplayingId(null));
              }}>{replayingId === reasonKey ? t('replaying') : t('replay')}</button></td>
          </tr>;
        })}
        {jobs.length === 0 && <tr><td colSpan={8} className="empty-row">{t('jobDeadLettersEmpty')}</td></tr>}
      </tbody></table></div>
    </section>
    <section className="panel activity-panel">
      <PanelHeader title={`${t('connectorDeadLetters')} · ${connectorRuns.length}`} subtitle={t('connectorDeadLettersSubtitle')} />
      <div className="table-scroll"><table><thead><tr>
        <th>{t('connectorId')}</th><th>{t('connectorDirection')}</th><th>{t('objectType')}</th><th>{t('attempts')}</th><th>{t('failureDetails')}</th><th>{t('lastFailure')}</th><th>{t('replayReason')}</th><th />
      </tr></thead><tbody>
        {connectorRuns.map((run) => {
          const reasonKey = `connector:${run.runId}`;
          const reason = reasons[reasonKey] ?? '';
          const review=run.lastErrorCode==='RESTORE_REVIEW';
          return <tr key={run.runId}>
            <td><div className="plain-product"><strong>{run.connectorId}</strong><small>{run.runId}</small></div></td>
            <td>{run.direction}</td><td>{run.objectType}</td><td className="number-cell">{run.attempts}</td>
            <td><details><summary>{run.lastErrorCode || t('showDetails')}</summary><code>{run.lastError || t('noErrorDetails')}</code></details></td>
            <td>{formatTime(run.failedAt, locale)}</td>
            <td>{review && <label className="restore-review"><input type="checkbox" checked={reviewedRun===run.runId}
              onChange={event=>setReviewedRun(event.target.checked?run.runId:null)}/>
              {locale==='de'?'Ich habe im Zielsystem geprüft, dass dieser Vorgang noch nicht ausgeführt wurde.':'I checked the destination and verified that this operation has not been applied.'}</label>}
              <label className="sr-only" htmlFor={`connector-replay-reason-${run.runId}`}>{t('replayReason')}</label><input id={`connector-replay-reason-${run.runId}`} value={reason}
              onChange={(inputEvent) => setReasons((previous) => ({ ...previous, [reasonKey]: inputEvent.target.value }))}
              placeholder={t('replayReasonPlaceholder')} minLength={3} maxLength={240} /></td>
            <td><button className="button button-secondary" disabled={reason.trim().length < 3 || replayingId !== null || (review && reviewedRun!==run.runId)}
              onClick={() => {
                setReplayingId(reasonKey);
                setReviewedRun(null);
                void onAction(() => post(`/bridge/connector-runs/dead-letters/${encodeURIComponent(run.runId)}/replay`, { reason,...(review?{confirmedNotApplied:true}:{}) }), t('connectorRunReplayed'))
                  .then((saved) => { if (saved) setReasons((previous) => ({ ...previous, [reasonKey]: '' })); })
                  .finally(() => setReplayingId(null));
              }}>{replayingId === reasonKey ? t('replaying') : t('replay')}</button></td>
          </tr>;
        })}
        {connectorRuns.length === 0 && <tr><td colSpan={8} className="empty-row">{t('connectorDeadLettersEmpty')}</td></tr>}
      </tbody></table></div>
    </section>
    <section className="panel activity-panel">
      <PanelHeader title={`${t('connectorUnknownOutcomes')} · ${connectorUnknownOutcomes.length}`} subtitle={t('connectorUnknownSubtitle')} />
      <div className="table-scroll"><table><thead><tr>
        <th>{t('connectorId')}</th><th>{t('connectorDirection')}</th><th>{t('objectType')}</th><th>{t('attempts')}</th><th>{t('failureDetails')}</th><th>{t('lastFailure')}</th>
      </tr></thead><tbody>
        {connectorUnknownOutcomes.map((run) => <tr key={run.runId}>
          <td><div className="plain-product"><strong>{run.connectorId}</strong><small>{run.runId}</small></div></td>
          <td>{run.direction}</td><td>{run.objectType}</td><td className="number-cell">{run.attempts}</td>
          <td><code>{run.lastErrorCode || t('connectorOutcomeUnknown')}</code><p>{run.lastError}</p></td>
          <td>{formatTime(run.unresolvedAt, locale)}</td>
        </tr>)}
        {connectorUnknownOutcomes.length === 0 && <tr><td colSpan={6} className="empty-row">{t('connectorUnknownEmpty')}</td></tr>}
      </tbody></table></div>
    </section>
    <section className="panel activity-panel">
      <PanelHeader title={`${t('connectorStagingBatches')} · ${stagingBatches.length}`} subtitle={t('connectorStagingSubtitle')} />
      {stagingRowsError && <p className="module-data-error" role="alert">{stagingRowsError}</p>}
      <div className="table-scroll"><table><thead><tr>
        <th>{t('connectorId')}</th><th>{t('objectType')}</th><th>{t('mappingVersion')}</th><th>{t('rows')}</th><th>{t('receipt')}</th><th>{t('status')}</th><th>{t('when')}</th><th />
      </tr></thead><tbody>
        {stagingBatches.map((batch) => <tr key={batch.id}>
          <td><div className="plain-product"><strong>{batch.connectorId}</strong><small>{batch.id}</small></div></td>
          <td>{batch.objectType}</td><td>{batch.mappingVersion}</td><td className="number-cell">{batch.rowCount}</td>
          <td><code>{batch.receiptId}</code>{batch.remoteVersion && <small>{batch.remoteVersion}</small>}</td>
          <td>{t(batch.status === 'pending_review' ? 'stagingPendingReview' : batch.status === 'committed' ? 'stagingCommitted' : 'stagingDiscarded')}</td>
          <td>{formatTime(batch.createdAt, locale)}</td>
          <td><button className="button button-secondary" disabled={stagingRowsLoading !== null}
            aria-expanded={expandedBatchId === batch.id}
            onClick={() => void toggleStagingRows(batch.id)}>
            {stagingRowsLoading === batch.id ? t('loading') : expandedBatchId === batch.id ? t('hideRows') : t('viewRows')}
          </button></td>
        </tr>)}
        {stagingBatches.length === 0 && <tr><td colSpan={8} className="empty-row">{t('connectorStagingEmpty')}</td></tr>}
      </tbody></table></div>
      {expandedBatchId && <div className="table-scroll connector-staging-rows"><table><thead><tr><th>{t('rowNumber')}</th><th>{t('status')}</th><th>{t('record')}</th><th>{t('rowIssues')}</th></tr></thead><tbody>
        {stagingRows.map((row) => <tr key={row.rowNumber}><td className="number-cell">{row.rowNumber}</td>
          <td>{t(row.status === 'ready' ? 'stagingRowReady' : 'stagingRowNeedsReview')}</td>
          <td><pre className="connector-json">{JSON.stringify(row.record, null, 2)}</pre></td>
          <td><pre className="connector-json">{row.issues.length ? JSON.stringify(row.issues, null, 2) : '—'}</pre></td>
        </tr>)}
        {stagingRows.length === 0 && <tr><td colSpan={4} className="empty-row">{t('connectorStagingRowsEmpty')}</td></tr>}
      </tbody></table></div>}
      {expandedBatchId && stagingBatches.find((batch) => batch.id === expandedBatchId)?.status === 'pending_review' && <div className="connector-staging-import">
        <div className="workflow-section-heading"><div><h3>{t('connectorMapFields')}</h3><p className="workflow-help">{t('connectorMappingHint')}</p></div></div>
        <div className="form-grid connector-mapping-grid">
          {([
            ['sku', 'mapSku'], ['name', 'mapName'], ['category', 'mapCategory'], ['uom', 'mapUom'],
            ['reorderPoint', 'mapReorderPoint'], ['safetyStock', 'mapSafetyStock'], ['maxStock', 'mapMaxStock'], ['barcode', 'mapBarcode'], ['tags', 'mapTags'], ['unitVolumeCm3', 'mapUnitVolume'],
          ] as Array<[keyof ConnectorStagingMapping, MessageKey]>).map(([field, label]) => <label key={field}>{t(label)}
            <input value={stagingMappings[expandedBatchId]?.[field] ?? defaultStagingMapping[field]}
              placeholder={t('connectorSourcePath')}
              onChange={(event) => {
                setStagingMappings((previous) => ({
                  ...previous, [expandedBatchId]: { ...(previous[expandedBatchId] ?? defaultStagingMapping), [field]: event.target.value },
                }));
                setStagingPreviews((previous) => {
                  const next = { ...previous };
                  delete next[expandedBatchId];
                  return next;
                });
              }} />
          </label>)}
        </div>
        <div className="workflow-editor-actions connector-staging-actions">
          <button className="button button-secondary" disabled={stagingPreviewLoading !== null || stagingCommitLoading !== null}
            onClick={() => void previewStagingBatch(expandedBatchId)}>
            {stagingPreviewLoading === expandedBatchId ? t('connectorPreviewLoading') : t('connectorPreviewMapping')}
          </button>
          {stagingPreviews[expandedBatchId]?.valid && <button className="button button-primary" disabled={stagingPreviewLoading !== null || stagingCommitLoading !== null}
            onClick={() => {
              const mapping = stagingMappings[expandedBatchId] ?? defaultStagingMapping;
              setStagingCommitLoading(expandedBatchId);
              void onAction(() => postWithIdempotency(
                `/bridge/connector-staging/batches/${encodeURIComponent(expandedBatchId)}/commit`, mapping,
                `connector.staging.commit:${expandedBatchId}`,
              ), t('connectorCommitSuccess')).then((saved) => {
                if (saved) {
                  setExpandedBatchId(null);
                  setStagingRows([]);
                  setStagingPreviews((previous) => {
                    const next = { ...previous };
                    delete next[expandedBatchId];
                    return next;
                  });
                }
              }).finally(() => setStagingCommitLoading(null));
            }}>
            {stagingCommitLoading === expandedBatchId ? t('connectorCommitLoading') : t('connectorCommitValidRows')}
          </button>}
        </div>
        {stagingPreviews[expandedBatchId] && <div className="connector-staging-preview" role="status">
          <strong>{t('connectorPreviewResults')}: {stagingPreviews[expandedBatchId].validRows}/{stagingPreviews[expandedBatchId].totalRows} {t('connectorValidRows')}</strong>
          {stagingPreviews[expandedBatchId].fileIssues.map((issue, index) => <p key={`file-${index}`}>{issue}</p>)}
          {stagingPreviews[expandedBatchId].rows.filter((row) => !row.valid).map((row) => <p key={row.rowNumber}>{t('rowNumber')} {row.rowNumber}: {row.issues.join(' ')}</p>)}
        </div>}
      </div>}
    </section>
  </>;
}

function rectanglesOverlap(left: DashboardWidget, right: DashboardWidget): boolean {
  return left.x < right.x + right.width && left.x + left.width > right.x
    && left.y < right.y + right.height && left.y + left.height > right.y;
}

function canPlaceWidget(candidate: DashboardWidget, others: readonly DashboardWidget[]): boolean {
  return candidate.x >= 0 && candidate.x + candidate.width <= 12
    && candidate.y >= 0 && candidate.y + candidate.height <= 144
    && others.every((other) => !rectanglesOverlap(candidate, other));
}

function nextWidgetSlot(widgets: readonly DashboardWidget[]): Pick<DashboardWidget, 'x' | 'y' | 'width' | 'height'> | null {
  for (let y = 0; y <= 140; y += 4) {
    for (const x of [0, 6]) {
      const candidate = { x, y, width: 6, height: 4 };
      if (canPlaceWidget({ ...candidate, instanceId: 'candidate', moduleId: 'candidate', config: {} }, widgets)) return candidate;
    }
  }
  return null;
}

function changedLayoutPlacement(
  layout: DashboardLayout,
  instanceId: string,
  breakpoint: DashboardBreakpoint,
  change: Partial<GridPlacement>,
): DashboardLayout | null {
  const ordered = orderDashboardWidgets(layout.widgets);
  const index = ordered.findIndex((widget) => widget.instanceId === instanceId);
  if (index < 0) return null;
  const target = ordered[index]!;
  const candidate = breakpoint === 'wide'
    ? { ...target, ...change }
    : {
      ...target,
      responsive: {
        ...target.responsive,
        [breakpoint]: { ...resolveWidgetPlacement(target, breakpoint, ordered.slice(0, index)), ...change },
      },
    };
  const widgets = layout.widgets.map((widget) => widget.instanceId === instanceId ? candidate : widget);
  const orderedUpdated = orderDashboardWidgets(widgets);
  const columnCount = breakpoint === 'wide' ? 12 : breakpoint === 'tablet' ? 8 : 4;
  const placements = orderedUpdated.map((widget, position) =>
    resolveWidgetPlacement(widget, breakpoint, orderedUpdated.slice(0, position)));
  for (let position = 0; position < placements.length; position += 1) {
    const placement = placements[position]!;
    if (placement.x < 0 || placement.y < 0 || placement.x + placement.width > columnCount || placement.y + placement.height > 144) return null;
    if (placements.slice(0, position).some((other) =>
      placement.x < other.x + other.width && placement.x + placement.width > other.x
      && placement.y < other.y + other.height && placement.y + placement.height > other.y)) return null;
  }
  return { ...layout, widgets };
}

function DashboardModuleGrid({ layout, modules, locale, t, previewBreakpoint }: {
  layout: DashboardLayout; modules: ManagedModule[]; locale: Locale; t: (key: MessageKey) => string;
  previewBreakpoint?: DashboardBreakpoint;
}) {
  const widgets = orderDashboardWidgets(layout.widgets);
  if (widgets.length === 0) return null;
  return <section className="dashboard-module-section" aria-label={t('dashboardModulesTitle')}>
    <div className="dashboard-module-heading"><div className="eyebrow">SQUIRREL · MODULES</div><h2>{t('dashboardModulesTitle')}</h2></div>
    <div className={`dashboard-widget-grid${previewBreakpoint ? ` preview-${previewBreakpoint}` : ''}`}>
      {widgets.map((widget, index) => {
        const module = modules.find((candidate) => candidate.moduleId === widget.moduleId);
        if (!module) return null;
        const preceding = widgets.slice(0, index);
        const wide = resolveWidgetPlacement(widget, 'wide', preceding);
        const tablet = resolveWidgetPlacement(widget, 'tablet', preceding);
        const mobile = resolveWidgetPlacement(widget, 'mobile', preceding);
        const style = {
          '--wide-x': wide.x, '--wide-y': wide.y, '--wide-width': wide.width, '--wide-height': wide.height,
          '--tablet-x': tablet.x, '--tablet-y': tablet.y, '--tablet-width': tablet.width, '--tablet-height': tablet.height,
          '--mobile-x': mobile.x, '--mobile-y': mobile.y, '--mobile-width': mobile.width, '--mobile-height': mobile.height,
        } as CSSProperties;
        return <div key={widget.instanceId} className="dashboard-widget" style={style}>
          <ModuleCard module={module} locale={locale} t={t} variant="dashboard" configOverride={widget.config} />
        </div>;
      })}
    </div>
  </section>;
}

function StudioPage({ modules, revision, locale, t, onSaved, onShowDashboard }: {
  modules: ManagedModule[]; revision: DashboardLayoutRevision; locale: Locale; t: (key: MessageKey) => string;
  onSaved: () => Promise<void>; onShowDashboard: () => void;
}) {
  const [editor, setEditor] = useState<DashboardLayoutEditorState | null>(null);
  const [draft, setDraft] = useState<DashboardLayout>(revision.layout);
  const [history, setHistory] = useState<DashboardLayoutHistoryEntry[]>([]);
  const [breakpoint, setBreakpoint] = useState<DashboardBreakpoint>('wide');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const visualModules = modules.filter((module) => module.kind === 'visual' && module.renderer);
  const enabledVisualModules = visualModules.filter((module) => module.enabled);
  const baseline = editor?.draft?.layout ?? editor?.published.layout ?? revision.layout;
  const isDirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const refreshEditor = useCallback(async () => {
    const [state, entries] = await Promise.all([
      get<DashboardLayoutEditorState>('/dashboard/layout/editor'),
      get<DashboardLayoutHistoryEntry[]>('/dashboard/layout/history'),
    ]);
    setEditor(state);
    setHistory(entries);
    setDraft(state.draft?.layout ?? state.published.layout);
  }, []);

  useEffect(() => {
    void refreshEditor().catch(() => setError(t('layoutHistoryUnavailable')));
  }, [refreshEditor, t]);

  const addWidget = (module: ModuleDescriptor) => {
    const slot = nextWidgetSlot(draft.widgets);
    if (!slot || draft.widgets.length >= 12 || !module.renderer) return;
    const widget: DashboardWidget = {
      instanceId: crypto.randomUUID(), moduleId: module.moduleId,
      ...slot, config: structuredClone(module.renderer.config),
    };
    setDraft((current) => ({ ...current, widgets: [...current.widgets, widget] }));
    setError(''); setSavedNotice('');
  };

  const placementFor = (widget: DashboardWidget): GridPlacement => {
    const ordered = orderDashboardWidgets(draft.widgets);
    const index = ordered.findIndex((item) => item.instanceId === widget.instanceId);
    return resolveWidgetPlacement(widget, breakpoint, ordered.slice(0, Math.max(index, 0)));
  };

  const changeWidget = (instanceId: string, change: Partial<GridPlacement>) => {
    setDraft((current) => {
      return changedLayoutPlacement(current, instanceId, breakpoint, change) ?? current;
    });
    setError(''); setSavedNotice('');
  };

  const canChangeWidget = (widget: DashboardWidget, change: Partial<GridPlacement>) =>
    changedLayoutPlacement(draft, widget.instanceId, breakpoint, change) !== null;
  const orderedDraft = orderDashboardWidgets(draft.widgets);
  const breakpointLabel = breakpoint === 'wide' ? t('layoutWide') : breakpoint === 'tablet' ? t('layoutTablet') : t('layoutMobile');

  const save = async () => {
    setBusy(true); setError(''); setSavedNotice('');
    try {
      if (!editor) return;
      await put<DashboardLayoutRevision>('/dashboard/layout', { expectedVersion: editor.currentVersion, layout: draft });
      await refreshEditor();
      setSavedNotice(t('layoutDraftSaved'));
    } catch (issue) {
      setError(issue instanceof ApiError && issue.code === 'LAYOUT_VERSION_CONFLICT' ? t('layoutConflict') : t('layoutSaveFailed'));
    } finally { setBusy(false); }
  };

  const publish = async () => {
    setBusy(true); setError(''); setSavedNotice('');
    try {
      if (!editor?.draft?.revisionId || isDirty) return;
      await post<DashboardLayoutRevision>('/dashboard/layout/publish', {
        expectedVersion: editor.currentVersion, draftRevisionId: editor.draft.revisionId,
      });
      await refreshEditor();
      await onSaved();
      setSavedNotice(t('layoutPublished'));
    } catch (issue) {
      setError(issue instanceof ApiError && ['LAYOUT_VERSION_CONFLICT', 'LAYOUT_DRAFT_CHANGED'].includes(issue.code ?? '') ? t('layoutConflict') : t('layoutPublishFailed'));
    } finally { setBusy(false); }
  };

  const restore = async (entry: DashboardLayoutHistoryEntry) => {
    setBusy(true); setError(''); setSavedNotice('');
    try {
      if (!editor) return;
      await post<DashboardLayoutRevision>(`/dashboard/layout/restore/${encodeURIComponent(entry.revisionId)}`, { expectedVersion: editor.currentVersion });
      await refreshEditor();
      setSavedNotice(t('layoutRestoredToDraft'));
    } catch (issue) {
      setError(issue instanceof ApiError && issue.code === 'LAYOUT_VERSION_CONFLICT' ? t('layoutConflict') : t('layoutRestoreFailed'));
    } finally { setBusy(false); }
  };

  return <>
    <PageHeading eyebrow="SQUIRREL · STUDIO" title={t('studioTitle')} subtitle={t('studioSubtitle')} action={<button className="button button-secondary" onClick={onShowDashboard}>{t('layoutOpenDashboard')}</button>} />
    <div className="studio-grid">
      <section className="panel studio-panel" aria-labelledby="studio-editor-title">
        <PanelHeader title={t('layoutEditorTitle')} subtitle={`${t('layoutPublishedTag')} v${editor?.published.version ?? revision.version}${editor?.draft ? ` · ${t('layoutDraftTag')} v${editor.draft.version}` : ''}`} />
        <div className="studio-panel-body">
          <div className="studio-breakpoints" role="group" aria-label={t('layoutBreakpoints')}>
            {(['wide', 'tablet', 'mobile'] as const).map((value) => <button
              key={value} type="button" className={`button ${breakpoint === value ? 'button-primary' : 'button-secondary'}`}
              aria-pressed={breakpoint === value} disabled={busy} onClick={() => setBreakpoint(value)}
            >{t(value === 'wide' ? 'layoutWide' : value === 'tablet' ? 'layoutTablet' : 'layoutMobile')}</button>)}
          </div>
          <p className="studio-breakpoint-note">{t('layoutEditingBreakpoint')}: {breakpointLabel}</p>
          <h3>{t('layoutAddWidgets')}</h3>
          <div className="studio-add-list">
            {enabledVisualModules.map((module) => <button key={module.moduleId} className="button button-secondary" disabled={busy || draft.widgets.length >= 12 || !nextWidgetSlot(draft.widgets)} onClick={() => addWidget(module)}>
              <span aria-hidden="true">＋</span>{localizedText(module.name, locale)}
            </button>)}
            {enabledVisualModules.length === 0 && <p className="studio-muted">{t('layoutNoModules')}</p>}
          </div>
          <h3>{t('layoutWidgets')}</h3>
          <div className="studio-widget-list">
            {orderedDraft.map((widget) => {
              const module = visualModules.find((candidate) => candidate.moduleId === widget.moduleId);
              if (!module) return null;
              const name = localizedText(module.name, locale);
              const placement = placementFor(widget);
              const columns = breakpoint === 'wide' ? 12 : breakpoint === 'tablet' ? 8 : 4;
              return <article className="studio-widget-item" key={widget.instanceId}>
                <div className="studio-widget-summary"><strong>{name}</strong><span>{breakpointLabel} · {t('layoutWidgetPosition')}: {placement.x + 1}, {placement.y + 1} · {placement.width}×{placement.height}</span></div>
                <div className="studio-widget-controls" role="group" aria-label={`${t('layoutControlsFor')} ${name} · ${breakpointLabel}`}>
                  <button type="button" className="small-button" aria-label={`${t('layoutMoveLeft')} ${name}`} disabled={busy || !canChangeWidget(widget, { x: placement.x - 1 })} onClick={() => changeWidget(widget.instanceId, { x: placement.x - 1 })}>←</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutMoveUp')} ${name}`} disabled={busy || !canChangeWidget(widget, { y: placement.y - 1 })} onClick={() => changeWidget(widget.instanceId, { y: placement.y - 1 })}>↑</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutMoveRight')} ${name}`} disabled={busy || !canChangeWidget(widget, { x: placement.x + 1 })} onClick={() => changeWidget(widget.instanceId, { x: placement.x + 1 })}>→</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutMoveDown')} ${name}`} disabled={busy || !canChangeWidget(widget, { y: placement.y + 1 })} onClick={() => changeWidget(widget.instanceId, { y: placement.y + 1 })}>↓</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutNarrower')} ${name}`} disabled={busy || placement.width <= 1 || !canChangeWidget(widget, { width: placement.width - 1 })} onClick={() => changeWidget(widget.instanceId, { width: placement.width - 1 })}>−</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutWider')} ${name}`} disabled={busy || placement.width >= columns || !canChangeWidget(widget, { width: placement.width + 1 })} onClick={() => changeWidget(widget.instanceId, { width: placement.width + 1 })}>＋</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutShorter')} ${name}`} disabled={busy || placement.height <= 1 || !canChangeWidget(widget, { height: placement.height - 1 })} onClick={() => changeWidget(widget.instanceId, { height: placement.height - 1 })}>−h</button>
                  <button type="button" className="small-button" aria-label={`${t('layoutTaller')} ${name}`} disabled={busy || placement.height >= 12 || !canChangeWidget(widget, { height: placement.height + 1 })} onClick={() => changeWidget(widget.instanceId, { height: placement.height + 1 })}>＋h</button>
                  <button type="button" className="small-button studio-remove" aria-label={`${t('layoutRemoveWidget')} ${name}`} disabled={busy} onClick={() => setDraft((current) => ({ ...current, widgets: current.widgets.filter((item) => item.instanceId !== widget.instanceId) }))}>{t('layoutRemove')}</button>
                </div>
              </article>;
            })}
            {draft.widgets.length === 0 && <p className="studio-muted">{t('layoutNoWidgets')}</p>}
          </div>
          {error && <div role="alert" className="studio-message studio-error">{error}</div>}
          {savedNotice && <div role="status" className="studio-message studio-success">{savedNotice}</div>}
          <div className="studio-save-row">
            <span>{isDirty ? t('layoutUnsaved') : editor?.draft ? t('layoutDraftUnpublished') : t('layoutUpToDate')}</span>
            <div className="studio-save-actions">
              <button type="button" className="button button-secondary" disabled={busy || !isDirty} onClick={() => void save()}>{busy ? t('layoutSaving') : t('layoutSaveDraft')}</button>
              <button type="button" className="button button-primary" disabled={busy || !editor?.draft || isDirty} onClick={() => void publish()}>{t('layoutPublish')}</button>
            </div>
          </div>
        </div>
      </section>
      <section className="panel studio-panel" aria-labelledby="layout-history-title">
        <PanelHeader title={t('layoutHistory')} subtitle={t('layoutHistorySubtitle')} />
        <div className="studio-history-list">
          {history.map((entry) => <div className="studio-history-item" key={entry.revisionId}>
            <div><strong>v{entry.version} · {t(entry.status === 'draft' ? 'layoutDraftTag' : 'layoutPublishedTag')}</strong><small>{formatTime(entry.createdAt, locale)}</small></div>
            {entry.status === 'published' && entry.revisionId !== editor?.published.revisionId && <button className="button button-secondary small-button" disabled={busy || isDirty} onClick={() => void restore(entry)}>{t('layoutRestore')}</button>}
            {entry.status === 'published' && entry.revisionId === editor?.published.revisionId && <span className="studio-current-label">{t('layoutCurrent')}</span>}
          </div>)}
          {history.length === 0 && <p className="studio-muted">{t('layoutNoHistory')}</p>}
        </div>
      </section>
    </div>
    <div className="studio-preview-heading"><div className="eyebrow">{t('layoutPreview')}</div></div>
    <DashboardModuleGrid layout={draft} modules={modules} locale={locale} t={t} previewBreakpoint={breakpoint} />
  </>;
}

function ModulesPage({ modules, locale, t, isAdmin, onAction }: {
  modules: ManagedModule[]; locale: Locale; t: (key: MessageKey) => string; isAdmin: boolean;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  return <>
    <PageHeading eyebrow="SQUIRREL · EXTENSIONS" title={t('modulesTitle')} subtitle={t('modulesSubtitle')} />
    <section className="module-grid" aria-label={t('modulesTitle')}>
      {modules.map((module) => <ModuleCard key={module.moduleId} module={module} locale={locale} t={t} isAdmin={isAdmin} onAction={onAction} />)}
      {modules.length === 0 && <div className="panel module-empty">{t('moduleNoModules')}</div>}
    </section>
  </>;
}

function ModuleCard({ module, locale, t, variant = 'library', configOverride, isAdmin = false, onAction }: {
  module: ManagedModule; locale: Locale; t: (key: MessageKey) => string;
  variant?: 'library' | 'dashboard'; configOverride?: Record<string, unknown>;
  isAdmin?: boolean; onAction?: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
}) {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [dataError, setDataError] = useState('');
  const [dataLoading, setDataLoading] = useState(Boolean(module.renderer?.dataAction));
  useEffect(() => {
    let active = true;
    if (!module.enabled || !module.renderer?.dataAction) {
      setData(null);
      setDataError('');
      setDataLoading(false);
      return () => { active = false; };
    }
    setDataLoading(true);
    setDataError('');
    void get<Record<string, unknown>>(`/modules/${encodeURIComponent(module.moduleId)}/data`)
      .then((result) => { if (active) setData(result); })
      .catch((issue) => { if (active) setDataError(issue instanceof Error ? issue.message : t('moduleDataUnavailable')); })
      .finally(() => { if (active) setDataLoading(false); });
    return () => { active = false; };
  }, [module.enabled, module.moduleId, module.renderer?.dataAction, t]);

  const renderer = module.renderer;
  const config = configOverride ?? renderer?.config ?? {};
  const valueKey = typeof config.valueKey === 'string' ? config.valueKey : '';
  const value = valueKey && data ? data[valueKey] : undefined;
  const localizedConfig = (candidate: unknown): string => {
    if (typeof candidate === 'string') return candidate;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      const values = candidate as Record<string, unknown>;
      const localized = values[locale] ?? values.en ?? Object.values(values)[0];
      return typeof localized === 'string' ? localized : '';
    }
    return '';
  };
  const displayValue = typeof value === 'string' || typeof value === 'number'
    ? new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 3 }).format(Number(value))
    : '—';
  const detailKey = typeof config.detailKey === 'string' ? config.detailKey : '';
  const detailValue = detailKey && data ? data[detailKey] : undefined;

  return <article className={`panel module-card ${variant === 'dashboard' ? 'module-dashboard-card' : ''}`}>
    {variant === 'library' && <><div className="module-card-header"><span className={`module-kind ${module.kind}`}>{t(module.kind === 'visual' ? 'visualModule' : 'logicModule')}</span><span className="module-version">v{module.version}</span></div>
      <h2>{localizedText(module.name, locale)}</h2>
      <p>{localizedText(module.description, locale)}</p>
      <small className="module-id">{module.moduleId}</small><span className={`module-status${module.enabled ? '' : ' disabled'}`}>{t(`moduleState_${module.lifecycleState}` as MessageKey)}</span>
      {module.lifecycleState === 'version_changed' && <small className="module-lifecycle-note">{t('moduleVersionChanged')}: v{module.recordedVersion} → v{module.version}. {t('moduleVersionMigrationRequired')}</small>}
      {isAdmin && <div className="module-lifecycle-actions">
        {module.inUse && <small>{t('moduleInDashboard')}</small>}
        {!module.inUse && module.requiredByEnabledModule && <small>{t('moduleRequiredByEnabled')}</small>}
        <button type="button" className={`button ${module.enabled ? 'button-secondary' : 'button-primary'}`}
          disabled={!onAction || module.lifecycleState === 'version_changed' || (module.enabled && (module.inUse || module.requiredByEnabledModule))}
          onClick={() => void onAction?.(
            () => patch(`/modules/${encodeURIComponent(module.moduleId)}/lifecycle`, { enabled: !module.enabled, expectedVersion: module.stateVersion }),
            module.enabled ? t('moduleDisabled') : t('moduleEnabled'),
          )}>{t(module.enabled ? 'moduleDisable' : 'moduleEnable')}</button>
      </div>}</>}
    {renderer?.component === 'metric-card' && <div className="module-metric">
      {!module.enabled ? <span className="module-data-error">{t('moduleDisabledMessage')}</span>
        : dataLoading ? <span className="module-loading">{t('loading')}</span>
        : dataError ? <span className="module-data-error">{t('moduleDataUnavailable')}</span>
          : <><span className="module-metric-label">{localizedConfig(config.label)}</span>
            <strong>{displayValue}</strong>
            {detailValue !== undefined && <small>{String(detailValue)} {localizedConfig(config.detailLabel)}</small>}
          </>}
    </div>}
    {module.kind === 'logic' && <div className="module-actions">{module.actions.length} {t('moduleActions')}</div>}
  </article>;
}

function downloadCsv(rows: Movement[]) {
  const fields = ['createdAt', 'kind', 'sku', 'productName', 'lotCode', 'expiryDate', 'quantity', 'source', 'destination', 'actorName', 'reason', 'reference'];
  const escape = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s]*[=+@\-]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const content = [fields.join(','), ...rows.map((row) => fields.map((field) => escape(row[field as keyof Movement])).join(','))].join('\r\n');
  saveCsv(content, 'squirrel-movement-history.csv');
}

function saveCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}
