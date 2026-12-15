import { products, opening } from './setup-data.ts';
import { installSqliteMaintenanceGuards } from './workspace-maintenance.ts';
export { resetTableNames, sqliteResetPreview, postgresResetPreview } from './reset-preview.ts';
export { resetSetupDigest } from './reset-setup.ts';
export { sqliteTransaction } from './sqlite-transaction.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuditEventInput, AuditEventRepository } from './audit.ts';
import { migrateConnectorRuns, migrateConnectorStaging, migrateConnectorStagingCommits } from './connector-runs.ts';

export { PostgresAuditEventWriter, PostgresAuditEventRepository } from './postgres-audit-event-writer.ts';

export type { AuditEventInput, AuditEventRepository } from './audit.ts';
export {
  claimConnectorRuns,
  commitConnectorStagingWithinTransaction,
  completeConnectorRun,
  enqueueConnectorRun, prepareConnectorCommit, prepareConnectorRun, groupConnectorIssues, type ConnectorRunInput,
  failConnectorRun,
  getConnectorStagingBatch,
  listConnectorStagingBatches,
  listConnectorStagingRows,
  listConnectorRunDeadLetters,
  listConnectorRunUnknownOutcomes,
  migrateConnectorStaging,
  migrateConnectorStagingCommits,
  migrateConnectorRuns,
  replayDeadLetterConnectorRun,
  type ConnectorRun,
  type ConnectorRunDeadLetterView,
  type ConnectorRunDirection,
  type ConnectorRunQueueOptions,
  type ConnectorRunReplayResult,
  type ConnectorRunRequestData,
  type ConnectorRunResultData,
  type ConnectorRunStatus,
  type ConnectorRunUnknownOutcomeView,
  type ConnectorStagingCommitInput,
  type ConnectorStagingBatch,
  type ConnectorStagingRow,
} from './connector-runs.ts';

export {
  withPostgresTenantTransaction,
  withPostgresSessionLookupTransaction,
  type PostgresConnectionPool,
  type PostgresQueryClient,
  type PostgresTransactionClient,
} from './postgres-tenant-transaction.ts';
export {
  loadPostgresMigrations,
  runPostgresMigrations,
  type PostgresMigration,
  type PostgresMigrationRun,
} from './postgres-migrations.ts';
export { PostgresAuthRepository } from './postgres-auth-repository.ts';
export { SqliteAuthRepository } from './auth-repository.ts';
export { SqliteBrainProviderSettingsRepository, PostgresBrainProviderSettingsRepository } from './brain-provider-settings-repository.ts';
export type {
  BrainProviderKind,
  BrainProviderLocalSettings,
  BrainProviderSettingsContext,
  BrainProviderSettingsRepository,
} from './brain-provider-settings-repository.ts';
export { SqliteWarehouseAccessRequestRepository, WarehouseAccessRequestError } from './warehouse-access-request-repository.ts';
export { PostgresWarehouseAccessRequestRepository } from './postgres-warehouse-access-request-repository.ts';
export type {
  AuthAuditWriter,
  AuthAuditEvent,
  AuthTenantRecord,
  AuthWarehouseGrant,
  AuthRepository,
  AuthRole,
  AuthSessionPrincipal,
  AuthTransaction,
  AuthUserListItem,
  AuthUserRecord,
  WarehouseAccessLevel,
  LoginThrottleScope,
  NewAuthSession,
  NewAuthUser,
} from './auth-repository.ts';
export type {
  WarehouseAccessRequestContext,
  WarehouseAccessRequestDecision,
  WarehouseAccessRequestErrorCode,
  WarehouseAccessRequestOption,
  WarehouseAccessRequestRecord,
  WarehouseAccessRequestRepository,
  WarehouseAccessRequestStatus,
  WarehouseRequestAccessLevel,
  WarehouseRequestRole,
} from './warehouse-access-request-repository.ts';

export const DEMO_TENANT_ID = 'demo-leafypaw';
export const DEMO_ACTOR_ID = 'local-demo-operator';

const schema = `
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    locale TEXT NOT NULL DEFAULT 'en',
    timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
    base_currency TEXT NOT NULL DEFAULT 'EUR' CHECK (length(base_currency) = 3),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS pending_first_setup (
    tenant_id TEXT PRIMARY KEY REFERENCES tenants(id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS workspace_reset_log (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    operation_id TEXT NOT NULL CHECK (length(operation_id)=64 AND operation_id NOT GLOB '*[^0-9a-f]*'),
    actor_id TEXT NOT NULL,
    digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
    generation INTEGER NOT NULL CHECK (generation>0),
    occurred_at TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result='completed'),
    PRIMARY KEY (tenant_id,operation_id), UNIQUE (tenant_id,generation)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS workspace_reset_log_no_update BEFORE UPDATE ON workspace_reset_log
    BEGIN SELECT RAISE(ABORT,'RESET_LOG_APPEND_ONLY'); END;
  CREATE TRIGGER IF NOT EXISTS workspace_reset_log_no_delete BEFORE DELETE ON workspace_reset_log
    BEGIN SELECT RAISE(ABORT,'RESET_LOG_APPEND_ONLY'); END;

  CREATE TABLE IF NOT EXISTS pending_reset_setup (
    tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
    generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND 2147483647),
    code_hash TEXT NOT NULL CHECK (length(code_hash)=64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
    expires_ms INTEGER NOT NULL CHECK (expires_ms>0)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS user_accounts (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    username TEXT NOT NULL,
    username_key TEXT NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'warehouse_manager', 'operator', 'viewer')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, username_key)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    user_id TEXT NOT NULL,
    session_token_hash TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY (tenant_id, user_id) REFERENCES user_accounts(tenant_id, id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(tenant_id, expires_at);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(tenant_id, user_id);

  CREATE TABLE IF NOT EXISTS warehouses (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    timezone TEXT NOT NULL,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, code)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    warehouse_id TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('receiving', 'storage', 'pick-face', 'shipping', 'quarantine', 'zone', 'aisle', 'rack')),
    parent_id TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    capacity_cm3 INTEGER CHECK (capacity_cm3 IS NULL OR capacity_cm3 > 0),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, code),
    FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses(tenant_id, id),
    FOREIGN KEY (tenant_id, parent_id) REFERENCES locations(tenant_id, id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_locations_parent ON locations (tenant_id, parent_id);

  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    sku TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    uom TEXT NOT NULL,
    barcode TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json) AND json_type(tags_json) = 'array'),
    sale_price_minor INTEGER CHECK (sale_price_minor IS NULL OR sale_price_minor >= 0),
    tax_rate_bps INTEGER CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000),
    unit_volume_cm3 INTEGER CHECK (unit_volume_cm3 IS NULL OR unit_volume_cm3 > 0),
    reorder_point_milli INTEGER NOT NULL DEFAULT 0 CHECK (reorder_point_milli >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, sku)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS stock_balances (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    product_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    on_hand_milli INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_milli >= 0),
    reserved_milli INTEGER NOT NULL DEFAULT 0 CHECK (reserved_milli >= 0),
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, product_id, location_id),
    CHECK (reserved_milli <= on_hand_milli),
    FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
    FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    order_number TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    currency_code TEXT NOT NULL DEFAULT 'EUR' CHECK (length(currency_code) = 3),
    status TEXT NOT NULL CHECK (status IN ('reserved', 'shipped', 'cancelled')),
    created_at TEXT NOT NULL,
    shipped_at TEXT,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, order_number)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS order_lines (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    requested_milli INTEGER NOT NULL CHECK (requested_milli > 0),
    shipped_milli INTEGER NOT NULL DEFAULT 0 CHECK (shipped_milli >= 0),
    unit_price_minor INTEGER CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
    tax_rate_bps INTEGER CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id),
    FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    order_line_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
    status TEXT NOT NULL CHECK (status IN ('active', 'fulfilled', 'released')),
    created_at TEXT NOT NULL,
    FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines(tenant_id, id),
    FOREIGN KEY (tenant_id, product_id, location_id) REFERENCES stock_balances(tenant_id, product_id, location_id)
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_tenant_id ON reservations(tenant_id, id);

  CREATE TABLE IF NOT EXISTS pick_confirmations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    order_line_id TEXT NOT NULL,
    reservation_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
    shipped_milli INTEGER NOT NULL DEFAULT 0 CHECK (shipped_milli >= 0 AND shipped_milli <= quantity_milli),
    actor_id TEXT NOT NULL,
    picked_at TEXT NOT NULL,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines(tenant_id, id),
    FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations(tenant_id, id),
    FOREIGN KEY (tenant_id, product_id, location_id) REFERENCES stock_balances(tenant_id, product_id, location_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_pick_confirmations_order_line ON pick_confirmations(tenant_id, order_line_id, picked_at);
  CREATE INDEX IF NOT EXISTS idx_pick_confirmations_reservation ON pick_confirmations(tenant_id, reservation_id);

  CREATE TABLE IF NOT EXISTS inventory_movements (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    kind TEXT NOT NULL CHECK (kind IN ('opening_balance', 'receipt', 'transfer', 'shipment', 'count_adjustment')),
    product_id TEXT NOT NULL,
    source_location_id TEXT,
    destination_location_id TEXT,
    quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
    reason TEXT NOT NULL,
    reference TEXT,
    actor_id TEXT NOT NULL,
    idempotency_key TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
    FOREIGN KEY (tenant_id, source_location_id) REFERENCES locations(tenant_id, id),
    FOREIGN KEY (tenant_id, destination_location_id) REFERENCES locations(tenant_id, id),
    UNIQUE (tenant_id, idempotency_key)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS idempotency_records (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    idempotency_key TEXT NOT NULL,
    action TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, idempotency_key)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    details_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_movements_tenant_created ON inventory_movements(tenant_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_balances_tenant_location ON stock_balances(tenant_id, location_id);
  CREATE INDEX IF NOT EXISTS idx_orders_tenant_created ON orders(tenant_id, created_at DESC);
`;

function now(): string {
  return new Date().toISOString();
}

export function createDatabase(path: string, initialData: 'demo' | 'wizard' = 'demo'): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500; PRAGMA synchronous = FULL;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(schema);
  seedDemo(db, initialData === 'wizard');
  migrateLotTracking(db);
  migrateCycleCountAdjustments(db);
  migrateLoginRateLimits(db);
  migrateDashboardLayouts(db);
  migrateCatalogManagement(db);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('tenants') WHERE name = 'reset_generation'").get()) {
    db.exec('ALTER TABLE tenants ADD COLUMN reset_generation INTEGER NOT NULL DEFAULT 0 CHECK (reset_generation BETWEEN 0 AND 2147483647)');
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('tenants') WHERE name = 'reset_operation'").get()) {
    db.exec("ALTER TABLE tenants ADD COLUMN reset_operation TEXT CHECK (reset_operation IS NULL OR (length(reset_operation)=64 AND reset_operation NOT GLOB '*[^0-9a-f]*'))");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('auth_sessions') WHERE name = 'reset_grant_hash'").get()) {
    db.exec("ALTER TABLE auth_sessions ADD COLUMN reset_grant_hash TEXT CHECK (reset_grant_hash IS NULL OR (length(reset_grant_hash)=64 AND reset_grant_hash NOT GLOB '*[^0-9a-f]*'))");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('auth_sessions') WHERE name = 'client_label'").get()) {
    db.exec('ALTER TABLE auth_sessions ADD COLUMN client_label TEXT CHECK (client_label IS NULL OR length(client_label) BETWEEN 1 AND 64)');
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('user_accounts') WHERE name = 'recovery_hash'").get()) {
    db.exec('ALTER TABLE user_accounts ADD COLUMN recovery_hash TEXT CHECK (recovery_hash IS NULL OR length(recovery_hash) = 64)');
  }
  for (const [column, type] of [['totp_secret', 'TEXT'], ['totp_step', 'INTEGER']] as const) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('user_accounts') WHERE name = ?").get(column)) {
      db.exec(`ALTER TABLE user_accounts ADD COLUMN ${column} ${type}`);
    }
  }
  migrateFinancialSnapshots(db);
  migrateTaxProfiles(db);
  migrateProductBarcodes(db);
  migrateInternalProductBarcodes(db);
  migrateProductTags(db);
  migrateProductSafetyStock(db);
  migrateProductRotationPolicy(db);
  migrateProductMaxStock(db);
  migrateProcurement(db);
  migrateProductSuppliers(db);
  migratePurchaseOrderWarehouses(db);
  migratePurchaseOrderCancellation(db);
  migratePurchaseOrderDiscrepancies(db);
  migratePurchaseOrderDiscrepancyResolutionAction(db);
  migrateAdvanceShipmentNotices(db);
  migrateAdvanceShipmentNoticePackages(db);
  migrateQualityInspections(db);
  migrateCustomerReturnReceipts(db);
  migrateQualityRejectionDispositions(db);
  migratePutawayTasks(db);
  migrateEventOutbox(db);
  migrateWorkflowRuntime(db);
  migrateWorkflowArchive(db);
  migrateBackgroundJobs(db);
  migrateWorkflowScheduleJobs(db);
  migrateWarehouseOrders(db);
  migrateOrderPickTasks(db);
  migrateCustomerDirectory(db);
  migrateStructuralLocationKinds(db);
  for (const table of ['products', 'lots', 'locations']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column=>column.name==='context_note')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN context_note TEXT`);
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_messages (
      tenant_id text NOT NULL,
      id text NOT NULL,
      sender_id text NOT NULL,
      request_key text NOT NULL,
      request_hash text NOT NULL,
      kind text NOT NULL CHECK(kind IN ('direct','info','emergency')),
      body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
      confirmation integer NOT NULL CHECK(confirmation IN (0,1)),
      sent_at text NOT NULL,
      PRIMARY KEY (tenant_id,id),
      UNIQUE (tenant_id,sender_id,request_key),
      FOREIGN KEY (tenant_id,sender_id) REFERENCES user_accounts(tenant_id,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS message_deliveries (
      tenant_id text NOT NULL,
      message_id text NOT NULL,
      recipient_id text NOT NULL,
      read_at text,
      confirmed_at text,
      PRIMARY KEY (tenant_id,message_id,recipient_id),
      FOREIGN KEY (tenant_id,message_id) REFERENCES user_messages(tenant_id,id),
      FOREIGN KEY (tenant_id,recipient_id) REFERENCES user_accounts(tenant_id,id),
      CHECK(confirmed_at IS NULL OR read_at IS NOT NULL)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS message_inbox_idx ON message_deliveries(tenant_id,recipient_id,read_at,message_id);
    CREATE INDEX IF NOT EXISTS message_sent_idx ON user_messages(tenant_id,sender_id,sent_at,id);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_name_settings (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
      allow_duplicates INTEGER NOT NULL CHECK(allow_duplicates IN (0,1)),
      revision TEXT NOT NULL CHECK(length(revision)=36)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS qr_login_settings (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      revision TEXT NOT NULL CHECK(length(revision)=36)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS brain_remote_quotas (
      tenant_id text NOT NULL,
      user_id text NOT NULL,
      destination text NOT NULL CHECK(length(destination)=64),
      daily_limit integer CHECK(daily_limit BETWEEN 0 AND 10000000),
      usage_day text NOT NULL,
      used integer NOT NULL CHECK(used>=0),
      PRIMARY KEY (tenant_id,user_id,destination),
      FOREIGN KEY (tenant_id,user_id) REFERENCES user_accounts(tenant_id,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tenant_brain_remote_selection (
      tenant_id text PRIMARY KEY REFERENCES tenants(id),
      destination text NOT NULL CHECK(length(destination)=64),
      updated_by text NOT NULL,
      updated_at text NOT NULL,
      FOREIGN KEY (tenant_id,updated_by) REFERENCES user_accounts(tenant_id,id)
    ) STRICT;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS reorder_schedules (
      tenant_id TEXT NOT NULL,
      warehouse_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      interval_minutes INTEGER NOT NULL CHECK (interval_minutes BETWEEN 0 AND 43200),
      limit_milli INTEGER NOT NULL CHECK (limit_milli BETWEEN 1 AND 9000000000000),
      next_at TEXT NOT NULL,
      checked_at TEXT,
      batch_id TEXT NOT NULL,
      entries TEXT NOT NULL,
      PRIMARY KEY (tenant_id,warehouse_id),
      FOREIGN KEY (tenant_id,warehouse_id) REFERENCES warehouses(tenant_id,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reorder_due ON reorder_schedules(next_at) WHERE interval_minutes>0;
    CREATE TABLE IF NOT EXISTS order_confirmations (
      tenant_id text NOT NULL,
      order_id text NOT NULL,
      document_number text NOT NULL UNIQUE,
      snapshot text NOT NULL,
      issued_at text NOT NULL,
      issued_by text NOT NULL,
      PRIMARY KEY (tenant_id,order_id),
      FOREIGN KEY (tenant_id,order_id) REFERENCES orders(tenant_id,id),
      FOREIGN KEY (tenant_id,issued_by) REFERENCES user_accounts(tenant_id,id)
    ) STRICT;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS brain_external_history (
      tenant_id text NOT NULL,
      id text NOT NULL,
      actor_id text NOT NULL,
      provider text NOT NULL,
      model text NOT NULL,
      started_at text NOT NULL,
      expires_at text NOT NULL,
      outcome text NOT NULL CHECK(outcome IN ('started','answered','failed')),
      sealed text NOT NULL,
      PRIMARY KEY (tenant_id,id),
      FOREIGN KEY (tenant_id,actor_id) REFERENCES user_accounts(tenant_id,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS brain_history_time ON brain_external_history(tenant_id,started_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS brain_history_expiry ON brain_external_history(tenant_id,expires_at);
  `);
  migratePhysicalCapacity(db);
  migrateTenantModuleLifecycle(db);
  migrateUserWarehouseAccess(db);
  migrateWarehouseAccessRequests(db);
  migrateConnectorRuns(db);
  migrateConnectorStaging(db);
  migrateConnectorStagingCommits(db);
  migrateSerialTracking(db);
  migrateSerialTraceSearch(db);
  migrateSerialCountEvidence(db);
  migrateSerialCountGains(db);
  migrateOrderPacking(db);
  migrateOrderPackingSerialConstraints(db);
  migrateSerialRepacking(db);
  migrateBrainProviderSettings(db);
  installSqliteMaintenanceGuards(db);
  return db;
}

const brainProviderSettingsMigration = '2026-12-12-brain-provider-settings-v1';

/** Store only local model endpoint metadata; credentials are never accepted or persisted here. */
export function migrateBrainProviderSettings(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(brainProviderSettingsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS tenant_brain_provider_settings (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
      provider_kind TEXT NOT NULL CHECK (provider_kind IN ('openai-compatible', 'ollama')),
      base_url TEXT NOT NULL CHECK (length(base_url) BETWEEN 1 AND 500),
      model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (tenant_id, updated_by) REFERENCES user_accounts(tenant_id, id)
    ) STRICT`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(brainProviderSettingsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const advanceShipmentNoticesMigration = '2026-12-10-advance-shipment-notices-v1';

/** Store informational ASN headers and immutable PO identity snapshots. */
export function migrateAdvanceShipmentNotices(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(advanceShipmentNoticesMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS advance_shipment_notices (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        purchase_order_id TEXT NOT NULL,
        order_number TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_code TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('announced', 'arrived', 'cancelled')),
        expected_arrival TEXT,
        tracking_reference TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        arrived_by TEXT,
        arrived_at TEXT,
        cancelled_by TEXT,
        cancelled_at TEXT,
        cancellation_reason TEXT,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, arrived_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, cancelled_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_asn_status ON advance_shipment_notices(tenant_id, status, created_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_asn_purchase_order ON advance_shipment_notices(tenant_id, purchase_order_id, status);
      CREATE TABLE IF NOT EXISTS advance_shipment_notice_lines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        notice_id TEXT NOT NULL,
        purchase_order_line_id TEXT NOT NULL,
        line_number INTEGER NOT NULL CHECK (line_number > 0),
        sku_snapshot TEXT NOT NULL,
        product_name_snapshot TEXT NOT NULL,
        uom_snapshot TEXT NOT NULL,
        expected_milli INTEGER NOT NULL CHECK (expected_milli > 0),
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, notice_id, purchase_order_line_id),
        FOREIGN KEY (tenant_id, notice_id) REFERENCES advance_shipment_notices(tenant_id, id),
        FOREIGN KEY (tenant_id, purchase_order_line_id) REFERENCES purchase_order_lines(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_asn_lines_po_line ON advance_shipment_notice_lines(tenant_id, purchase_order_line_id);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(advanceShipmentNoticesMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const advanceShipmentNoticePackagesMigration = '2026-12-11-asn-packages-v1';

/** Store immutable, tenant-scoped package trees and their ASN-line contents. */
export function migrateAdvanceShipmentNoticePackages(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(advanceShipmentNoticePackagesMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const invalidAsnLineCount = Number((db.prepare(`SELECT COUNT(*) AS count
      FROM advance_shipment_notice_lines l JOIN advance_shipment_notices n ON n.tenant_id = l.tenant_id AND n.id = l.notice_id
      WHERE NOT EXISTS (SELECT 1 FROM purchase_order_lines pol
        WHERE pol.tenant_id = l.tenant_id AND pol.id = l.purchase_order_line_id AND pol.purchase_order_id = n.purchase_order_id)`).get() as { count: number }).count);
    if (invalidAsnLineCount > 0) throw new Error('Cannot enable ASN package snapshots while a notice references a line from another purchase order.');
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_asn_lines_tenant_notice_id
        ON advance_shipment_notice_lines(tenant_id, notice_id, id);
      CREATE TRIGGER IF NOT EXISTS trg_asn_line_matches_notice_order_insert
        BEFORE INSERT ON advance_shipment_notice_lines
        FOR EACH ROW
        WHEN NOT EXISTS (
          SELECT 1 FROM advance_shipment_notices n JOIN purchase_order_lines pol
            ON pol.tenant_id = NEW.tenant_id AND pol.id = NEW.purchase_order_line_id
          WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.notice_id AND pol.purchase_order_id = n.purchase_order_id
        )
        BEGIN SELECT RAISE(ABORT, 'ASN line must belong to the notice purchase order'); END;
      CREATE TRIGGER IF NOT EXISTS trg_asn_line_matches_notice_order_update
        BEFORE UPDATE OF tenant_id, notice_id, purchase_order_line_id ON advance_shipment_notice_lines
        FOR EACH ROW
        WHEN NOT EXISTS (
          SELECT 1 FROM advance_shipment_notices n JOIN purchase_order_lines pol
            ON pol.tenant_id = NEW.tenant_id AND pol.id = NEW.purchase_order_line_id
          WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.notice_id AND pol.purchase_order_id = n.purchase_order_id
        )
        BEGIN SELECT RAISE(ABORT, 'ASN line must belong to the notice purchase order'); END;
      CREATE TABLE IF NOT EXISTS advance_shipment_notice_packages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        notice_id TEXT NOT NULL,
        package_code TEXT NOT NULL,
        package_type TEXT NOT NULL CHECK (package_type IN ('pallet', 'carton', 'crate', 'bag', 'envelope', 'other')),
        parent_package_id TEXT,
        UNIQUE (tenant_id, notice_id, id),
        UNIQUE (tenant_id, notice_id, package_code COLLATE NOCASE),
        CHECK (parent_package_id IS NULL OR parent_package_id <> id),
        FOREIGN KEY (tenant_id, notice_id) REFERENCES advance_shipment_notices(tenant_id, id),
        FOREIGN KEY (tenant_id, notice_id, parent_package_id)
          REFERENCES advance_shipment_notice_packages(tenant_id, notice_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_asn_packages_parent
        ON advance_shipment_notice_packages(tenant_id, notice_id, parent_package_id);
      CREATE TABLE IF NOT EXISTS advance_shipment_notice_package_contents (
        tenant_id TEXT NOT NULL,
        notice_id TEXT NOT NULL,
        package_id TEXT NOT NULL,
        notice_line_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        PRIMARY KEY (tenant_id, notice_id, package_id, notice_line_id),
        FOREIGN KEY (tenant_id, notice_id, package_id)
          REFERENCES advance_shipment_notice_packages(tenant_id, notice_id, id),
        FOREIGN KEY (tenant_id, notice_id, notice_line_id)
          REFERENCES advance_shipment_notice_lines(tenant_id, notice_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_asn_package_contents_line
        ON advance_shipment_notice_package_contents(tenant_id, notice_id, notice_line_id);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(advanceShipmentNoticePackagesMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const lotTrackingMigration = '2026-12-03-lot-tracking-v1';
const serialTrackingMigration = '2026-12-10-serial-tracking-foundation-v1';
const serialTraceSearchMigration = '2026-12-11-serial-trace-search-v1';
const serialCountEvidenceMigration = '2026-12-10-serial-count-evidence-v1';
const serialCountGainsMigration = '2026-12-10-serial-count-gains-v1';

const financialSnapshotsMigration = '2026-12-10-financial-snapshots-v1';

const cycleCountAdjustmentsMigration = '2026-12-04-cycle-count-adjustments-v1';

/** Persist cycle-count observations separately from approved stock adjustments. */
export function migrateCycleCountAdjustments(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(cycleCountAdjustmentsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS cycle_count_adjustments (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        location_id TEXT NOT NULL,
        expected_on_hand_milli INTEGER NOT NULL CHECK (expected_on_hand_milli >= 0),
        expected_balance_version INTEGER NOT NULL CHECK (expected_balance_version > 0),
        counted_milli INTEGER NOT NULL CHECK (counted_milli >= 0),
        variance_milli INTEGER NOT NULL,
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
        location_scan_code TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'no_change')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_by TEXT,
        decided_at TEXT,
        decision_reason TEXT,
        movement_id TEXT,
        UNIQUE (tenant_id, id),
        CHECK (counted_milli - expected_on_hand_milli = variance_milli),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
        FOREIGN KEY (tenant_id, lot_id) REFERENCES lots(tenant_id, id),
        FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, decided_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_cycle_count_adjustments_review
        ON cycle_count_adjustments(tenant_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cycle_count_adjustments_location
        ON cycle_count_adjustments(tenant_id, location_id, created_at DESC);`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(cycleCountAdjustmentsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Add lot-level stock detail while preserving the existing aggregate balances and history. */
export function migrateLotTracking(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lots (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      product_id TEXT NOT NULL,
      lot_code TEXT NOT NULL CHECK (length(trim(lot_code)) BETWEEN 1 AND 64),
      expiry_date TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, product_id, lot_code),
      FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS lot_balances (
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      lot_id TEXT NOT NULL REFERENCES lots(id),
      product_id TEXT NOT NULL,
      location_id TEXT NOT NULL,
      on_hand_milli INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_milli >= 0),
      reserved_milli INTEGER NOT NULL DEFAULT 0 CHECK (reserved_milli >= 0),
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, lot_id, location_id),
      CHECK (reserved_milli <= on_hand_milli),
      FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
      FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_lots_fefo ON lots(tenant_id, product_id, expiry_date, lot_code);
    CREATE INDEX IF NOT EXISTS idx_lot_balances_product_location ON lot_balances(tenant_id, product_id, location_id);
    CREATE TABLE IF NOT EXISTS app_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);

  for (const table of ['products', 'lots']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(column => column.name === 'handling_flags')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN handling_flags INTEGER NOT NULL DEFAULT 0 CHECK (handling_flags BETWEEN 0 AND 7)`);
    }
    if (!columns.some(column => column.name === 'handling_version')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN handling_version INTEGER NOT NULL DEFAULT 1 CHECK (handling_version > 0)`);
    }
  }
  for (const table of ['reservations', 'pick_confirmations', 'inventory_movements']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'lot_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN lot_id TEXT REFERENCES lots(id)`);
    }
  }

  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(lotTrackingMigration);
  if (applied) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    const time = now();
    const products = db.prepare('SELECT tenant_id, id FROM products').all() as Array<{ tenant_id: string; id: string }>;
    const insertLot = db.prepare(`INSERT OR IGNORE INTO lots (id, tenant_id, product_id, lot_code, expiry_date, created_at)
      VALUES (?, ?, ?, 'LEGACY-UNTRACKED', NULL, ?)`);
    for (const product of products) {
      insertLot.run(`legacy-${product.tenant_id}-${product.id}`, product.tenant_id, product.id, time);
    }

    const balances = db.prepare(`SELECT tenant_id, product_id, location_id, on_hand_milli, reserved_milli, updated_at
      FROM stock_balances`).all() as Array<{
        tenant_id: string; product_id: string; location_id: string;
        on_hand_milli: number; reserved_milli: number; updated_at: string;
      }>;
    const insertBalance = db.prepare(`INSERT INTO lot_balances
      (tenant_id, lot_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT (tenant_id, lot_id, location_id) DO UPDATE SET
        on_hand_milli = excluded.on_hand_milli,
        reserved_milli = excluded.reserved_milli,
        version = lot_balances.version + 1,
        updated_at = excluded.updated_at`);
    for (const balance of balances) {
      insertBalance.run(balance.tenant_id, `legacy-${balance.tenant_id}-${balance.product_id}`, balance.product_id,
        balance.location_id, balance.on_hand_milli, balance.reserved_milli, balance.updated_at);
    }

    for (const table of ['reservations', 'pick_confirmations', 'inventory_movements']) {
      db.exec(`UPDATE ${table} SET lot_id = (
        SELECT lots.id FROM lots WHERE lots.tenant_id = ${table}.tenant_id
          AND lots.product_id = ${table}.product_id AND lots.lot_code = 'LEGACY-UNTRACKED'
      ) WHERE lot_id IS NULL`);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(lotTrackingMigration, time);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Prepare tenant-scoped serial identities and links to movement/fulfillment evidence. */
export function migrateSerialTracking(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(serialTrackingMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const productColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!productColumns.some((column) => column.name === 'tracking_mode')) {
      db.exec(`ALTER TABLE products ADD COLUMN tracking_mode TEXT NOT NULL DEFAULT 'lot'
        CHECK (tracking_mode IN ('none', 'lot', 'serial'))`);
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_lots_tenant_product_id ON lots(tenant_id, product_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_movements_tenant_id ON inventory_movements(tenant_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_quality_inspections_tenant_id ON quality_inspections(tenant_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_putaway_tasks_tenant_id ON putaway_tasks(tenant_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_cycle_count_adjustments_tenant_id ON cycle_count_adjustments(tenant_id, id);

      CREATE TABLE IF NOT EXISTS serial_units (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        product_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        serial_number TEXT NOT NULL CHECK (length(trim(serial_number)) BETWEEN 1 AND 120),
        serial_key TEXT NOT NULL CHECK (length(serial_key) BETWEEN 1 AND 120),
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, product_id, serial_key),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
        FOREIGN KEY (tenant_id, product_id, lot_id) REFERENCES lots(tenant_id, product_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_serial_units_lot ON serial_units(tenant_id, lot_id, serial_key);

      CREATE TABLE IF NOT EXISTS movement_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        movement_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, movement_id, serial_unit_id),
        FOREIGN KEY (tenant_id, movement_id) REFERENCES inventory_movements(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_movement_serial_units_serial ON movement_serial_units(tenant_id, serial_unit_id, created_at);
      CREATE TRIGGER IF NOT EXISTS trg_movement_serial_product_lot
        BEFORE INSERT ON movement_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM inventory_movements movement
          JOIN serial_units serial ON serial.tenant_id = movement.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = movement.tenant_id AND product.id = movement.product_id
          WHERE movement.tenant_id = NEW.tenant_id AND movement.id = NEW.movement_id
            AND serial.product_id = movement.product_id AND serial.lot_id = movement.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'serial unit does not match the tracked movement product and lot'); END;
      CREATE TRIGGER IF NOT EXISTS trg_movement_serial_units_no_update
        BEFORE UPDATE ON movement_serial_units
        BEGIN SELECT RAISE(ABORT, 'movement serial history is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS trg_movement_serial_units_no_delete
        BEFORE DELETE ON movement_serial_units
        BEGIN SELECT RAISE(ABORT, 'movement serial history is append-only'); END;

      CREATE TABLE IF NOT EXISTS reservation_serial_units (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        reservation_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'fulfilled', 'released')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, reservation_id, serial_unit_id),
        FOREIGN KEY (tenant_id, reservation_id) REFERENCES reservations(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reservation_serial_active
        ON reservation_serial_units(tenant_id, serial_unit_id) WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS idx_reservation_serial_reservation
        ON reservation_serial_units(tenant_id, reservation_id, status);
      CREATE TRIGGER IF NOT EXISTS trg_reservation_serial_product_lot
        BEFORE INSERT ON reservation_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM reservations reservation
          JOIN serial_units serial ON serial.tenant_id = reservation.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = reservation.tenant_id AND product.id = reservation.product_id
          WHERE reservation.tenant_id = NEW.tenant_id AND reservation.id = NEW.reservation_id
            AND serial.product_id = reservation.product_id AND serial.lot_id = reservation.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'serial unit does not match the tracked reservation product and lot'); END;

      CREATE TABLE IF NOT EXISTS pick_confirmation_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        pick_confirmation_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, pick_confirmation_id, serial_unit_id),
        FOREIGN KEY (tenant_id, pick_confirmation_id) REFERENCES pick_confirmations(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_pick_serial_units_serial
        ON pick_confirmation_serial_units(tenant_id, serial_unit_id);
      CREATE TRIGGER IF NOT EXISTS trg_pick_serial_matches_reservation
        BEFORE INSERT ON pick_confirmation_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM pick_confirmations pick
          JOIN serial_units serial ON serial.tenant_id = pick.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = pick.tenant_id AND product.id = pick.product_id
          JOIN reservation_serial_units reservation_serial
            ON reservation_serial.tenant_id = pick.tenant_id AND reservation_serial.reservation_id = pick.reservation_id
              AND reservation_serial.serial_unit_id = NEW.serial_unit_id AND reservation_serial.status = 'active'
          WHERE pick.tenant_id = NEW.tenant_id AND pick.id = NEW.pick_confirmation_id
            AND serial.product_id = pick.product_id AND serial.lot_id = pick.lot_id AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'picked serial unit is not actively reserved for this product and lot'); END;
      CREATE TRIGGER IF NOT EXISTS trg_pick_serial_units_no_update
        BEFORE UPDATE ON pick_confirmation_serial_units
        BEGIN SELECT RAISE(ABORT, 'pick serial history is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS trg_pick_serial_units_no_delete
        BEFORE DELETE ON pick_confirmation_serial_units
        BEGIN SELECT RAISE(ABORT, 'pick serial history is append-only'); END;

      CREATE TABLE IF NOT EXISTS quality_inspection_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        quality_inspection_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'held', 'rejected')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, quality_inspection_id, serial_unit_id),
        FOREIGN KEY (tenant_id, quality_inspection_id) REFERENCES quality_inspections(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_quality_serial_units_status
        ON quality_inspection_serial_units(tenant_id, serial_unit_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_quality_serial_units_open
        ON quality_inspection_serial_units(tenant_id, serial_unit_id) WHERE status IN ('pending', 'held');
      CREATE TRIGGER IF NOT EXISTS trg_quality_serial_product_lot
        BEFORE INSERT ON quality_inspection_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM quality_inspections inspection
          JOIN serial_units serial ON serial.tenant_id = inspection.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = inspection.tenant_id AND product.id = inspection.product_id
          WHERE inspection.tenant_id = NEW.tenant_id AND inspection.id = NEW.quality_inspection_id
            AND serial.product_id = inspection.product_id AND serial.lot_id = inspection.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'serial unit does not match the inspected product and lot'); END;

      CREATE TABLE IF NOT EXISTS putaway_task_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        putaway_task_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'completed', 'cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, putaway_task_id, serial_unit_id),
        FOREIGN KEY (tenant_id, putaway_task_id) REFERENCES putaway_tasks(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_putaway_serial_units_status
        ON putaway_task_serial_units(tenant_id, putaway_task_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_putaway_serial_units_open
        ON putaway_task_serial_units(tenant_id, serial_unit_id) WHERE status = 'open';
      CREATE TRIGGER IF NOT EXISTS trg_putaway_serial_product_lot
        BEFORE INSERT ON putaway_task_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM putaway_tasks task
          JOIN serial_units serial ON serial.tenant_id = task.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = task.tenant_id AND product.id = task.product_id
          WHERE task.tenant_id = NEW.tenant_id AND task.id = NEW.putaway_task_id
            AND serial.product_id = task.product_id AND serial.lot_id = task.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'serial unit does not match the putaway task product and lot'); END;

      CREATE TABLE IF NOT EXISTS cycle_count_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        cycle_count_adjustment_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        observed INTEGER NOT NULL DEFAULT 1 CHECK (observed IN (0, 1)),
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, cycle_count_adjustment_id, serial_unit_id),
        FOREIGN KEY (tenant_id, cycle_count_adjustment_id) REFERENCES cycle_count_adjustments(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_cycle_count_serial_units_serial
        ON cycle_count_serial_units(tenant_id, serial_unit_id);
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_product_lot
        BEFORE INSERT ON cycle_count_serial_units
        WHEN NOT EXISTS (
          SELECT 1 FROM cycle_count_adjustments adjustment
          JOIN serial_units serial ON serial.tenant_id = adjustment.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = adjustment.tenant_id AND product.id = adjustment.product_id
          WHERE adjustment.tenant_id = NEW.tenant_id AND adjustment.id = NEW.cycle_count_adjustment_id
            AND serial.product_id = adjustment.product_id AND serial.lot_id = adjustment.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'serial unit does not match the counted product and lot'); END;
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_units_no_update
        BEFORE UPDATE ON cycle_count_serial_units
        BEGIN SELECT RAISE(ABORT, 'counted serial evidence is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_units_no_delete
        BEFORE DELETE ON cycle_count_serial_units
        BEGIN SELECT RAISE(ABORT, 'counted serial evidence is immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_serial_units_no_update
        BEFORE UPDATE ON serial_units
        BEGIN SELECT RAISE(ABORT, 'serial identity is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_serial_units_no_delete
        BEFORE DELETE ON serial_units
        BEGIN SELECT RAISE(ABORT, 'serial identity is permanent'); END;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(serialTrackingMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Index tenant-scoped serial numbers for direct serial trace lookups. */
export function migrateSerialTraceSearch(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(serialTraceSearchMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_serial_units_tenant_serial_key ON serial_units(tenant_id, serial_key)');
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(serialTraceSearchMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Record the exact serial set observed or missing during a cycle count. */
export function migrateSerialCountEvidence(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(serialCountEvidenceMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(cycle_count_serial_units)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'observed')) {
      db.exec(`ALTER TABLE cycle_count_serial_units ADD COLUMN observed INTEGER NOT NULL DEFAULT 1 CHECK (observed IN (0, 1))`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cycle_count_serial_evidence
      ON cycle_count_serial_units(tenant_id, cycle_count_adjustment_id, observed, serial_unit_id)`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(serialCountEvidenceMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Preserve newly found serial identities and all movements posted for an approved count. */
export function migrateSerialCountGains(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(serialCountGainsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cycle_count_serial_additions (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        cycle_count_adjustment_id TEXT NOT NULL,
        serial_key TEXT NOT NULL CHECK (length(serial_key) BETWEEN 1 AND 120),
        serial_number TEXT NOT NULL CHECK (length(trim(serial_number)) BETWEEN 1 AND 120),
        serial_unit_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, cycle_count_adjustment_id, serial_key),
        FOREIGN KEY (tenant_id, cycle_count_adjustment_id) REFERENCES cycle_count_adjustments(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_cycle_count_serial_additions_count
        ON cycle_count_serial_additions(tenant_id, cycle_count_adjustment_id, serial_key);
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_addition_product_lot
        BEFORE INSERT ON cycle_count_serial_additions
        WHEN NEW.serial_unit_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM cycle_count_adjustments adjustment
          JOIN serial_units serial ON serial.tenant_id = adjustment.tenant_id AND serial.id = NEW.serial_unit_id
          JOIN products product ON product.tenant_id = adjustment.tenant_id AND product.id = adjustment.product_id
          WHERE adjustment.tenant_id = NEW.tenant_id AND adjustment.id = NEW.cycle_count_adjustment_id
            AND serial.product_id = adjustment.product_id AND serial.lot_id = adjustment.lot_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'gained serial does not match the counted product and lot'); END;
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_additions_no_update
        BEFORE UPDATE ON cycle_count_serial_additions
        BEGIN SELECT RAISE(ABORT, 'counted serial additions are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_serial_additions_no_delete
        BEFORE DELETE ON cycle_count_serial_additions
        BEGIN SELECT RAISE(ABORT, 'counted serial additions are immutable'); END;

      CREATE TABLE IF NOT EXISTS cycle_count_adjustment_movements (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        cycle_count_adjustment_id TEXT NOT NULL,
        movement_id TEXT NOT NULL,
        movement_role TEXT NOT NULL CHECK (movement_role IN ('loss', 'gain', 'net')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, cycle_count_adjustment_id, movement_id),
        FOREIGN KEY (tenant_id, cycle_count_adjustment_id) REFERENCES cycle_count_adjustments(tenant_id, id),
        FOREIGN KEY (tenant_id, movement_id) REFERENCES inventory_movements(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_cycle_count_adjustment_movements_count
        ON cycle_count_adjustment_movements(tenant_id, cycle_count_adjustment_id, movement_role, created_at);
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_adjustment_movements_no_update
        BEFORE UPDATE ON cycle_count_adjustment_movements
        BEGIN SELECT RAISE(ABORT, 'cycle count movement links are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_cycle_count_adjustment_movements_no_delete
        BEFORE DELETE ON cycle_count_adjustment_movements
        BEGIN SELECT RAISE(ABORT, 'cycle count movement links are immutable'); END;
      INSERT OR IGNORE INTO cycle_count_adjustment_movements
        (tenant_id, cycle_count_adjustment_id, movement_id, movement_role, created_at)
      SELECT tenant_id, id, movement_id, 'net', COALESCE(decided_at, created_at)
      FROM cycle_count_adjustments WHERE movement_id IS NOT NULL;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(serialCountGainsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const orderPackingMigration = '2026-12-11-order-packing-v1';

/** Record immutable, tenant-scoped package contents for outbound order fulfillment. */
export function migrateOrderPacking(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(orderPackingMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS order_packages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        order_id TEXT NOT NULL,
        package_code TEXT NOT NULL CHECK (length(trim(package_code)) BETWEEN 1 AND 120),
        status TEXT NOT NULL CHECK (status IN ('packed', 'shipped', 'void')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        shipped_at TEXT,
        voided_by TEXT,
        voided_at TEXT,
        void_reason TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, order_id, package_code COLLATE NOCASE),
        FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id),
        CHECK ((status = 'packed' AND shipped_at IS NULL AND voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
          OR (status = 'shipped' AND shipped_at IS NOT NULL AND voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
          OR (status = 'void' AND shipped_at IS NULL AND voided_at IS NOT NULL AND voided_by IS NOT NULL AND length(trim(void_reason)) BETWEEN 3 AND 240))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_order_packages_order_status
        ON order_packages(tenant_id, order_id, status, created_at, id);

      CREATE TABLE IF NOT EXISTS order_package_allocations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        package_id TEXT NOT NULL,
        order_line_id TEXT NOT NULL,
        pick_confirmation_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, package_id, pick_confirmation_id),
        FOREIGN KEY (tenant_id, package_id) REFERENCES order_packages(tenant_id, id),
        FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines(tenant_id, id),
        FOREIGN KEY (tenant_id, pick_confirmation_id) REFERENCES pick_confirmations(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_order_package_allocations_pick
        ON order_package_allocations(tenant_id, pick_confirmation_id, package_id);
      CREATE INDEX IF NOT EXISTS idx_order_package_allocations_order_line
        ON order_package_allocations(tenant_id, order_line_id, package_id);
      CREATE TRIGGER IF NOT EXISTS trg_order_package_allocation_matches_order
        BEFORE INSERT ON order_package_allocations
        WHEN NOT EXISTS (
          SELECT 1 FROM order_packages package
          JOIN order_lines line ON line.tenant_id = package.tenant_id AND line.order_id = package.order_id
          JOIN pick_confirmations pick ON pick.tenant_id = line.tenant_id AND pick.order_line_id = line.id
          WHERE package.tenant_id = NEW.tenant_id AND package.id = NEW.package_id
            AND package.status = 'packed' AND line.id = NEW.order_line_id
            AND pick.id = NEW.pick_confirmation_id AND pick.product_id = line.product_id
            AND pick.quantity_milli - pick.shipped_milli - COALESCE((
              SELECT SUM(existing.quantity_milli) FROM order_package_allocations existing
              JOIN order_packages existing_package ON existing_package.tenant_id = existing.tenant_id AND existing_package.id = existing.package_id
              WHERE existing.tenant_id = NEW.tenant_id AND existing.pick_confirmation_id = pick.id
                AND existing_package.status = 'packed'
            ), 0) >= NEW.quantity_milli
        )
        BEGIN SELECT RAISE(ABORT, 'package allocation must fit an unshipped pick on the package order'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_package_allocations_no_update
        BEFORE UPDATE ON order_package_allocations
        BEGIN SELECT RAISE(ABORT, 'package contents are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_package_allocations_no_delete
        BEFORE DELETE ON order_package_allocations
        BEGIN SELECT RAISE(ABORT, 'package contents are immutable'); END;

      CREATE TABLE IF NOT EXISTS order_package_serial_units (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        package_allocation_id TEXT NOT NULL,
        serial_unit_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('assigned', 'released')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, package_allocation_id, serial_unit_id),
        FOREIGN KEY (tenant_id, package_allocation_id) REFERENCES order_package_allocations(tenant_id, id),
        FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES serial_units(tenant_id, id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_order_package_serial_assigned
        ON order_package_serial_units(tenant_id, serial_unit_id) WHERE status = 'assigned';
      CREATE INDEX IF NOT EXISTS idx_order_package_serial_allocation
        ON order_package_serial_units(tenant_id, package_allocation_id, serial_unit_id);
      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_matches_pick
        BEFORE INSERT ON order_package_serial_units
        WHEN NEW.status <> 'assigned' OR NOT EXISTS (
          SELECT 1 FROM order_package_allocations allocation
          JOIN pick_confirmation_serial_units picked
            ON picked.tenant_id = allocation.tenant_id AND picked.pick_confirmation_id = allocation.pick_confirmation_id
          JOIN serial_units serial ON serial.tenant_id = picked.tenant_id AND serial.id = picked.serial_unit_id
          JOIN order_lines line ON line.tenant_id = allocation.tenant_id AND line.id = allocation.order_line_id
          JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          JOIN order_packages package ON package.tenant_id = allocation.tenant_id AND package.id = allocation.package_id
          WHERE allocation.tenant_id = NEW.tenant_id AND allocation.id = NEW.package_allocation_id AND package.status = 'packed'
            AND picked.serial_unit_id = NEW.serial_unit_id AND serial.product_id = line.product_id
            AND product.tracking_mode = 'serial'
        )
        BEGIN SELECT RAISE(ABORT, 'package serial must belong to a serial-tracked picked order line'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_units_no_update
        BEFORE UPDATE ON order_package_serial_units
        WHEN NOT (OLD.status = 'assigned' AND NEW.status = 'released'
          AND OLD.tenant_id = NEW.tenant_id AND OLD.package_allocation_id = NEW.package_allocation_id
          AND OLD.serial_unit_id = NEW.serial_unit_id AND OLD.created_at = NEW.created_at
          AND EXISTS (
            SELECT 1 FROM order_package_allocations allocation
            JOIN order_packages package ON package.tenant_id = allocation.tenant_id AND package.id = allocation.package_id
            WHERE allocation.tenant_id = NEW.tenant_id AND allocation.id = NEW.package_allocation_id AND package.status = 'void'
          ))
        BEGIN SELECT RAISE(ABORT, 'package serial assignments are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_units_no_delete
        BEFORE DELETE ON order_package_serial_units
        BEGIN SELECT RAISE(ABORT, 'package serial assignments are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_packages_no_delete
        BEFORE DELETE ON order_packages
        BEGIN SELECT RAISE(ABORT, 'packages are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS trg_order_packages_update_status_only
        BEFORE UPDATE ON order_packages
        WHEN OLD.id <> NEW.id OR OLD.tenant_id <> NEW.tenant_id OR OLD.order_id <> NEW.order_id
          OR OLD.package_code <> NEW.package_code OR OLD.created_by <> NEW.created_by OR OLD.created_at <> NEW.created_at
          OR OLD.status <> 'packed'
          OR NOT ((NEW.status = 'shipped' AND NEW.shipped_at IS NOT NULL AND NEW.voided_by IS NULL AND NEW.voided_at IS NULL AND NEW.void_reason IS NULL)
            OR (NEW.status = 'void' AND NEW.shipped_at IS NULL AND NEW.voided_by IS NOT NULL AND NEW.voided_at IS NOT NULL AND length(trim(NEW.void_reason)) BETWEEN 3 AND 240))
        BEGIN SELECT RAISE(ABORT, 'a packed package can only transition to shipped or void'); END;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(orderPackingMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

// A shipped package keeps its serial evidence. Only a still-packed assignment
// excludes the same serial from a later reservation after return and inspection.
function migrateSerialRepacking(db: DatabaseSync): void {
  const version = '2026-12-13-serial-repacking-v1';
  if (db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(version)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_package_serial_history
        ON order_package_serial_units(tenant_id, serial_unit_id, status);
      CREATE TRIGGER IF NOT EXISTS trg_package_serial_active_pick
        BEFORE INSERT ON order_package_serial_units
        WHEN NEW.status = 'assigned' AND NOT EXISTS (
          SELECT 1 FROM order_package_allocations a
          JOIN pick_confirmations pc ON pc.tenant_id = a.tenant_id AND pc.id = a.pick_confirmation_id
          JOIN reservation_serial_units rs ON rs.tenant_id = pc.tenant_id AND rs.reservation_id = pc.reservation_id
          WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.package_allocation_id
            AND rs.serial_unit_id = NEW.serial_unit_id AND rs.status = 'active'
        )
        BEGIN SELECT RAISE(ABORT, 'package serial requires an active reservation for this pick'); END;
      CREATE TRIGGER IF NOT EXISTS trg_package_serial_one_packed
        BEFORE INSERT ON order_package_serial_units
        WHEN NEW.status = 'assigned' AND EXISTS (
          SELECT 1 FROM order_package_serial_units ps
          JOIN order_package_allocations a ON a.tenant_id = ps.tenant_id AND a.id = ps.package_allocation_id
          JOIN order_packages p ON p.tenant_id = a.tenant_id AND p.id = a.package_id
          WHERE ps.tenant_id = NEW.tenant_id AND ps.serial_unit_id = NEW.serial_unit_id
            AND ps.status = 'assigned' AND (p.status = 'packed' OR a.pick_confirmation_id = (
              SELECT target.pick_confirmation_id FROM order_package_allocations target
              WHERE target.tenant_id = NEW.tenant_id AND target.id = NEW.package_allocation_id
            ))
        )
        BEGIN SELECT RAISE(ABORT, 'serial already assigned to a packed package'); END;
      DROP INDEX IF EXISTS idx_order_package_serial_assigned;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(version, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const orderPackingSerialConstraintsMigration = '2026-12-11-order-packing-serial-constraints-v1';

/** Keep serial package quantities and assigned identities consistent at the database boundary. */
export function migrateOrderPackingSerialConstraints(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(orderPackingSerialConstraintsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_quantity_whole_units
        BEFORE INSERT ON order_package_allocations
        WHEN EXISTS (
          SELECT 1 FROM order_lines line
          JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          WHERE line.tenant_id = NEW.tenant_id AND line.id = NEW.order_line_id
            AND product.tracking_mode = 'serial' AND NEW.quantity_milli % 1000 <> 0
        )
        BEGIN SELECT RAISE(ABORT, 'serial package quantities must be whole units'); END;

      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_assignment_capacity
        BEFORE INSERT ON order_package_serial_units
        WHEN NEW.status = 'assigned' AND NOT EXISTS (
          SELECT 1 FROM order_package_allocations allocation
          JOIN order_lines line ON line.tenant_id = allocation.tenant_id AND line.id = allocation.order_line_id
          JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          WHERE allocation.tenant_id = NEW.tenant_id AND allocation.id = NEW.package_allocation_id
            AND product.tracking_mode = 'serial' AND allocation.quantity_milli % 1000 = 0
            AND (SELECT COUNT(*) FROM order_package_serial_units existing
              WHERE existing.tenant_id = NEW.tenant_id AND existing.package_allocation_id = NEW.package_allocation_id
                AND existing.status = 'assigned') < allocation.quantity_milli / 1000
        )
        BEGIN SELECT RAISE(ABORT, 'serial package assignments cannot exceed the allocated quantity'); END;

      CREATE TRIGGER IF NOT EXISTS trg_order_package_serial_quantity_complete_on_ship
        BEFORE UPDATE OF status ON order_packages
        WHEN OLD.status = 'packed' AND NEW.status = 'shipped' AND EXISTS (
          SELECT 1 FROM order_package_allocations allocation
          JOIN order_lines line ON line.tenant_id = allocation.tenant_id AND line.id = allocation.order_line_id
          JOIN products product ON product.tenant_id = line.tenant_id AND product.id = line.product_id
          WHERE allocation.tenant_id = OLD.tenant_id AND allocation.package_id = OLD.id
            AND product.tracking_mode = 'serial'
            AND (allocation.quantity_milli % 1000 <> 0 OR allocation.quantity_milli / 1000 <> (
              SELECT COUNT(*) FROM order_package_serial_units assigned
              WHERE assigned.tenant_id = allocation.tenant_id AND assigned.package_allocation_id = allocation.id
                AND assigned.status = 'assigned'
            ))
        )
        BEGIN SELECT RAISE(ABORT, 'serial package allocations require one assigned identity per unit before shipping'); END;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(orderPackingSerialConstraintsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const dashboardLayoutMigration = '2026-12-03-dashboard-layout-v1';
const dashboardLayoutLifecycleMigration = '2026-12-03-dashboard-layout-v2-lifecycle-breakpoints';
const catalogManagementMigration = '2026-12-03-catalog-management-v1';
const productBarcodesMigration = '2026-12-04-product-barcodes-v1';
const internalProductBarcodesMigration = '2026-12-11-internal-product-barcodes-v1';
const productTagsMigration = '2026-12-12-product-tags-v1';
const procurementMigration = '2026-12-03-procurement-v1';
const eventOutboxMigration = '2026-12-03-event-outbox-v1';
const workflowRuntimeMigration = '2026-12-03-workflow-runtime-v1';
const backgroundJobsMigration = '2026-12-03-background-jobs-v1';
const workflowScheduleJobsMigration = '2026-12-04-workflow-schedule-jobs-v1';
const loginRateLimitsMigration = '2026-12-03-login-rate-limits-v1';

/** Persist pseudonymous sign-in throttle buckets in the local demo database. */
export function migrateLoginRateLimits(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(loginRateLimitsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS login_rate_limits (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        scope TEXT NOT NULL CHECK (scope IN ('account', 'network')),
        key_hash TEXT NOT NULL CHECK (length(key_hash) = 64),
        failures INTEGER NOT NULL CHECK (failures > 0),
        window_started_at_ms INTEGER NOT NULL CHECK (window_started_at_ms >= 0),
        updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0),
        PRIMARY KEY (tenant_id, scope, key_hash)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_login_rate_limits_updated ON login_rate_limits(updated_at_ms);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(loginRateLimitsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'dead_lettered' | 'skipped';

export type OutboxEvent = {
  id: string;
  tenantId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  status: OutboxStatus;
  attempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
};

type OutboxRow = {
  id: string;
  tenant_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload_json: string;
  occurred_at: string;
  status: string;
  attempts: number;
  lease_owner: string | null;
  lease_expires_at: string | null;
  last_error: string | null;
};

/** Record an audit entry and its dispatchable event together. Call within the business transaction. */
export function appendAuditEvent(db: DatabaseSync, input: AuditEventInput): string {
  const id = randomUUID();
  const occurredAt = input.occurredAt ?? now();
  const details = input.details ?? {};
  const detailsJson = JSON.stringify(details);
  const payloadJson = JSON.stringify({ actorId: input.actorId, details });
  const savepoint = `squirrel_audit_${randomUUID().replaceAll('-', '')}`;

  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    db.prepare(`INSERT INTO audit_log
      (id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.actorId, input.action, input.resourceType, input.resourceId, detailsJson, occurredAt);
    db.prepare(`INSERT INTO event_outbox
      (id, tenant_id, source_audit_id, event_type, aggregate_type, aggregate_id, payload_json, status, attempts, occurred_at, available_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`)
      .run(id, input.tenantId, id, input.action, input.resourceType, input.resourceId, payloadJson, occurredAt, occurredAt);
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    return id;
  } catch (error) {
    db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    throw error;
  }
}

/** Record a deterministic audit/outbox event, safely returning the original on worker retries. */
export function appendAuditEventWithId(db: DatabaseSync, id: string, input: AuditEventInput): string {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new TypeError('Audit event id is invalid.');
  const occurredAt = input.occurredAt ?? now();
  const detailsJson = JSON.stringify(input.details ?? {});
  const payloadJson = JSON.stringify({ actorId: input.actorId, details: input.details ?? {} });
  const savepoint = `squirrel_audit_${randomUUID().replaceAll('-', '')}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    const existing = db.prepare(`SELECT audit.tenant_id, audit.actor_id, audit.action, audit.resource_type,
        audit.resource_id, audit.details_json, audit.created_at, outbox.event_type, outbox.aggregate_type,
        outbox.aggregate_id, outbox.payload_json, outbox.occurred_at
      FROM audit_log AS audit LEFT JOIN event_outbox AS outbox
        ON outbox.tenant_id = audit.tenant_id AND outbox.id = audit.id
      WHERE audit.id = ?`).get(id) as Record<string, unknown> | undefined;
    if (existing) {
      const matches = String(existing.tenant_id) === input.tenantId
        && String(existing.actor_id) === input.actorId
        && String(existing.action) === input.action
        && String(existing.resource_type) === input.resourceType
        && String(existing.resource_id) === input.resourceId
        && String(existing.details_json) === detailsJson
        && String(existing.created_at) === occurredAt
        && String(existing.event_type) === input.action
        && String(existing.aggregate_type) === input.resourceType
        && String(existing.aggregate_id) === input.resourceId
        && String(existing.payload_json) === payloadJson
        && String(existing.occurred_at) === occurredAt;
      if (!matches) throw new Error('AUDIT_EVENT_IDEMPOTENCY_CONFLICT');
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return id;
    }
    db.prepare(`INSERT INTO audit_log
      (id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.tenantId, input.actorId, input.action, input.resourceType, input.resourceId, detailsJson, occurredAt);
    db.prepare(`INSERT INTO event_outbox
      (id, tenant_id, source_audit_id, event_type, aggregate_type, aggregate_id, payload_json, status, attempts, occurred_at, available_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`)
      .run(id, input.tenantId, id, input.action, input.resourceType, input.resourceId, payloadJson, occurredAt, occurredAt);
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    return id;
  } catch (error) {
    try { db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`); } catch { /* Preserve the original event error. */ }
    try { db.exec(`RELEASE SAVEPOINT ${savepoint}`); } catch { /* Preserve the original event error. */ }
    throw error;
  }
}

/** SQLite audit adapter. It uses the supplied connection so callers can include
 * audit and outbox writes in the business transaction already open on it. */
export class SqliteAuditEventRepository implements AuditEventRepository {
  constructor(private readonly db: DatabaseSync) {}

  async append(event: AuditEventInput): Promise<void> {
    appendAuditEvent(this.db, event);
  }
}

/** Create the local-profile outbox and archive old audit rows so migrations never replay history. */
export function migrateEventOutbox(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(eventOutboxMigration);
  if (applied) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_log_tenant_id ON audit_log(tenant_id, id);
      CREATE TABLE IF NOT EXISTS event_outbox (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        source_audit_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        aggregate_type TEXT NOT NULL,
        aggregate_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'delivered', 'dead_lettered', 'skipped')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        occurred_at TEXT NOT NULL,
        available_at TEXT NOT NULL,
        lease_owner TEXT,
        lease_expires_at TEXT,
        last_error TEXT,
        completed_at TEXT,
        CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
        CHECK ((status IN ('delivered', 'skipped') AND completed_at IS NOT NULL)
          OR (status NOT IN ('delivered', 'skipped') AND completed_at IS NULL)),
        FOREIGN KEY (tenant_id, source_audit_id) REFERENCES audit_log(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_event_outbox_ready ON event_outbox(status, available_at, occurred_at);
      CREATE INDEX IF NOT EXISTS idx_event_outbox_lease ON event_outbox(status, lease_expires_at);
    `);

    const oldAuditRows = db.prepare(`SELECT id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at
      FROM audit_log ORDER BY created_at, id`).all() as Array<{
      id: string; tenant_id: string; actor_id: string; action: string; resource_type: string;
      resource_id: string; details_json: string; created_at: string;
    }>;
    const archive = db.prepare(`INSERT OR IGNORE INTO event_outbox
      (id, tenant_id, source_audit_id, event_type, aggregate_type, aggregate_id, payload_json, status, attempts, occurred_at, available_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'skipped', 0, ?, ?, ?)`);
    for (const audit of oldAuditRows) {
      let details: unknown;
      try {
        details = JSON.parse(audit.details_json);
      } catch {
        details = { legacyDetailsJson: audit.details_json };
      }
      archive.run(audit.id, audit.tenant_id, audit.id, audit.action, audit.resource_type, audit.resource_id,
        JSON.stringify({ actorId: audit.actor_id, details }), audit.created_at, audit.created_at, audit.created_at);
    }

    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(eventOutboxMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

type ClaimOutboxOptions = { now?: string; leaseMs?: number; limit?: number; maxAttempts?: number };

function normalizedTimestamp(value: string, label: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new TypeError(`${label} must be a valid timestamp.`);
  return new Date(timestamp).toISOString();
}

function positiveInteger(value: number, label: string, max: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) throw new RangeError(`${label} is outside the supported range.`);
  return value;
}

function withImmediateTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function mapOutboxRow(row: OutboxRow): OutboxEvent {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    occurredAt: row.occurred_at,
    status: row.status as OutboxStatus,
    attempts: Number(row.attempts),
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    lastError: row.last_error,
  };
}

/** Lease due outbox events atomically; expired worker leases can be reclaimed. */
export function claimOutboxEvents(db: DatabaseSync, workerId: string, options: ClaimOutboxOptions = {}): OutboxEvent[] {
  if (!workerId.trim() || workerId.length > 128) throw new TypeError('workerId must contain 1–128 characters.');
  const timestamp = normalizedTimestamp(options.now ?? now(), 'now');
  const leaseMs = positiveInteger(options.leaseMs ?? 30_000, 'leaseMs', 7 * 24 * 60 * 60 * 1000);
  const limit = positiveInteger(options.limit ?? 25, 'limit', 100);
  const maxAttempts = positiveInteger(options.maxAttempts ?? 5, 'maxAttempts', 100);
  const leaseExpiresAt = new Date(Date.parse(timestamp) + leaseMs).toISOString();

  return withImmediateTransaction(db, () => {
    db.prepare(`UPDATE event_outbox SET status = 'dead_lettered', lease_owner = NULL, lease_expires_at = NULL,
        last_error = COALESCE(last_error, 'Worker lease expired on final attempt')
      WHERE status = 'processing' AND lease_expires_at <= ? AND attempts >= ?`).run(timestamp, maxAttempts);

    const due = db.prepare(`SELECT id, attempts FROM event_outbox
      WHERE ((status = 'pending' AND available_at <= ?) OR (status = 'processing' AND lease_expires_at <= ?))
        AND attempts < ?
      ORDER BY available_at, occurred_at, id LIMIT ?`).all(timestamp, timestamp, maxAttempts, limit) as Array<{ id: string; attempts: number }>;
    const claim = db.prepare(`UPDATE event_outbox SET status = 'processing', attempts = attempts + 1,
        lease_owner = ?, lease_expires_at = ?, last_error = NULL
      WHERE id = ? AND attempts = ?
        AND ((status = 'pending' AND available_at <= ?) OR (status = 'processing' AND lease_expires_at <= ?))`);
    const read = db.prepare(`SELECT id, tenant_id, event_type, aggregate_type, aggregate_id, payload_json,
        occurred_at, status, attempts, lease_owner, lease_expires_at, last_error
      FROM event_outbox WHERE id = ?`);
    const claimed: OutboxEvent[] = [];
    for (const event of due) {
      const result = claim.run(workerId, leaseExpiresAt, event.id, event.attempts, timestamp, timestamp);
      if (Number(result.changes) !== 1) continue;
      claimed.push(mapOutboxRow(read.get(event.id) as OutboxRow));
    }
    return claimed;
  });
}

/** Mark an event delivered only when the caller still owns its active lease. */
export function acknowledgeOutboxEvent(db: DatabaseSync, eventId: string, workerId: string, completedAt = now()): boolean {
  const timestamp = normalizedTimestamp(completedAt, 'completedAt');
  const result = db.prepare(`UPDATE event_outbox SET status = 'delivered', completed_at = ?, lease_owner = NULL, lease_expires_at = NULL
    WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`).run(timestamp, eventId, workerId, timestamp);
  return Number(result.changes) === 1;
}

/** Retry an owned event, or move it to dead letter when its attempt budget is spent. */
export function retryOutboxEvent(
  db: DatabaseSync,
  eventId: string,
  workerId: string,
  reason: string,
  retryAt: string,
  maxAttempts = 5,
  failedAt = now(),
): 'pending' | 'dead_lettered' | null {
  const availableAt = normalizedTimestamp(retryAt, 'retryAt');
  const failureTimestamp = normalizedTimestamp(failedAt, 'failedAt');
  positiveInteger(maxAttempts, 'maxAttempts', 100);
  const error = reason.trim().slice(0, 2000) || 'Unspecified event delivery failure';

  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT attempts FROM event_outbox
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .get(eventId, workerId, failureTimestamp) as { attempts: number } | undefined;
    if (!row) return null;
    const status = Number(row.attempts) >= maxAttempts ? 'dead_lettered' : 'pending';
    db.prepare(`UPDATE event_outbox SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL,
        last_error = ?, completed_at = NULL
      WHERE id = ? AND status = 'processing' AND lease_owner = ?`)
      .run(status, availableAt, error, eventId, workerId);
    return status;
  });
}

export type DeadLetterReplayResult =
  | { status: 'replayed'; eventId: string; previousAttempts: number; previousError: string | null; replayedAt: string }
  | { status: 'not_found' }
  | { status: 'not_dead_lettered'; currentStatus: OutboxStatus };

/** Requeue one dead-lettered event and audit the operator decision atomically. */
export function replayDeadLetterEvent(
  db: DatabaseSync,
  input: { tenantId: string; eventId: string; actorId: string; reason: string; replayedAt?: string },
): DeadLetterReplayResult {
  const replayedAt = normalizedTimestamp(input.replayedAt ?? now(), 'replayedAt');
  const reason = input.reason.trim();
  if (!input.tenantId.trim() || !input.eventId.trim() || !input.actorId.trim()) throw new TypeError('Replay identity fields are required.');
  if (reason.length < 3 || reason.length > 240) throw new RangeError('Replay reason must contain 3–240 characters.');

  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT status, attempts, last_error FROM event_outbox WHERE tenant_id = ? AND id = ?`)
      .get(input.tenantId, input.eventId) as { status: string; attempts: number; last_error: string | null } | undefined;
    if (!row) return { status: 'not_found' };
    if (row.status !== 'dead_lettered') return { status: 'not_dead_lettered', currentStatus: row.status as OutboxStatus };

    const result = db.prepare(`UPDATE event_outbox SET status = 'pending', attempts = 0, available_at = ?,
        lease_owner = NULL, lease_expires_at = NULL, last_error = NULL, completed_at = NULL
      WHERE tenant_id = ? AND id = ? AND status = 'dead_lettered'`)
      .run(replayedAt, input.tenantId, input.eventId);
    if (Number(result.changes) !== 1) return { status: 'not_dead_lettered', currentStatus: 'pending' };

    appendAuditEvent(db, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      action: 'system.outbox.dead_letter.replay',
      resourceType: 'outbox_event',
      resourceId: input.eventId,
      details: { reason, previousAttempts: Number(row.attempts), previousError: row.last_error },
      occurredAt: replayedAt,
    });
    return {
      status: 'replayed', eventId: input.eventId, previousAttempts: Number(row.attempts),
      previousError: row.last_error, replayedAt,
    };
  });
}

export type BackgroundJobType = 'workflow.approval.expire' | 'workflow.schedule.tick';
export type BackgroundJobStatus = 'pending' | 'processing' | 'completed' | 'cancelled' | 'dead_lettered';
export type WorkflowScheduleJobPayload = {
  workflowId: string;
  workflowVersion: number;
  eventId: string;
};
type BackgroundJobBase = {
  id: string; tenantId: string;
  idempotencyKey: string; status: BackgroundJobStatus; scheduledAt: string; attempts: number; maxAttempts: number;
  leaseOwner: string | null; leaseExpiresAt: string | null; lastError: string | null;
};
export type BackgroundJob = BackgroundJobBase & (
  | { jobType: 'workflow.approval.expire'; payload: { approvalId: string } }
  | { jobType: 'workflow.schedule.tick'; payload: WorkflowScheduleJobPayload }
);
type BackgroundJobRow = {
  id: string; tenant_id: string; job_type: string; payload_json: string; idempotency_key: string;
  status: string; scheduled_at: string; attempts: number; max_attempts: number;
  lease_owner: string | null; lease_expires_at: string | null; last_error: string | null;
};

/** Enqueue a supported durable job inside the caller's business transaction. */
export type BackgroundJobInput = {
    tenantId: string; jobType: BackgroundJobType;
    payload: { approvalId: string } | WorkflowScheduleJobPayload;
    idempotencyKey: string; scheduledAt: string; maxAttempts?: number; createdAt?: string;
  };

export function prepareBackgroundJob(input: BackgroundJobInput) {
  let payload: { approvalId: string } | WorkflowScheduleJobPayload;
  if (input.jobType === 'workflow.approval.expire') {
    const approvalId = (input.payload as { approvalId?: unknown } | undefined)?.approvalId;
    if (typeof approvalId !== 'string' || approvalId.trim().length < 1 || approvalId.length > 80) {
      throw new TypeError('Background job type or payload is not supported.');
    }
    payload = { approvalId };
  } else if (input.jobType === 'workflow.schedule.tick') {
    const candidate = input.payload as Partial<WorkflowScheduleJobPayload> | undefined;
    if (typeof candidate?.workflowId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(candidate.workflowId)
      || !Number.isSafeInteger(candidate.workflowVersion) || Number(candidate.workflowVersion) < 1
      || typeof candidate.eventId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(candidate.eventId)) {
      throw new TypeError('Background job type or payload is not supported.');
    }
    payload = {
      workflowId: candidate.workflowId,
      workflowVersion: Number(candidate.workflowVersion),
      eventId: candidate.eventId,
    };
  } else {
    throw new TypeError('Background job type or payload is not supported.');
  }
  if (!input.tenantId.trim() || !/^[A-Za-z0-9._:-]{8,200}$/.test(input.idempotencyKey)) {
    throw new TypeError('Background job tenant or idempotency key is invalid.');
  }
  const scheduledAt = normalizedTimestamp(input.scheduledAt, 'scheduledAt');
  const createdAt = normalizedTimestamp(input.createdAt ?? now(), 'createdAt');
  const maxAttempts = positiveInteger(input.maxAttempts ?? 5, 'maxAttempts', 100);
  const payloadJson = JSON.stringify(payload);
  const requestHash = createHash('sha256').update(JSON.stringify({ jobType: input.jobType, payload, scheduledAt, maxAttempts })).digest('hex');
  return { scheduledAt, createdAt, maxAttempts, payloadJson, requestHash };
}

export function enqueueBackgroundJob(
  db: DatabaseSync,
  input: BackgroundJobInput,
): { jobId: string; inserted: boolean } {
  const { scheduledAt, createdAt, maxAttempts, payloadJson, requestHash } = prepareBackgroundJob(input);
  const existing = db.prepare(`SELECT id, request_hash FROM background_jobs WHERE tenant_id = ? AND idempotency_key = ?`)
    .get(input.tenantId, input.idempotencyKey) as { id: string; request_hash: string } | undefined;
  if (existing) {
    if (existing.request_hash !== requestHash) throw new Error('BACKGROUND_JOB_IDEMPOTENCY_CONFLICT');
    return { jobId: existing.id, inserted: false };
  }

  const jobId = randomUUID();
  db.prepare(`INSERT INTO background_jobs
    (id, tenant_id, job_type, payload_json, idempotency_key, request_hash, status, scheduled_at, available_at,
      attempts, max_attempts, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?)`)
    .run(jobId, input.tenantId, input.jobType, payloadJson, input.idempotencyKey, requestHash, scheduledAt, scheduledAt,
      maxAttempts, createdAt, createdAt);
  return { jobId, inserted: true };
}

function mapBackgroundJob(row: BackgroundJobRow): BackgroundJob {
  const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
  const base: BackgroundJobBase = {
    id: row.id, tenantId: row.tenant_id, idempotencyKey: row.idempotency_key,
    status: row.status as BackgroundJobStatus, scheduledAt: row.scheduled_at,
    attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts),
    leaseOwner: row.lease_owner, leaseExpiresAt: row.lease_expires_at, lastError: row.last_error,
  };
  if (row.job_type === 'workflow.approval.expire' && typeof parsed.approvalId === 'string') {
    return { ...base, jobType: 'workflow.approval.expire', payload: { approvalId: parsed.approvalId } };
  } else if (row.job_type === 'workflow.schedule.tick' && typeof parsed.workflowId === 'string'
    && Number.isSafeInteger(parsed.workflowVersion) && typeof parsed.eventId === 'string') {
    return {
      ...base, jobType: 'workflow.schedule.tick',
      payload: { workflowId: parsed.workflowId, workflowVersion: Number(parsed.workflowVersion), eventId: parsed.eventId },
    };
  }
  throw new TypeError('Background job type or payload is not supported by this worker.');
}

/** Widen the durable job type constraint without losing queued approval-expiry work. */
export function migrateWorkflowScheduleJobs(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(workflowScheduleJobsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE background_jobs RENAME TO background_jobs_before_schedule;
      CREATE TABLE background_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        job_type TEXT NOT NULL CHECK (job_type IN ('workflow.approval.expire', 'workflow.schedule.tick')),
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'cancelled', 'dead_lettered')),
        scheduled_at TEXT NOT NULL,
        available_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
        lease_owner TEXT,
        lease_expires_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, idempotency_key),
        CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
        CHECK ((status IN ('completed', 'cancelled') AND completed_at IS NOT NULL)
          OR (status NOT IN ('completed', 'cancelled') AND completed_at IS NULL))
      ) STRICT;
      INSERT INTO background_jobs
        (id, tenant_id, job_type, payload_json, idempotency_key, request_hash, status, scheduled_at, available_at,
          attempts, max_attempts, lease_owner, lease_expires_at, last_error, created_at, updated_at, completed_at)
        SELECT id, tenant_id, job_type, payload_json, idempotency_key, request_hash, status, scheduled_at, available_at,
          attempts, max_attempts, lease_owner, lease_expires_at, last_error, created_at, updated_at, completed_at
        FROM background_jobs_before_schedule;
      DROP TABLE background_jobs_before_schedule;
      CREATE INDEX idx_background_jobs_ready ON background_jobs(status, available_at, created_at);
      CREATE INDEX idx_background_jobs_lease ON background_jobs(status, lease_expires_at);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(workflowScheduleJobsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Lease jobs whose scheduled time has arrived; delivery remains at-least-once. */
export function claimBackgroundJobs(
  db: DatabaseSync,
  workerId: string,
  options: { now?: string; leaseMs?: number; limit?: number } = {},
): BackgroundJob[] {
  if (!workerId.trim() || workerId.length > 128) throw new TypeError('workerId must contain 1–128 characters.');
  const timestamp = normalizedTimestamp(options.now ?? now(), 'now');
  const leaseMs = positiveInteger(options.leaseMs ?? 30_000, 'leaseMs', 7 * 24 * 60 * 60 * 1000);
  const limit = positiveInteger(options.limit ?? 25, 'limit', 100);
  const leaseExpiresAt = new Date(Date.parse(timestamp) + leaseMs).toISOString();
  return withImmediateTransaction(db, () => {
    db.prepare(`UPDATE background_jobs SET status = 'dead_lettered', lease_owner = NULL, lease_expires_at = NULL,
        last_error = COALESCE(last_error, 'Worker lease expired on final attempt'), updated_at = ?
      WHERE status = 'processing' AND lease_expires_at <= ? AND attempts >= max_attempts`).run(timestamp, timestamp);
    const due = db.prepare(`SELECT id, attempts FROM background_jobs
      WHERE (status = 'pending' AND available_at <= ?)
        OR (status = 'processing' AND lease_expires_at <= ? AND attempts < max_attempts)
      ORDER BY available_at, created_at, id LIMIT ?`).all(timestamp, timestamp, limit) as Array<{ id: string; attempts: number }>;
    const claim = db.prepare(`UPDATE background_jobs SET status = 'processing', attempts = attempts + 1,
        lease_owner = ?, lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND attempts = ?
        AND ((status = 'pending' AND available_at <= ?) OR (status = 'processing' AND lease_expires_at <= ?))`);
    const read = db.prepare(`SELECT id, tenant_id, job_type, payload_json, idempotency_key, status, scheduled_at,
        attempts, max_attempts, lease_owner, lease_expires_at, last_error FROM background_jobs WHERE id = ?`);
    const claimed: BackgroundJob[] = [];
    for (const job of due) {
      const result = claim.run(workerId, leaseExpiresAt, timestamp, job.id, job.attempts, timestamp, timestamp);
      if (Number(result.changes) !== 1) continue;
      claimed.push(mapBackgroundJob(read.get(job.id) as BackgroundJobRow));
    }
    return claimed;
  });
}

/** Complete only when the caller still owns an unexpired lease. */
export function completeBackgroundJob(db: DatabaseSync, jobId: string, workerId: string, completedAt = now()): boolean {
  const timestamp = normalizedTimestamp(completedAt, 'completedAt');
  const result = db.prepare(`UPDATE background_jobs SET status = 'completed', completed_at = ?, updated_at = ?,
      lease_owner = NULL, lease_expires_at = NULL, last_error = NULL
    WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
    .run(timestamp, timestamp, jobId, workerId, timestamp);
  return Number(result.changes) === 1;
}

/** Retry a leased job with a bounded attempt budget. */
export function retryBackgroundJob(
  db: DatabaseSync,
  jobId: string,
  workerId: string,
  reason: string,
  retryAt: string,
  failedAt = now(),
): 'pending' | 'dead_lettered' | null {
  const availableAt = normalizedTimestamp(retryAt, 'retryAt');
  const failureTimestamp = normalizedTimestamp(failedAt, 'failedAt');
  const error = reason.trim().slice(0, 2000) || 'Unspecified background job failure';
  return withImmediateTransaction(db, () => {
    const row = db.prepare(`SELECT attempts, max_attempts FROM background_jobs
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`)
      .get(jobId, workerId, failureTimestamp) as { attempts: number; max_attempts: number } | undefined;
    if (!row) return null;
    const status = Number(row.attempts) >= Number(row.max_attempts) ? 'dead_lettered' : 'pending';
    db.prepare(`UPDATE background_jobs SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL,
        last_error = ?, updated_at = ? WHERE id = ? AND status = 'processing' AND lease_owner = ?`)
      .run(status, availableAt, error, failureTimestamp, jobId, workerId);
    return status;
  });
}

/** Cancel a scheduled job that has not been claimed yet. */
export function cancelPendingBackgroundJob(db: DatabaseSync, tenantId: string, idempotencyKey: string, cancelledAt = now()): boolean {
  const timestamp = normalizedTimestamp(cancelledAt, 'cancelledAt');
  const result = db.prepare(`UPDATE background_jobs SET status = 'cancelled', completed_at = ?, updated_at = ?
    WHERE tenant_id = ? AND idempotency_key = ? AND status = 'pending'`)
    .run(timestamp, timestamp, tenantId, idempotencyKey);
  return Number(result.changes) === 1;
}

/** Create the durable local queue and recover jobs for approvals created before the queue migration. */
export function migrateBackgroundJobs(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(backgroundJobsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS background_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        job_type TEXT NOT NULL CHECK (job_type IN ('workflow.approval.expire')),
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'cancelled', 'dead_lettered')),
        scheduled_at TEXT NOT NULL,
        available_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
        lease_owner TEXT,
        lease_expires_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, idempotency_key),
        CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
        CHECK ((status IN ('completed', 'cancelled') AND completed_at IS NOT NULL)
          OR (status NOT IN ('completed', 'cancelled') AND completed_at IS NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_background_jobs_ready ON background_jobs(status, available_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_background_jobs_lease ON background_jobs(status, lease_expires_at);
    `);
    const pending = db.prepare(`SELECT tenant_id, id, expires_at FROM workflow_approvals WHERE status = 'pending'`)
      .all() as Array<{ tenant_id: string; id: string; expires_at: string }>;
    const createdAt = now();
    for (const approval of pending) {
      enqueueBackgroundJob(db, {
        tenantId: approval.tenant_id, jobType: 'workflow.approval.expire', payload: { approvalId: approval.id },
        idempotencyKey: `workflow.approval.expire:${approval.id}`, scheduledAt: approval.expires_at, createdAt,
      });
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(backgroundJobsMigration, createdAt);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrateWorkflowArchive(db: DatabaseSync) {
  const version='2026-12-14-workflow-archive-v1';
  const applied=db.prepare('SELECT version FROM app_migrations WHERE version=?');
  if (applied.get(version)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!applied.get(version)) {
      db.exec('ALTER TABLE workflow_definitions ADD COLUMN archived_at TEXT CHECK (archived_at IS NULL OR active=0)');
      db.prepare('INSERT INTO app_migrations (version,applied_at) VALUES (?,?)').run(version,now());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Create versioned workflow definitions, idempotent runs, approvals and local notifications. */
export function migrateWorkflowRuntime(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(workflowRuntimeMigration);
  if (applied) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_event_outbox_tenant_id ON event_outbox(tenant_id, id);
      CREATE TABLE IF NOT EXISTS workflow_definitions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        name TEXT NOT NULL,
        trigger_event_type TEXT NOT NULL,
        current_version INTEGER NOT NULL CHECK (current_version > 0),
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_workflow_definitions_trigger ON workflow_definitions(tenant_id, active, trigger_event_type);
      CREATE TABLE IF NOT EXISTS workflow_definition_versions (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        workflow_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        definition_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, workflow_id, version),
        FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflow_definitions(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        workflow_id TEXT NOT NULL,
        workflow_version INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        definition_snapshot_json TEXT NOT NULL,
        event_snapshot_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'waiting_approval', 'completed', 'skipped', 'rejected', 'expired', 'failed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, workflow_id, event_id),
        FOREIGN KEY (tenant_id, workflow_id, workflow_version)
          REFERENCES workflow_definition_versions(tenant_id, workflow_id, version),
        FOREIGN KEY (tenant_id, event_id) REFERENCES event_outbox(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(tenant_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS workflow_step_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position >= 0),
        status TEXT NOT NULL CHECK (status IN ('completed', 'waiting_approval', 'approved', 'rejected', 'expired', 'skipped', 'failed')),
        input_json TEXT NOT NULL,
        result_json TEXT,
        created_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, run_id, step_id),
        FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_runs(tenant_id, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workflow_approvals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        action_digest TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
        expires_at TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        decided_by TEXT,
        decided_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, run_id, step_id),
        FOREIGN KEY (tenant_id, run_id, step_id) REFERENCES workflow_step_runs(tenant_id, run_id, step_id),
        FOREIGN KEY (tenant_id, decided_by) REFERENCES user_accounts(tenant_id, id),
        CHECK ((status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
          OR (status IN ('approved', 'rejected') AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
          OR (status = 'expired' AND decided_by IS NULL AND decided_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_workflow_approvals_pending ON workflow_approvals(tenant_id, status, expires_at);
      CREATE TABLE IF NOT EXISTS workflow_notifications (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'notice', 'warning', 'critical')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        read_at TEXT,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, run_id, step_id),
        FOREIGN KEY (tenant_id, run_id, step_id) REFERENCES workflow_step_runs(tenant_id, run_id, step_id)
      ) STRICT;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(workflowRuntimeMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Add optimistic versions before catalog records become editable. */
export function migrateCatalogManagement(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(catalogManagementMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const productColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!productColumns.some((column) => column.name === 'version')) {
      db.exec('ALTER TABLE products ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)');
    }
    const locationColumns = db.prepare('PRAGMA table_info(locations)').all() as Array<{ name: string }>;
    if (!locationColumns.some((column) => column.name === 'version')) {
      db.exec('ALTER TABLE locations ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)');
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(catalogManagementMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Keep historical rules unknown until explicitly configured on a product. */
function migrateTaxProfiles(db: DatabaseSync): void {
  const version = '2026-12-13-tax-profiles-v1';
  if (db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(version)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['products', 'order_lines']) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN tax_profile TEXT
        CHECK (tax_profile IS NULL OR (tax_rate_bps IS NOT NULL AND json_valid(tax_profile) AND json_type(tax_profile) = 'object'))`);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(version, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Add tenant currency defaults and immutable per-line order pricing snapshots. */
export function migrateFinancialSnapshots(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(financialSnapshotsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [table, column, definition] of [
      ['tenants', 'base_currency', "TEXT NOT NULL DEFAULT 'EUR' CHECK (length(base_currency) = 3)"],
      ['products', 'sale_price_minor', 'INTEGER CHECK (sale_price_minor IS NULL OR sale_price_minor >= 0)'],
      ['products', 'tax_rate_bps', 'INTEGER CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000)'],
      ['orders', 'currency_code', "TEXT NOT NULL DEFAULT 'EUR' CHECK (length(currency_code) = 3)"],
      ['order_lines', 'unit_price_minor', 'INTEGER CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0)'],
      ['order_lines', 'tax_rate_bps', 'INTEGER CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000)'],
    ] as const) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!columns.some((entry) => entry.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(financialSnapshotsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Add optional, tenant-unique product barcodes for scan validation at receiving. */
export function migrateProductBarcodes(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productBarcodesMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'barcode')) {
      db.exec('ALTER TABLE products ADD COLUMN barcode TEXT');
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_products_tenant_barcode
      ON products (tenant_id, barcode) WHERE barcode IS NOT NULL`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productBarcodesMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Store generated Squirrel identifiers separately from manufacturer barcodes. */
export function migrateInternalProductBarcodes(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(internalProductBarcodesMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'internal_barcode')) {
      db.exec('ALTER TABLE products ADD COLUMN internal_barcode TEXT');
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_products_tenant_internal_barcode
      ON products (tenant_id, internal_barcode) WHERE internal_barcode IS NOT NULL`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(internalProductBarcodesMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Add a validated JSON-array column for product tags to existing local databases. */
export function migrateProductTags(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productTagsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'tags_json')) {
      db.exec(`ALTER TABLE products ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(tags_json) AND json_type(tags_json) = 'array')`);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productTagsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const productSafetyStockMigration = '2026-12-12-product-safety-stock-v1';

/** Add an optional product buffer used by replenishment targets. */
export function migrateProductSafetyStock(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productSafetyStockMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'safety_stock_milli')) {
      db.exec('ALTER TABLE products ADD COLUMN safety_stock_milli INTEGER NOT NULL DEFAULT 0 CHECK (safety_stock_milli >= 0)');
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productSafetyStockMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const productRotationPolicyMigration = '2026-12-12-product-rotation-policy-v1';

/** Add selectable lot rotation policy to catalog products. */
export function migrateProductRotationPolicy(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productRotationPolicyMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'rotation_policy')) {
      db.exec(`ALTER TABLE products ADD COLUMN rotation_policy TEXT NOT NULL DEFAULT 'fefo'
        CHECK (rotation_policy IN ('fefo', 'fifo', 'lifo'))`);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productRotationPolicyMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const productMaxStockMigration = '2026-12-13-product-max-stock-v1';

/** Add an optional upper target for min/max replenishment planning. */
export function migrateProductMaxStock(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productMaxStockMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'max_stock_milli')) {
      db.exec('ALTER TABLE products ADD COLUMN max_stock_milli INTEGER CHECK (max_stock_milli IS NULL OR max_stock_milli >= 0)');
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productMaxStockMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const physicalCapacityMigration = '2026-12-04-physical-capacity-v1';

/** Add optional unit volume and leaf capacity fields for capacity-aware putaway. */
export function migratePhysicalCapacity(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(physicalCapacityMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const productColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
    if (!productColumns.some((column) => column.name === 'unit_volume_cm3')) {
      db.exec('ALTER TABLE products ADD COLUMN unit_volume_cm3 INTEGER CHECK (unit_volume_cm3 IS NULL OR unit_volume_cm3 > 0)');
    }
    const locationColumns = db.prepare('PRAGMA table_info(locations)').all() as Array<{ name: string }>;
    if (!locationColumns.some((column) => column.name === 'capacity_cm3')) {
      db.exec('ALTER TABLE locations ADD COLUMN capacity_cm3 INTEGER CHECK (capacity_cm3 IS NULL OR capacity_cm3 > 0)');
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(physicalCapacityMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const tenantModuleLifecycleMigration = '2026-12-04-tenant-module-lifecycle-v1';

/** Persist each tenant's activation state for modules already present in the local package directory. */
export function migrateTenantModuleLifecycle(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(tenantModuleLifecycleMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS module_registry_tenants (
        tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
        initialized_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS tenant_modules (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        module_id TEXT NOT NULL,
        module_version TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        version INTEGER NOT NULL CHECK (version > 0),
        updated_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, module_id),
        FOREIGN KEY (tenant_id, updated_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_tenant_modules_enabled ON tenant_modules(tenant_id, enabled, module_id);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(tenantModuleLifecycleMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const warehouseOrdersMigration = '2026-12-03-warehouse-scoped-orders-v1';

const orderPickTasksMigration = '2026-12-04-order-pick-tasks-v1';

/** Track one warehouse-scoped picking assignment and its lifecycle per customer order. */
export function migrateOrderPickTasks(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(orderPickTasksMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS order_pick_tasks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'assigned', 'in_progress', 'completed', 'cancelled')),
        assigned_user_id TEXT,
        assigned_by TEXT,
        assigned_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, order_id),
        FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id, assigned_user_id) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, assigned_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_order_pick_tasks_assignee
        ON order_pick_tasks(tenant_id, assigned_user_id, status, updated_at DESC);`);
    const time = now();
    db.prepare(`INSERT OR IGNORE INTO order_pick_tasks
        (id, tenant_id, order_id, status, version, created_at, updated_at)
      SELECT lower(hex(randomblob(16))), orders.tenant_id, orders.id,
        CASE WHEN EXISTS (
          SELECT 1 FROM order_lines picked_lines
          JOIN pick_confirmations picks ON picks.tenant_id = picked_lines.tenant_id AND picks.order_line_id = picked_lines.id
          WHERE picked_lines.tenant_id = orders.tenant_id AND picked_lines.order_id = orders.id
        ) THEN 'in_progress' ELSE 'open' END, 1, ?, ?
      FROM orders
      WHERE orders.status NOT IN ('cancelled', 'shipped')
        AND EXISTS (
          SELECT 1 FROM order_lines lines
          JOIN reservations reservations ON reservations.tenant_id = lines.tenant_id AND reservations.order_line_id = lines.id
          JOIN locations locations ON locations.tenant_id = reservations.tenant_id AND locations.id = reservations.location_id
          WHERE lines.tenant_id = orders.tenant_id AND lines.order_id = orders.id
            AND reservations.status = 'active' AND locations.kind IN ('storage', 'pick-face')
            AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
            AND reservations.quantity_milli > COALESCE((SELECT SUM(picks.quantity_milli) FROM pick_confirmations picks
              WHERE picks.tenant_id = reservations.tenant_id AND picks.reservation_id = reservations.id), 0)
        )`).run(time, time);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(orderPickTasksMigration, time);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const userWarehouseAccessMigration = '2026-12-04-user-warehouse-access-v1';

/** Preserve existing access while giving newly created accounts no warehouse access by default. */
export function migrateUserWarehouseAccess(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(userWarehouseAccessMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS user_warehouse_access (
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        access_level TEXT NOT NULL CHECK (access_level IN ('view', 'edit')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, user_id, warehouse_id),
        FOREIGN KEY (tenant_id, user_id) REFERENCES user_accounts(tenant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses(tenant_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_user_warehouse_access_warehouse
        ON user_warehouse_access(tenant_id, warehouse_id, access_level);`);
    const time = now();
    db.prepare(`INSERT OR IGNORE INTO user_warehouse_access
        (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
      SELECT users.tenant_id, users.id, warehouses.id,
        CASE WHEN users.role = 'viewer' THEN 'view' ELSE 'edit' END, ?, ?
      FROM user_accounts users JOIN warehouses ON warehouses.tenant_id = users.tenant_id`)
      .run(time, time);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(userWarehouseAccessMigration, time);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const warehouseAccessRequestsMigration = '2026-12-04-warehouse-access-requests-v1';

/** Keep per-warehouse access decisions auditable and preserve their pending state across restarts. */
export function migrateWarehouseAccessRequests(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(warehouseAccessRequestsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS warehouse_access_requests (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        requester_id TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        requested_access_level TEXT NOT NULL CHECK (requested_access_level IN ('view', 'edit')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied')),
        note TEXT,
        decision_by TEXT,
        decision_reason TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, requester_id) REFERENCES user_accounts(tenant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses(tenant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id, decision_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_warehouse_access_requests_pending_user_warehouse
        ON warehouse_access_requests(tenant_id, requester_id, warehouse_id) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_warehouse_access_requests_pending_warehouse
        ON warehouse_access_requests(tenant_id, warehouse_id, status, created_at);`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(warehouseAccessRequestsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

/** Bind each order's reservations and dispatch staging to one tenant warehouse. */
export function migrateWarehouseOrders(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(warehouseOrdersMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'warehouse_id')) {
      db.exec('ALTER TABLE orders ADD COLUMN warehouse_id TEXT REFERENCES warehouses(id)');
    }
    db.exec(`UPDATE orders SET warehouse_id = (
      SELECT warehouses.id FROM warehouses WHERE warehouses.tenant_id = orders.tenant_id ORDER BY warehouses.code LIMIT 1
    ) WHERE warehouse_id IS NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_orders_warehouse_status ON orders(tenant_id, warehouse_id, status, created_at DESC);
      CREATE TRIGGER IF NOT EXISTS trg_orders_warehouse_insert BEFORE INSERT ON orders
      WHEN NEW.warehouse_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id
      ) BEGIN SELECT RAISE(ABORT, 'order warehouse must belong to its tenant'); END;
      CREATE TRIGGER IF NOT EXISTS trg_orders_warehouse_update BEFORE UPDATE OF warehouse_id, tenant_id ON orders
      WHEN NEW.warehouse_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id
      ) BEGIN SELECT RAISE(ABORT, 'order warehouse must belong to its tenant'); END;`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(warehouseOrdersMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const customerDirectoryMigration = '2026-12-04-customer-directory-v1';

/** Add tenant-scoped customer records and bind existing order snapshots to matching customers. */
export function migrateCustomerDirectory(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(customerDirectoryMigration);
  if (applied) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_orders_customer_warehouse ON orders(tenant_id, customer_id, warehouse_id)');
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        address_line1 TEXT,
        address_line2 TEXT,
        postal_code TEXT,
        city TEXT,
        region TEXT,
        country TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, name_key),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_customers_tenant_active_name
        ON customers(tenant_id, active, name);
    `);
    const orderColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
    if (!orderColumns.some((column) => column.name === 'customer_id')) {
      db.exec('ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customers(id)');
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(tenant_id, customer_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_orders_customer_warehouse ON orders(tenant_id, customer_id, warehouse_id);
      CREATE TRIGGER IF NOT EXISTS trg_orders_customer_insert BEFORE INSERT ON orders
      WHEN NEW.customer_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM customers WHERE tenant_id = NEW.tenant_id AND id = NEW.customer_id
      ) BEGIN SELECT RAISE(ABORT, 'order customer must belong to its tenant'); END;
      CREATE TRIGGER IF NOT EXISTS trg_orders_customer_update BEFORE UPDATE OF customer_id, tenant_id ON orders
      WHEN NEW.customer_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM customers WHERE tenant_id = NEW.tenant_id AND id = NEW.customer_id
      ) BEGIN SELECT RAISE(ABORT, 'order customer must belong to its tenant'); END;
    `);
    const orders = db.prepare(`SELECT tenant_id, customer_name FROM orders WHERE customer_id IS NULL
      ORDER BY tenant_id, lower(trim(customer_name)), customer_name`).all() as Array<{ tenant_id: string; customer_name: string }>;
    const insertCustomer = db.prepare(`INSERT OR IGNORE INTO customers
      (id, tenant_id, name, name_key, active, version, created_by, created_at, updated_at)
      VALUES (lower(hex(randomblob(16))), ?, ?, ?, 1, 1, ?, ?, ?)`);
    const findCustomer = db.prepare('SELECT id FROM customers WHERE tenant_id = ? AND name_key = ?');
    const findTenantCreator = db.prepare(`SELECT id FROM user_accounts WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1`);
    const bindOrder = db.prepare('UPDATE orders SET customer_id = ? WHERE tenant_id = ? AND customer_name = ? AND customer_id IS NULL');
    const createdAt = now();
    for (const order of orders) {
      const name = order.customer_name.trim().replace(/\s+/g, ' ');
      if (!name) continue;
      const nameKey = name.normalize('NFKC').toLocaleLowerCase('en');
      const creator = findTenantCreator.get(order.tenant_id) as { id: string } | undefined;
      insertCustomer.run(order.tenant_id, name, nameKey, creator?.id ?? null, createdAt, createdAt);
      const customer = findCustomer.get(order.tenant_id, nameKey) as { id: string } | undefined;
      if (customer) bindOrder.run(customer.id, order.tenant_id, order.customer_name);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(customerDirectoryMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const purchaseOrderWarehouseMigration = '2026-12-03-purchase-order-warehouse-v1';

/** Bind each purchase order and its incoming receipts to one tenant warehouse. */
export function migratePurchaseOrderWarehouses(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(purchaseOrderWarehouseMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(purchase_orders)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'warehouse_id')) {
      db.exec('ALTER TABLE purchase_orders ADD COLUMN warehouse_id TEXT');
    }
    db.exec(`UPDATE purchase_orders SET warehouse_id = (
      SELECT warehouses.id FROM warehouses WHERE warehouses.tenant_id = purchase_orders.tenant_id ORDER BY warehouses.code LIMIT 1
    ) WHERE warehouse_id IS NULL`);
    const unassigned = db.prepare('SELECT id FROM purchase_orders WHERE warehouse_id IS NULL LIMIT 1').get();
    if (unassigned) throw new Error('Cannot migrate a purchase order without a tenant warehouse.');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_purchase_orders_warehouse_status
        ON purchase_orders(tenant_id, warehouse_id, status, created_at DESC);
      CREATE TRIGGER IF NOT EXISTS trg_purchase_orders_warehouse_insert BEFORE INSERT ON purchase_orders
      WHEN NEW.warehouse_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id
      ) BEGIN SELECT RAISE(ABORT, 'purchase order warehouse must belong to its tenant'); END;
      CREATE TRIGGER IF NOT EXISTS trg_purchase_orders_warehouse_update BEFORE UPDATE OF warehouse_id, tenant_id ON purchase_orders
      WHEN NEW.warehouse_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id
      ) BEGIN SELECT RAISE(ABORT, 'purchase order warehouse must belong to its tenant'); END;`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(purchaseOrderWarehouseMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const purchaseOrderCancellationMigration = '2026-12-04-purchase-order-cancellation-v1';

/** Record purchase-order cancellation without changing received history or the constrained status column. */
export function migratePurchaseOrderCancellation(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(purchaseOrderCancellationMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(purchase_orders)').all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'cancelled_at')) {
      db.exec('ALTER TABLE purchase_orders ADD COLUMN cancelled_at TEXT');
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_purchase_orders_active_status
      ON purchase_orders(tenant_id, status, created_at DESC) WHERE cancelled_at IS NULL`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(purchaseOrderCancellationMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const purchaseOrderDiscrepanciesMigration = '2026-12-10-purchase-order-discrepancies-v2';

/** Keep discrepancy identity and warehouse scope stable if a resolved order is later edited. */
export function migratePurchaseOrderDiscrepancies(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(purchaseOrderDiscrepanciesMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare(`SELECT name FROM sqlite_master
      WHERE type = 'table' AND name = 'purchase_order_discrepancies'`).get();
    if (existing) {
      db.exec(`CREATE TABLE purchase_order_discrepancies_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        purchase_order_id TEXT NOT NULL,
        purchase_order_line_id TEXT NOT NULL,
        order_number TEXT NOT NULL,
        line_number INTEGER NOT NULL CHECK (line_number > 0),
        sku_snapshot TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_code TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other')),
        expected_milli INTEGER NOT NULL CHECK (expected_milli >= 0),
        observed_milli INTEGER NOT NULL CHECK (observed_milli >= 0),
        note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 3 AND 240),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        reported_by TEXT NOT NULL,
        reported_at TEXT NOT NULL,
        resolved_by TEXT,
        resolved_at TEXT,
        resolution_note TEXT,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders(tenant_id, id),
        FOREIGN KEY (tenant_id, reported_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, resolved_by) REFERENCES user_accounts(tenant_id, id),
        CHECK (
          (status = 'open' AND resolved_by IS NULL AND resolved_at IS NULL AND resolution_note IS NULL)
          OR
          (status = 'resolved' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL)
        )
      ) STRICT;
      INSERT INTO purchase_order_discrepancies_new
        (id, tenant_id, purchase_order_id, purchase_order_line_id, order_number, line_number, sku_snapshot,
          warehouse_id, warehouse_code, kind, expected_milli, observed_milli, note, status, version,
          reported_by, reported_at, resolved_by, resolved_at, resolution_note)
      SELECT discrepancy.id, discrepancy.tenant_id, purchase_orders.id, discrepancy.purchase_order_line_id,
        purchase_orders.order_number, purchase_order_lines.line_number, purchase_order_lines.sku_snapshot,
        purchase_orders.warehouse_id, warehouses.code, discrepancy.kind, discrepancy.expected_milli,
        discrepancy.observed_milli, discrepancy.note, discrepancy.status, discrepancy.version,
        discrepancy.reported_by, discrepancy.reported_at, discrepancy.resolved_by, discrepancy.resolved_at,
        discrepancy.resolution_note
      FROM purchase_order_discrepancies discrepancy
      JOIN purchase_order_lines ON purchase_order_lines.tenant_id = discrepancy.tenant_id
        AND purchase_order_lines.id = discrepancy.purchase_order_line_id
      JOIN purchase_orders ON purchase_orders.tenant_id = purchase_order_lines.tenant_id
        AND purchase_orders.id = purchase_order_lines.purchase_order_id
      JOIN warehouses ON warehouses.tenant_id = purchase_orders.tenant_id AND warehouses.id = purchase_orders.warehouse_id;
      DROP TABLE purchase_order_discrepancies;
      ALTER TABLE purchase_order_discrepancies_new RENAME TO purchase_order_discrepancies;`);
    } else {
      db.exec(`CREATE TABLE purchase_order_discrepancies (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        purchase_order_id TEXT NOT NULL,
        purchase_order_line_id TEXT NOT NULL,
        order_number TEXT NOT NULL,
        line_number INTEGER NOT NULL CHECK (line_number > 0),
        sku_snapshot TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_code TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other')),
        expected_milli INTEGER NOT NULL CHECK (expected_milli >= 0),
        observed_milli INTEGER NOT NULL CHECK (observed_milli >= 0),
        note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 3 AND 240),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        reported_by TEXT NOT NULL,
        reported_at TEXT NOT NULL,
        resolved_by TEXT,
        resolved_at TEXT,
        resolution_note TEXT,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders(tenant_id, id),
        FOREIGN KEY (tenant_id, reported_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, resolved_by) REFERENCES user_accounts(tenant_id, id),
        CHECK (
          (status = 'open' AND resolved_by IS NULL AND resolved_at IS NULL AND resolution_note IS NULL)
          OR
          (status = 'resolved' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL)
        )
      ) STRICT;`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_purchase_order_discrepancies_status
        ON purchase_order_discrepancies(tenant_id, status, reported_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_purchase_order_discrepancies_order_line
        ON purchase_order_discrepancies(tenant_id, purchase_order_id, purchase_order_line_id, reported_at DESC, id);`);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(purchaseOrderDiscrepanciesMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const purchaseOrderDiscrepancyResolutionActionMigration = '2026-12-10-purchase-order-discrepancy-resolution-action-v1';

/** Preserve historical resolutions as unclassified and add the structured outcome field. */
export function migratePurchaseOrderDiscrepancyResolutionAction(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?')
    .get(purchaseOrderDiscrepancyResolutionActionMigration);
  const columns = db.prepare('PRAGMA table_info(purchase_order_discrepancies)').all() as Array<{ name: string }>;
  if (applied && columns.some(({ name }) => name === 'resolution_action')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const currentColumns = db.prepare('PRAGMA table_info(purchase_order_discrepancies)').all() as Array<{ name: string }>;
    if (currentColumns.length && !currentColumns.some(({ name }) => name === 'resolution_action')) {
      db.exec(`ALTER TABLE purchase_order_discrepancies ADD COLUMN resolution_action TEXT
        CHECK (resolution_action IS NULL OR resolution_action IN ('supplier_credit', 'replacement', 'refund', 'no_action', 'other'))`);
    }
    db.prepare('INSERT OR IGNORE INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(purchaseOrderDiscrepancyResolutionActionMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const structuralLocationKindsMigration = '2026-12-03-structural-location-kinds-v1';

/** Extend the location kind check while preserving stock, reservations and every location reference. */
export function migrateStructuralLocationKinds(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(structuralLocationKindsMigration);
  if (applied) return;
  db.exec('PRAGMA foreign_keys = OFF');
  let transactionStarted = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    db.exec(`CREATE TABLE locations_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        warehouse_id TEXT NOT NULL,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('receiving', 'storage', 'pick-face', 'shipping', 'quarantine', 'zone', 'aisle', 'rack')),
        parent_id TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, code),
        FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses(tenant_id, id),
        FOREIGN KEY (tenant_id, parent_id) REFERENCES locations_new(tenant_id, id)
      ) STRICT;
      INSERT INTO locations_new (id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version)
        SELECT id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version FROM locations;
      DROP TABLE locations;
      ALTER TABLE locations_new RENAME TO locations;
      CREATE INDEX IF NOT EXISTS idx_locations_parent ON locations(tenant_id, parent_id);`);
    const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<Record<string, unknown>>;
    if (violations.length > 0) throw new Error('Location type migration would leave broken foreign-key references.');
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(structuralLocationKindsMigration, now());
    db.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Add tenant-scoped suppliers, purchase orders and auditable receipt-line links. */
export function migrateProcurement(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(procurementMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, name_key),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_suppliers_active_name ON suppliers(tenant_id, active, name);

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        order_number TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'partially_received', 'received')),
        expected_date TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, order_number),
        FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders(tenant_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS purchase_order_lines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        purchase_order_id TEXT NOT NULL,
        line_number INTEGER NOT NULL CHECK (line_number > 0),
        product_id TEXT NOT NULL,
        sku_snapshot TEXT NOT NULL,
        name_snapshot TEXT NOT NULL,
        uom_snapshot TEXT NOT NULL,
        ordered_milli INTEGER NOT NULL CHECK (ordered_milli > 0),
        received_milli INTEGER NOT NULL DEFAULT 0 CHECK (received_milli >= 0 AND received_milli <= ordered_milli),
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, purchase_order_id, line_number),
        FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders(tenant_id, id),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_order ON purchase_order_lines(tenant_id, purchase_order_id, line_number);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_movements_tenant_id ON inventory_movements(tenant_id, id);
      CREATE TABLE IF NOT EXISTS purchase_receipt_lines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        purchase_order_id TEXT NOT NULL,
        purchase_order_line_id TEXT NOT NULL,
        inventory_movement_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        location_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        actor_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, inventory_movement_id),
        FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders(tenant_id, id),
        FOREIGN KEY (tenant_id, purchase_order_line_id) REFERENCES purchase_order_lines(tenant_id, id),
        FOREIGN KEY (tenant_id, inventory_movement_id) REFERENCES inventory_movements(tenant_id, id),
        FOREIGN KEY (tenant_id, lot_id) REFERENCES lots(tenant_id, id),
        FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_purchase_receipt_lines_order ON purchase_receipt_lines(tenant_id, purchase_order_id, received_at DESC);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(procurementMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const productSuppliersMigration = '2026-12-13-product-suppliers-v1';

/** Store versioned supplier offers for products and immutable PO-line purchasing snapshots. */
export function migrateProductSuppliers(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(productSuppliersMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS product_suppliers (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        product_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        supplier_sku TEXT,
        unit_cost_minor INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
        currency_code TEXT NOT NULL DEFAULT 'EUR' CHECK (currency_code GLOB '[A-Z][A-Z][A-Z]'),
        order_multiple_milli INTEGER NOT NULL DEFAULT 1000 CHECK (order_multiple_milli > 0),
        minimum_order_milli INTEGER NOT NULL DEFAULT 1000 CHECK (minimum_order_milli > 0),
        lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 3650),
        preferred INTEGER NOT NULL DEFAULT 0 CHECK (preferred IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, product_id, supplier_id),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
        FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, updated_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_product_suppliers_product ON product_suppliers(tenant_id, product_id, preferred DESC, supplier_id);
      CREATE INDEX IF NOT EXISTS idx_product_suppliers_supplier ON product_suppliers(tenant_id, supplier_id, product_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_product_suppliers_preferred ON product_suppliers(tenant_id, product_id)
        WHERE preferred = 1;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_product_suppliers_supplier_sku ON product_suppliers(tenant_id, supplier_id, supplier_sku)
        WHERE supplier_sku IS NOT NULL AND trim(supplier_sku) <> '';
    `);
    const lineColumns = db.prepare('PRAGMA table_info(purchase_order_lines)').all() as Array<{ name: string }>;
    if (!lineColumns.some((column) => column.name === 'supplier_sku_snapshot')) {
      db.exec('ALTER TABLE purchase_order_lines ADD COLUMN supplier_sku_snapshot TEXT');
    }
    if (!lineColumns.some((column) => column.name === 'supplier_unit_cost_minor')) {
      db.exec('ALTER TABLE purchase_order_lines ADD COLUMN supplier_unit_cost_minor INTEGER CHECK (supplier_unit_cost_minor IS NULL OR supplier_unit_cost_minor >= 0)');
    }
    if (!lineColumns.some((column) => column.name === 'supplier_currency_code')) {
      db.exec("ALTER TABLE purchase_order_lines ADD COLUMN supplier_currency_code TEXT CHECK (supplier_currency_code IS NULL OR supplier_currency_code GLOB '[A-Z][A-Z][A-Z]')");
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(productSuppliersMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const qualityInspectionsMigration = '2026-12-03-quality-inspections-v1';

/** Record quality disposition for each receipt; historical receipts stay accepted during upgrade. */
export function migrateQualityInspections(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(qualityInspectionsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS quality_inspections (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        inventory_movement_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        receipt_location_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        pending_milli INTEGER NOT NULL DEFAULT 0 CHECK (pending_milli >= 0),
        accepted_milli INTEGER NOT NULL DEFAULT 0 CHECK (accepted_milli >= 0),
        held_milli INTEGER NOT NULL DEFAULT 0 CHECK (held_milli >= 0),
        rejected_milli INTEGER NOT NULL DEFAULT 0 CHECK (rejected_milli >= 0),
        status TEXT NOT NULL CHECK (status IN ('pending', 'held', 'accepted', 'rejected', 'mixed')),
        reason TEXT,
        quarantine_location_id TEXT,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, inventory_movement_id),
        CHECK (pending_milli + accepted_milli + held_milli + rejected_milli = quantity_milli),
        FOREIGN KEY (tenant_id, inventory_movement_id) REFERENCES inventory_movements(tenant_id, id),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
        FOREIGN KEY (tenant_id, lot_id) REFERENCES lots(tenant_id, id),
        FOREIGN KEY (tenant_id, receipt_location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, quarantine_location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, updated_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_quality_inspections_queue
        ON quality_inspections(tenant_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quality_inspections_pending_stock
        ON quality_inspections(tenant_id, product_id, lot_id, receipt_location_id, pending_milli);
      INSERT OR IGNORE INTO quality_inspections
        (id, tenant_id, inventory_movement_id, product_id, lot_id, receipt_location_id, quantity_milli,
         pending_milli, accepted_milli, held_milli, rejected_milli, status, reason, quarantine_location_id,
         created_by, updated_by, created_at, updated_at)
      SELECT lower(hex(randomblob(16))), tenant_id, id, product_id, lot_id, destination_location_id, quantity_milli,
        0, quantity_milli, 0, 0, 'accepted', 'Accepted before quality inspection workflow was introduced.', NULL,
        actor_id, actor_id, created_at, created_at
      FROM inventory_movements
      WHERE kind = 'receipt' AND destination_location_id IS NOT NULL AND lot_id IS NOT NULL;
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(qualityInspectionsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const customerReturnReceiptsMigration = '2026-12-04-customer-return-receipts-v1';

/** Link customer return receipts to the shipment allocation and the required incoming inspection. */
export function migrateCustomerReturnReceipts(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(customerReturnReceiptsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS customer_return_receipts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        order_id TEXT NOT NULL,
        order_line_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        inventory_movement_id TEXT NOT NULL,
        quality_inspection_id TEXT NOT NULL,
        receiving_location_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        reason TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, inventory_movement_id),
        UNIQUE (tenant_id, quality_inspection_id),
        FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id),
        FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines(tenant_id, id),
        FOREIGN KEY (tenant_id, lot_id) REFERENCES lots(tenant_id, id),
        FOREIGN KEY (tenant_id, inventory_movement_id) REFERENCES inventory_movements(tenant_id, id),
        FOREIGN KEY (tenant_id, quality_inspection_id) REFERENCES quality_inspections(tenant_id, id),
        FOREIGN KEY (tenant_id, receiving_location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_customer_return_receipts_line_lot
        ON customer_return_receipts(tenant_id, order_line_id, lot_id, received_at);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(customerReturnReceiptsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const qualityRejectionDispositionsMigration = '2026-12-11-quality-rejection-dispositions-v1';

/** Record audited scrap movements for rejected stock removed from quarantine. */
export function migrateQualityRejectionDispositions(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(qualityRejectionDispositionsMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS quality_rejection_dispositions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        quality_inspection_id TEXT NOT NULL,
        inventory_movement_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        reason TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        UNIQUE (tenant_id, inventory_movement_id),
        FOREIGN KEY (tenant_id, quality_inspection_id) REFERENCES quality_inspections(tenant_id, id),
        FOREIGN KEY (tenant_id, inventory_movement_id) REFERENCES inventory_movements(tenant_id, id),
        FOREIGN KEY (tenant_id, actor_id) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_quality_rejection_dispositions_inspection
        ON quality_rejection_dispositions(tenant_id, quality_inspection_id, created_at);
    `);
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(qualityRejectionDispositionsMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

const putawayTasksMigration = '2026-12-03-managed-putaway-v1';

/** Track accepted receipt stock that still needs a receiving-to-storage movement. */
export function migratePutawayTasks(db: DatabaseSync): void {
  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(putawayTasksMigration);
  if (applied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS putaway_tasks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        quality_inspection_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        source_location_id TEXT NOT NULL,
        suggested_destination_id TEXT,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        completed_milli INTEGER NOT NULL DEFAULT 0 CHECK (completed_milli >= 0 AND completed_milli <= quantity_milli),
        status TEXT NOT NULL CHECK (status IN ('open', 'completed')),
        suggestion_reason TEXT NOT NULL,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, id),
        FOREIGN KEY (tenant_id, quality_inspection_id) REFERENCES quality_inspections(tenant_id, id),
        FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id),
        FOREIGN KEY (tenant_id, lot_id) REFERENCES lots(tenant_id, id),
        FOREIGN KEY (tenant_id, source_location_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, suggested_destination_id) REFERENCES locations(tenant_id, id),
        FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id),
        FOREIGN KEY (tenant_id, updated_by) REFERENCES user_accounts(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_putaway_tasks_queue
        ON putaway_tasks(tenant_id, status, created_at, id);
      CREATE INDEX IF NOT EXISTS idx_putaway_tasks_stock
        ON putaway_tasks(tenant_id, product_id, lot_id, source_location_id, status);
    `);

    const inspections = db.prepare(`SELECT qi.id, qi.tenant_id, qi.product_id, qi.lot_id,
        qi.receipt_location_id, qi.accepted_milli, qi.created_by, qi.created_at,
        COALESCE(lb.on_hand_milli, 0) AS on_hand_milli,
        COALESCE(lb.reserved_milli, 0) AS reserved_milli,
        COALESCE((SELECT SUM(pending.pending_milli) FROM quality_inspections pending
          WHERE pending.tenant_id = qi.tenant_id AND pending.product_id = qi.product_id
            AND pending.lot_id = qi.lot_id AND pending.receipt_location_id = qi.receipt_location_id), 0) AS pending_milli
      FROM quality_inspections qi
      JOIN locations source ON source.tenant_id = qi.tenant_id AND source.id = qi.receipt_location_id AND source.kind = 'receiving'
      LEFT JOIN lot_balances lb ON lb.tenant_id = qi.tenant_id AND lb.product_id = qi.product_id
        AND lb.lot_id = qi.lot_id AND lb.location_id = qi.receipt_location_id
      WHERE qi.accepted_milli > 0
      ORDER BY qi.created_at, qi.id`).all() as Array<Record<string, unknown>>;
    const releaseMovements = db.prepare(`SELECT movement.tenant_id, movement.product_id, movement.lot_id,
        movement.destination_location_id, movement.quantity_milli, movement.actor_id, movement.created_at,
        movement.idempotency_key
      FROM inventory_movements movement
      JOIN locations source ON source.tenant_id = movement.tenant_id AND source.id = movement.source_location_id AND source.kind = 'quarantine'
      JOIN locations destination ON destination.tenant_id = movement.tenant_id AND destination.id = movement.destination_location_id AND destination.kind = 'receiving'
      WHERE movement.kind = 'transfer' AND movement.reason LIKE 'Quality hold released:%'
      ORDER BY movement.created_at, movement.id`).all() as Array<Record<string, unknown>>;
    const getIdempotencyResponse = db.prepare(`SELECT response_json FROM idempotency_records
      WHERE tenant_id = ? AND idempotency_key = ?`);
    const getInspection = db.prepare(`SELECT id, product_id, lot_id FROM quality_inspections WHERE tenant_id = ? AND id = ?`);
    const releaseRecords: Array<Record<string, unknown>> = [];
    const releasedByInspection = new Map<string, number>();
    for (const movement of releaseMovements) {
      const tenantId = String(movement.tenant_id);
      const movementKey = String(movement.idempotency_key);
      const requestKey = movementKey.endsWith(':release') ? movementKey.slice(0, -8) : '';
      if (!requestKey) continue;
      const idempotency = getIdempotencyResponse.get(tenantId, requestKey) as Record<string, unknown> | undefined;
      if (typeof idempotency?.response_json !== 'string') continue;
      let inspectionId = '';
      try {
        inspectionId = String((JSON.parse(idempotency.response_json) as Record<string, unknown>).id ?? '');
      } catch {
        continue;
      }
      const inspection = getInspection.get(tenantId, inspectionId) as Record<string, unknown> | undefined;
      if (!inspection || inspection.product_id !== movement.product_id || inspection.lot_id !== movement.lot_id) continue;
      const record = { ...movement, inspection_id: inspectionId };
      releaseRecords.push(record);
      const inspectionKey = `${tenantId}\u0000${inspectionId}`;
      releasedByInspection.set(inspectionKey, (releasedByInspection.get(inspectionKey) ?? 0) + Number(movement.quantity_milli));
    }
    const remainingByStock = new Map<string, number>();
    const stockKey = (tenantId: string, productId: string, lotId: string, locationId: string) =>
      `${tenantId}\u0000${productId}\u0000${lotId}\u0000${locationId}`;
    const remainingAt = (tenantId: string, productId: string, lotId: string, locationId: string): number => {
      const key = stockKey(tenantId, productId, lotId, locationId);
      if (remainingByStock.has(key)) return remainingByStock.get(key) ?? 0;
      const balance = db.prepare(`SELECT on_hand_milli, reserved_milli FROM lot_balances
        WHERE tenant_id = ? AND product_id = ? AND lot_id = ? AND location_id = ?`)
        .get(tenantId, productId, lotId, locationId) as Record<string, unknown> | undefined;
      const pending = db.prepare(`SELECT COALESCE(SUM(pending_milli), 0) AS pending_milli FROM quality_inspections
        WHERE tenant_id = ? AND product_id = ? AND lot_id = ? AND receipt_location_id = ? AND pending_milli > 0`)
        .get(tenantId, productId, lotId, locationId) as Record<string, unknown>;
      const available = Math.max(0, Number(balance?.on_hand_milli ?? 0) - Number(balance?.reserved_milli ?? 0)
        - Number(pending.pending_milli));
      remainingByStock.set(key, available);
      return available;
    };
    const insertTask = db.prepare(`INSERT INTO putaway_tasks
      (id, tenant_id, quality_inspection_id, product_id, lot_id, source_location_id, suggested_destination_id,
       quantity_milli, completed_milli, status, suggestion_reason, created_by, updated_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, 'open', ?, ?, ?, ?, ?)`);
    for (const row of inspections) {
      const tenantId = String(row.tenant_id);
      const productId = String(row.product_id);
      const lotId = String(row.lot_id);
      const sourceId = String(row.receipt_location_id);
      const key = stockKey(tenantId, productId, lotId, sourceId);
      const available = remainingByStock.has(key) ? remainingByStock.get(key) ?? 0 : Math.max(0,
        Number(row.on_hand_milli) - Number(row.reserved_milli) - Number(row.pending_milli));
      const released = releasedByInspection.get(`${tenantId}\u0000${String(row.id)}`) ?? 0;
      const receiptAccepted = Math.max(0, Number(row.accepted_milli) - released);
      const quantity = Math.min(receiptAccepted, available);
      remainingByStock.set(key, available - quantity);
      if (quantity <= 0) continue;
      const createdAt = String(row.created_at);
      insertTask.run(randomUUID(), tenantId, String(row.id), productId, lotId, sourceId, quantity,
        'Existing accepted stock is still at receiving; review an active destination.',
        String(row.created_by), String(row.created_by), createdAt, createdAt);
    }

    for (const movement of releaseRecords) {
      const tenantId = String(movement.tenant_id);
      const inspectionId = String(movement.inspection_id);
      const productId = String(movement.product_id);
      const lotId = String(movement.lot_id);
      const sourceId = String(movement.destination_location_id);
      const available = remainingAt(tenantId, productId, lotId, sourceId);
      const quantity = Math.min(Number(movement.quantity_milli), available);
      if (quantity <= 0) continue;
      const actorId = String(movement.actor_id);
      const createdAt = String(movement.created_at);
      insertTask.run(randomUUID(), tenantId, inspectionId, productId, lotId, sourceId, quantity,
        'Accepted hold release is still at receiving; review an active destination.',
        actorId, actorId, createdAt, createdAt);
      remainingByStock.set(stockKey(tenantId, productId, lotId, sourceId), available - quantity);
    }
    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)').run(putawayTasksMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve the migration error. */ }
    throw error;
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Store immutable, tenant-scoped dashboard layout revisions. */
export function migrateDashboardLayouts(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dashboard_layout_revisions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      version INTEGER NOT NULL CHECK (version > 0),
      layout_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, version),
      FOREIGN KEY (tenant_id, created_by) REFERENCES user_accounts(tenant_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_dashboard_layout_history ON dashboard_layout_revisions(tenant_id, version DESC);
  `);

  const applied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(dashboardLayoutMigration);
  if (!applied) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
        .run(dashboardLayoutMigration, now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const lifecycleApplied = db.prepare('SELECT version FROM app_migrations WHERE version = ?').get(dashboardLayoutLifecycleMigration);
  if (lifecycleApplied) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const revisionColumns = db.prepare('PRAGMA table_info(dashboard_layout_revisions)').all() as Array<{ name: string }>;
    if (!revisionColumns.some((column) => column.name === 'status')) {
      db.exec("ALTER TABLE dashboard_layout_revisions ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published'))");
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS dashboard_layout_state (
        tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
        current_version INTEGER NOT NULL DEFAULT 0 CHECK (current_version >= 0),
        published_revision_id TEXT,
        draft_revision_id TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (tenant_id, published_revision_id) REFERENCES dashboard_layout_revisions(tenant_id, id),
        FOREIGN KEY (tenant_id, draft_revision_id) REFERENCES dashboard_layout_revisions(tenant_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_dashboard_layout_status_history ON dashboard_layout_revisions(tenant_id, status, version DESC);
    `);

    const revisions = db.prepare('SELECT id, tenant_id, layout_json FROM dashboard_layout_revisions').all() as Array<{ id: string; tenant_id: string; layout_json: string }>;
    const updateRevision = db.prepare('UPDATE dashboard_layout_revisions SET layout_json = ?, content_hash = ? WHERE id = ? AND tenant_id = ?');
    for (const revision of revisions) {
      const layout = JSON.parse(revision.layout_json) as { schemaVersion?: number };
      if (layout.schemaVersion === 1) {
        layout.schemaVersion = 2;
        const layoutJson = JSON.stringify(layout);
        const contentHash = createHash('sha256').update(stableJson(layout)).digest('hex');
        updateRevision.run(layoutJson, contentHash, revision.id, revision.tenant_id);
      }
    }

    const tenants = db.prepare('SELECT id FROM tenants').all() as Array<{ id: string }>;
    const currentVersionFor = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM dashboard_layout_revisions WHERE tenant_id = ?');
    const publishedFor = db.prepare(`SELECT id FROM dashboard_layout_revisions
      WHERE tenant_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1`);
    const insertState = db.prepare(`INSERT OR IGNORE INTO dashboard_layout_state
      (tenant_id, current_version, published_revision_id, draft_revision_id, updated_at) VALUES (?, ?, ?, NULL, ?)`);
    for (const tenant of tenants) {
      const currentVersion = Number((currentVersionFor.get(tenant.id) as { version: number }).version);
      const published = publishedFor.get(tenant.id) as { id: string } | undefined;
      insertState.run(tenant.id, currentVersion, published?.id ?? null, now());
    }

    db.prepare('INSERT INTO app_migrations (version, applied_at) VALUES (?, ?)')
      .run(dashboardLayoutLifecycleMigration, now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seedDemo(db: DatabaseSync, defer: boolean): void {
  const tenant = db.prepare('SELECT id FROM tenants WHERE id = ?').get(DEMO_TENANT_ID);
  if (tenant) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(DEMO_TENANT_ID)) {
      db.exec('COMMIT');
      return;
    }
    const time = now();
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(DEMO_TENANT_ID, 'LeafyPaw Demo Warehouse', 'en', 'Europe/Berlin', time);
    if (defer) {
      db.prepare('INSERT INTO pending_first_setup (tenant_id) VALUES (?)').run(DEMO_TENANT_ID);
      db.exec('COMMIT');
      return;
    }
    db.prepare('INSERT INTO warehouses (id, tenant_id, code, name, timezone) VALUES (?, ?, ?, ?, ?)')
      .run('warehouse-main', DEMO_TENANT_ID, 'WH-MAIN', 'Berlin Distribution Center', 'Europe/Berlin');

    const insertLocation = db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, 'warehouse-main', ?, ?, ?, ?)`);
    insertLocation.run('loc-receiving', DEMO_TENANT_ID, 'RCV-01', 'Receiving Dock', 'receiving', null);
    insertLocation.run('loc-a01', DEMO_TENANT_ID, 'A-01-01', 'Aisle A · Rack 01', 'storage', null);
    insertLocation.run('loc-a02', DEMO_TENANT_ID, 'A-02-01', 'Aisle A · Rack 02', 'pick-face', null);
    insertLocation.run('loc-quarantine', DEMO_TENANT_ID, 'QA-01', 'Quality Hold', 'quarantine', null);
    insertLocation.run('loc-shipping', DEMO_TENANT_ID, 'SHP-01', 'Dispatch Staging', 'shipping', null);

    const insertProduct = db.prepare(`INSERT INTO products (id, tenant_id, sku, name, category, uom, reorder_point_milli)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const product of products) {
      insertProduct.run(product.id, DEMO_TENANT_ID, product.sku, product.name, product.category, product.uom, product.point);
    }

    const insertBalance = db.prepare(`INSERT INTO stock_balances (tenant_id, product_id, location_id, on_hand_milli, reserved_milli, updated_at)
      VALUES (?, ?, ?, ?, 0, ?)`);
    const insertMovement = db.prepare(`INSERT INTO inventory_movements
      (id, tenant_id, kind, product_id, source_location_id, destination_location_id, quantity_milli, reason, reference, actor_id, idempotency_key, created_at)
      VALUES (?, ?, 'opening_balance', ?, NULL, ?, ?, 'Demo opening stock', 'DEMO-SEED', ?, ?, ?)`);
    for (const [productId, locationId, quantity] of opening) {
      insertBalance.run(DEMO_TENANT_ID, productId, locationId, quantity, time);
      insertMovement.run(`seed-${productId}-${locationId}`, DEMO_TENANT_ID, productId, locationId, quantity, DEMO_ACTOR_ID, `seed-${productId}-${locationId}`, time);
    }

    db.prepare(`INSERT INTO orders (id, tenant_id, order_number, customer_name, status, created_at)
      VALUES (?, ?, ?, ?, 'reserved', ?)`)
      .run('order-demo-001', DEMO_TENANT_ID, 'SO-10428', 'Fern & Finch Studio', time);
    const lineId = 'line-demo-001';
    db.prepare(`INSERT INTO order_lines (id, tenant_id, order_id, product_id, requested_milli, shipped_milli)
      VALUES (?, ?, ?, ?, ?, 0)`).run(lineId, DEMO_TENANT_ID, 'order-demo-001', 'product-moss', 3_000);
    db.prepare(`INSERT INTO reservations (id, tenant_id, order_line_id, product_id, location_id, quantity_milli, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`)
      .run('reservation-demo-001', DEMO_TENANT_ID, lineId, 'product-moss', 'loc-a02', 3_000, time);
    db.prepare(`UPDATE stock_balances SET reserved_milli = 3000, version = version + 1 WHERE tenant_id = ? AND product_id = ? AND location_id = ?`)
      .run(DEMO_TENANT_ID, 'product-moss', 'loc-a02');
    db.prepare(`INSERT INTO audit_log (id, tenant_id, actor_id, action, resource_type, resource_id, details_json, created_at)
      VALUES (?, ?, ?, 'demo.seed', 'tenant', ?, '{}', ?)`)
      .run('audit-seed', DEMO_TENANT_ID, DEMO_ACTOR_ID, DEMO_TENANT_ID, time);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
