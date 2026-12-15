import { verifyApiProcess } from './helpers/postgres-api-process.mjs';
import {lowStockProducts} from '../apps/web/src/stock-status.ts';
import { verifyWorkspaceArchive } from './helpers/postgres-workspace-archive.mjs';
import { postgresResetPreview } from '../packages/db/src/reset-preview.ts';
import { PostgresInventoryRepairRepository } from '../apps/api/src/inventory-projection-repair.ts';
import { PostgresTenantProvisioningRepository } from '../apps/api/src/postgres-tenant-provisioning.ts';
import { registerTenantProvisioningRoutes } from '../apps/api/src/tenant-provisioning.ts';
import { PostgresRecallTraceRepository } from '../apps/api/src/recall-trace-repository.ts';
import { answerTrace } from '../apps/api/src/trace-answer.ts';
import { PostgresDashboardRepository } from '../apps/api/src/postgres-dashboard.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PostgresWorkflowRuntimeRepository } from '../apps/api/src/postgres-workflow-runtime.ts';
import { PostgresAuditEventWriter, PostgresAuditEventRepository } from '../packages/db/src/postgres-audit-event-writer.ts';
import { processOutboxEvent, runWorkerBatch } from '../apps/api/src/workflow-worker.ts';
import { PostgresWorkflowDefinitionRepository } from '../apps/api/src/postgres-workflow-definitions.ts';
import { PostgresWorkflowQueueRepository, PostgresJobScheduler } from '../apps/api/src/postgres-workflow-queue.ts';
import { PostgresInventoryReadRepository } from '../apps/api/src/postgres-inventory-read.ts';
import { PostgresProductSupplierRepository } from '../apps/api/src/postgres-product-suppliers.ts';
import { PostgresProcurementRepository } from '../apps/api/src/postgres-procurement.ts';
import { PostgresCountRepository } from '../apps/api/src/postgres-counts.ts';
import { PostgresTransferRepository } from '../apps/api/src/postgres-transfers.ts';
import { PostgresQualityRepository } from '../apps/api/src/postgres-quality.ts';
import { PostgresReceiptRepository } from '../apps/api/src/postgres-receipts.ts';
import {verifyHistory} from './helpers/brain-history.mjs';
import {postgresHistory} from '../apps/api/src/brain-history.ts';
import {checkMessages} from './helpers/messages.mjs';
import {registerConfirmations,postgresConfirmations} from '../apps/api/src/order-confirmations.ts';
import {registerMessages,postgresMessages} from '../apps/api/src/messages.ts';
import { registerHandlingRoute } from '../apps/api/src/server.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import { test } from 'node:test';
import { registerAuth } from '../apps/api/src/auth.ts';
import { PostgresConnectorRunRepository } from '../apps/api/src/postgres-connector-runs.ts';
import { registerInventoryRepairRoute, registerRecallTraceRoute, createModuleRegistry, registerDashboardRoutes, registerProductImportRoutes, registerConnectorRunRoutes, registerWorkflowRuntimeRoutes, registerWorkflowDefinitionRoutes, registerOutboxRoutes, registerStockReadRoutes, registerProductSupplierRoutes, registerProcurementRoutes, registerCountRoutes, registerTransferRoute, registerQualityRoutes, registerReceiptRoute, registerCustomerRoutes, registerWarehouseRequestRoutes, registerOrderCreationRoute, registerOrderLifecycleRoutes } from '../apps/api/src/server.ts';
import { PostgresOrderCreationRepository } from '../apps/api/src/postgres-order-creation-repository.ts';
import { PostgresCustomerRepository } from '../apps/api/src/postgres-customer-repository.ts';
import { PostgresWarehouseDirectory } from '../apps/api/src/postgres-warehouse-directory.ts';
import { PostgresAuthRepository } from '../packages/db/src/postgres-auth-repository.ts';
import { PostgresWarehouseAccessRequestRepository } from '../packages/db/src/postgres-warehouse-access-request-repository.ts';
import { PostgresCatalogRepository } from '../apps/api/src/postgres-catalog-repository.ts';
import { PostgresBrainProviderSettingsRepository } from '../packages/db/src/brain-provider-settings-repository.ts';
import { loadPostgresMigrations, runPostgresMigrations } from '../packages/db/src/postgres-migrations.ts';
import { withPostgresTenantTransaction } from '../packages/db/src/postgres-tenant-transaction.ts';

const adminUrl = process.env.SQUIRREL_TEST_POSTGRES_ADMIN_URL;
const runtimeUrl = process.env.SQUIRREL_TEST_POSTGRES_RUNTIME_URL;
const anyDatabaseSetting = Boolean(adminUrl || runtimeUrl || process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE);

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function quoteLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function databaseName(url) {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

test('PostgreSQL auth adapter enforces tenant RLS with a least-privilege runtime role', {
  skip: anyDatabaseSetting ? false : 'Set disposable PostgreSQL test URLs to run live RLS integration coverage.',
}, async (t) => {
  assert.equal(process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE, 'true', 'Live PostgreSQL coverage requires explicit disposable-database opt-in.');
  assert.ok(adminUrl, 'SQUIRREL_TEST_POSTGRES_ADMIN_URL is required.');
  assert.ok(runtimeUrl, 'SQUIRREL_TEST_POSTGRES_RUNTIME_URL is required.');

  const adminTarget = new URL(adminUrl);
  const runtimeTarget = new URL(runtimeUrl);
  assert.equal(databaseName(adminUrl), 'squirrel_test', 'The integration test only accepts the dedicated squirrel_test database.');
  assert.equal(databaseName(runtimeUrl), 'squirrel_test');
  assert.equal(adminTarget.host, runtimeTarget.host, 'Admin and runtime URLs must target the same PostgreSQL server.');
  assert.equal(adminTarget.pathname, runtimeTarget.pathname, 'Admin and runtime URLs must target the same database.');
  assert.equal(decodeURIComponent(runtimeTarget.username), 'squirrel_runtime');
  assert.ok(runtimeTarget.password, 'The runtime URL must contain a test-only password.');

  const requireFromApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
  const { Pool } = requireFromApi('pg');
  const ownerPool = new Pool({ connectionString: adminUrl, max: 2 });
  let runtimePool;
  let safeToCleanup = false;
  let createdRuntimeRole = false;

  try {
    const safety = await ownerPool.query(`SELECT current_database() AS database_name,
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
        (SELECT count(*)::integer FROM pg_tables WHERE schemaname = 'public') AS public_table_count,
        (SELECT count(*)::integer FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS public_relation_count,
        (SELECT count(*)::integer FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname = 'public') AS public_function_count,
        (SELECT count(*)::integer FROM pg_type AS t JOIN pg_namespace AS n ON n.oid = t.typnamespace WHERE n.nspname = 'public') AS public_type_count,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'squirrel_runtime') AS runtime_role_exists`);
    assert.equal(safety.rows[0].database_name, 'squirrel_test');
    assert.equal(safety.rows[0].is_superuser, true, 'The migration/grant connection must be a disposable test administrator.');
    assert.equal(safety.rows[0].public_table_count, 0, 'Refusing to modify a database that already contains public tables.');
    assert.equal(safety.rows[0].public_relation_count, 0, 'Refusing to modify a database that already contains public relations.');
    assert.equal(safety.rows[0].public_function_count, 0, 'Refusing to modify a database that already contains public functions.');
    assert.equal(safety.rows[0].public_type_count, 0, 'Refusing to modify a database that already contains public types.');
    assert.equal(safety.rows[0].runtime_role_exists, false, 'Refusing to reuse an existing squirrel_runtime role.');
    safeToCleanup = true;

    const runtimePassword = decodeURIComponent(runtimeTarget.password);
    await ownerPool.query(`CREATE ROLE squirrel_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${quoteLiteral(runtimePassword)}`);
    createdRuntimeRole = true;

    const migrations = await loadPostgresMigrations();
    const migrationResult = await runPostgresMigrations(ownerPool, migrations);
    assert.deepEqual(migrationResult.applied, migrations.map(({ id }) => id));
    assert.equal(migrationResult.currentVersion, migrations.at(-1)?.id ?? null);
    const migrationReplay = await runPostgresMigrations(ownerPool, migrations);
    assert.deepEqual(migrationReplay.applied, []);
    assert.equal(migrationReplay.currentVersion, migrationResult.currentVersion);

    const grantSql = await readFile(new URL('../scripts/postgres-grant-runtime.sql', import.meta.url), 'utf8');
    await ownerPool.query(grantSql);
    runtimePool = new Pool({ connectionString: runtimeUrl, max: 4 });

    const runtimeIdentity = await runtimePool.query(`SELECT current_user,
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypasses_rls,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_in_public,
        has_table_privilege(current_user, 'public.squirrel_schema_migrations', 'SELECT') AS can_read_migration_ledger,
        has_table_privilege(current_user, 'public.tenants', 'UPDATE') AS can_update_tenants,
        has_table_privilege(current_user, 'public.warehouse_access_requests', 'SELECT') AS can_read_access_requests,
        has_table_privilege(current_user, 'public.warehouse_access_requests', 'INSERT') AS can_create_access_requests,
        has_table_privilege(current_user, 'public.warehouse_access_requests', 'DELETE') AS can_delete_access_requests,
        has_column_privilege(current_user, 'public.warehouse_access_requests', 'status', 'UPDATE') AS can_decide_access_requests,
        has_column_privilege(current_user, 'public.warehouse_access_requests', 'note', 'UPDATE') AS can_edit_access_request_content,
        has_table_privilege(current_user, 'public.tenant_brain_provider_settings', 'SELECT') AS can_read_brain_settings,
        has_table_privilege(current_user, 'public.tenant_brain_provider_settings', 'INSERT') AS can_create_brain_settings,
        has_table_privilege(current_user, 'public.tenant_brain_provider_settings', 'DELETE') AS can_delete_brain_settings,
        has_column_privilege(current_user, 'public.tenant_brain_provider_settings', 'model', 'UPDATE') AS can_update_brain_model,
        has_table_privilege(current_user, 'public.products', 'SELECT') AS can_read_products,
        has_table_privilege(current_user, 'public.products', 'INSERT') AS can_create_products,
        has_table_privilege(current_user, 'public.products', 'DELETE') AS can_delete_products,
        has_column_privilege(current_user, 'public.products', 'name', 'UPDATE') AS can_update_product_name,
        has_column_privilege(current_user, 'public.products', 'sku', 'UPDATE') AS can_update_product_sku,
        has_column_privilege(current_user, 'public.products', 'internal_barcode', 'UPDATE') AS can_update_internal_barcode,
        has_table_privilege(current_user, 'public.locations', 'INSERT') AS can_create_locations,
        has_table_privilege(current_user, 'public.locations', 'DELETE') AS can_delete_locations,
        has_column_privilege(current_user, 'public.locations', 'capacity_cm3', 'UPDATE') AS can_update_location_capacity,
        has_table_privilege(current_user, 'public.stock_balances', 'SELECT') AS can_read_stock_balances,
        has_table_privilege(current_user, 'public.stock_balances', 'INSERT') AS can_create_stock_balances,
        has_table_privilege(current_user, 'public.stock_balances', 'UPDATE') AS can_update_stock_balances,
        has_table_privilege(current_user, 'public.lots', 'SELECT') AS can_read_lots,
        has_table_privilege(current_user, 'public.lots', 'INSERT') AS can_create_lots,
        has_table_privilege(current_user, 'public.lots', 'DELETE') AS can_delete_lots,
        has_table_privilege(current_user, 'public.lot_balances', 'SELECT') AS can_read_lot_balances,
        has_table_privilege(current_user, 'public.lot_balances', 'INSERT') AS can_create_lot_balances,
        has_table_privilege(current_user, 'public.lot_balances', 'UPDATE') AS can_update_lot_balances,
        has_table_privilege(current_user, 'public.inventory_movements', 'SELECT') AS can_read_inventory_movements,
        has_table_privilege(current_user, 'public.inventory_movements', 'INSERT') AS can_create_inventory_movements,
        has_table_privilege(current_user, 'public.inventory_movements', 'UPDATE') AS can_update_inventory_movements,
        has_table_privilege(current_user, 'public.inventory_movements', 'DELETE') AS can_delete_inventory_movements,
        has_table_privilege(current_user, 'public.inventory_movements', 'TRUNCATE') AS can_truncate_inventory_movements,
        has_table_privilege(current_user, 'public.serial_units', 'SELECT') AS can_read_serial_units,
        has_table_privilege(current_user, 'public.serial_units', 'INSERT') AS can_create_serial_units,
        has_table_privilege(current_user, 'public.serial_units', 'UPDATE') AS can_update_serial_units,
        has_table_privilege(current_user, 'public.serial_units', 'DELETE') AS can_delete_serial_units,
        has_table_privilege(current_user, 'public.serial_units', 'TRUNCATE') AS can_truncate_serial_units,
        has_table_privilege(current_user, 'public.movement_serial_units', 'SELECT') AS can_read_movement_serial_units,
        has_table_privilege(current_user, 'public.movement_serial_units', 'INSERT') AS can_create_movement_serial_units,
        has_table_privilege(current_user, 'public.movement_serial_units', 'UPDATE') AS can_update_movement_serial_units,
        has_table_privilege(current_user, 'public.movement_serial_units', 'DELETE') AS can_delete_movement_serial_units,
        has_table_privilege(current_user, 'public.movement_serial_units', 'TRUNCATE') AS can_truncate_movement_serial_units,
        has_table_privilege(current_user, 'public.catalog_import_idempotency', 'INSERT') AS can_create_import_keys,
        has_column_privilege(current_user, 'public.catalog_import_idempotency', 'response_json', 'UPDATE') AS can_update_import_response,
        has_column_privilege(current_user, 'public.catalog_import_idempotency', 'request_hash', 'UPDATE') AS can_update_import_hash`);
    assert.equal(runtimeIdentity.rows[0].current_user, 'squirrel_runtime');
    assert.equal(runtimeIdentity.rows[0].is_superuser, false);
    assert.equal(runtimeIdentity.rows[0].bypasses_rls, false);
    assert.equal(runtimeIdentity.rows[0].can_create_in_public, false);
    assert.equal(runtimeIdentity.rows[0].can_read_migration_ledger, false);
    assert.equal(runtimeIdentity.rows[0].can_update_tenants, false);
    assert.equal(runtimeIdentity.rows[0].can_read_access_requests, true);
    assert.equal(runtimeIdentity.rows[0].can_create_access_requests, true);
    assert.equal(runtimeIdentity.rows[0].can_delete_access_requests, false);
    assert.equal(runtimeIdentity.rows[0].can_decide_access_requests, true);
    assert.equal(runtimeIdentity.rows[0].can_edit_access_request_content, false);
    assert.equal(runtimeIdentity.rows[0].can_read_brain_settings, true);
    assert.equal(runtimeIdentity.rows[0].can_create_brain_settings, true);
    assert.equal(runtimeIdentity.rows[0].can_delete_brain_settings, true);
    assert.equal(runtimeIdentity.rows[0].can_update_brain_model, true);
    assert.equal(runtimeIdentity.rows[0].can_read_products, true);
    assert.equal(runtimeIdentity.rows[0].can_create_products, true);
    assert.equal(runtimeIdentity.rows[0].can_delete_products, false);
    assert.equal(runtimeIdentity.rows[0].can_update_product_name, true);
    assert.equal(runtimeIdentity.rows[0].can_update_product_sku, false);
    assert.equal(runtimeIdentity.rows[0].can_update_internal_barcode, true,
      'The API needs this column to assign an internal barcode once; the database trigger prevents later reassignment.');
    assert.equal(runtimeIdentity.rows[0].can_create_locations, true);
    assert.equal(runtimeIdentity.rows[0].can_delete_locations, false);
    assert.equal(runtimeIdentity.rows[0].can_update_location_capacity, true);
    assert.equal(runtimeIdentity.rows[0].can_read_stock_balances, true);
    assert.equal(runtimeIdentity.rows[0].can_create_stock_balances, true);
    assert.equal(runtimeIdentity.rows[0].can_update_stock_balances, false);
    assert.equal(runtimeIdentity.rows[0].can_read_lots, true);
    assert.equal(runtimeIdentity.rows[0].can_create_lots, true);
    assert.equal(runtimeIdentity.rows[0].can_delete_lots, false);
    assert.equal(runtimeIdentity.rows[0].can_read_lot_balances, true);
    assert.equal(runtimeIdentity.rows[0].can_create_lot_balances, true);
    assert.equal(runtimeIdentity.rows[0].can_update_lot_balances, false,
      'The runtime must never have unrestricted UPDATE on lot balances.');
    assert.equal(runtimeIdentity.rows[0].can_read_inventory_movements, true);
    assert.equal(runtimeIdentity.rows[0].can_create_inventory_movements, true);
    assert.equal(runtimeIdentity.rows[0].can_update_inventory_movements, false);
    assert.equal(runtimeIdentity.rows[0].can_delete_inventory_movements, false);
    assert.equal(runtimeIdentity.rows[0].can_truncate_inventory_movements, false);
    assert.equal(runtimeIdentity.rows[0].can_read_serial_units, true);
    assert.equal(runtimeIdentity.rows[0].can_create_serial_units, true);
    assert.equal(runtimeIdentity.rows[0].can_update_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_delete_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_truncate_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_read_movement_serial_units, true);
    assert.equal(runtimeIdentity.rows[0].can_create_movement_serial_units, true);
    assert.equal(runtimeIdentity.rows[0].can_update_movement_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_delete_movement_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_truncate_movement_serial_units, false);
    assert.equal(runtimeIdentity.rows[0].can_create_import_keys, true);
    assert.equal(runtimeIdentity.rows[0].can_update_import_response, true);
    assert.equal(runtimeIdentity.rows[0].can_update_import_hash, false);

    const protectedTables = await ownerPool.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
        count(p.policyname)::integer AS policy_count
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies AS p ON p.schemaname = n.nspname AND p.tablename = c.relname
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity`, [[
      'tenants', 'user_accounts', 'warehouses', 'auth_sessions', 'user_warehouse_access', 'pending_reset_setup','workspace_reset_log',
      'product_name_settings','qr_login_settings','reorder_schedules','brain_remote_quotas','brain_external_history','message_deliveries','order_confirmations','tenant_brain_remote_selection','user_messages',
      'login_rate_limits', 'audit_log', 'event_outbox', 'warehouse_access_requests', 'products',
      'locations', 'stock_balances', 'catalog_import_idempotency', 'lots', 'lot_balances', 'inventory_movements',
      'serial_units', 'movement_serial_units', 'tenant_brain_provider_settings',
      'customers', 'customer_create_idempotency', 'orders', 'order_lines',
      'quality_inspections', 'quality_inspection_serial_units', 'reservations', 'reservation_serial_units',
      'order_pick_tasks', 'inventory_idempotency', 'pick_confirmations','pick_confirmation_serial_units',
      'order_packages','order_package_allocations','order_package_serial_units','package_shipments','customer_return_receipts',
      'putaway_tasks','putaway_task_serial_units','quality_rejection_dispositions','cycle_count_adjustments','cycle_count_decisions',
      'suppliers','product_suppliers','purchase_orders','purchase_order_lines','purchase_receipt_lines','purchase_order_discrepancies','advance_shipment_notices','advance_shipment_notice_lines','background_jobs','dashboard_layout_state','dashboard_layout_revisions','tenant_modules','connector_staging_commits','connector_runs','connector_staging_batches','connector_staging_rows','workflow_runs','workflow_step_runs','workflow_approvals','workflow_notifications','workflow_definitions','workflow_definition_versions',
    ]]);
    assert.equal(protectedTables.rows.length, 74);
    for (const table of protectedTables.rows) {
      assert.equal(table.relrowsecurity, true, `${table.relname} must enable RLS.`);
      assert.equal(table.relforcerowsecurity, true, `${table.relname} must force RLS for its owner.`);
      assert.ok(table.policy_count > 0, `${table.relname} must have at least one RLS policy.`);
    }

    const createdAt = new Date(Date.now() - 10_000).toISOString();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const tenantA = 'tenant-a';
    const tenantB = 'tenant-b';
    const sessionAHash = digest('squirrel-postgres-live-session-a');
    const sessionBHash = digest('squirrel-postgres-live-session-b');
    const expiredSessionHash = digest('squirrel-postgres-live-expired-session');
    const revokedSessionHash = digest('squirrel-postgres-live-revoked-session');
    const operatorSessionHash = digest('squirrel-postgres-live-operator-session');

    await ownerPool.query(`INSERT INTO public.tenants (id, name, created_at)
      VALUES ($1, 'Tenant A', $3::timestamptz), ($2, 'Tenant B', $3::timestamptz)`, [tenantA, tenantB, createdAt]);
    await ownerPool.query(`INSERT INTO public.warehouses (id, tenant_id, code, name, timezone)
      VALUES ('warehouse-a', $1, 'A', 'Warehouse A', 'UTC'), ('warehouse-a2', $1, 'A2', 'Warehouse A2', 'UTC'),
             ('warehouse-b', $2, 'B', 'Warehouse B', 'UTC')`, [tenantA, tenantB]);
    await ownerPool.query(`INSERT INTO public.user_accounts
      (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
      VALUES ('user-a', $1, 'admin-a', 'admin-a', 'Admin A', 'test-hash-a', 'admin', true, $3::timestamptz),
             ('operator-a', $1, 'operator-a', 'operator-a', 'Operator A', 'test-hash-operator', 'operator', true, $3::timestamptz),
             ('manager-a', $1, 'manager-a', 'manager-a', 'Manager A', 'test-hash-manager', 'warehouse_manager', true, $3::timestamptz),
             ('manager-no-access', $1, 'manager-no-access', 'manager-no-access', 'Manager Without Access', 'test-hash-manager-2', 'warehouse_manager', true, $3::timestamptz),
             ('manager-race', $1, 'manager-race', 'manager-race', 'Manager Race', 'test-hash-manager-race', 'warehouse_manager', true, $3::timestamptz),
             ('user-b', $2, 'admin-b', 'admin-b', 'Admin B', 'test-hash-b', 'admin', true, $3::timestamptz)`, [tenantA, tenantB, createdAt]);
    await ownerPool.query(`INSERT INTO public.auth_sessions
      (id, tenant_id, user_id, session_token_hash, csrf_token, created_at, expires_at, revoked_at)
      VALUES ('session-a', $1, 'user-a', $3, 'csrf-a', $5::timestamptz, $6::timestamptz, NULL),
             ('session-b', $2, 'user-b', $4, 'csrf-b', $5::timestamptz, $6::timestamptz, NULL),
             ('session-expired', $1, 'user-a', $7, 'csrf-expired', $5::timestamptz, $8::timestamptz, NULL),
             ('session-revoked', $1, 'user-a', $9, 'csrf-revoked', $5::timestamptz, $6::timestamptz, $10::timestamptz),
             ('operator-session', $1, 'operator-a', $11, 'csrf-operator', $5::timestamptz, $6::timestamptz, NULL)`, [
      tenantA, tenantB, sessionAHash, sessionBHash, createdAt, expiresAt,
      expiredSessionHash, new Date(Date.parse(createdAt) + 1000).toISOString(), revokedSessionHash, now, operatorSessionHash,
    ]);
    await ownerPool.query(`INSERT INTO public.user_warehouse_access
      (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
      VALUES ($1, 'manager-a', 'warehouse-a', 'edit', $2::timestamptz, $2::timestamptz)`, [tenantA, createdAt]);

    const preview = await postgresResetPreview(runtimePool,tenantA);
    assert.equal(preview.status,'preview_only');
    assert.equal(preview.counts.find(row=>row.name==='warehouses').records,2);
    const previewB = await postgresResetPreview(runtimePool,tenantB);
    assert.equal(previewB.counts.find(row=>row.name==='warehouses').records,1);
    await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantA,client=>
      client.query('SELECT details_json FROM public.audit_log LIMIT 1')), error=>error.code==='42501');
    await ownerPool.query('REVOKE SELECT (tenant_id) ON TABLE public.audit_log FROM squirrel_runtime');
    try {
      const outdated=await postgresResetPreview(runtimePool,tenantA);
      assert.equal(outdated.status,'schema_review_required');
      assert.deepEqual(outdated.counts,[]);
    } finally {
      await ownerPool.query('GRANT SELECT (tenant_id) ON TABLE public.audit_log TO squirrel_runtime');
    }
    await verifyHistory(postgresHistory(runtimePool),tenantA,'user-a',tenantB);
    const brainSettings = new PostgresBrainProviderSettingsRepository(runtimePool);
    const quotaScope={tenantId:tenantA,userId:'user-a',destination:'a'.repeat(64)};
    const limitQuota=dailyLimit=>brainSettings.quotas({...quotaScope,kind:'limit',actorId:'user-a',dailyLimit});
    const chargeQuota=()=>brainSettings.quotas({...quotaScope,kind:'charge',tokens:1500});
    assert.equal((await limitQuota(2000))[0].remaining,2000);
    const debits=await Promise.all([chargeQuota(),chargeQuota()]);
    assert.deepEqual(debits.flat().map(q=>q.remaining),[500]);
    assert.equal((await limitQuota(0))[0].used,1500);
    assert.deepEqual(await chargeQuota(),[]);
    assert.deepEqual(await brainSettings.quotas({...quotaScope,tenantId:tenantB,kind:'list'}),[]);
    assert.equal(await brainSettings.get(tenantA), undefined);
    await brainSettings.saveLocal({ tenantId: tenantA, actorId: 'user-a' }, {
      providerKind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3',
    }, now);
    assert.deepEqual(await brainSettings.get(tenantA), {
      providerKind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3',
    });
    assert.equal(await brainSettings.get(tenantB), undefined, 'Provider settings must remain tenant isolated.');
    await brainSettings.saveRemote({tenantId:tenantA,actorId:'user-a'},{destination:'a'.repeat(64),profile:'CLOUD',model:'test'},new Date(Date.parse(now)+500).toISOString());
    assert.deepEqual(await brainSettings.selection(tenantA),{local:await brainSettings.get(tenantA),destination:'a'.repeat(64)});
    assert.deepEqual(await brainSettings.selection(tenantB),{local:null,destination:null});
    await brainSettings.reset({ tenantId: tenantA, actorId: 'user-a' }, {
      environmentProviderId: 'test-environment', remote: false,
    }, new Date(Date.parse(now) + 1_000).toISOString());
    assert.equal(await brainSettings.get(tenantA), undefined);
    assert.deepEqual(await brainSettings.selection(tenantA),{local:null,destination:null});
    const brainAudit = await ownerPool.query(`SELECT a.action, o.source_audit_id, a.id, a.details_json
      FROM public.audit_log AS a JOIN public.event_outbox AS o ON o.source_audit_id = a.id
      WHERE a.tenant_id = $1 AND a.resource_type = 'brain_provider_configuration' ORDER BY a.created_at, a.action`, [tenantA]);
    assert.deepEqual(brainAudit.rows.map(({ action }) => action), [
      'brain.provider_configuration.updated', 'brain.provider_configuration.remote', 'brain.provider_configuration.reset',
    ]);
    assert.ok(brainAudit.rows.every(({ id, source_audit_id }) => id === source_audit_id));
    assert.equal(brainAudit.rows.some(({ details_json }) => JSON.stringify(details_json).includes('127.0.0.1')), false,
      'Audit metadata must not contain the configured endpoint.');

    const repository = new PostgresAuthRepository(runtimePool);
    assert.deepEqual(await repository.findTenant(tenantA), { id: tenantA, name: 'Tenant A' });
    assert.equal(await repository.countUsers(tenantA), 5);
    assert.equal(await repository.countUsers(tenantB), 1);
    assert.equal((await repository.findUserById(tenantA, 'user-a'))?.username, 'admin-a');
    assert.equal(await repository.findUserById(tenantA, 'user-b'), undefined);
    assert.equal(await repository.findUserById(tenantB, 'user-a'), undefined);

    let unlockTenantA;
    let signalTenantALock;
    const tenantALockHeld = new Promise((resolve) => { signalTenantALock = resolve; });
    const holdTenantALock = new Promise((resolve) => { unlockTenantA = resolve; });
    const firstTenantATransaction = repository.transaction(tenantA, async (transaction) => {
      const count = await transaction.countUsers();
      signalTenantALock();
      await holdTenantALock;
      return count;
    });
    let secondTenantATransaction;
    let secondTenantAFinished = false;
    try {
      await tenantALockHeld;
      let signalSecondTenantATransaction;
      const secondTenantAEntered = new Promise((resolve) => { signalSecondTenantATransaction = resolve; });
      secondTenantATransaction = repository.transaction(tenantA, async (transaction) => {
        signalSecondTenantATransaction();
        return transaction.countUsers();
      }).then((count) => {
        secondTenantAFinished = true;
        return count;
      });
      await secondTenantAEntered;
      assert.equal(await repository.transaction(tenantB, (transaction) => transaction.countUsers()), 1,
        'A different tenant should not wait on tenant A’s auth lock.');
      assert.equal(secondTenantAFinished, false, 'A second auth transaction for the same tenant must wait for the first lock.');
    } finally {
      unlockTenantA();
    }
    const tenantAUsers = ['manager-a', 'manager-no-access', 'manager-race', 'operator-a', 'user-a'];
    assert.equal(await firstTenantATransaction, tenantAUsers.length);
    assert.equal(await secondTenantATransaction, tenantAUsers.length);

    assert.deepEqual(await repository.loadSession(sessionAHash, now), {
      sessionId: 'session-a', csrfToken: 'csrf-a', tenantId: tenantA, expiresAt,
      id: 'user-a', username: 'admin-a', displayName: 'Admin A', role: 'admin',
    });
    assert.equal((await repository.loadSession(sessionBHash, now))?.tenantId, tenantB);
    assert.equal(await repository.loadSession(digest('unknown-session'), now), undefined);
    assert.equal(await repository.loadSession(expiredSessionHash, now), undefined);
    assert.equal(await repository.loadSession(revokedSessionHash, now), undefined);

    const unscopedRead = await runtimePool.query('SELECT id FROM public.user_accounts ORDER BY id');
    assert.deepEqual(unscopedRead.rows, [], 'RLS must hide identity rows when no tenant or session context is set.');
    const unscopedRequests = await runtimePool.query('SELECT id FROM public.warehouse_access_requests ORDER BY id');
    assert.deepEqual(unscopedRequests.rows, [], 'RLS must hide warehouse requests when no tenant context is set.');
    await withPostgresTenantTransaction(runtimePool, tenantA, async (client) => {
      const directRows = await client.query('SELECT tenant_id, id FROM public.user_accounts ORDER BY id');
      assert.deepEqual(directRows.rows, tenantAUsers.map(id => ({ tenant_id: tenantA, id })), 'RLS must scope even an unfiltered query.');
      const directTenantRows = await client.query('SELECT id FROM public.tenants ORDER BY id');
      assert.deepEqual(directTenantRows.rows, [{ id: tenantA }]);
    });

    const warehouseGrants = [{ warehouseId: 'warehouse-a', accessLevel: 'edit' }];
    await repository.transaction(tenantA, async (transaction) => {
      assert.deepEqual(await transaction.listWarehouseIds(), ['warehouse-a', 'warehouse-a2']);
      await transaction.replaceUserWarehouseGrants('user-a', warehouseGrants, now);
      assert.deepEqual(await transaction.listUserWarehouseGrants('user-a'), warehouseGrants);
    });

    const accessRequests = new PostgresWarehouseAccessRequestRepository(runtimePool);
    const operatorContext = { tenantId: tenantA, actorId: 'operator-a', role: 'operator' };
    const managerContext = { tenantId: tenantA, actorId: 'manager-a', role: 'warehouse_manager' };
    const managerWithoutAccessContext = { tenantId: tenantA, actorId: 'manager-no-access', role: 'warehouse_manager' };
    const createdRequest = await accessRequests.create(operatorContext, {
      warehouseId: 'warehouse-a', accessLevel: 'edit', note: 'Need to update stock counts',
    });
    assert.equal(createdRequest.status, 'pending');
    await assert.rejects(withPostgresTenantTransaction(runtimePool, tenantA, (client) => client.query(`INSERT INTO public.warehouse_access_requests
      (id, tenant_id, requester_id, warehouse_id, requested_access_level, status, note, created_at)
      VALUES ('foreign-request', $1, 'user-b', 'warehouse-b', 'view', 'pending', 'cross-tenant attempt', $2::timestamptz)`, [tenantB, now])),
    (error) => error?.code === '42501', 'RLS must reject a request insert for another tenant.');
    await assert.rejects(withPostgresTenantTransaction(runtimePool, tenantA, (client) => client.query(`UPDATE public.warehouse_access_requests
      SET note = 'runtime role must not rewrite this request' WHERE tenant_id = $1 AND id = $2`, [tenantA, createdRequest.id])),
    (error) => error?.code === '42501', 'The runtime role may update only decision columns, not request content.');
    assert.deepEqual((await accessRequests.listVisible(operatorContext)).map(({ id }) => id), [createdRequest.id]);
    assert.deepEqual((await accessRequests.listVisible(managerContext)).map(({ id }) => id), [createdRequest.id]);
    assert.deepEqual(await accessRequests.listVisible(managerWithoutAccessContext), [],
      'Managers must only see pending requests for warehouses where they have edit access.');
    assert.deepEqual(await accessRequests.listVisible({ tenantId: tenantB, actorId: 'user-b', role: 'admin' }), [],
      'Request lists must remain tenant-scoped.');
    await assert.rejects(accessRequests.create(operatorContext, { warehouseId: 'warehouse-a', accessLevel: 'view' }),
      (error) => error?.code === 'ACCESS_REQUEST_ALREADY_PENDING');
    await assert.rejects(accessRequests.decide(managerWithoutAccessContext, createdRequest.id, 'approved'),
      (error) => error?.code === 'ACCESS_REQUEST_FORBIDDEN');

    await ownerPool.query(`INSERT INTO public.user_warehouse_access
      (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at)
      VALUES ($1, 'manager-race', 'warehouse-a', 'edit', $2::timestamptz, $2::timestamptz)`, [tenantA, createdAt]);
    const revokeClient = await runtimePool.connect();
    try {
      await revokeClient.query('BEGIN');
      await revokeClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await revokeClient.query(`UPDATE public.user_warehouse_access SET access_level = 'view', updated_at = $1::timestamptz
        WHERE tenant_id = $2 AND user_id = 'manager-race' AND warehouse_id = 'warehouse-a'`, [now, tenantA]);

      let decisionSettled = false;
      const raceDecision = accessRequests.decide({ tenantId: tenantA, actorId: 'manager-race', role: 'warehouse_manager' },
        createdRequest.id, 'approved').then(
        (request) => { decisionSettled = true; return { request }; },
        (error) => { decisionSettled = true; return { error }; },
      );
      const waitDeadline = Date.now() + 5_000;
      let waitedOnGrantLock = false;
      while (Date.now() < waitDeadline && !decisionSettled) {
        const waitingQuery = await ownerPool.query(`SELECT count(*)::integer AS count FROM pg_stat_activity
          WHERE usename = 'squirrel_runtime' AND wait_event_type = 'Lock' AND query LIKE '%FOR SHARE%'`);
        if (waitingQuery.rows[0].count > 0) {
          waitedOnGrantLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(waitedOnGrantLock, true,
        'Approval must wait for an in-flight change to the manager’s warehouse permission.');
      await revokeClient.query('COMMIT');
      const raceResult = await raceDecision;
      assert.equal(raceResult.error?.code, 'ACCESS_REQUEST_FORBIDDEN',
        'A manager whose edit grant was revoked while approval waited must not approve the request.');
    } finally {
      await revokeClient.query('ROLLBACK').catch(() => undefined);
      revokeClient.release();
    }

    const approvedRequest = await accessRequests.decide(managerContext, createdRequest.id, 'approved');
    assert.equal(approvedRequest.status, 'approved');
    assert.equal(approvedRequest.decisionByName, 'Manager A');
    const approvedGrant = await ownerPool.query(`SELECT access_level FROM public.user_warehouse_access
      WHERE tenant_id = $1 AND user_id = 'operator-a' AND warehouse_id = 'warehouse-a'`, [tenantA]);
    assert.deepEqual(approvedGrant.rows, [{ access_level: 'edit' }]);
    const revokedOperatorSession = await ownerPool.query(`SELECT revoked_at FROM public.auth_sessions
      WHERE tenant_id = $1 AND id = 'operator-session'`, [tenantA]);
    assert.ok(revokedOperatorSession.rows[0].revoked_at instanceof Date,
      'A newly granted edit permission must revoke the operator’s existing session.');

    const deniedCandidate = await accessRequests.create(operatorContext, { warehouseId: 'warehouse-a2', accessLevel: 'view' });
    await assert.rejects(accessRequests.decide(managerContext, deniedCandidate.id, 'denied', 'Wrong warehouse'),
      (error) => error?.code === 'ACCESS_REQUEST_FORBIDDEN');
    const deniedRequest = await accessRequests.decide({ tenantId: tenantA, actorId: 'user-a', role: 'admin' },
      deniedCandidate.id, 'denied', 'Access not needed for this role');
    assert.equal(deniedRequest.status, 'denied');
    assert.equal(deniedRequest.decisionReason, 'Access not needed for this role');
    const requestAuditRows = await ownerPool.query(`SELECT a.action, a.resource_id, o.source_audit_id
      FROM public.audit_log AS a JOIN public.event_outbox AS o ON o.source_audit_id = a.id
      WHERE a.tenant_id = $1 AND a.resource_type = 'warehouse_access_request'
      ORDER BY a.created_at, a.action`, [tenantA]);
    assert.deepEqual(requestAuditRows.rows.map(({ action }) => action).sort(), [
      'warehouse_access.request', 'warehouse_access.approve', 'warehouse_access.request', 'warehouse_access.deny',
    ].sort());
    assert.ok(requestAuditRows.rows.every(({ resource_id, source_audit_id }) => resource_id && source_audit_id),
      'Each request event must have its matching durable outbox record.');
    await withPostgresTenantTransaction(runtimePool, tenantA, async (client) => {
      const requestRows = await client.query('SELECT tenant_id, id FROM public.warehouse_access_requests ORDER BY id');
      assert.deepEqual(requestRows.rows.map(({ tenant_id }) => tenant_id), [tenantA, tenantA],
        'RLS must scope unfiltered warehouse request queries to the selected tenant.');
    });

    const catalog = new PostgresCatalogRepository(runtimePool);
    const catalogAdmin = { tenantId: tenantA, actorId: 'user-a' };
    const catalogTenantBAdmin = { tenantId: tenantB, actorId: 'user-b' };
    const strictNames=await catalog.setNamePolicy(catalogAdmin,{allowDuplicates:false,revision:'initial'});
    assert.equal((await catalog.namePolicy(tenantB)).allowDuplicates,true);
    const attempts=await Promise.allSettled(['PG-UNUSED','PG-UNUSED2'].map(sku=>
      catalog.createProduct(catalogAdmin,{sku,name:'Unused',category:'Test',uom:'pcs',reorderPoint:'0'})));
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(attempts.find(x=>x.status==='rejected').reason.code,'PRODUCT_NAME_EXISTS');
    const unused=attempts.find(x=>x.status==='fulfilled').value;
    await catalog.setNamePolicy(catalogAdmin,{...strictNames,allowDuplicates:true});
    await assert.rejects(catalog.purgeProduct(catalogAdmin,unused.id,unused.version,unused.sku),{code:'PRODUCT_PURGE_CONFLICT'});
    const archived=await catalog.updateProduct(catalogAdmin,unused.id,{version:unused.version,active:false});
    await assert.rejects(catalog.purgeProduct({...catalogAdmin,actorId:'manager-a'},unused.id,archived.version,unused.sku),{code:'PRODUCT_PURGE_CONFLICT'});
    await assert.rejects(catalog.purgeProduct(catalogTenantBAdmin,unused.id,archived.version,unused.sku),{code:'PRODUCT_NOT_FOUND'});
    await assert.rejects(catalog.purgeProduct(catalogAdmin,unused.id,archived.version,'WRONG'),{code:'PRODUCT_PURGE_CONFLICT'});
    await catalog.purgeProduct(catalogAdmin,unused.id,archived.version,unused.sku);
    await assert.rejects(catalog.purgeProduct(catalogAdmin,unused.id,archived.version,unused.sku),{code:'PRODUCT_NOT_FOUND'});
    const productA = await catalog.createProduct(catalogAdmin, {
      sku: 'PG-CATALOG-01', name: 'PostgreSQL Catalog Item', category: 'Integration', uom: 'pcs',
      reorderPoint: '2', safetyStock: '0.5', unitVolumeCm3: 10, salePrice: '12.50', taxRateBps: 1900, trackingMode: 'serial',
      internalBarcode: 'SQ-ABCDEF0123456789',
    });
    assert.equal(productA.safetyStock, '0.5');
    assert.equal(productA.salePriceMinor, 1250);
    assert.equal(productA.taxRateBps, 1900);
    assert.equal(productA.unitVolumeCm3, 10);
    await assert.rejects(withPostgresTenantTransaction(runtimePool, tenantA, (client) => client.query(`UPDATE public.products
      SET internal_barcode = $1 WHERE tenant_id = $2 AND id = $3`, ['SQ-0123456789ABCDEF', tenantA, productA.id])),
    (error) => error?.code === '23514', 'The database must reject changing an already assigned internal barcode.');
    const productB = await catalog.createProduct(catalogTenantBAdmin, {
      sku: 'PG-CATALOG-01', name: 'Other Tenant Item', category: 'Integration', uom: 'pcs', reorderPoint: '0', trackingMode: 'serial',
    });
    assert.notEqual(productA.id, productB.id, 'The same SKU may exist in separate tenants.');
    assert.equal(await catalog.productSkuExists(tenantA, 'PG-CATALOG-01'), true);
    assert.equal(await catalog.internalBarcodeExists(tenantA, productA.internalBarcode), true);
    assert.equal(await catalog.internalBarcodeExists(tenantB, productA.internalBarcode), false);
    assert.deepEqual(await catalog.searchProducts(tenantB, productA.internalBarcode), []);
    assert.deepEqual(await catalog.searchProducts(tenantA, 'pg-catalog', 1), [{
      sku: 'PG-CATALOG-01', name: 'PostgreSQL Catalog Item', category: 'Integration', uom: 'pcs',
    }]);
    assert.deepEqual(await catalog.searchProducts(tenantA, '%'), []);
    await withPostgresTenantTransaction(runtimePool, tenantA, async (client) => {
      const tenantRows = await client.query('SELECT tenant_id, id FROM public.products ORDER BY id');
      assert.deepEqual(tenantRows.rows.map(({ tenant_id, id }) => [tenant_id, id]), [[tenantA, productA.id]],
        'RLS must scope unfiltered catalog queries to the selected tenant.');
    });
    assert.equal((await catalog.getProductBySku(tenantA, 'PG-CATALOG-01'))?.id, productA.id);
    assert.equal((await catalog.getProductBySku(tenantA, 'PG-CATALOG-OTHER')), null);
    await assert.rejects(catalog.updateProduct(catalogTenantBAdmin, productA.id, { version: productA.version, name: 'Cross-tenant edit' }),
      (error) => error?.code === 'PRODUCT_NOT_FOUND');
    const updatedProduct = await catalog.updateProduct(catalogAdmin, productA.id, {
      version: productA.version, name: 'Updated PostgreSQL Catalog Item', safetyStock: '1.25', maxStock: '8', rotationPolicy: 'fifo',
    });
    assert.equal(updatedProduct.maxStock, '8');
    assert.equal(updatedProduct.rotationPolicy, 'fifo');
    assert.equal(updatedProduct.version, productA.version + 1);
    assert.equal(updatedProduct.safetyStock, '1.25');
    await assert.rejects(catalog.updateProduct(catalogAdmin, productA.id, { version: productA.version, name: 'Stale write' }),
      (error) => error?.code === 'CATALOG_VERSION_CONFLICT');

    const catalogWarehouse = await catalog.createWarehouse(catalogAdmin, { code: 'CAT', name: 'Catalog Warehouse', timezone: 'UTC' });
    const catalogZone = await catalog.createLocation(catalogAdmin, {
      code: 'CAT-ZONE', name: 'Zone', kind: 'zone', warehouseId: catalogWarehouse.id,
    });
    const capacityLocation = await catalog.createLocation(catalogAdmin, {
      code: 'CAT-BIN', name: 'Capacity Bin', kind: 'storage', parentId: catalogZone.id, capacityCm3: 20,
    });
    const otherTenantWarehouse = await catalog.createWarehouse(catalogTenantBAdmin,
      { code: 'PG-B', name: 'Other Tenant Warehouse', timezone: 'UTC' });
    const otherTenantLocation = await catalog.createLocation(catalogTenantBAdmin, {
      code: 'PG-B-BIN', name: 'Other Tenant Bin', kind: 'storage', warehouseId: otherTenantWarehouse.id,
    });
    assert.equal(capacityLocation.path, 'CAT-ZONE / CAT-BIN');
    const directory = new PostgresWarehouseDirectory(runtimePool);
    const adminActor = { tenantId: tenantA, id: 'user-a', role: 'admin' };
    const managerActor = { tenantId: tenantA, id: 'manager-a', role: 'warehouse_manager' };
    assert.equal(await directory.warehouseForLocation(adminActor, capacityLocation.id, 'edit'), catalogWarehouse.id);
    await assert.rejects(directory.warehouseForLocation(adminActor, otherTenantLocation.id, 'view'), { code: 'LOCATION_NOT_FOUND' });
    await assert.rejects(directory.warehouseForLocation(managerActor, capacityLocation.id, 'view'), { code: 'WAREHOUSE_ACCESS_DENIED' });
    await directory.requireAllWarehouseAccess(adminActor, 'edit');
    await assert.rejects(directory.requireAllWarehouseAccess(managerActor, 'edit'), { code: 'WAREHOUSE_ACCESS_DENIED' });
    assert.equal(await directory.firstEditableWarehouseId(managerActor), 'warehouse-a');
    assert.equal(await directory.visibleWarehouseIdByCode(managerActor, ' a '), 'warehouse-a');
    for (const code of ['A2', 'PG-B', 'UNKNOWN']) {
      await assert.rejects(directory.visibleWarehouseIdByCode(managerActor, code), { code: 'WAREHOUSE_ACCESS_DENIED' });
    }
    assert.deepEqual(await directory.accessibleWarehouseIds({ ...managerActor, role: 'admin' }), new Set());
    await ownerPool.query(`INSERT INTO public.stock_balances
      (tenant_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
      VALUES ($1, $2, $3, 2000, 0, 1, $4::timestamptz), ($5, $6, $7, 2000, 0, 1, $4::timestamptz)`,
    [tenantA, productA.id, capacityLocation.id, now, tenantB, productB.id, otherTenantLocation.id]);
    await ownerPool.query(`INSERT INTO public.lots
      (id, tenant_id, product_id, lot_code, expiry_date, created_at)
      VALUES ('lot-a', $1, $2, 'LOT-A-001', '2027-01-31', $4::timestamptz),
             ('lot-a-other', $1, $2, 'LOT-A-OTHER', '2027-03-31', $4::timestamptz),
             ('lot-b', $3, $5, 'LOT-B-001', '2027-02-28', $4::timestamptz)`,
    [tenantA, productA.id, tenantB, now, productB.id]);
    await ownerPool.query(`INSERT INTO public.serial_units
      (id, tenant_id, product_id, lot_id, serial_number, serial_key, created_at)
      VALUES ('serial-a-1', $1, $2, 'lot-a', 'SER-A-001', 'SER-A-001', $4::timestamptz),
             ('serial-a-2', $1, $2, 'lot-a', 'SER-A-002', 'SER-A-002', $4::timestamptz),
             ('serial-a-other-lot', $1, $2, 'lot-a-other', 'SER-A-OTHER', 'SER-A-OTHER', $4::timestamptz),
             ('serial-b-1', $3, $5, 'lot-b', 'SER-B-001', 'SER-B-001', $4::timestamptz),
             ('serial-b-2', $3, $5, 'lot-b', 'SER-B-002', 'SER-B-002', $4::timestamptz)`,
    [tenantA, productA.id, tenantB, now, productB.id]);
    await ownerPool.query(`INSERT INTO public.lot_balances
      (tenant_id, lot_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
      VALUES ($1, 'lot-a', $2, $3, 2000, 0, 1, $5::timestamptz),
             ($4, 'lot-b', $6, $7, 2000, 0, 1, $5::timestamptz)`,
    [tenantA, productA.id, capacityLocation.id, tenantB, now, productB.id, otherTenantLocation.id]);
    await ownerPool.query(`INSERT INTO public.inventory_movements
      (id, tenant_id, kind, product_id, lot_id, source_location_id, destination_location_id, quantity_milli,
        reason, reference, actor_id, idempotency_key, created_at)
      VALUES ('movement-a', $1, 'receipt', $2, 'lot-a', NULL, $3, 2000,
        'Initial PostgreSQL ledger fixture', NULL, 'user-a', 'movement-a-key', $5::timestamptz),
             ('movement-b', $4, 'receipt', $6, 'lot-b', NULL, $7, 2000,
        'Other tenant ledger fixture', NULL, 'user-b', 'movement-b-key', $5::timestamptz)`,
    [tenantA, productA.id, capacityLocation.id, tenantB, now, productB.id, otherTenantLocation.id]);
    await ownerPool.query(`INSERT INTO public.movement_serial_units
      (tenant_id, movement_id, serial_unit_id, created_at)
      VALUES ($1, 'movement-a', 'serial-a-1', $3::timestamptz),
             ($1, 'movement-a', 'serial-a-2', $3::timestamptz),
             ($2, 'movement-b', 'serial-b-1', $3::timestamptz),
             ($2, 'movement-b', 'serial-b-2', $3::timestamptz)`, [tenantA, tenantB, now]);
    await assert.rejects(ownerPool.query(`INSERT INTO public.movement_serial_units
      (tenant_id, movement_id, serial_unit_id, created_at)
      VALUES ($1, 'movement-a', 'serial-a-other-lot', $2::timestamptz)`, [tenantA, now]),
    (error) => error?.code === '23514', 'Serial movement evidence must match the movement product and lot.');
    await assert.rejects(ownerPool.query(`INSERT INTO public.inventory_movements
      (id, tenant_id, kind, product_id, lot_id, source_location_id, destination_location_id, quantity_milli,
        reason, actor_id, idempotency_key, created_at)
      VALUES ('movement-invalid-shape', $1, 'transfer', $2, 'lot-a', NULL, $3, 1000,
        'Invalid transfer fixture', 'user-a', 'movement-invalid-shape-key', $4::timestamptz)`,
    [tenantA, productA.id, capacityLocation.id, now]),
    (error) => error?.code === '23514', 'Movement endpoint shapes must be valid in the database.');
    await assert.rejects(ownerPool.query(`UPDATE public.inventory_movements SET reason = 'rewrite' WHERE id = 'movement-a'`),
      (error) => error?.code === '23514', 'Inventory history must reject updates even for its table owner.');
    await assert.rejects(ownerPool.query(`DELETE FROM public.inventory_movements WHERE id = 'movement-a'`),
      (error) => error?.code === '23514', 'Inventory history must reject deletes even for its table owner.');
    await assert.rejects(ownerPool.query(`TRUNCATE public.inventory_movements CASCADE`),
      (error) => error?.code === '23514', 'Inventory history must reject truncation even for its table owner.');
    await assert.rejects(ownerPool.query(`UPDATE public.serial_units SET serial_number = 'rewritten' WHERE id = 'serial-a-1'`),
      (error) => error?.code === '23514', 'Serial identities must remain immutable even for the table owner.');
    await assert.rejects(ownerPool.query(`DELETE FROM public.serial_units WHERE id = 'serial-a-1'`),
      (error) => error?.code === '23514');
    await assert.rejects(ownerPool.query(`TRUNCATE public.serial_units CASCADE`),
      (error) => error?.code === '23514');
    await assert.rejects(ownerPool.query(`UPDATE public.movement_serial_units SET serial_unit_id = 'serial-a-2'
      WHERE tenant_id = $1 AND movement_id = 'movement-a' AND serial_unit_id = 'serial-a-1'`, [tenantA]),
    (error) => error?.code === '23514', 'Serial movement evidence must remain immutable even for the table owner.');
    await assert.rejects(ownerPool.query(`DELETE FROM public.movement_serial_units
      WHERE tenant_id = $1 AND movement_id = 'movement-a' AND serial_unit_id = 'serial-a-1'`, [tenantA]),
    (error) => error?.code === '23514');
    await assert.rejects(ownerPool.query(`TRUNCATE public.movement_serial_units, public.pick_confirmation_serial_units, public.order_package_serial_units`),
      (error) => error?.code === '23514');
    await assert.rejects(ownerPool.query(`UPDATE public.products SET tracking_mode = 'lot' WHERE tenant_id = $1 AND id = $2`,
      [tenantA, productA.id]),
    (error) => error?.code === '23514', 'A product with registered serial identities must remain serial-tracked.');
    await assert.rejects(ownerPool.query(`INSERT INTO public.lot_balances
      (tenant_id, lot_id, product_id, location_id, on_hand_milli, reserved_milli, version, updated_at)
      VALUES ($1, 'lot-a', $2, $3, 1000, 0, 1, $4::timestamptz)`,
    [tenantB, productB.id, otherTenantLocation.id, now]),
    (error) => error?.code === '23503' && error.constraint === 'lot_balances_tenant_id_lot_id_product_id_fkey',
    'A valid tenant B balance cannot reference a tenant A lot.');
    await withPostgresTenantTransaction(runtimePool, tenantA, async (client) => {
      const lots = await client.query('SELECT tenant_id, id FROM public.lots ORDER BY id');
      assert.deepEqual(lots.rows, [{ tenant_id: tenantA, id: 'lot-a' }, { tenant_id: tenantA, id: 'lot-a-other' }],
        'RLS must scope lot reads to the selected tenant.');
      const lotBalances = await client.query('SELECT tenant_id, lot_id FROM public.lot_balances ORDER BY lot_id');
      assert.deepEqual(lotBalances.rows, [{ tenant_id: tenantA, lot_id: 'lot-a' }],
        'RLS must scope lot balance reads to the selected tenant.');
      const movements = await client.query('SELECT tenant_id, id FROM public.inventory_movements ORDER BY id');
      assert.deepEqual(movements.rows, [{ tenant_id: tenantA, id: 'movement-a' }],
        'RLS must scope inventory history to the selected tenant.');
      const serials = await client.query('SELECT tenant_id, id FROM public.serial_units ORDER BY id');
      assert.deepEqual(serials.rows, [
        { tenant_id: tenantA, id: 'serial-a-1' },
        { tenant_id: tenantA, id: 'serial-a-2' },
        { tenant_id: tenantA, id: 'serial-a-other-lot' },
      ]);
      const movementSerials = await client.query('SELECT tenant_id, serial_unit_id FROM public.movement_serial_units ORDER BY serial_unit_id');
      assert.deepEqual(movementSerials.rows, [
        { tenant_id: tenantA, serial_unit_id: 'serial-a-1' },
        { tenant_id: tenantA, serial_unit_id: 'serial-a-2' },
      ]);
    });
    await withPostgresTenantTransaction(runtimePool, tenantB, async (client) => {
      const lots = await client.query('SELECT tenant_id, id FROM public.lots ORDER BY id');
      assert.deepEqual(lots.rows, [{ tenant_id: tenantB, id: 'lot-b' }]);
      const lotBalances = await client.query('SELECT tenant_id, lot_id FROM public.lot_balances ORDER BY lot_id');
      assert.deepEqual(lotBalances.rows, [{ tenant_id: tenantB, lot_id: 'lot-b' }]);
      const movements = await client.query('SELECT tenant_id, id FROM public.inventory_movements ORDER BY id');
      assert.deepEqual(movements.rows, [{ tenant_id: tenantB, id: 'movement-b' }]);
      const serials = await client.query('SELECT tenant_id, id FROM public.serial_units ORDER BY id');
      assert.deepEqual(serials.rows, [
        { tenant_id: tenantB, id: 'serial-b-1' },
        { tenant_id: tenantB, id: 'serial-b-2' },
      ]);
      const movementSerials = await client.query('SELECT tenant_id, serial_unit_id FROM public.movement_serial_units ORDER BY serial_unit_id');
      assert.deepEqual(movementSerials.rows, [
        { tenant_id: tenantB, serial_unit_id: 'serial-b-1' },
        { tenant_id: tenantB, serial_unit_id: 'serial-b-2' },
      ]);
    });
    const unscopedLots = await runtimePool.query('SELECT tenant_id, id FROM public.lots ORDER BY tenant_id, id');
    assert.deepEqual(unscopedLots.rows, [], 'RLS must hide lots without tenant context.');
    const unscopedLotBalances = await runtimePool.query('SELECT tenant_id, lot_id FROM public.lot_balances ORDER BY tenant_id, lot_id');
    assert.deepEqual(unscopedLotBalances.rows, [], 'RLS must hide lot balances without tenant context.');
    const unscopedMovements = await runtimePool.query('SELECT tenant_id, id FROM public.inventory_movements ORDER BY tenant_id, id');
    assert.deepEqual(unscopedMovements.rows, [], 'RLS must hide inventory history without tenant context.');
    const unscopedSerials = await runtimePool.query('SELECT tenant_id, id FROM public.serial_units ORDER BY tenant_id, id');
    assert.deepEqual(unscopedSerials.rows, [], 'RLS must hide serial identities without tenant context.');
    const unscopedMovementSerials = await runtimePool.query('SELECT tenant_id, movement_id FROM public.movement_serial_units ORDER BY tenant_id, movement_id');
    assert.deepEqual(unscopedMovementSerials.rows, [], 'RLS must hide serial movement evidence without tenant context.');
    await assert.rejects(catalog.updateLocation(catalogAdmin, capacityLocation.id, { version: capacityLocation.version, capacityCm3: 15 }),
      (error) => error?.code === 'LOCATION_CAPACITY_BELOW_STOCK');
    await assert.rejects(catalog.updateProduct(catalogAdmin, productA.id, { version: updatedProduct.version, unitVolumeCm3: 20 }),
      (error) => error?.code === 'PRODUCT_VOLUME_EXCEEDS_LOCATION_CAPACITY');
    await assert.rejects(catalog.updateProduct(catalogAdmin, productA.id, { version: updatedProduct.version, active: false }),
      (error) => error?.code === 'PRODUCT_HAS_STOCK');

    const snapshotA = await catalog.getCatalog(tenantA);
    const snapshotB = await catalog.getCatalog(tenantB);
    assert.ok(snapshotA.products.some(({ id }) => id === productA.id));
    assert.ok(snapshotA.locations.some(({ id, path }) => id === capacityLocation.id && path === 'CAT-ZONE / CAT-BIN'));
    assert.ok(!snapshotB.products.some(({ id }) => id === productA.id), 'Catalog snapshots must remain tenant-scoped.');
    assert.ok((await catalog.listLocations(tenantA)).some(({ id }) => id === capacityLocation.id));
    const unscopedProducts = await runtimePool.query('SELECT id FROM public.products ORDER BY id');
    assert.deepEqual(unscopedProducts.rows, [], 'RLS must hide products without tenant context.');

    const receivingOne = await catalog.createLocation(catalogAdmin, {
      code: 'CAT-RECV-1', name: 'Receiving 1', kind: 'receiving', warehouseId: catalogWarehouse.id,
    });
    const receivingTwo = await catalog.createLocation(catalogAdmin, {
      code: 'CAT-RECV-2', name: 'Receiving 2', kind: 'receiving', warehouseId: catalogWarehouse.id,
    });
    const competingDeactivations = await Promise.allSettled([
      catalog.updateLocation(catalogAdmin, receivingOne.id, { version: receivingOne.version, active: false }),
      catalog.updateLocation(catalogAdmin, receivingTwo.id, { version: receivingTwo.version, active: false }),
    ]);
    assert.equal(competingDeactivations.filter(({ status }) => status === 'fulfilled').length, 1,
      'Concurrent deactivation must leave one active receiving location.');
    assert.equal(competingDeactivations.filter(({ status, reason }) => status === 'rejected' && reason?.code === 'LAST_REQUIRED_LOCATION').length, 1);

    const productImport = await catalog.importProducts(catalogAdmin, 'pg-catalog-import-0001', [{ rowNumber: 1, input: {
      sku: 'PG-IMPORT-01', name: 'Imported Item', category: 'Integration', uom: 'pcs', reorderPoint: '0',
    } }]);
    assert.equal(productImport.replayed, false);
    assert.equal(productImport.result.length, 1);
    const replayedProductImport = await catalog.importProducts(catalogAdmin, 'pg-catalog-import-0001', [{ rowNumber: 1, input: {
      sku: 'PG-IMPORT-01', name: 'Imported Item', category: 'Integration', uom: 'pcs', reorderPoint: '0',
    } }]);
    assert.equal(replayedProductImport.replayed, true, 'Product imports must replay idempotently.');
    assert.deepEqual(replayedProductImport.result.map(({ id }) => id), productImport.result.map(({ id }) => id));
    const catalogAudit = await ownerPool.query(`SELECT count(*)::integer AS count FROM public.audit_log
      WHERE tenant_id = $1 AND resource_type IN ('product', 'warehouse', 'location')`, [tenantA]);
    assert.ok(catalogAudit.rows[0].count >= 5, 'Catalog writes must leave transactionally coupled audit records.');

    const throttleScopes = [
      { scope: 'account', keyHash: digest('admin-a') },
      { scope: 'network', keyHash: digest('test-network-a') },
    ];
    await repository.transaction(tenantA, (transaction) => transaction.recordFailedLogin(throttleScopes, Date.now(), 60_000, 600_000, 3));
    const throttleNow = Date.now();
    assert.equal(await repository.isLoginRateLimited(tenantA, throttleScopes, throttleNow, 60_000, 1), true);
    assert.equal(await repository.isLoginRateLimited(tenantB, throttleScopes, throttleNow, 60_000, 1), false);
    await repository.transaction(tenantA, (transaction) => transaction.clearLoginRateLimits(throttleScopes));
    assert.equal(await repository.isLoginRateLimited(tenantA, throttleScopes, Date.now(), 60_000, 1), false);

    await repository.transaction(tenantA, (transaction) => transaction.recordAudit({
      actorId: 'user-a', action: 'integration.test', resourceType: 'user', resourceId: 'user-a',
      details: { marker: 'live-postgres' }, occurredAt: now,
    }));
    const auditRows = await ownerPool.query(`SELECT a.id, o.source_audit_id, o.tenant_id
      FROM public.audit_log AS a JOIN public.event_outbox AS o ON o.source_audit_id = a.id
      WHERE a.action = 'integration.test' AND a.tenant_id = $1`, [tenantA]);
    assert.equal(auditRows.rows.length, 1, 'Auth audit and outbox records must commit together.');
    assert.equal(auditRows.rows[0].source_audit_id, auditRows.rows[0].id);
    assert.equal(auditRows.rows[0].tenant_id, tenantA);

    await assert.rejects(repository.transaction(tenantA, (transaction) => transaction.recordAudit({
      actorId: 'missing-user', action: 'integration.invalid', resourceType: 'user', resourceId: 'missing-user', occurredAt: now,
    })), (error) => error?.code === '23503');
    const invalidAuditCount = await ownerPool.query("SELECT count(*)::integer AS count FROM public.audit_log WHERE action = 'integration.invalid'");
    assert.equal(invalidAuditCount.rows[0].count, 0, 'Failed auth audit writes must leave no partial audit/outbox state.');

    await assert.rejects(repository.transaction(tenantA, async (transaction) => {
      await transaction.updatePasswordHash('user-a', 'must-roll-back');
      await transaction.insertSession({
        id: 'duplicate-session-token', userId: 'user-a', sessionTokenHash: sessionAHash, csrfToken: 'duplicate',
        createdAt: now, expiresAt,
      });
    }), (error) => error?.code === '23505');
    const originalHash = await ownerPool.query("SELECT password_hash FROM public.user_accounts WHERE id = 'user-a'");
    assert.equal(originalHash.rows[0].password_hash, 'test-hash-a', 'A failed auth transaction must roll back earlier writes.');

    const wrongTenantClient = await runtimePool.connect();
    try {
      await wrongTenantClient.query('BEGIN');
      await wrongTenantClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await assert.rejects(wrongTenantClient.query(`INSERT INTO public.user_accounts
        (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
        VALUES ('foreign-write', $1, 'foreign', 'foreign', 'Foreign', 'test-hash', 'operator', true, $2::timestamptz)`, [tenantB, createdAt]),
      (error) => error?.code === '42501');
    } finally {
      await wrongTenantClient.query('ROLLBACK');
      wrongTenantClient.release();
    }

    await ownerPool.query("INSERT INTO public.tenants (id, name, created_at) VALUES ('api-test', 'API Test', now())");
    await ownerPool.query(`INSERT INTO public.warehouses (id, tenant_id, code, name, timezone)
      VALUES ('east', 'api-test', 'E', 'East', 'UTC'), ('west', 'api-test', 'W', 'West', 'UTC')`);
    const app = requireFromApi('fastify')();
    // Interleave a real reset after the initial credential read, before session creation.
    let afterLookup;
    class InterleavedAuth extends PostgresAuthRepository {
      async findUserByUsername(tenantId, username) {
        const observed = await super.findUserByUsername(tenantId, username);
        const hook = afterLookup;
        afterLookup = undefined;
        if (hook) await hook();
        return observed;
      }
    }
    const otpKey = createHash('sha256').update(randomUUID()).digest('hex');
    registerAuth(app, new InterleavedAuth(runtimePool), { tenantId: 'api-test', warehouseAccess: directory, totpKeyHex: otpKey });
    registerWarehouseRequestRoutes(app, accessRequests);
    const dashboard = new PostgresDashboardRepository(runtimePool);
    const moduleRoot=await mkdtemp(join(tmpdir(),'squirrel-pg-card-'));
    t.after(()=>rm(moduleRoot,{recursive:true,force:true}));
    for(const id of ['leafypaw.inventory.stock-data','leafypaw.inventory.stock-overview']) {
      await cp(join('modules',id),join(moduleRoot,id),{recursive:true});
    }
    await promisify(execFile)(process.execPath,['scripts/create-module.mjs','--module-id','demo.orders-card',
      '--name','Open orders','--name-de','Offene Aufträge','--metric','openOrderCount','--out',join(moduleRoot,'demo.orders-card')],
      {windowsHide:true});
    const registry = createModuleRegistry(moduleRoot);
    registerTenantProvisioningRoutes(app,new PostgresTenantProvisioningRepository(runtimePool,registry.list()),['api-test']);
    await Promise.all([1,2].map(()=>dashboard.initializeTenant('api-test',registry.list())));
    registerDashboardRoutes(app,registry,dashboard,dashboard,repository,directory,
      new PostgresInventoryReadRepository(runtimePool),new PostgresAuditEventRepository(runtimePool));
    const customers = new PostgresCustomerRepository(runtimePool);
    registerCustomerRoutes(app, customers, directory);
    const orders = new PostgresOrderCreationRepository(runtimePool);
    registerOrderCreationRoute(app, orders, directory, customers);
    registerOrderLifecycleRoutes(app, orders, directory);
    const procurement = new PostgresProcurementRepository(runtimePool);
    const workflowQueue = new PostgresWorkflowQueueRepository(runtimePool,'api-test');
    const definitions = new PostgresWorkflowDefinitionRepository(runtimePool);
    const runtime = new PostgresWorkflowRuntimeRepository(runtimePool,'api-test');
    const submissions=[];
    registerWorkflowRuntimeRoutes(app,()=>runtime,{allows:()=>true,submit:async request=>{submissions.push(request);}},
      async()=>({remote:false,complete:async()=>({content:'Plant review',toolCalls:[]})}));
    const connectors = new PostgresConnectorRunRepository(runtimePool,'api-test');
    registerConnectorRunRoutes(app,()=>connectors);
    registerProductImportRoutes(app,()=>connectors,catalog,directory);
    registerConfirmations(app,postgresConfirmations(runtimePool),directory);
    registerMessages(app,postgresMessages(runtimePool));
    registerHandlingRoute(app,catalog,directory);
    registerWorkflowDefinitionRoutes(app, definitions);
    registerOutboxRoutes(app, () => workflowQueue);
    registerInventoryRepairRoute(app, new PostgresInventoryRepairRepository(runtimePool));
    registerRecallTraceRoute(app, new PostgresRecallTraceRepository(runtimePool), directory);
    registerStockReadRoutes(app, new PostgresInventoryReadRepository(runtimePool), directory);
    registerProductSupplierRoutes(app, new PostgresProductSupplierRepository(runtimePool), directory);
    registerProcurementRoutes(app, procurement, procurement, directory);
    registerCountRoutes(app, new PostgresCountRepository(runtimePool), directory);
    registerTransferRoute(app, new PostgresTransferRepository(runtimePool), directory);
    registerQualityRoutes(app, new PostgresQualityRepository(runtimePool), directory);
    registerReceiptRoute(app, new PostgresReceiptRepository(runtimePool), directory);
    try {
      const password = randomUUID();
      const post = (url, payload, headers = {}) => app.inject({ method: 'POST', url, payload, headers });
      const session = response => ({
        cookie: [response.headers['set-cookie']].flat().find(value=>value.startsWith('squirrel_session=')).split(';')[0],
        'x-csrf-token': response.json().csrfToken,
      });
      const setup = await post('/api/v1/auth/bootstrap', { username: 'admin', displayName: 'Admin', password });
      assert.equal(setup.statusCode, 201);
      const admin = session(setup);
      const add = async (username, role, warehouseGrants) => {
        const response = await post('/api/v1/users', { username, displayName: username, password, role, warehouseGrants }, admin);
        assert.equal(response.statusCode, 201);
        return response.json().id;
      };
      const east = { warehouseId: 'east', accessLevel: 'edit' };
      const west = { warehouseId: 'west', accessLevel: 'view' };
      const leadId = await add('lead', 'warehouse_manager', [east]);
      const pickerId = await add('picker', 'operator', [west]);
      const login = async username => {
        const response = await post('/api/v1/auth/login', { username, password });
        assert.equal(response.statusCode, 200);
        return session(response);
      };
      const lead = await login('lead');
      const picker = await login('picker');
      const desktopPair = async phone => {
        const tenantId=(await app.inject({url:'/api/v1/auth/status'})).json().tenantId;
        const challenge=await post('/api/v1/auth/qr/start',{tenantId});
        assert.equal(challenge.statusCode,200);
        const {id,code}=challenge.json();
        const browser={cookie:challenge.headers['set-cookie'].split(';')[0]};
        assert.equal((await post('/api/v1/auth/qr/approve',{id,code},phone)).statusCode,200);
        return ()=>post('/api/v1/auth/qr/desktop',{id,action:'finish'},browser);
      };
      const beforeToggle=await desktopPair(picker);
      const qrSettings='/api/v1/admin/qr-login';
      const toggleQr=(enabled,revision,headers=admin)=>app.inject({method:'PUT',url:qrSettings,headers,payload:{enabled,revision}});
      const initialQr=(await app.inject({url:qrSettings,headers:admin})).json();
      assert.equal(initialQr.enabled,true);
      assert.equal((await toggleQr(false,initialQr.revision,lead)).statusCode,403);
      const disabledQr=await toggleQr(false,initialQr.revision);
      assert.equal(disabledQr.statusCode,200,disabledQr.body);
      assert.equal((await post('/api/v1/auth/qr/start',{tenantId:'api-test'})).statusCode,410);
      assert.equal((await toggleQr(true,disabledQr.json().revision)).statusCode,200);
      assert.equal((await beforeToggle()).statusCode,410);
      const finish=await desktopPair(picker);
      const qrSigned=await finish();
      assert.equal(qrSigned.statusCode,200);
      assert.ok(qrSigned.headers['set-cookie'].some(value=>/^squirrel_qr_[a-f0-9]{32}=; .*Max-Age=0/.test(value)));
      assert.equal(qrSigned.json().user.id,pickerId);
      assert.equal(qrSigned.json().user.role,'operator');
      assert.equal((await finish()).statusCode,410);
      const revokedFinish=await desktopPair(session(qrSigned));
      assert.equal((await post('/api/v1/auth/logout',{},session(qrSigned))).statusCode,200);
      assert.equal((await revokedFinish()).statusCode,410);
      await checkMessages(app.inject.bind(app),admin,lead,picker,leadId,pickerId);
      const customerUrl = '/api/v1/customers';
      const body = { name: 'East  Customer', email: 'East@example.test', city: 'Berlin' };
      const headers = { ...admin, 'idempotency-key': 'customer-east-01' };
      const pair = await Promise.all([post(customerUrl, body, headers), post(customerUrl, body, headers)]);
      assert.deepEqual(pair.map(r => r.statusCode), [201, 201]);
      assert.equal(pair.filter(r => r.headers['idempotency-replayed'] === 'true').length, 1);
      assert.deepEqual(pair[0].json(), pair[1].json());
      const customer = pair[0].json();
      assert.equal(customer.email, 'east@example.test');
      assert.equal((await post(customerUrl, { ...body, city: 'Hamburg' }, headers)).statusCode, 409);
      assert.equal((await post(customerUrl, body, { ...headers, 'idempotency-key': 'customer-east-02' })).statusCode, 409);
      assert.equal((await post(customerUrl, body, lead)).statusCode, 403);
      assert.deepEqual(await customers.findCustomerByExactName('api-test', ' EAST customer '),
        { id: customer.id, name: 'East Customer', active: true });
      assert.equal(await customers.findCustomerByExactName(tenantB, body.name), null);
      assert.deepEqual(await customers.listCustomers(tenantB), []);
      await ownerPool.query(`INSERT INTO public.orders
        (id, tenant_id, warehouse_id, customer_id, customer_name, order_number, status, created_at)
        VALUES ('east-order','api-test','east',$1,$2,'SO-EAST','reserved',now())`, [customer.id, customer.name]);
      const actor = { tenantId: 'api-test', id: leadId, role: 'warehouse_manager' };
      assert.equal(await directory.warehouseForOrder(actor, 'east-order', 'edit'), 'east');
      const apiProduct = await catalog.createProduct({ tenantId: 'api-test', actorId: setup.json().user.id }, {
        salePrice: '12.30', taxRateBps: 1900,
        sku: 'API-ORDER', name: 'API Order Test', category: 'Tests', uom: 'pcs', reorderPoint: '0',
      });
      await ownerPool.query(`INSERT INTO public.order_lines (tenant_id, id, order_id, product_id, requested_milli)
        VALUES ('api-test', 'line-east', 'east-order', $1, 1000)`, [apiProduct.id]);
      await assert.rejects(ownerPool.query(`INSERT INTO public.order_lines (tenant_id, id, order_id, product_id, requested_milli)
        VALUES ('api-test', 'wrong-product', 'east-order', $1, 1000)`, [productA.id]), { code: '23503' });
      for (const [tenant, expected] of [['api-test', 1], [tenantB, 0]]) {
        await withPostgresTenantTransaction(runtimePool, tenant, async client => {
          for (const table of ['customers', 'orders', 'order_lines', 'customer_create_idempotency']) {
            const result = await client.query('SELECT tenant_id FROM public.' + table);
            assert.deepEqual(result.rows.map(row => row.tenant_id), Array(expected).fill(tenant));
          }
        });
      }
      await assert.rejects(withPostgresTenantTransaction(runtimePool, 'api-test', client =>
        client.query("UPDATE public.orders SET status = 'shipped'")), { code: '42501' });
      await assert.rejects(withPostgresTenantTransaction(runtimePool, 'api-test', client =>
        client.query("DELETE FROM public.customers")), { code: '42501' });
      await assert.rejects(directory.warehouseForOrder(adminActor, 'east-order', 'view'), { code: 'ORDER_NOT_FOUND' });
      await assert.rejects(ownerPool.query(`INSERT INTO public.orders
        (id, tenant_id, warehouse_id, customer_id, customer_name, order_number, status, created_at)
        VALUES ('bad-order',$1,'warehouse-b',$2,'Wrong','SO-BAD','reserved',now())`, [tenantB, customer.id]), { code: '23503' });
      const list = async auth => (await app.inject({ url: customerUrl, headers: auth })).json();
      assert.deepEqual(await list(picker), []);
      assert.deepEqual(await list(lead), [customer]);
      const onlyNames = await customers.listCustomers('api-test', { contactWarehouseIds: [], nameWarehouseIds: ['east'] });
      assert.deepEqual(onlyNames, [{ ...customer, email: null, city: null }]);
      const patchCustomer = payload => app.inject({ method: 'PATCH', url: customerUrl + '/' + customer.id, headers: admin, payload });
      const updated = await patchCustomer({ version: 1, phone: '123', city: null });
      assert.equal(updated.statusCode, 200);
      assert.equal(updated.json().version, 2);
      assert.equal(updated.json().city, null);
      assert.equal(updated.json().email, customer.email);
      assert.equal((await patchCustomer({ version: 1, active: false })).statusCode, 409);
      assert.deepEqual((await post(customerUrl, body, headers)).json(), customer);
      await assert.rejects(customers.updateCustomer({ tenantId: 'api-test', actorId: 'missing' },
        customer.id, { version: 2, active: false }), { code: '23503' });
      assert.deepEqual(await list(admin), [updated.json()]);
      const events = await ownerPool.query(`SELECT a.action, a.details_json FROM public.audit_log a
        JOIN public.event_outbox e ON e.id = a.id WHERE a.resource_id = $1 ORDER BY a.action`, [customer.id]);
      assert.deepEqual(events.rows.map(row => row.action), ['customers.create', 'customers.update']);
      assert.doesNotMatch(JSON.stringify(events.rows), /example.test|Berlin/);
      const roster = async headers => {
        const response = await app.inject({ url: '/api/v1/users', headers });
        assert.equal(response.statusCode, 200);
        assert.doesNotMatch(response.body, /password|usernameKey/i);
        return response.json();
      };
      assert.deepEqual((await roster(admin)).map(user => user.username), ['admin', 'lead', 'picker']);
      assert.deepEqual((await roster(lead)).map(user => user.username), ['lead']);
      await verifyQueue({queue:workflowQueue,runtimePool,ownerPool,app,post,admin,lead,leadId});
      await verifyDefinitions({app,post,admin,lead,picker,definitions,ownerPool,runtimePool,actorId:setup.json().user.id,leadId});
      await verifyRuntime({app,post,admin,lead,picker,runtime,submissions,queue:workflowQueue,ownerPool,runtimePool,actorId:setup.json().user.id});
      await verifyDashboard({app,post,admin,lead,dashboard,registry,ownerPool,runtimePool,actorId:setup.json().user.id});
      await verifyConnectors({app,post,admin,lead,connectors,runtimePool,actorId:setup.json().user.id,leadId});
      await verifyOrderCreation({ procurement, app, leadId, pickerId, ownerPool, runtimePool, catalog, actorId: setup.json().user.id, apiProduct, customer, post, lead, picker, admin });
      await verifyOrderDrafts({app,post,admin,customer,runtime,queue:workflowQueue,submissions});
      await verifyTenantProvisioning({app,post,session,admin,actorId:setup.json().user.id,lead,leadId,runtimePool,ownerPool,registry,grantSql});
      await verifyAgentApprovals({admin,lead,agent:await login('admin'),ownerPool,actorId:setup.json().user.id});
      const request = await post('/api/v1/warehouse-access-requests', east, picker);
      assert.equal(request.statusCode, 201);
      const decision = await post('/api/v1/warehouse-access-requests/' + request.json().id + '/decision', { decision: 'approved' }, lead);
      assert.equal(decision.statusCode, 200);
      assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: picker })).statusCode, 401);
      assert.deepEqual((await roster(lead)).find(user => user.username === 'picker').warehouseGrants, [east]);
      const revoke = await app.inject({ method: 'PATCH', url: '/api/v1/users/' + leadId, headers: admin, payload: { warehouseGrants: [] } });
      assert.equal(revoke.statusCode, 200);
      assert.equal((await app.inject({ url: '/api/v1/users', headers: lead })).statusCode, 401);
      assert.deepEqual(await roster(await login('lead')), []);
      const newPassword = randomUUID();
      afterLookup = async () => {
        const reset = await post('/api/v1/users/' + leadId + '/password-reset', { newPassword }, admin);
        assert.equal(reset.statusCode, 200);
      };
      const stale = await post('/api/v1/auth/login', { username: 'lead', password });
      assert.equal(stale.statusCode, 401);
      assert.equal(stale.headers['set-cookie'], undefined);
      const activeSessions = await ownerPool.query(`SELECT id FROM public.auth_sessions
        WHERE tenant_id = 'api-test' AND user_id = $1 AND revoked_at IS NULL`, [leadId]);
      assert.deepEqual(activeSessions.rows, []);
      const fresh = await post('/api/v1/auth/login', { username: 'lead', password: newPassword });
      assert.equal(fresh.statusCode, 200);
      const additional = await post('/api/v1/auth/login', { username:'lead',password:newPassword });
      assert.equal(additional.statusCode,200,additional.body);
      const sessions = await app.inject({url:'/api/v1/auth/sessions',headers:session(fresh)});
      assert.equal(sessions.statusCode,200,sessions.body);
      assert.equal(sessions.json().length,2);
      const target = sessions.json().find(item=>!item.current);
      const revokeOther = () => post('/api/v1/auth/sessions/revoke',{handle:target.handle},session(fresh));
      const results = await Promise.all([revokeOther(),revokeOther()]);
      assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,404],results.map(r=>r.body).join(' '));
      assert.equal((await app.inject({url:'/api/v1/auth/me',headers:session(additional)})).statusCode,401);
      const sessionEvents = await ownerPool.query("SELECT count(*)::int AS n FROM public.audit_log WHERE tenant_id='api-test' AND action='auth.session_revoke' AND actor_id=$1",[leadId]);
      assert.equal(sessionEvents.rows[0].n,1);
      const logout = await post('/api/v1/auth/logout', undefined, session(fresh));
      assert.equal(logout.statusCode, 200);
      assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: session(fresh) })).statusCode, 401);
      const signed = await post('/api/v1/auth/login',{username:'lead',password:newPassword});
      const issued = await post('/api/v1/auth/recovery-code',{currentPassword:newPassword,action:'issue'},session(signed));
      assert.equal(issued.statusCode,200,issued.body);
      const replace = () => post('/api/v1/auth/recover',{username:'lead',code:issued.json().code,newPassword:randomUUID()});
      const attempts = await Promise.all([replace(),replace()]);
      assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,400]);
      assert.equal(attempts.find(r=>r.statusCode===400).json().code,'RECOVERY_FAILED');
      assert.equal((await app.inject({url:'/api/v1/auth/me',headers:session(signed)})).statusCode,401);
      const replacement = attempts.find(r=>r.statusCode===200).json().code;
      const recoveredPassword = randomUUID();
      assert.equal((await post('/api/v1/auth/recover',{username:'lead',code:replacement,newPassword:recoveredPassword})).statusCode,200);
      const otpLogin = otp => post('/api/v1/auth/login',{username:'lead',password:recoveredPassword,otp});
      const plain = await otpLogin();
      const manageOtp = body=>post('/api/v1/auth/authenticator',{currentPassword:recoveredPassword,...body},session(plain));
      const begin = await manageOtp({action:'begin'});
      assert.equal(begin.statusCode,200,begin.body);
      const {authenticatorCode} = await import('./helpers/authenticator.mjs');
      const {secret,proof} = begin.json();
      const activation = await manageOtp({action:'enable',proof,otp:authenticatorCode(secret,-1)});
      assert.equal(activation.statusCode,200,activation.body);
      const oneTime=authenticatorCode(secret);
      const logins=await Promise.all([otpLogin(oneTime),otpLogin(oneTime)]);
      assert.deepEqual(logins.map(r=>r.statusCode).sort(),[200,401]);
      assert.equal(logins.find(r=>r.statusCode===401).json().code,'TOTP_INVALID');
      const {rotateAuthenticatorKey} = await import('../apps/api/src/rotate-authenticator-key.ts');
      const rotationEnv = { SQUIRREL_DB_DRIVER:'postgres', SQUIRREL_MIGRATOR_DATABASE_URL:adminUrl,
        SQUIRREL_TOTP_KEY:otpKey, SQUIRREL_NEXT_TOTP_KEY:createHash('sha256').update(randomUUID()).digest('hex') };
      await assert.rejects(rotateAuthenticatorKey({...rotationEnv,SQUIRREL_MIGRATOR_DATABASE_URL:runtimeUrl},[]),error=>error.code==='42501');
      const plan = await rotateAuthenticatorKey(rotationEnv,[]);
      assert.equal(plan.count,1);
      const rotated = await rotateAuthenticatorKey(rotationEnv,['--apply',plan.fingerprint]);
      assert.equal(rotated.count,1);
      await assert.rejects(rotateAuthenticatorKey(rotationEnv,[]));
      const reverse = {...rotationEnv,SQUIRREL_TOTP_KEY:rotationEnv.SQUIRREL_NEXT_TOTP_KEY,SQUIRREL_NEXT_TOTP_KEY:otpKey};
      const undo = await rotateAuthenticatorKey(reverse,[]);
      await rotateAuthenticatorKey(reverse,['--apply',undo.fingerprint]);
      assert.equal((await otpLogin(oneTime)).statusCode,401);
      assert.equal((await otpLogin(authenticatorCode(secret,1))).statusCode,200);
      await verifyWorkerProcess(runtimePool,ownerPool);
      await verifyApiProcess(ownerPool,adminUrl,runtimeUrl);
      const mandatory = requireFromApi('fastify')();
      try {
        registerAuth(mandatory,new InterleavedAuth(runtimePool),{
          tenantId:'api-test',warehouseAccess:directory,totpKeyHex:otpKey,mfaPolicy:'all',
        });
        const signIn = extra=>mandatory.inject({method:'POST',url:'/api/v1/auth/login',
          payload:{username:'picker',password,...extra}});
        const pending = await signIn({});
        assert.equal(pending.statusCode,202);
        assert.equal(pending.headers['set-cookie'],undefined);
        const challenge = pending.json().enrollment;
        const complete = ()=>signIn({otp:authenticatorCode(challenge.secret),enrollmentProof:challenge.proof});
        const attempts = await Promise.all([complete(),complete()]);
        assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,400]);
        const headers = session(attempts.find(r=>r.statusCode===200));
        assert.equal((await mandatory.inject({url:'/api/v1/auth/me',headers})).statusCode,200);
        assert.equal((await mandatory.inject({url:'/api/v1/auth/authenticator',headers})).json().required,true);
      } finally { await mandatory.close(); }
      await verifyWorkspaceArchive({Pool,adminUrl,ownerPool,runtimePool,tenantId:'api-test',otpKey});
      const replicaPool = new Pool({connectionString:runtimeUrl,max:4});
      const replica = requireFromApi('fastify')();
      try {
        registerAuth(replica,new PostgresAuthRepository(replicaPool),{
          tenantId:'api-test',warehouseAccess:directory,totpKeyHex:otpKey,
        });
        const simultaneous = async (path,payload,status)=>{
          const replies=await Promise.all(Array.from({length:10},(_,i)=>(i%2 ? replica : app).inject({
            method:'POST',url:'/api/v1/auth/'+path,remoteAddress:'192.0.2.'+(i+1),payload,
          })));
          assert.deepEqual(replies.map(r=>r.statusCode).sort(),[...Array(5).fill(status),...Array(5).fill(429)]);
        };
        await simultaneous('login',{username:'admin',password:randomUUID()},401);
        const locked = await replica.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'192.0.2.33',
          payload:{username:'admin',password}});
        assert.equal(locked.statusCode,429);
        await simultaneous('recover',{username:'admin',code:'invalid',newPassword:randomUUID()},400);
        const counters=await ownerPool.query(`SELECT count(*)::int AS n FROM public.login_rate_limits
          WHERE tenant_id='api-test' AND scope='account' AND failures=5`);
        assert.ok(counters.rows[0].n>=2);
      } finally { await replica.close(); await replicaPool.end(); }
    } finally {
      await app.close();
    }
  } finally {
    if (runtimePool) await runtimePool.end();
    if (safeToCleanup) {
      if (createdRuntimeRole) {
        await ownerPool.query('DROP OWNED BY squirrel_runtime');
        await ownerPool.query('DROP ROLE squirrel_runtime');
      }
      await ownerPool.query(`DROP TABLE IF EXISTS public.warehouse_access_requests, public.event_outbox, public.audit_log, public.login_rate_limits,
        public.user_warehouse_access, public.tenant_brain_provider_settings, public.auth_sessions, public.user_accounts, public.warehouses,
        public.tenants, public.squirrel_schema_migrations CASCADE`);
    }
    await ownerPool.end();
  }
});

async function verifyOrderCreation({ procurement, app, leadId, pickerId, ownerPool, runtimePool, catalog, actorId, apiProduct, customer, post, lead, picker, admin }) {
  const tenantId = 'api-test';
  const context = { tenantId, actorId };
  const submit = (key, payload, auth = lead) => post('/api/v1/orders', payload, { ...auth, 'idempotency-key': key });
  const input = { warehouseId: 'east', customerId: customer.id, lines: [{ sku: apiProduct.sku, quantity: '2' }] };
  assert.equal((await submit('no-warehouse', input, picker)).statusCode, 403);
  assert.equal((await submit('no-shipping', input)).statusCode, 409);
  const out = await catalog.createLocation(context, { code: 'OUT', name: 'Outbound', kind: 'shipping', warehouseId: 'east' });
  const bin = await catalog.createLocation(context, { code: 'BIN', name: 'Storage', kind: 'storage', warehouseId: 'east' });
  const seed = async (product, lot, expiry, quantity, days) => {
    await ownerPool.query(`INSERT INTO public.lots (tenant_id,id,product_id,lot_code,expiry_date,created_at)
      VALUES ($1,$2,$3,$2,current_date + $4::int,now()-$5::int*interval '1 day')`, [tenantId, lot, product.id, expiry, days]);
    await ownerPool.query(`INSERT INTO public.stock_balances (tenant_id,product_id,location_id,on_hand_milli,updated_at)
      VALUES ($1,$2,$3,$4,now()) ON CONFLICT (tenant_id,product_id,location_id)
      DO UPDATE SET on_hand_milli=stock_balances.on_hand_milli+excluded.on_hand_milli`, [tenantId, product.id, bin.id, quantity]);
    await ownerPool.query(`INSERT INTO public.lot_balances (tenant_id,lot_id,product_id,location_id,on_hand_milli,updated_at)
      VALUES ($1,$2,$3,$4,$5,now())`, [tenantId, lot, product.id, bin.id, quantity]);
    await ownerPool.query(`INSERT INTO public.inventory_movements
      (tenant_id,id,product_id,lot_id,destination_location_id,quantity_milli,kind,reason,actor_id,created_at)
      VALUES ($1,$2,$3,$2,$4,$5,'receipt','Integration',$6,now())`, [tenantId, lot, product.id, bin.id, quantity, actorId]);
  };
  await seed(apiProduct, 'expired', -3, 5000, 5);
  await seed(apiProduct, 'later', 20, 1000, 4);
  await seed(apiProduct, 'sooner', 10, 2000, 2);
  await verifyProjectionRepair({post,admin,lead,ownerPool,runtimePool,context,product:apiProduct,bin});
  await ownerPool.query(`INSERT INTO public.quality_inspections
    (tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli,pending_milli,accepted_milli,status,created_by,updated_by,created_at,updated_at)
    VALUES ($1,'inspect-sooner','sooner',$2,'sooner',$3,2000,1000,1000,'mixed',$4,$4,now(),now())`, [tenantId, apiProduct.id, bin.id, actorId]);
  const failed = await submit('short-order', { ...input, customerId: undefined, customerName: 'Rolled Back',
    lines: [...input.lines, { sku: apiProduct.sku, quantity: '1' }] }, admin);
  assert.equal(failed.statusCode, 409, failed.body);
  assert.equal((await ownerPool.query("SELECT id FROM public.customers WHERE name='Rolled Back'")).rowCount, 0);
  const keys = ['concurrent-one', 'concurrent-two'];
  const competing = await Promise.all(keys.map(key => submit(key, input)));
  assert.deepEqual(competing.map(r => r.statusCode).sort(), [201, 409], competing.map(r => r.body).join(' '));
  const winner = competing.findIndex(r => r.statusCode === 201);
  const result = competing[winner].json();
  assert.deepEqual(result.reservations.map(r => [r.lotCode, r.quantity]), [['sooner','1'],['later','1']]);
  const orderReader = new PostgresInventoryReadRepository(runtimePool);
  const visibleOrders = async (headers=lead) => {
    const response = await app.inject({method:'GET',url:'/api/v1/orders',headers});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const lookup = async id => {
    const current = (await visibleOrders()).find(o=>o.id===id);
    assert.ok(current,'Expected visible order '+id);
    return current;
  };
  const initial = await lookup(result.orderId);
  const confirmationUrl='/api/v1/orders/'+result.orderId+'/confirmation';
  const confirmOrder=(headers,locale)=>app.inject({method:'POST',url:confirmationUrl,headers,payload:{locale}});
  assert.equal((await confirmOrder(picker,'en')).statusCode,403);
  const confirmed=await Promise.all([confirmOrder(lead,'de'),confirmOrder(admin,'en')]);
  for(const response of confirmed)assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(confirmed[0].json(),confirmed[1].json());
  assert.deepEqual(confirmed[0].json().document.totals,{netMinor:2460,taxMinor:467,grossMinor:2927});
  assert.equal((await app.inject({url:confirmationUrl,headers:picker})).statusCode,403);
  assert.deepEqual((await app.inject({url:confirmationUrl,headers:lead})).json(),confirmed[0].json());
  assert.equal(initial.pickDestinationId,out.id);
  assert.deepEqual([initial.netMinor,initial.taxMinor,initial.grossMinor],[2460,467,2927]);
  assert.deepEqual(initial.lines[0].lots.map(l=>l.lotCode),['sooner','later']);
  assert.deepEqual(initial.lines[0].pickSources.map(s=>s.remaining),['1','1']);
  assert.equal(initial.lines[0].reserved,'2');
  assert.deepEqual(await orderReader.listOrders(tenantId,result.orderNumber,['east']),[initial]);
  assert.deepEqual(await orderReader.listOrders(tenantId,result.orderNumber,['west']),[]);
  assert.deepEqual(await orderReader.listOrders('tenant-b',result.orderNumber),[]);
  assert.deepEqual(await orderReader.listOrders(tenantId,undefined,[]),[]);
  assert.ok(!(await visibleOrders(picker)).some(o=>o.warehouseId==='east'));
  const replay = await submit(keys[winner], input);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), result);
  assert.equal((await submit(keys[winner], { ...input, allowBackorder: true })).statusCode, 409);
  const counts = await ownerPool.query(`SELECT
    (SELECT count(*)::int FROM public.orders WHERE tenant_id=$1 AND id<>'east-order') AS orders,
    (SELECT count(*)::int FROM public.order_pick_tasks WHERE tenant_id=$1) AS tasks,
    (SELECT count(*)::int FROM public.inventory_idempotency WHERE tenant_id=$1) AS keys,
    (SELECT count(*)::int FROM public.reservations WHERE tenant_id=$1) AS allocations,
    (SELECT reserved_milli::int FROM public.stock_balances WHERE tenant_id=$1 AND product_id=$2) AS reserved,
    (SELECT sum(reserved_milli)::int FROM public.lot_balances WHERE tenant_id=$1 AND product_id=$2) AS lots,
    (SELECT count(*)::int FROM public.audit_log a JOIN public.event_outbox e ON a.id=e.id
      WHERE a.tenant_id=$1 AND a.action='orders.create_and_reserve') AS events`, [tenantId, apiProduct.id]);
  assert.deepEqual(counts.rows[0], { orders: 1, tasks: 1, keys: 1, allocations: 2, reserved: 2000, lots: 2000, events: 1 });
  const snapshot = await ownerPool.query('SELECT unit_price_minor::int, tax_rate_bps FROM public.order_lines WHERE order_id=$1', [result.orderId]);
  assert.deepEqual(snapshot.rows[0], { unit_price_minor: 1230, tax_rate_bps: 1900 });
  for (const table of ['lot_balances','stock_balances']) {
    await assert.rejects(withPostgresTenantTransaction(runtimePool, tenantId, client =>
      client.query('UPDATE public.' + table + ' SET location_id = location_id')), { code: '42501' });
    await withPostgresTenantTransaction(runtimePool, 'tenant-b', async client => {
      const changed = await client.query('UPDATE public.' + table + ' SET on_hand_milli=99999 WHERE tenant_id=$1', [tenantId]);
      assert.equal(changed.rowCount, 0);
    });
  }
  const backlog = await submit('unfilled-order', { ...input, allowBackorder: true });
  assert.equal(backlog.statusCode, 201);
  assert.equal(backlog.json().backorders[0].quantity, '2');
  assert.equal((await ownerPool.query('SELECT id FROM public.order_pick_tasks WHERE order_id=$1', [backlog.json().orderId])).rowCount, 0);

  const serialProduct = await catalog.createProduct(context, { sku: 'SERIAL-ORDER', name: 'Serial order', barcode: '4711100012345',
    category: 'Tests', uom: 'pcs', trackingMode: 'serial', reorderPoint: '0', salePrice:'10.00', taxRateBps:0 });
  await seed(serialProduct, 'serial-stock', 30, 2000, 1);
  await ownerPool.query(`INSERT INTO public.quality_inspections
    (tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli,pending_milli,accepted_milli,status,created_by,updated_by,created_at,updated_at)
    VALUES ($1,'inspect-serial','serial-stock',$2,'serial-stock',$3,2000,1000,1000,'mixed',$4,$4,now(),now())`,
  [tenantId, serialProduct.id, bin.id, actorId]);
  for (const [unit, status] of [['A-PENDING','pending'], ['B-ACCEPTED','accepted']]) {
    await ownerPool.query(`INSERT INTO public.serial_units
      (tenant_id,id,product_id,lot_id,serial_number,serial_key,created_at) VALUES ($1,$2,$3,'serial-stock',$2,$2,now())`,
    [tenantId, unit, serialProduct.id]);
    await ownerPool.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
      VALUES ($1,'serial-stock',$2,now())`, [tenantId, unit]);
    await ownerPool.query(`INSERT INTO public.quality_inspection_serial_units
      (tenant_id,quality_inspection_id,serial_unit_id,product_id,lot_id,status,updated_at)
      VALUES ($1,'inspect-serial',$2,$3,'serial-stock',$4,now())`, [tenantId, unit, serialProduct.id, status]);
  }
  const serialInput = quantity => ({ ...input, allowBackorder: true, lines: [{ sku: serialProduct.sku, quantity }] });
  assert.equal((await submit('fractional-serial', serialInput('0.5'))).statusCode, 400);
  const partial = await submit('partial-serial', serialInput('2'));
  assert.equal(partial.statusCode, 201, partial.body);
  assert.equal(partial.json().reservations[0].quantity, '1');
  assert.equal(partial.json().backorders[0].quantity, '1');
  const waitingView = await lookup(partial.json().orderId);
  const reservedTrace = await traceReport(app,lead,{serialNumber:'B-ACCEPTED'});
  assert.equal(reservedTrace.serial.state,'reserved');
  assert.equal(reservedTrace.serial.reservationOrderNumber,partial.json().orderNumber);
  assert.deepEqual(reservedTrace.stockTotals,{onHand:'2',reserved:'1',pendingInspection:'1',available:'0'});
  assert.equal((await traceReport(app,lead,{serialNumber:'A-PENDING'})).serial.state,'pending_inspection');
  assert.equal(waitingView.status,'backordered');
  assert.equal(waitingView.lines[0].backordered,'1');
  assert.deepEqual(waitingView.lines[0].pickSources[0].serialNumbers,['B-ACCEPTED']);
  assert.deepEqual((await ownerPool.query('SELECT serial_unit_id FROM public.reservation_serial_units')).rows,
    [{ serial_unit_id: 'B-ACCEPTED' }]);
  assert.equal((await ownerPool.query('SELECT id FROM public.order_pick_tasks WHERE order_id=$1', [partial.json().orderId])).rowCount, 1);
  const command = (id, path, key, auth = lead) => post('/api/v1/orders/' + id + '/' + path, {}, { ...auth, 'idempotency-key': key });
  const retry = (id, key) => command(id, 'backorders/reserve', key);
  const cancel = (id, key) => command(id, 'cancel', key);
  const waiting = backlog.json().orderId;
  assert.equal((await command(result.orderId, 'cancel', 'no-edit-cancel', picker)).statusCode, 403);
  assert.equal((await retry(result.orderId, 'no-backorders')).statusCode, 409);
  assert.equal((await retry(waiting, 'before-release')).json().newlyReserved, '0');
  const cancelled = await cancel(result.orderId, 'cancel-original');
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json().releasedReservationCount, 2);
  const again = await cancel(result.orderId, 'cancel-original');
  assert.deepEqual(again.json(), cancelled.json());
  assert.equal(again.headers['idempotency-replayed'], 'true');
  assert.equal((await cancel(result.orderId, 'cancel-original-again')).statusCode, 409);
  assert.equal((await retry(waiting, 'before-release')).json().newlyReserved, '0');
  const attempts = await Promise.all([retry(waiting, 'after-release'), retry(waiting, 'after-release')]);
  assert.deepEqual(attempts.map(r => r.statusCode), [200,200], attempts.map(r => r.body).join(' '));
  assert.equal(attempts.filter(r => r.headers['idempotency-replayed']).length, 1);
  assert.equal(attempts[0].json().newlyReserved, '2');
  assert.equal(attempts[0].json().status, 'reserved');
  assert.equal((await cancel(waiting, 'after-release')).statusCode, 409);
  const taskStatus = async orderId => (await ownerPool.query('SELECT status FROM public.order_pick_tasks WHERE order_id=$1', [orderId])).rows[0]?.status;
  assert.equal(await taskStatus(waiting), 'open');
  assert.equal(await taskStatus(result.orderId), 'cancelled');
  const serialOrder = partial.json().orderId;
  assert.equal((await cancel(serialOrder, 'cancel-serial')).statusCode, 200);
  assert.equal((await ownerPool.query("SELECT status FROM public.reservation_serial_units WHERE serial_unit_id='B-ACCEPTED'")).rows[0].status, 'released');
  const replacement = await submit('replacement-serial', serialInput('1'));
  assert.equal(replacement.json().status, 'reserved');
  const roster = headers => app.inject({ method: 'GET', url: '/api/v1/warehouses/east/pick-assignees', headers });
  assert.equal((await roster(picker)).statusCode, 403);
  const eligible = await roster(lead);
  assert.equal(eligible.statusCode, 200, eligible.body);
  assert.deepEqual(eligible.json().map(u => u.id), [leadId, actorId]);
  const assign = (assignedUserId, expectedVersion, headers = lead, orderId = replacement.json().orderId) =>
    app.inject({ method: 'PATCH', url: '/api/v1/orders/' + orderId + '/pick-task', headers,
      payload: { assignedUserId, expectedVersion } });
  assert.equal((await assign(actorId, 1, picker)).statusCode, 403);
  assert.equal((await assign(pickerId, 1)).json().code, 'PICK_ASSIGNEE_NOT_ELIGIBLE');
  const race = await Promise.all([assign(leadId, 1), assign(actorId, 1, admin)]);
  assert.deepEqual(race.map(r => r.statusCode).sort(), [200,409], race.map(r => r.body).join(' '));
  assert.equal(race.find(r => r.statusCode === 409).json().code, 'PICK_TASK_VERSION_CONFLICT');
  const assignedTask = race.find(r => r.statusCode === 200).json();
  assert.equal(assignedTask.version, 2);
  assert.equal(assignedTask.status, 'assigned');
  assert.deepEqual((await assign(assignedTask.assignedUserId, 2)).json(), assignedTask);
  const cleared = (await assign(null, 2)).json();
  assert.equal(cleared.status, 'open');
  assert.equal(cleared.version, 3);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON a.id=e.id
    WHERE a.action='orders.pick_task.assign' AND a.resource_id=$1`, [assignedTask.id])).rowCount, 2);
  assert.equal((await ownerPool.query("SELECT reservation_id FROM public.reservation_serial_units WHERE serial_unit_id='B-ACCEPTED' AND status='active'")).rowCount, 1);
  const racing = await submit('racing-order', { ...input, allowBackorder: true });
  const racingId = racing.json().orderId;
  assert.equal((await cancel(waiting, 'free-waiting')).statusCode, 200);
  const [reservation, cancellation] = await Promise.all([retry(racingId, 'race-reserve'), cancel(racingId, 'race-cancel')]);
  assert.equal(cancellation.statusCode, 200, cancellation.body);
  assert.ok([200,409].includes(reservation.statusCode), reservation.body);
  assert.equal((await retry(racingId, 'after-cancel')).statusCode, 409);
  assert.equal((await ownerPool.query('SELECT reserved_milli::int AS n FROM public.stock_balances WHERE product_id=$1', [apiProduct.id])).rows[0].n, 0);
  assert.equal((await ownerPool.query('SELECT sum(reserved_milli)::int AS n FROM public.lot_balances WHERE product_id=$1', [apiProduct.id])).rows[0].n, 0);
  assert.equal((await ownerPool.query("SELECT id FROM public.reservations WHERE product_id=$1 AND status='active'", [apiProduct.id])).rowCount, 0);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON a.id=e.id
    WHERE a.action='orders.cancel' AND a.resource_id=$1`, [result.orderId])).rowCount, 1);
  const scans = [{ locationId: bin.id, locationScanCode: 'BIN' }, { locationId: out.id, locationScanCode: 'OUT' }];
  const pick = (id, key, payload, headers = lead) => post('/api/v1/orders/' + id + '/pick', payload, { ...headers, 'idempotency-key': key });
  const lineFor = async id => (await ownerPool.query('SELECT id FROM public.order_lines WHERE order_id=$1', [id])).rows[0].id;
  const replacementId = replacement.json().orderId;
  const serialLine = await lineFor(replacementId);
  const serialBody = (unit, locationScans = scans) => ({ locationScans, lines: [{ lineId: serialLine, quantity: '1', serialNumbers: [unit] }] });
  assert.equal((await assign(leadId, 3)).json().status, 'assigned');
  assert.equal((await lookup(replacementId)).pickTask.assignedUserId,leadId);
  assert.equal((await lookup(serialOrder)).status,'cancelled');
  assert.equal((await pick(replacementId, 'wrong-user', serialBody('B-ACCEPTED'), admin)).json().code, 'PICK_TASK_ASSIGNED_TO_OTHER');
  assert.equal((await pick(replacementId, 'wrong-unit', serialBody('A-PENDING'))).json().code, 'PICK_SERIAL_NOT_RESERVED');
  assert.equal((await pick(replacementId, 'wrong-scan', serialBody('B-ACCEPTED', [scans[0], { ...scans[1], locationScanCode: 'BIN' }]))).json().code, 'LOCATION_SCAN_MISMATCH');
  const confirm = () => pick(replacementId, 'serial-pick', serialBody('B-ACCEPTED'));
  await ownerPool.query('UPDATE public.products SET unit_volume_cm3=50 WHERE id=$1', [serialProduct.id]);
  await ownerPool.query('UPDATE public.locations SET capacity_cm3=49 WHERE id=$1', [out.id]);
  const overflow = await confirm();
  assert.equal(overflow.json().code, 'LOCATION_CAPACITY_EXCEEDED', overflow.body);
  assert.equal((await ownerPool.query('SELECT id FROM public.pick_confirmations WHERE order_line_id=$1', [serialLine])).rowCount, 0);
  assert.equal((await ownerPool.query('SELECT id FROM public.inventory_movements WHERE destination_location_id=$1', [out.id])).rowCount, 0);
  assert.equal(await taskStatus(replacementId), 'assigned');
  assert.deepEqual((await ownerPool.query('SELECT on_hand_milli::int AS n,reserved_milli::int AS r FROM public.stock_balances WHERE product_id=$1',
    [serialProduct.id])).rows, [{ n: 2000, r: 1000 }]);
  await ownerPool.query('UPDATE public.locations SET capacity_cm3=50 WHERE id=$1', [out.id]);
  const picked = await confirm();
  assert.equal(picked.statusCode, 200, picked.body);
  await ownerPool.query('UPDATE public.locations SET capacity_cm3=NULL WHERE id=$1', [out.id]);
  assert.equal(picked.json().status, 'picked');
  assert.equal((await confirm()).headers['idempotency-replayed'], 'true');
  assert.equal((await pick(replacementId, 'serial-pick', serialBody('A-PENDING'))).json().code, 'IDEMPOTENCY_KEY_REUSED');
  assert.deepEqual((await ownerPool.query(`SELECT s.serial_unit_id,m.destination_location_id FROM public.pick_confirmation_serial_units s
    JOIN public.inventory_movements m ON s.tenant_id=m.tenant_id AND s.movement_id=m.id
    JOIN public.audit_log a ON a.resource_id=m.id AND a.action='inventory.pick.post' JOIN public.event_outbox e ON e.id=a.id`)).rows,
  [{ serial_unit_id: 'B-ACCEPTED', destination_location_id: out.id }]);
  const rejected = await cancel(replacement.json().orderId, 'picked-cancel');
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().code, 'ORDER_HAS_PICKED_STOCK');
  assert.equal(await taskStatus(replacementId), 'completed');
  assert.equal((await assign(null, 5)).json().code, 'PICK_TASK_CLOSED');
  const packagePost = (id, path, key, payload, headers = lead) => post('/api/v1/orders/' + id + path, payload,
    { ...headers, 'idempotency-key': key });
  const packSerial = (packageCode, key, unit = 'B-ACCEPTED') => packagePost(replacementId, '/packages', key,
    { packageCode, lines: serialBody(unit).lines });
  const dispatch = (id, key, packageIds, headers) => packagePost(id, '/ship', key, { packageIds }, headers);
  assert.equal((await packSerial('Box', 'wrong-serial-box', 'A-PENDING')).json().code, 'PACKAGE_SERIAL_NOT_AVAILABLE');
  const pickedView = await lookup(replacementId);
  assert.equal(pickedView.status,'picked');
  assert.equal(pickedView.lines[0].packable,'1');
  assert.deepEqual(pickedView.lines[0].pickSources,[]);
  assert.deepEqual(pickedView.lines[0].packableSerialNumbers,['B-ACCEPTED']);
  const box = await packSerial('Box', 'serial-box');
  assert.equal(box.statusCode, 201, box.body);
  const boxedView = await lookup(replacementId);
  assert.equal(boxedView.lines[0].packable,'0');
  assert.deepEqual(boxedView.lines[0].packableSerialNumbers,[]);
  assert.deepEqual(boxedView.packages[0].lines[0].serialNumbers,['B-ACCEPTED']);
  assert.equal((await packSerial('Box', 'serial-box')).headers['idempotency-replayed'], 'true');
  assert.equal((await packSerial('box', 'same-code')).json().code, 'PACKAGE_CODE_TAKEN');
  assert.equal((await packSerial('Next', 'too-many')).json().code, 'PACKED_QUANTITY_EXCEEDED');
  const voidBox = () => packagePost(replacementId, '/packages/' + box.json().id + '/void', 'void-serial', { reason: 'Damaged box' });
  const voided = await voidBox();
  assert.equal(voided.statusCode, 200, voided.body);
  assert.deepEqual((await lookup(replacementId)).lines[0].packableSerialNumbers,['B-ACCEPTED']);
  assert.equal((await voidBox()).headers['idempotency-replayed'], 'true');
  assert.equal((await dispatch(replacementId, 'void-ship', [box.json().id])).json().code, 'ORDER_PACKAGE_NOT_PACKED');
  const repacked = await packSerial('Next', 'repacked');
  assert.equal(repacked.statusCode, 201, repacked.body);
  const ids = [repacked.json().id];
  assert.equal((await dispatch(replacementId, 'wrong-site', ids, picker)).statusCode, 403);
  await ownerPool.query("UPDATE public.lots SET expiry_date=current_date-1 WHERE id='serial-stock'");
  const expired = await dispatch(replacementId, 'ship-one', ids);
  assert.equal(expired.json().code, 'LOT_EXPIRED', expired.body);
  assert.equal((await ownerPool.query('SELECT status FROM public.order_packages WHERE id=$1', ids)).rows[0].status, 'packed');
  assert.equal((await ownerPool.query('SELECT * FROM public.package_shipments')).rowCount, 0);
  await ownerPool.query("UPDATE public.lots SET expiry_date=current_date+30 WHERE id='serial-stock'");
  await assert.rejects(withPostgresTenantTransaction(runtimePool, tenantId, client =>
    client.query("UPDATE public.order_packages SET status='shipped',shipped_at=now() WHERE id=$1", ids)), { code: '42501' });
  const shippingAttempts = await Promise.all(['one','two'].map(key => dispatch(replacementId, 'ship-'+key, ids)));
  assert.deepEqual(shippingAttempts.map(r => r.statusCode).sort(), [200,409], shippingAttempts.map(r => r.body).join(' '));
  const shipped = shippingAttempts.find(r => r.statusCode === 200);
  assert.equal(shipped.json().status, 'shipped');
  const sentView = await lookup(replacementId);
  assert.equal(sentView.status,'shipped');
  assert.equal((await traceReport(app,lead,{serialNumber:'B-ACCEPTED'})).serial.state,'shipped');
  assert.equal(sentView.lines[0].reserved,'0');
  assert.deepEqual(sentView.packages.map(p=>p.status).sort(),['shipped','void']);
  assert.deepEqual(sentView.lines[0].returnLots[0].serialNumbers,['B-ACCEPTED']);
  assert.equal(sentView.lines[0].returnLots[0].returnable,'1');
  const repeat = await dispatch(replacementId, shippingAttempts[0] === shipped ? 'ship-one' : 'ship-two', ids);
  assert.equal(repeat.headers['idempotency-replayed'], 'true');
  assert.deepEqual(repeat.json(), shipped.json());
  assert.deepEqual((await ownerPool.query(`SELECT u.serial_unit_id,r.status FROM public.package_shipments s
    JOIN public.movement_serial_units u ON u.tenant_id=s.tenant_id AND u.movement_id=s.movement_id
    JOIN public.reservation_serial_units r ON r.tenant_id=u.tenant_id AND r.serial_unit_id=u.serial_unit_id AND r.status='fulfilled'
    JOIN public.audit_log a ON a.resource_id=s.movement_id AND a.action='inventory.shipment.post'
    JOIN public.event_outbox e ON e.id=a.id`)).rows, [{ serial_unit_id: 'B-ACCEPTED', status: 'fulfilled' }]);
  const receiving = await catalog.createLocation(context, { code: 'RET-IN', name: 'Returns', kind: 'receiving', warehouseId: 'east' });
  const receive = (key, changes = {}, headers = lead) => post('/api/v1/receipts', {
    sku: serialProduct.sku, locationId: receiving.id, locationScanCode: 'RET-IN', barcode: '4711100012345',
    quantity: '2', serialNumbers: ['IN-01','IN-02'], lotCode: 'incoming', expiryDate: '2035-02-28', ...changes,
  }, { ...headers, 'idempotency-key': key });
  assert.equal((await receive('denied-inbound', {}, picker)).statusCode, 403);
  assert.equal((await receive('bad-calendar', { expiryDate: '2035-02-29' })).json().code, 'INVALID_EXPIRY_DATE');
  const concurrentReceipts = await Promise.all([receive('incoming-stock'),receive('incoming-stock')]);
  for (const response of concurrentReceipts) assert.equal(response.statusCode, 201, response.body);
  assert.equal(concurrentReceipts.filter(r => r.headers['idempotency-replayed'] === 'true').length, 1);
  const inbound = concurrentReceipts[0].json();
  assert.equal(inbound.lotCode, 'INCOMING');
  assert.deepEqual(inbound, concurrentReceipts[1].json());
  assert.equal((await receive('incoming-stock', { lotCode: 'other' })).json().code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await receive('changed-expiry', { expiryDate: '2035-03-01' })).json().code, 'LOT_EXPIRY_CONFLICT');
  assert.equal((await receive('reuse-serial', { lotCode: 'rolled-back', serialNumbers: ['IN-03','in-02'] })).json().code, 'SERIAL_ALREADY_REGISTERED');
  assert.equal((await ownerPool.query("SELECT id FROM public.serial_units WHERE serial_key='IN-03'")).rowCount, 0);
  assert.equal((await ownerPool.query("SELECT id FROM public.lots WHERE lot_code='ROLLED-BACK'")).rowCount, 0);
  assert.deepEqual((await ownerPool.query(`SELECT b.on_hand_milli::int AS stock,q.pending_milli::int AS pending,count(*)::int AS units
    FROM public.lot_balances b JOIN public.quality_inspections q ON q.lot_id=b.lot_id AND q.receipt_location_id=b.location_id
    JOIN public.quality_inspection_serial_units u ON u.quality_inspection_id=q.id AND u.status='pending'
    JOIN public.audit_log a ON a.resource_id=q.inventory_movement_id AND a.action='inventory.receipt.post'
    JOIN public.event_outbox e ON e.id=a.id WHERE q.id=$1 GROUP BY b.on_hand_milli,q.pending_milli`,
  [inbound.qualityInspectionId])).rows, [{ stock: 2000, pending: 2000, units: 2 }]);
  const returnBody = { lineId: serialLine, lotId: 'serial-stock', locationId: receiving.id, locationScanCode: 'RET-IN',
    quantity: '1', reason: 'Unwanted item', serialNumbers: ['B-ACCEPTED'], barcode: '4711100012345' };
  const returnSerial = (key, changes = {}, headers = lead) => packagePost(replacementId, '/returns', key, { ...returnBody, ...changes }, headers);
  assert.equal((await returnSerial('not-authorized', {}, picker)).statusCode, 403);
  assert.equal((await returnSerial('wrong-return-code', { barcode: 'wrong' })).json().code, 'BARCODE_MISMATCH');
  assert.equal((await returnSerial('wrong-bin', { locationScanCode: 'OUT' })).json().code, 'LOCATION_SCAN_MISMATCH');
  assert.equal((await returnSerial('wrong-item', { serialNumbers: ['A-PENDING'] })).json().code, 'SERIAL_NOT_RETURNABLE');
  const returns = await Promise.all(['return-one','return-two'].map(key => returnSerial(key)));
  assert.deepEqual(returns.map(r => r.statusCode).sort(), [201,409], returns.map(r => r.body).join(' '));
  assert.equal(returns.find(r => r.statusCode === 409).json().code, 'NO_RETURNABLE_SHIPMENT');
  const accepted = returns.find(r => r.statusCode === 201);
  const returnKey = returns[0] === accepted ? 'return-one' : 'return-two';
  const replayReturn = await returnSerial(returnKey);
  assert.equal(replayReturn.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replayReturn.json(), accepted.json());
  assert.equal((await returnSerial(returnKey, { reason: 'Changed reason' })).json().code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(accepted.json().returnableRemaining, '0');
  const returnedLot = (await lookup(replacementId)).lines[0].returnLots[0];
  assert.equal(returnedLot.returned,'1');
  assert.equal(returnedLot.returnable,'0');
  assert.deepEqual(returnedLot.serialNumbers,[]);
  assert.deepEqual((await ownerPool.query(`SELECT q.pending_milli::int AS pending, u.serial_unit_id, u.status, b.on_hand_milli::int AS stock
    FROM public.customer_return_receipts r JOIN public.quality_inspections q ON q.id=r.quality_inspection_id
    JOIN public.quality_inspection_serial_units u ON u.quality_inspection_id=q.id
    JOIN public.lot_balances b ON b.location_id=r.receiving_location_id AND b.lot_id=r.lot_id
    JOIN public.audit_log a ON a.resource_id=r.id AND a.action='orders.return.receive'
    JOIN public.event_outbox e ON e.id=a.id WHERE r.id=$1`, [accepted.json().returnId])).rows,
  [{ pending: 1000, serial_unit_id: 'B-ACCEPTED', status: 'pending', stock: 1000 }]);
  await verifySerialHistory(app,lead,admin,picker,accepted.json().orderNumber);
  await verifyQuality({ app, post, lead, picker, catalog, context, ownerPool, inbound, receiving, bin, receive,
    returnInspection: accepted.json().qualityInspectionId });
  const afterPutaway = await submit('after-putaway',serialInput('3'));
  assert.equal(afterPutaway.statusCode,201,afterPutaway.body);
  assert.equal(afterPutaway.json().backorders[0].quantity,'1');
  assert.deepEqual((await ownerPool.query(`SELECT s.serial_number FROM public.reservation_serial_units u
    JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
    JOIN public.reservations r ON r.tenant_id=u.tenant_id AND r.id=u.reservation_id
    JOIN public.order_lines l ON l.tenant_id=r.tenant_id AND l.id=r.order_line_id
    WHERE u.status='active' AND l.order_id=$1 ORDER BY s.serial_number`,[afterPutaway.json().orderId])).rows,
    [{ serial_number: 'IN-01' }, { serial_number: 'IN-02' }]);
  for (const policy of ['fifo','lifo']) {
    const product = await catalog.createProduct(context, { sku: 'ROT-' + policy.toUpperCase(), name: policy,
      category: 'Tests', uom: 'pcs', rotationPolicy: policy, reorderPoint: '0', salePrice: '19.99', taxRateBps: 1900, taxProfile: { jurisdiction: 'DE', source: 'Test rule', version: 'A' } });
    await seed(product, policy + '-old', 30, 1000, 3);
    await seed(product, policy + '-new', 20, 1000, 1);
    const response = await submit('rotation-' + policy, { ...input, lines: [{ sku: product.sku, quantity: '1' }] });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().reservations[0].lotCode, policy === 'fifo' ? 'fifo-old' : 'lifo-new');
    const id = response.json().orderId;
    const lineId = await lineFor(id);
    const half = { lines: [{ lineId, quantity: '0.5' }], locationScans: scans };
    const first = await pick(id, policy + '-first', half);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().status, 'partially_picked');
    assert.equal(await taskStatus(id), 'in_progress');
    assert.equal((await assign(actorId, 3, admin, id)).json().status, 'in_progress');
    const last = await Promise.all(['a','b'].map(key => pick(id, policy + '-last-' + key, { locationScans: scans }, admin)));
    assert.deepEqual(last.map(r => r.statusCode).sort(), [200,409], last.map(r => r.body).join(' '));
    assert.equal(await taskStatus(id), 'completed');
    for (const table of ['stock_balances','lot_balances']) {
      assert.deepEqual((await ownerPool.query(`SELECT on_hand_milli::int AS n,reserved_milli::int AS r FROM public.${table}
        WHERE product_id=$1 AND location_id=$2`, [product.id,out.id])).rows, [{ n: 1000, r: 1000 }]);
    }
    const packQuantity = (packageCode, quantity) => packagePost(id, '/packages', policy+'-box-'+packageCode,
      { packageCode, lines: [{ lineId, quantity }] });
    const boxes = await Promise.all([packQuantity('A','0.25'), packQuantity('B','0.75')]);
    for (const response of boxes) assert.equal(response.statusCode, 201, response.body);
    const [a,b] = boxes.map(r => r.json().id);
    assert.equal((await dispatch(id, policy+'-mixed', [a,...ids])).statusCode, 404);
    if (policy === 'fifo') {
      const partialShip = await dispatch(id, policy+'-partial', [a]);
      assert.equal(partialShip.json().status, 'partially_shipped', partialShip.body);
      assert.equal(partialShip.json().shippedAt, null);
      const partialReturn = quantity => packagePost(id, '/returns', 'partial-return', { lineId, lotId: 'fifo-old',
        locationId: receiving.id, locationScanCode: 'RET-IN', quantity, reason: 'Wrong size' });
      assert.equal((await partialReturn('0.5')).json().code, 'RETURN_QUANTITY_EXCEEDED');
      const received = await partialReturn('0.1');
      assert.equal(received.json().returnableRemaining, '0.15', received.body);
      const partialView = await lookup(id);
      assert.equal(partialView.status,'partially_shipped');
      assert.deepEqual(partialView.lines[0].taxProfile, { jurisdiction: 'DE', source: 'Test rule', version: 'A' });
      assert.equal(partialView.lines[0].shippable,'0.75');
      assert.equal(partialView.lines[0].reserved,'0.75');
      assert.equal(partialView.lines[0].packable,'0');
      assert.equal(partialView.lines[0].returnLots[0].returnable,'0.15');
      const { orderPricing } = await import('../apps/web/src/order-pricing.ts');
      assert.equal(orderPricing(partialView,'shipped').total.grossMinor,595);
      assert.equal(orderPricing(partialView,'retained').total.grossMinor,357);
      assert.equal(orderPricing(partialView,'returned').total.grossMinor,238);
      const day = new Date().toISOString().slice(0,10);
      const csv = await app.inject({ method:'GET', headers:lead, url:'/api/v1/reports/sales/export?from='+day+'&to='+day });
      assert.equal(csv.statusCode,200,csv.body);
      const sale = csv.body.split('\r\n').find(row=>row.includes(partialView.orderNumber));
      assert.ok(sale?.includes('"0","0.25","0.1","0.15","EUR","1999","1900","DE","Test rule","A"'),csv.body);
      assert.ok(sale.endsWith('"estimate","300","57","357"'));
      const journalUrl='/api/v1/reports/sales/journal?from='+day+'&to='+day+'&warehouseId=';
      assert.equal((await app.inject({method:'GET',headers:lead,url:journalUrl+'west'})).statusCode,403);
      const draft=await app.inject({method:'GET',headers:lead,url:journalUrl+'east'});
      assert.equal(draft.statusCode,200,draft.body);
      assert.equal(draft.headers['cache-control'],'no-store');
      const entries=draft.json().entries.filter(entry=>entry.order===partialView.orderNumber);
      assert.deepEqual(entries.map(e=>[e.kind,e.postings[0].minor]),[['dispatch','595'],['return','238']]);
      assert.equal((await dispatch(id, policy+'-again', [a])).json().code, 'ORDER_PACKAGE_NOT_PACKED');
      assert.equal((await dispatch(id, policy+'-finish', [b])).json().status, 'shipped');
    } else {
      // Force a late failure after the first package has already been processed.
      await ownerPool.query(`UPDATE public.stock_balances SET reserved_milli=750
        WHERE product_id=$1 AND location_id=$2`, [product.id,out.id]);
      const failedBatch = await dispatch(id, policy+'-both', [b,a]);
      assert.equal(failedBatch.json().code, 'STOCK_CONFLICT', failedBatch.body);
      assert.deepEqual((await ownerPool.query('SELECT status FROM public.order_packages WHERE order_id=$1', [id])).rows,
        [{ status: 'packed' }, { status: 'packed' }]);
      assert.equal((await ownerPool.query("SELECT id FROM public.inventory_movements WHERE kind='shipment' AND product_id=$1",
        [product.id])).rowCount, 0);
      await ownerPool.query(`UPDATE public.stock_balances SET reserved_milli=1000
        WHERE product_id=$1 AND location_id=$2`, [product.id,out.id]);
      const both = await dispatch(id, policy+'-both', [b,a]);
      assert.deepEqual(both.json().packageCodes, ['B','A'], both.body);
      assert.equal(both.json().status, 'shipped');
    }
    for (const table of ['stock_balances','lot_balances']) {
      assert.deepEqual((await ownerPool.query(`SELECT on_hand_milli::int AS n,reserved_milli::int AS r FROM public.${table}
        WHERE product_id=$1 AND location_id=$2`, [product.id,out.id])).rows, [{ n: 0, r: 0 }]);
    }
  }
  await verifyTransfers({ app, post, catalog, context, lead, admin, receiving, bin, out, ownerPool, serialProduct, receive });
  await verifyCounts({ app,post,ownerPool,context,lead,picker,bin,serialProduct });
  await verifyProcurement({ app,post,ownerPool,runtimePool,context,lead,picker,admin,receiving,serialProduct,catalog,procurement });
  const reconciliation = await post('/api/v1/admin/inventory/projections/rebuild',{},admin);
  assert.equal(reconciliation.json().safe,true,reconciliation.body);
  assert.deepEqual(reconciliation.json().mismatchesBefore,{aggregate:0,lot:0});
  await verifyTraceBoundaries({app,post,admin,lead,picker,ownerPool,runtimePool,context,catalog,receiving,bin});
  await withPostgresTenantTransaction(runtimePool, 'tenant-b', async client => {
    for (const table of ['inventory_idempotency','reservations','order_pick_tasks','reservation_serial_units',
      'quality_inspections','quality_inspection_serial_units','pick_confirmations','pick_confirmation_serial_units',
      'order_packages','order_package_allocations','order_package_serial_units','package_shipments','customer_return_receipts',
      'putaway_tasks','putaway_task_serial_units','quality_rejection_dispositions','cycle_count_adjustments','cycle_count_decisions',
      'suppliers','product_suppliers','purchase_orders','purchase_order_lines','purchase_receipt_lines','purchase_order_discrepancies','advance_shipment_notices','advance_shipment_notice_lines','background_jobs','dashboard_layout_state','dashboard_layout_revisions','tenant_modules','connector_staging_commits','connector_runs','connector_staging_batches','connector_staging_rows','workflow_runs','workflow_step_runs','workflow_approvals','workflow_notifications','workflow_definitions','workflow_definition_versions']) {
      assert.deepEqual((await client.query('SELECT tenant_id FROM public.' + table)).rows, []);
    }
  });
}

async function verifyQuality({ app, post, lead, picker, catalog, context, ownerPool, inbound, receiving, bin, receive, returnInspection }) {
  const quarantine = await catalog.createLocation(context, { code: 'HOLD', name: 'Quarantine', kind: 'quarantine', warehouseId: 'east' });
  const list = async (path, headers = lead) => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/'+path, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const submit = (path, payload, key, headers = lead) => post('/api/v1/'+path, payload, { ...headers, 'idempotency-key': key });
  const inspect = (id, payload, key, headers) => submit('quality-inspections/'+id+'/inspect',
    { sourceLocationScanCode: 'RET-IN', reason: 'Reviewed receipt', ...payload }, key, headers);
  const taskFor = async (id, serial) => (await list('putaway-tasks')).find(t => t.qualityInspectionId === id && t.serialNumbers.includes(serial));
  const complete = (task, unit, key, target = bin) => submit('putaway-tasks/'+task.id+'/complete',
    { destinationLocationId: target.id, locationScanCode: target.code, sourceLocationScanCode: 'RET-IN', quantity: '1', serialNumbers: [unit] }, key);
  const id = inbound.qualityInspectionId;
  assert.equal((await list('quality-inspections')).find(q => q.id === id).pending, '2');
  assert.deepEqual(await list('quality-inspections',picker), []);
  const split = { acceptedQuantity: '1', heldQuantity: '1', rejectedQuantity: '0',
    acceptedSerialNumbers: ['IN-01'], heldSerialNumbers: ['IN-02'], quarantineLocationId: quarantine.id, locationScanCode: 'HOLD' };
  assert.equal((await inspect(id,split,'denied-qc',picker)).statusCode,403);
  assert.equal((await inspect(id,{ ...split, heldSerialNumbers: ['IN-01'] },'duplicate-qc')).json().code,'SERIAL_QUALITY_EVIDENCE_MISMATCH');
  assert.equal((await inspect(id,{ ...split, locationScanCode: 'BIN' },'wrong-scan-qc')).json().code,'LOCATION_SCAN_MISMATCH');
  const decisions = await Promise.all(['qc-submit-a','qc-submit-b'].map(key => inspect(id,split,key)));
  assert.deepEqual(decisions.map(r => r.statusCode).sort(),[201,409],decisions.map(r => r.body).join(' '));
  assert.equal(decisions.find(r => r.statusCode === 201).json().status,'held');
  assert.equal((await inspect(id,split,decisions[0].statusCode === 201 ? 'qc-submit-a' : 'qc-submit-b')).headers['idempotency-replayed'],'true');
  assert.deepEqual(await list('putaway-tasks',picker),[]);
  const task = await taskFor(id,'IN-01');
  assert.equal(task.suggestionType,'same_sku');
  assert.equal((await complete(task,'IN-02','wrong-serial-task')).json().code,'PUTAWAY_SERIAL_NOT_IN_TASK');
  const released = await submit('quality-inspections/'+id+'/release',{ acceptedQuantity:'1', rejectedQuantity:'0',
    acceptedSerialNumbers:['IN-02'], receivingLocationId:receiving.id, sourceLocationScanCode:'HOLD', locationScanCode:'RET-IN',
    reason:'Approved after review' },'release-qc');
  assert.equal(released.statusCode,201,released.body);
  assert.equal(released.json().accepted,'2');
  const second = await taskFor(id,'IN-02');
  assert.notEqual(task.id,second.id);
  const small = await catalog.createLocation(context, { code: 'SMALL', name: 'Small bin', kind: 'storage', warehouseId: 'east', capacityCm3: 49 });
  const tooSmall = await complete(task,'IN-01','putaway-overflow',small);
  assert.equal(tooSmall.json().code,'LOCATION_CAPACITY_EXCEEDED',tooSmall.body);
  assert.equal((await taskFor(id,'IN-01')).remaining,'1');
  assert.equal((await ownerPool.query('SELECT * FROM public.stock_balances WHERE location_id=$1',[small.id])).rowCount,0);
  const race = await Promise.all(['putaway-a','putaway-b'].map(key => complete(task,'IN-01',key)));
  assert.deepEqual(race.map(r => r.statusCode).sort(),[201,409],race.map(r => r.body).join(' '));
  assert.equal((await complete(second,'IN-02','second-task')).json().task.status,'completed');
  const rejection = await inspect(returnInspection,{ acceptedQuantity:'0',heldQuantity:'0',rejectedQuantity:'1',
    rejectedSerialNumbers:['B-ACCEPTED'],quarantineLocationId:quarantine.id,locationScanCode:'HOLD' },'qc-reject');
  assert.equal(rejection.statusCode,201,rejection.body);
  assert.ok(rejection.json().orderNumber);
  const scrap = (unit,key) => submit('quality-inspections/'+returnInspection+'/dispose-rejected',
    { sourceLocationScanCode:'HOLD',quantity:'1',serialNumbers:[unit],reason:'Beyond repair' },key);
  assert.equal((await scrap('IN-01','wrong-scrap')).json().code,'SERIAL_QUALITY_EVIDENCE_MISMATCH');
  const disposal = await scrap('B-ACCEPTED','dispose-one');
  assert.equal(disposal.statusCode,201,disposal.body);
  assert.equal(disposal.json().rejectedRemaining,'0');
  assert.equal(disposal.json().serialUnits[0].status,'disposed');
  assert.equal((await scrap('B-ACCEPTED','dispose-two')).json().code,'QUALITY_REJECTION_ALREADY_DISPOSED');
  const expired = await receive('expired-receipt',{ quantity:'2',serialNumbers:['OLD-A','OLD-B'],lotCode:'OLD',expiryDate:'2000-01-01' });
  const oldId = expired.json().qualityInspectionId;
  const old = await inspect(oldId,{ acceptedQuantity:'2',heldQuantity:'0',rejectedQuantity:'0',acceptedSerialNumbers:['OLD-A','OLD-B'] },'inspect-expired');
  assert.equal(old.statusCode,201,old.body);
  const expiredTask = await taskFor(oldId,'OLD-A');
  assert.equal(expiredTask.suggestedDestinationId,quarantine.id);
  assert.equal((await complete(expiredTask,'OLD-A','expired-wrong')).json().code,'EXPIRED_PUTAWAY_REQUIRES_QUARANTINE');
  const part = await complete(expiredTask,'OLD-A','expired-part',quarantine);
  assert.equal(part.json().task.remaining,'1');
  assert.deepEqual(part.json().task.serialNumbers,['OLD-B']);
  assert.equal((await complete(expiredTask,'OLD-B','expired-rest',quarantine)).json().task.status,'completed');
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.id=a.id
    WHERE a.action='inventory.putaway.complete' AND a.resource_id=$1`,[expiredTask.id])).rowCount,2);
}

async function verifyTransfers({ app, post, catalog, context, lead, admin, receiving, bin, out, ownerPool, serialProduct, receive }) {
  const west = await catalog.createLocation(context,{ code: 'W-BIN', name: 'West bin', warehouseId: 'west', kind: 'storage' });
  const small = await catalog.createLocation(context,{ code: 'E-TINY', name: 'Tiny', warehouseId: 'east', kind: 'storage', capacityCm3: 15 });
  const transfer = (key, sku, source, target, quantity, options = {}, headers = lead) => post('/api/v1/transfers',{
    sku, sourceLocationId: source.id, sourceLocationScanCode: source.code, destinationLocationId: target.id,
    locationScanCode: target.code, quantity, ...options,
  },{ ...headers, 'idempotency-key': key });
  const inspect = (id, acceptedQuantity, options = {}) => post('/api/v1/quality-inspections/'+id+'/inspect',{
    acceptedQuantity, heldQuantity:'0', rejectedQuantity:'0', sourceLocationScanCode:receiving.code, reason:'Transfer review', ...options,
  },{ ...lead, 'idempotency-key':'approve-'+id });
  const tasks = async () => (await app.inject({ method:'GET', url:'/api/v1/putaway-tasks', headers:lead })).json();
  const serial = (key, unit, source, target, auth = lead) =>
    transfer(key,serialProduct.sku,source,target,'1',{ serialNumbers:[unit] },auth);
  assert.equal((await serial('reserved-transfer','IN-01',bin,small)).json().code,'SERIAL_RESERVED');
  assert.equal((await serial('blocked-shipping','IN-01',bin,out)).json().code,'SERIAL_SHIPPING_TRANSFER_BLOCKED');
  const fresh = await receive('transfer-receipt',{ serialNumbers:['TR-A','TR-B'],lotCode:'TR-SERIAL' });
  assert.equal(fresh.statusCode,201,fresh.body);
  const review = fresh.json().qualityInspectionId;
  assert.equal((await serial('uninspected-transfer','TR-A',receiving,bin)).json().code,'SERIAL_QUALITY_NOT_ACCEPTED');
  const passed = await inspect(review,'2',{acceptedSerialNumbers:['TR-A','TR-B']});
  assert.equal(passed.statusCode,201,passed.body);
  assert.equal((await serial('wrong-site-transfer','TR-A',receiving,west,admin)).json().code,'CROSS_WAREHOUSE_TRANSFER_FROM_RECEIVING');
  assert.equal((await serial('small-serial','TR-A',receiving,small)).json().code,'LOCATION_CAPACITY_EXCEEDED');
  const manual = await serial('manual-transfer','TR-A',receiving,bin);
  assert.equal(manual.statusCode,201,manual.body);
  assert.equal((await serial('manual-transfer','TR-A',receiving,bin)).headers['idempotency-replayed'],'true');
  assert.equal((await serial('manual-transfer','TR-B',receiving,bin)).json().code,'IDEMPOTENCY_KEY_REUSED');
  const task = (await tasks()).find(t => t.qualityInspectionId===review);
  assert.deepEqual(task.serialNumbers,['TR-B']);
  assert.equal(task.remaining,'1');
  const competing = await Promise.all([
    serial('compete-transfer','TR-B',receiving,bin),
    post('/api/v1/putaway-tasks/'+task.id+'/complete',{
      destinationLocationId:bin.id,sourceLocationScanCode:receiving.code,locationScanCode:bin.code,quantity:'1',serialNumbers:['TR-B'],
    },{ ...lead,'idempotency-key':'compete-task' }),
  ]);
  assert.deepEqual(competing.map(r => r.statusCode).sort(),[201,409],competing.map(r => r.body).join(' '));
  assert.equal((await tasks()).find(t => t.id===task.id).status,'completed');
  assert.equal((await ownerPool.query(`SELECT m.id FROM public.inventory_movements m
    JOIN public.movement_serial_units u ON u.tenant_id=m.tenant_id AND u.movement_id=m.id
    JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
    WHERE m.tenant_id=$1 AND s.serial_key='TR-B' AND m.kind='transfer'`,[context.tenantId])).rowCount,1);
  assert.equal((await serial('west-denied','TR-A',bin,west)).statusCode,403);
  const crossed = await serial('west-authorized','TR-A',bin,west,admin);
  assert.equal(crossed.statusCode,201,crossed.body);
  assert.equal(crossed.json().destinationWarehouseCode,'W');
  const restricted = await traceReport(app,lead,{serialNumber:'TR-A'});
  assert.equal(restricted.serial.state,'outside_scope');
  assert.equal(restricted.serial.currentWarehouseCode,null);
  assert.equal(restricted.serial.latestMovementAt,null);
  assert.ok(restricted.events.every(event=>event.destinationWarehouseCode!=='W'));
  const completeTrace = await traceReport(app,admin,{serialNumber:'TR-A'});
  assert.equal(completeTrace.serial.currentWarehouseCode,'W');
  assert.equal(completeTrace.totalEvents,restricted.totalEvents+1);
  assert.equal(completeTrace.events[0].sourceLocationCode,'BIN');
  assert.equal((await serial('west-authorized','TR-A',bin,west)).statusCode,403);
  assert.equal((await serial('serial-moved','TR-A',bin,west,admin)).json().code,'SERIAL_LOCATION_CONFLICT');

  for (const policy of ['fefo','fifo','lifo']) {
    const sku = 'MOVE-'+policy.toUpperCase();
    const product = await catalog.createProduct(context,{ sku,name:sku,category:'Transfer',uom:'pcs',
      unitVolumeCm3:10,rotationPolicy:policy,reorderPoint:'0' });
    const inbound = async (lotCode,expiryDate) => {
      const result = await post('/api/v1/receipts',{ sku,locationId:receiving.id,locationScanCode:receiving.code,
        quantity:'1',lotCode,expiryDate },{ ...lead,'idempotency-key':'receive-'+lotCode });
      assert.equal(result.statusCode,201,result.body);
      return result.json().qualityInspectionId;
    };
    const first = await inbound(sku+'-A','2099-12-31');
    const second = await inbound(sku+'-B','2098-01-01');
    assert.equal((await inspect(first,'1')).statusCode,201);
    assert.equal((await transfer('pending-'+sku,sku,receiving,bin,'2')).json().code,'INSUFFICIENT_AVAILABLE_STOCK');
    assert.equal((await inspect(second,'1')).statusCode,201);
    const overflow = await transfer('capacity-'+sku,sku,receiving,small,'2');
    assert.equal(overflow.json().code,'LOCATION_CAPACITY_EXCEEDED',overflow.body);
    assert.equal((await ownerPool.query('SELECT id FROM public.inventory_movements WHERE product_id=$1 AND kind=$2',[product.id,'transfer'])).rowCount,0);
    assert.equal((await tasks()).filter(t => t.sku===sku && t.remaining==='1').length,2);
    const concurrent = await Promise.all(['-a','-b'].map(suffix => transfer('move-'+sku+suffix,sku,receiving,bin,'1.5')));
    assert.deepEqual(concurrent.map(r => r.statusCode).sort(),[201,409],concurrent.map(r => r.body).join(' '));
    const result = concurrent.find(r => r.statusCode===201).json();
    assert.equal(new Set(result.movementIds).size,2);
    assert.deepEqual(result.lots.map(l => [l.lotCode,l.quantity]),[[sku+(policy==='fifo'?'-A':'-B'),'1'],[sku+(policy==='fifo'?'-B':'-A'),'0.5']]);
    assert.deepEqual((await tasks()).filter(t => t.sku===sku).map(t => t.remaining).sort(),['0','0.5']);
    assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.id=a.id
      WHERE a.action='inventory.transfer.post' AND a.resource_id=$1`,[result.movementId])).rowCount,1);
  }
}

async function verifyCounts({ app,post,ownerPool,context,lead,picker,bin,serialProduct }) {
  const tenant = context.tenantId;
  const balance = async (lot,location=bin.id) => (await ownerPool.query(
    'SELECT version,on_hand_milli::int AS amount FROM public.lot_balances WHERE tenant_id=$1 AND lot_id=$2 AND location_id=$3',
    [tenant,lot,location])).rows[0];
  const submit = (body,key,headers=lead) => post('/api/v1/counts',{ locationId:bin.id,locationScanCode:bin.code,
    reason:'Physical count',...body },{ ...headers,'idempotency-key':key });
  const decide = (id,key,body={decision:'approved'},headers=lead) => post('/api/v1/cycle-count-adjustments/'+id+'/decision',body,
    { ...headers,'idempotency-key':key });
  const list = headers => app.inject({method:'GET',url:'/api/v1/cycle-count-adjustments',headers});
  const lot = async code => (await ownerPool.query('SELECT id FROM public.lots WHERE tenant_id=$1 AND lot_code=$2',[tenant,code])).rows[0].id;
  const lotId = await lot('MOVE-FIFO-A');
  const current = await balance(lotId);
  const input = { sku:'MOVE-FIFO',lotId,countedQuantity:'1',expectedBalanceVersion:current.version };
  assert.equal((await submit(input,'count-denied',picker)).statusCode,403);
  assert.equal((await submit({...input,locationScanCode:'WRONG'},'count-wrong-scan')).json().code,'LOCATION_SCAN_MISMATCH');
  const same = await submit(input,'count-unchanged');
  assert.equal(same.statusCode,201,same.body);
  assert.equal(same.json().status,'no_change');
  assert.equal((await decide(same.json().countId,'approve-unchanged')).json().code,'CYCLE_COUNT_ALREADY_DECIDED');
  const gain = await submit({...input,countedQuantity:'1.5'},'count-gain');
  const competing = await submit({...input,countedQuantity:'0.25'},'count-competitor');
  assert.equal(gain.json().variance,'0.5',gain.body);
  assert.equal((await balance(lotId)).amount,1000);
  assert.deepEqual((await list(picker)).json(),[]);
  assert.equal((await decide(gain.json().countId,'denied-approval',undefined,picker)).statusCode,403);
  const approvals = await Promise.all(['approve-a','approve-b'].map(key=>decide(gain.json().countId,key)));
  assert.deepEqual(approvals.map(r=>r.statusCode).sort(),[200,409],approvals.map(r=>r.body).join(' '));
  const approved = approvals.find(r=>r.statusCode===200);
  assert.equal(approved.json().movementIds.length,1);
  assert.equal((await decide(gain.json().countId,approvals[0]===approved?'approve-a':'approve-b')).headers['idempotency-replayed'],'true');
  assert.equal((await balance(lotId)).amount,1500);
  assert.equal((await submit(input,'count-stale')).json().code,'CYCLE_COUNT_STALE');
  assert.equal((await decide(competing.json().countId,'approve-stale')).json().code,'CYCLE_COUNT_STALE');
  assert.equal((await decide(competing.json().countId,'reject-no-reason',{decision:'rejected'})).statusCode,400);
  const rejected = await decide(competing.json().countId,'reject-stale',{decision:'rejected',reason:'Recount required'});
  assert.equal(rejected.json().status,'rejected',rejected.body);
  assert.equal((await balance(lotId)).amount,1500);
  const serialCount = async (lotId,serialNumbers,key,location=bin) => submit({
    sku:serialProduct.sku,lotId,locationId:location.id,locationScanCode:location.code,serialNumbers,
    countedQuantity:String(serialNumbers.length),expectedBalanceVersion:(await balance(lotId,location.id)).version,
  },key);
  const reserved = await lot('INCOMING');
  assert.equal((await serialCount(reserved,[],'count-below-reserved')).json().code,'COUNT_BELOW_RESERVED');
  assert.equal((await serialCount(reserved,['IN-01','SWAP'],'count-swap-reserved')).json().code,'SERIAL_RESERVED');
  const hold = (await ownerPool.query("SELECT id,code FROM public.locations WHERE tenant_id=$1 AND code='HOLD'",[tenant])).rows[0];
  assert.equal((await serialCount('serial-stock',['B-ACCEPTED'],'count-disposed',hold)).json().code,'SERIAL_LOCATION_CONFLICT');
  const serialLot = await lot('TR-SERIAL');
  const change = await serialCount(serialLot,['FOUND'],'count-replace');
  assert.equal(change.json().variance,'0',change.body);
  assert.equal(change.json().status,'pending_review');
  assert.deepEqual(change.json().missingSerialNumbers,['TR-B']);
  assert.deepEqual(change.json().gainedSerialNumbers,['FOUND']);
  const swap = await decide(change.json().countId,'approve-swap');
  assert.equal(swap.statusCode,200,swap.body);
  assert.equal(swap.json().movementIds.length,2);
  assert.equal((await balance(serialLot)).amount,1000);
  const recover = await serialCount(serialLot,['TR-B','FOUND'],'count-recover');
  const restored = await decide(recover.json().countId,'approve-recovery');
  assert.equal(restored.statusCode,200,restored.body);
  assert.deepEqual(restored.json().gainedSerialNumbers,['TR-B']);
  assert.equal((await balance(serialLot)).amount,2000);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.id=a.id
    WHERE a.action='inventory.count.post' AND a.resource_id=ANY($1::text[])`,[swap.json().movementIds])).rowCount,2);
  const history = await list(lead);
  assert.equal(history.json().find(c=>c.id===swap.json().id).status,'approved');
}

async function verifyProcurement({ app,post,ownerPool,runtimePool,context,lead,picker,admin,receiving,serialProduct,catalog,procurement }) {
  const headers = (key,actor=lead) => ({ ...actor,'idempotency-key':key });
  const supplier = (key,actor=admin) => post('/api/v1/suppliers',{ name:'  Northern   Goods ', email:'Sales@Example.org' },headers(key,actor));
  assert.equal((await supplier('supplier-denied',lead)).statusCode,403);
  const created = await supplier('new-supplier');
  assert.equal(created.statusCode,201,created.body);
  const supplierId = created.json().id;
  assert.equal(created.json().email,'sales@example.org');
  assert.equal((await supplier('new-supplier')).headers['idempotency-replayed'],'true');
  assert.equal((await supplier('supplier-duplicate')).json().code,'SUPPLIER_ALREADY_EXISTS');
  const get = async (path,actor) => (await app.inject({method:'GET',url:'/api/v1/'+path,headers:actor})).json();
  assert.equal((await get('suppliers',picker)).find(s=>s.id===supplierId).email,null);
  const offersPath = 'products/'+serialProduct.id+'/suppliers';
  const saveOffers = (expectedVersion,suppliers,actor=admin,id=serialProduct.id) => app.inject({
    method:'PUT',url:'/api/v1/products/'+id+'/suppliers',headers:actor,payload:{expectedVersion,suppliers},
  });
  const offer = { supplierId,supplierSku:'VENDOR-123',unitCost:'4.99',orderMultiple:'2',minimumOrderQuantity:'2',
    preferred:true,leadTimeDays:4 };
  assert.equal((await saveOffers(serialProduct.version,[offer],lead)).statusCode,403);
  assert.equal((await app.inject({method:'GET',url:'/api/v1/'+offersPath,headers:picker})).statusCode,403);
  const first = await saveOffers(serialProduct.version,[offer]);
  assert.equal(first.statusCode,200,first.body);
  const offerVersion = first.json().productVersion;
  assert.equal(offerVersion,serialProduct.version+1);
  assert.equal(first.json().suppliers[0].unitCost,'4.99');
  assert.equal(first.json().suppliers[0].currencyCode,'EUR');
  assert.deepEqual(await get(offersPath,lead),first.json().suppliers);
  assert.deepEqual((await saveOffers(offerVersion,[offer])).json(),first.json());
  const secondProduct = await catalog.createProduct(context,{sku:'OTHER-OFFER',name:'Other product',category:'Tests',uom:'pcs',reorderPoint:'0'});
  const conflict = await saveOffers(secondProduct.version,[offer],admin,secondProduct.id);
  assert.equal(conflict.json().code,'SUPPLIER_SKU_ALREADY_LINKED',conflict.body);
  const alternative = await saveOffers(secondProduct.version,[{...offer,supplierSku:'OTHER-456'}],admin,secondProduct.id);
  assert.equal(alternative.statusCode,200,alternative.body);
  const alternateSupplier = await post('/api/v1/suppliers',{name:'Alternate supplier'},headers('offer-alt-vendor',admin));
  assert.equal(alternateSupplier.statusCode,201,alternateSupplier.body);
  const partner = {supplierId:alternateSupplier.json().id,supplierSku:'YEN-01',currencyCode:'JPY',unitCost:'800',preferred:true};
  const version = alternative.json().productVersion;
  const retained = {...offer,supplierSku:'OTHER-456'};
  assert.equal((await saveOffers(version,[retained,partner],admin,secondProduct.id)).json().code,'MULTIPLE_PREFERRED_SUPPLIERS');
  const switched = await saveOffers(version,[{...retained,preferred:false},partner],admin,secondProduct.id);
  assert.equal(switched.statusCode,200,switched.body);
  assert.equal(switched.json().suppliers[0].supplierId,partner.supplierId);
  assert.equal(switched.json().suppliers[0].unitCost,'800');
  assert.equal(switched.json().suppliers[1].preferred,false);
  assert.deepEqual((await saveOffers(version+1,[],admin,secondProduct.id)).json().suppliers,[]);
  const sku = serialProduct.sku;
  const create = (key,quantity='4') => post('/api/v1/purchase-orders',{supplierId,warehouseId:'east',lines:[{sku,quantity}]},headers(key));
  assert.equal((await create('supplier-minimum','1')).json().code,'SUPPLIER_ORDER_QUANTITY_INVALID');
  const start = await create('purchase-open');
  assert.equal(start.statusCode,201,start.body);
  const order = start.json(), lineId = order.lines[0].id;
  const base = '/api/v1/purchase-orders/'+order.id;
  assert.equal((await create('purchase-open')).headers['idempotency-replayed'],'true');
  assert.equal((await get('purchase-orders',picker)).length,0);
  assert.deepEqual((await get('purchase-orders',lead))[0],order);
  assert.equal((await procurement.searchPurchaseOrders(context.tenantId,['west'],order.orderNumber)).totalCount,0);
  assert.deepEqual((await procurement.searchPurchaseOrders(context.tenantId,['east'],order.orderNumber)).orders,[order]);
  const edit = (key,version,quantity,changes={}) => app.inject({method:'PATCH',url:base,headers:headers(key),
    payload:{expectedVersion:version,lines:[{lineId,sku,quantity}],...changes}});
  const report = (key,observedQuantity='0',actor=lead) => post(base+'/lines/'+lineId+'/discrepancies',
    {kind:'shortage',observedQuantity,note:'Missing   cartons'},headers(key,actor));
  assert.equal((await report('bad-shortage','4')).json().code,'DISCREPANCY_QUANTITY_INVALID');
  assert.equal((await report('denied-shortage','0',picker)).statusCode,403);
  const reported = await report('report-shortage');
  assert.equal(reported.statusCode,201,reported.body);
  const issue = reported.json();
  assert.equal(issue.expectedAtReport,'4');
  assert.equal(issue.observedQuantity,'0');
  assert.equal(issue.note,'Missing cartons');
  assert.equal((await report('report-shortage')).headers['idempotency-replayed'],'true');
  assert.deepEqual(await get('purchase-order-discrepancies',picker),[]);
  assert.deepEqual(await get('purchase-order-discrepancies',lead),[issue]);
  assert.equal((await edit('blocked-line-removal',1,'4',{lines:[{sku,quantity:'4'}]})).json().code,'PURCHASE_ORDER_DISCREPANCY_OPEN');
  const resolve = (key,expectedVersion=1) => post(base+'/discrepancies/'+issue.id+'/resolve',
    {expectedVersion,resolutionNote:'Replacement arranged',resolutionAction:'replacement'},headers(key));
  assert.equal((await resolve('stale-shortage',2)).json().code,'PURCHASE_ORDER_DISCREPANCY_VERSION_CONFLICT');
  const attempts = await Promise.all([resolve('resolve-first'),resolve('resolve-second')]);
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409],attempts.map(r=>r.body).join());
  const winner = attempts.find(r=>r.statusCode===200);
  assert.equal(winner.json().version,2);
  assert.equal(winner.json().status,'resolved');
  assert.equal((await resolve(winner===attempts[0]?'resolve-first':'resolve-second')).headers['idempotency-replayed'],'true');
  assert.deepEqual(await get('purchase-order-discrepancies',lead),[winner.json()]);
  const revised = await edit('order-update',1,'4',{expectedDate:'2030-01-01'});
  assert.equal(revised.statusCode,200,revised.body);
  assert.equal(revised.json().version,2);
  assert.equal((await edit('stale-order',1,'4')).json().code,'PURCHASE_ORDER_VERSION_CONFLICT');
  const west = await catalog.createLocation(context,{code:'WEST-IN',kind:'receiving',warehouseId:'west',name:'West inbound'});
  const receive = (key,serialNumbers,changes={},actor=lead) => post(base+'/lines/'+lineId+'/receive',{
    locationId:receiving.id,locationScanCode:receiving.code,quantity:String(serialNumbers.length),serialNumbers,
    barcode:'4711100012345',lotCode:'PO-LOT',...changes },headers(key,actor));
  assert.equal((await receive('wrong-warehouse',['PO-A'],{locationId:west.id,locationScanCode:west.code},admin)).json().code,'PURCHASE_ORDER_WAREHOUSE_MISMATCH');
  assert.equal((await receive('wrong-barcode',['PO-A'],{barcode:'UNKNOWN'})).json().code,'BARCODE_MISMATCH');
  assert.equal((await receive('purchase-denied',['PO-A'],{},picker)).statusCode,403);
  const partial = await receive('purchase-partial',['PO-A','PO-B']);
  assert.equal(partial.statusCode,201,partial.body);
  assert.equal(partial.json().purchaseOrderStatus,'partially_received');
  const receiptTrace = await traceReport(app,lead,{serialNumber:'PO-A'});
  const valuationUrl='/api/v1/reports/valuation?warehouseId=';
  assert.equal((await app.inject({method:'GET',headers:lead,url:valuationUrl+'west'})).statusCode,403);
  assert.equal((await app.inject({method:'GET',headers:picker,url:valuationUrl+'west'})).statusCode,403);
  const valuation=await app.inject({method:'GET',headers:lead,url:valuationUrl+'east'});
  assert.equal(valuation.statusCode,200,valuation.body);
  const priced=valuation.json().lines.find(item=>item.sku===sku);
  assert.equal(priced.unitCostMinor,'499');
  assert.equal(priced.source.order,order.orderNumber);
  assert.equal(priced.valueMinor,String(Number(priced.quantity)*499));
  const past=await app.inject({method:'GET',headers:lead,url:valuationUrl+'east&asOf=2000-01-01'});
  assert.equal(past.statusCode,200,past.body);
  assert.equal(past.json().asOfUtc,'2000-01-01');
  assert.deepEqual(past.json().lines,[]);
  const ledgerRows=await new PostgresInventoryReadRepository(runtimePool).getValuationRows({
    tenantId:context.tenantId,warehouseIds:['east'],endExclusive:'9999-01-01T00:00:00Z',
  });
  const {stockValuation}=await import('../apps/api/src/valuation.ts');
  assert.deepEqual(stockValuation(ledgerRows).lines,valuation.json().lines);
  assert.equal(receiptTrace.events[0].purchaseOrderNumber,order.orderNumber);
  assert.ok(receiptTrace.events[0].supplierName);
  assert.equal(partial.json().outstanding,'2');
  assert.equal((await receive('purchase-partial',['PO-A','PO-B'])).headers['idempotency-replayed'],'true');
  assert.equal((await receive('duplicate-receipt',['PO-A'])).json().code,'SERIAL_ALREADY_REGISTERED');
  assert.equal((await edit('lower-ordered',3,'1')).json().code,'PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED');
  assert.equal((await edit('locked-header',3,'4',{supplierId:'other'})).json().code,'PURCHASE_ORDER_HEADER_LOCKED');
  assert.equal((await receive('too-much-stock',['PO-C','PO-D','PO-E'])).json().code,'RECEIPT_EXCEEDS_ORDERED');
  const race = await Promise.all([receive('finish-order-a',['PO-C','PO-D']),receive('finish-order-b',['PO-E','PO-F'])]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409],race.map(r=>r.body).join(' '));
  assert.equal(race.find(r=>r.statusCode===201).json().purchaseOrderStatus,'received');
  const saved = (await get('purchase-orders',lead)).find(o=>o.id===order.id);
  assert.equal(saved.version,4);
  assert.equal(saved.lines[0].received,'4');
  assert.equal(saved.lines[0].outstanding,'0');
  assert.equal((await get('quality-inspections',lead)).filter(q=>q.orderNumber===order.orderNumber && q.status==='pending').length,2);
  assert.deepEqual((await ownerPool.query(`SELECT l.supplier_sku_snapshot AS sku,l.supplier_unit_cost_minor::int AS cost,
    sum(r.quantity_milli)::int AS received FROM public.purchase_order_lines l JOIN public.purchase_receipt_lines r
    ON r.tenant_id=l.tenant_id AND r.purchase_order_line_id=l.id
    JOIN public.audit_log a ON a.resource_id=r.id AND a.action='inventory.receipt.post'
    JOIN public.event_outbox e ON e.id=a.id WHERE l.id=$1 GROUP BY l.id,l.tenant_id`,[lineId])).rows,
    [{sku:'VENDOR-123',cost:499,received:4000}]);
  const changes = await Promise.all(['5.40','6.70'].map(unitCost => saveOffers(offerVersion,[{...offer,unitCost}])));
  assert.deepEqual(changes.map(r=>r.statusCode).sort(),[200,409],changes.map(r=>r.body).join());
  assert.equal(changes.find(r=>r.statusCode===409).json().code,'PRODUCT_VERSION_CONFLICT');
  const currentOffer = changes.find(r=>r.statusCode===200).json().suppliers[0];
  assert.equal(currentOffer.id,first.json().suppliers[0].id);
  assert.equal(currentOffer.version,2);
  assert.deepEqual(await get(offersPath,admin),[currentOffer]);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON a.id=e.id
    WHERE a.tenant_id=$1 AND a.resource_id=$2 AND a.action='catalog.product.suppliers.update'`,
    [context.tenantId,serialProduct.id])).rowCount,2);
  const newPurchase = (await create('updated-offer-order')).json();
  const prices = await ownerPool.query(`SELECT id,supplier_unit_cost_minor::int AS price FROM public.purchase_order_lines
    WHERE tenant_id=$1 AND id=ANY($2::text[])`,[context.tenantId,[lineId,newPurchase.lines[0].id]]);
  assert.equal(prices.rows.find(r=>r.id===lineId).price,499);
  assert.equal(prices.rows.find(r=>r.id===newPurchase.lines[0].id).price,Math.round(Number(currentOffer.unitCost)*100));
  const other = (await create('cancel-purchase','2')).json();
  const url = '/api/v1/purchase-orders/'+other.id;
  const cancelled = await post(url+'/cancel',{expectedVersion:1},headers('cancel-order'));
  assert.equal(cancelled.json().status,'cancelled',cancelled.body);
  const blocked = await post(url+'/lines/'+other.lines[0].id+'/receive',{locationId:receiving.id,locationScanCode:receiving.code,
    quantity:'1',barcode:'4711100012345',lotCode:'PO-LOT',serialNumbers:['BLOCKED']},headers('cancelled-inbound'));
  assert.equal(blocked.json().code,'PURCHASE_ORDER_CANCELLED',blocked.body);
  const disputed = (await create('receipt-or-cancel','2')).json();
  const disputedUrl = '/api/v1/purchase-orders/'+disputed.id;
  const [delivery, cancellation] = await Promise.all([
    post(disputedUrl+'/lines/'+disputed.lines[0].id+'/receive',{locationId:receiving.id,locationScanCode:receiving.code,
      quantity:'1',barcode:'4711100012345',lotCode:'PO-RACE',serialNumbers:['RACE-01']},headers('delivery-race')),
    post(disputedUrl+'/cancel',{expectedVersion:1},headers('cancellation-race')),
  ]);
  const delivered = delivery.statusCode===201;
  assert.deepEqual([delivery.statusCode,cancellation.statusCode],delivered ? [201,409] : [409,200],delivery.body+cancellation.body);
  const finalOrder = (await get('purchase-orders',lead)).find(o=>o.id===disputed.id);
  assert.equal(finalOrder.version,2);
  assert.equal(finalOrder.status,delivered ? 'partially_received' : 'cancelled');
  assert.equal(finalOrder.lines[0].received,delivered ? '1' : '0');
  assert.equal((await ownerPool.query("SELECT id FROM public.serial_units WHERE tenant_id=$1 AND serial_key='RACE-01'",
    [context.tenantId])).rowCount,delivered ? 1 : 0);

  const incoming = (await create('notice-order')).json();
  const noticeBase = '/api/v1/purchase-orders/'+incoming.id;
  const purchaseOrderLineId = incoming.lines[0].id;
  const boxes = [
    {code:'Carton-A',type:'carton',parentPackageCode:'pallet-a',contents:[{purchaseOrderLineId,quantity:'3'}]},
    {code:'Pallet-A',type:'pallet',contents:[]},
  ];
  const announce = (key,packages=boxes,actor=lead) => post(noticeBase+'/advance-shipment-notices',{
    expectedArrival:'2030-02-01',trackingReference:'  PO-TRACK  ',lines:[{purchaseOrderLineId,expectedQuantity:'3'}],packages,
  },headers(key,actor));
  assert.equal((await announce('notice-denied',boxes,picker)).statusCode,403);
  const invalidArrival = await post(noticeBase+'/advance-shipment-notices',{
    expectedArrival:'0000-01-01',lines:[{purchaseOrderLineId,expectedQuantity:'1'}],
  },headers('notice-invalid-date'));
  assert.equal(invalidArrival.json().code,'INVALID_EXPECTED_ARRIVAL',invalidArrival.body);
  const mismatch = await announce('notice-mismatch',[{code:'X',type:'bag',contents:[{purchaseOrderLineId,quantity:'2'}]}]);
  assert.equal(mismatch.json().code,'ASN_PACKAGE_QUANTITY_MISMATCH',mismatch.body);
  const announcements = await Promise.all([announce('notice-one'),announce('notice-two')]);
  assert.deepEqual(announcements.map(r=>r.statusCode).sort(),[201,409],announcements.map(r=>r.body).join());
  assert.equal(announcements.find(r=>r.statusCode===409).json().code,'ASN_QUANTITY_EXCEEDS_ORDERED');
  const success = announcements.find(r=>r.statusCode===201);
  const notice = success.json();
  assert.equal((await announce(success===announcements[0]?'notice-one':'notice-two')).headers['idempotency-replayed'],'true');
  assert.equal(notice.packages[0].parentPackageCode,'Pallet-A');
  assert.equal(notice.packages[0].contents[0].sku,sku);
  assert.equal(notice.expectedArrival,'2030-02-01');
  assert.equal(notice.trackingReference,'PO-TRACK');
  assert.deepEqual(await get('advance-shipment-notices',picker),[]);
  assert.deepEqual(await get('advance-shipment-notices',lead),[notice]);
  const resize = (key,quantity,keep=true) => app.inject({method:'PATCH',url:noticeBase,headers:headers(key),
    payload:{expectedVersion:1,lines:[{...(keep?{lineId:purchaseOrderLineId}:{}),sku,quantity}]}});
  assert.equal((await resize('notice-shrink','2')).json().code,'PURCHASE_ORDER_ASN_QUANTITY_CONFLICT');
  const transition = (id,action,key,expectedVersion=1) => post('/api/v1/advance-shipment-notices/'+id+'/'+action,
    {expectedVersion,...(action==='cancel'?{reason:'  Wrong   date '}: {})},headers(key));
  assert.equal((await transition(notice.id,'arrive','notice-stale',2)).json().code,'ASN_VERSION_CONFLICT');
  const voided = await transition(notice.id,'cancel','notice-void');
  assert.equal(voided.json().cancellationReason,'Wrong date',voided.body);
  assert.equal((await transition(notice.id,'cancel','notice-void')).headers['idempotency-replayed'],'true');
  assert.equal((await transition(notice.id,'arrive','notice-closed')).json().code,'ASN_STATE_CONFLICT');
  assert.equal((await resize('notice-delete','4',false)).json().code,'PURCHASE_ORDER_ASN_HISTORY');
  const replacement = await announce('notice-replace');
  assert.equal(replacement.statusCode,201,replacement.body);
  const arrival = await transition(replacement.json().id,'arrive','notice-arrival');
  assert.equal(arrival.json().status,'arrived',arrival.body);
  assert.equal(arrival.json().version,2);
  assert.deepEqual(arrival.json().packages,replacement.json().packages);
  assert.equal((await announce('notice-excess')).json().code,'ASN_QUANTITY_EXCEEDS_ORDERED');
  assert.deepEqual((await get('purchase-orders',lead)).find(o=>o.id===incoming.id),incoming);
  assert.equal((await ownerPool.query('SELECT id FROM public.purchase_receipt_lines WHERE tenant_id=$1 AND purchase_order_id=$2',
    [context.tenantId,incoming.id])).rowCount,0);

  await verifyStockReads({app,post,catalog,runtimePool,context,admin,lead,picker,receiving,headers,saveOffers,offer,supplierId,get});
}

async function configuredAgentServer(tenantId){
  const {buildConfiguredServer}=await import('../apps/api/src/server.ts');
  const config={SQUIRREL_DB_DRIVER:'postgres',SQUIRREL_TENANT_ID:tenantId,SQUIRREL_RUNTIME_DATABASE_URL:runtimeUrl};
  const previous=Object.keys(config).map(key=>[key,process.env[key]]);
  try {
    Object.assign(process.env,config);
    return await buildConfiguredServer({logger:false});
  } finally {
    for (const [key,value] of previous) {
      if (value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  }
}

async function verifyAgentApprovals({admin,lead,agent,ownerPool,actorId}){
  const server=await configuredAgentServer('api-test');
  const post=(path,payload,headers)=>server.inject({method:'POST',url:'/api/v1/'+path,payload,headers});
  const ok=r=>{assert.equal(r.statusCode,200,r.body);return r.json();};
  const propose=(tool,args,headers=agent)=>post('agent/invoke',{version:1,tool,arguments:args},headers);
  const decide=({requestId,digest},headers=admin)=>post('agent/decide',{requestId,digest,decision:'approve'},headers);
  const reviews=async()=>ok(await server.inject({url:'/api/v1/agent/reviews',headers:admin}));
  const sku='PG-AGENT-01',fields={sku,name:'Pine tray',category:'Propagation',uom:'pcs',reorderPoint:'4'};
  try {
    assert.equal((await propose('product.propose_create',fields,lead)).statusCode,403);
    const draft=ok(await propose('product.propose_create',fields));
    assert.equal(draft.canDecide,false);
    assert.equal((await reviews()).find(r=>r.requestId===draft.requestId).canDecide,true);
    assert.equal((await decide(draft,agent)).statusCode,403);
    assert.equal((await decide({...draft,digest:'0'.repeat(64)})).statusCode,409);
    const results=await Promise.all([decide(draft),decide(draft)]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409],results.map(r=>r.body).join(' '));
    assert.equal(ok(results.find(r=>r.statusCode===200)).receipt.sku,sku);
    const edit=ok(await propose('product.propose_update',{sku,name:'Stale'}));
    const barcode=ok(await propose('product.propose_internal_barcode',{sku}));
    assert.equal(ok(await decide(barcode)).receipt.version,2);
    assert.equal((await decide(edit)).statusCode,409);
    const marker={sku,target:'product',marker:'fragile',action:'add'};
    assert.equal((await propose('product.propose_handling',marker,lead)).statusCode,403);
    const handling=ok(await propose('product.propose_handling',marker));
    const concurrent=ok(await propose('product.propose_handling',{...marker,marker:'corrosive'}));
    assert.equal(ok(await decide(handling)).receipt.version,2);
    assert.equal((await decide(concurrent)).statusCode,409);
    assert.deepEqual(ok(await propose('inventory.handling',{mode:'sku',query:sku})).result.productMarkers,['fragile']);
    const removeMarker={message:'Remove fragile from SKU '+sku,locale:'en',localOnly:true};
    assert.equal((await post('brain/assist',removeMarker,lead)).statusCode,403);
    const preview=ok(await post('brain/assist',removeMarker,admin)).handlingProposal;
    assert.deepEqual(preview.current,['fragile']);
    assert.deepEqual(preview.markers,[]);
    assert.equal(preview.expectedVersion,2);
    assert.deepEqual(ok(await propose('inventory.handling',{mode:'sku',query:sku})).result.productMarkers,['fragile']);
    const revoked=ok(await propose('product.propose_update',{sku,name:'Revoked'}));
    ok(await post('auth/logout',{},agent));
    assert.equal((await decide(revoked)).statusCode,409);
    const remaining=await reviews();
    assert.ok(!remaining.some(r=>r.requestId===revoked.requestId));
    assert.ok(remaining.some(r=>r.requestId===barcode.requestId&&r.status==='completed'));
    const audit=await ownerPool.query(`SELECT details_json::jsonb->'agentApproval' AS approval
      FROM public.audit_log WHERE tenant_id='api-test' AND actor_id=$1
      AND details_json::jsonb->'agentApproval' IS NOT NULL`,[actorId]);
    assert.equal(audit.rows.length,3);
    for(const approved of [draft,barcode,handling]){
      const event=audit.rows.find(row=>row.approval.requestId===approved.requestId);
      assert.equal(event.approval.digest,approved.digest);
      assert.equal(event.approval.tool,approved.tool);
    }
  } finally { await server.close(); }
}

async function verifyStockReads({app,post,catalog,runtimePool,context,admin,lead,picker,receiving,headers,saveOffers,offer,supplierId,get}) {
  const tracked = await catalog.createProduct(context,{sku:'DASH-PO',name:'Dashboard stock',category:'Tests',
    uom:'pcs',reorderPoint:'6',safetyStock:'1',maxStock:'12'});
  const supply = await saveOffers(tracked.version,[{...offer,supplierSku:'DASH-01',orderMultiple:'4'}],admin,tracked.id);
  assert.equal(supply.statusCode,200,supply.body);
  const po = await post('/api/v1/purchase-orders',{supplierId,warehouseId:'east',lines:[{sku:tracked.sku,quantity:'4'}]},headers('dashboard-po'));
  assert.equal(po.statusCode,201,po.body);
  const inbound = await post('/api/v1/purchase-orders/'+po.json().id+'/lines/'+po.json().lines[0].id+'/receive',
    {locationId:receiving.id,locationScanCode:receiving.code,quantity:'1',lotCode:'DASH-IN'},headers('dashboard-inbound'));
  assert.equal(inbound.statusCode,201,inbound.body);
  const dashboard = async actor => {
    const response = await app.inject({method:'GET',url:'/api/v1/dashboard',headers:actor});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const beforeMarkers = await dashboard(admin);
  const markerUrl='/api/v1/products/'+tracked.id+'/handling';
  const mark=(actor,payload)=>app.inject({method:'PUT',url:markerUrl,headers:actor,payload});
  const lot=beforeMarkers.inventory.find(r=>r.productId===tracked.id && r.locationId===receiving.id).lots[0];
  assert.deepEqual(lot.markers,[]);
  const input={markers:['fragile'],markerVersion:1};
  assert.equal((await mark(lead,input)).statusCode,403);
  assert.equal((await mark(picker,{...input,lotId:lot.id})).statusCode,403);
  const changed=await mark(admin,input);
  assert.equal(changed.statusCode,200,changed.body);
  const lotChange=await mark(admin,{...input,lotId:lot.id,markers:['corrosive']});
  assert.equal(lotChange.statusCode,200,lotChange.body);
  assert.equal((await mark(admin,input)).statusCode,409);
  const writeNote=(headers,target,id,text)=>app.inject({method:'PUT',url:'/api/v1/inventory/note',headers,payload:{target,id,text,version:0}});
  assert.equal((await writeNote(lead,'product',tracked.id,'global')).statusCode,403);
  assert.equal((await writeNote(lead,'lot',lot.id,'global')).statusCode,403);
  assert.equal((await writeNote(picker,'location',receiving.id,'east')).statusCode,403);
  const westBin=beforeMarkers.inventory.find(r=>r.warehouseId==='west').locationId;
  assert.equal((await writeNote(lead,'location',westBin,'west')).statusCode,403);
  const savedNote=await writeNote(lead,'location',receiving.id,'East desk');
  assert.equal(savedNote.statusCode,200,savedNote.body);
  assert.equal((await writeNote(admin,'location',receiving.id,'replace')).statusCode,409);
  assert.equal((await writeNote(admin,'lot',lot.id,'Batch desk')).statusCode,200);
  assert.equal((await writeNote(admin,'product',tracked.id,'Shared desk')).statusCode,200);
  const full = await dashboard(admin), east = await dashboard(lead), westOnly = await dashboard(picker);
  const updated=east.inventory.find(r=>r.productId===tracked.id && r.locationId===receiving.id);
  assert.equal(updated.locationNote.text,'East desk');
  assert.equal(updated.productNote.text,'Shared desk');
  assert.equal(updated.lots[0].note.text,'Batch desk');
  assert.doesNotMatch(JSON.stringify(westOnly),/East desk|Batch desk/);
  assert.deepEqual(updated.markers,['fragile']);
  assert.deepEqual(updated.lots[0].markers,['corrosive']);
  assert.ok(!westOnly.inventory.some(row=>row.lots.some(l=>l.id===lot.id)));
  const suggestion = data => data.replenishmentSuggestions.find(x=>x.productId===tracked.id);
  assert.equal(suggestion(east).incoming,'4');
  assert.equal(suggestion(east).orderQuantity,'8');
  assert.equal(suggestion(east).supplierSku,'DASH-01');
  assert.equal(suggestion(westOnly).incoming,'0');
  assert.equal(suggestion(westOnly).supplierId,null);
  assert.equal(suggestion(westOnly).supplierSku,null);
  assert.equal(westOnly.openPurchaseOrderCount,0);
  assert.equal(westOnly.warehouseCount,1);
  for(const scope of [east,westOnly]) assert.equal(scope.lowStockCount,lowStockProducts(scope.inventory).size);
  assert.equal(full.openPurchaseOrderCount,east.openPurchaseOrderCount);
  assert.ok(full.productCount>0 && full.pendingQualityCount>0 && full.warehouseCount>=2);
  assert.ok(westOnly.inventory.length>0 && westOnly.inventory.every(row=>row.warehouseId==='west'));
  assert.deepEqual(await get('inventory',lead),east.inventory);
  const received = east.inventory.find(row=>row.productId===tracked.id && row.locationId===receiving.id);
  assert.equal(received.onHand,'1');
  assert.equal(received.available,'0');
  assert.equal(received.lots[0].pendingInspection,'1');
  assert.equal(received.lots[0].available,'0');
  // The interleaved-auth fixture registers only selected routes. Exercise Brain
  // through the production composition with the two live warehouse sessions.
  const server=await configuredAgentServer(context.tenantId);
  const stockAnswer=async actor=>{
    const r=await server.inject({method:'POST',url:'/api/v1/brain/assist',headers:actor,
      payload:{message:'Stock SKU DASH-PO',locale:'en',localOnly:true}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(r.json().providerId,'squirrel-local');
    return r.json().answer;
  };
  try {
    const eastStock=await stockAnswer(lead),westStock=await stockAnswer(picker);
    assert.match(eastStock,/1 \/ 0 \/ 0 pcs/);
    assert.ok(eastStock.includes(receiving.code));
    assert.match(westStock,/0 \/ 0 \/ 0 pcs/);
    assert.ok(!westStock.includes(receiving.code));
    const stockViaAgent=async (headers,tool='inventory.search')=>{
      const r=await server.inject({method:'POST',url:'/api/v1/agent/invoke',headers,
        payload:{version:1,tool,arguments:{query:'DASH-PO',mode:'sku'}}});
      assert.equal(r.statusCode,200,r.body);
      return r.json().result;
    };
    const eastRows=await stockViaAgent(lead),westRows=await stockViaAgent(picker);
    const queue=async headers=>{
      const read=async page=>{
        const r=await server.inject({method:'POST',url:'/api/v1/agent/invoke',headers,
          payload:{version:1,tool:'receiving.queue',arguments:{page}}});
        assert.equal(r.statusCode,200,r.body);
        return r.json().result;
      };
      const groups=await read(1);
      const pages=Math.max(...groups.map(group=>Math.ceil(group.count/5)));
      const items=groups.flatMap(group=>group.items);
      for(let page=2;page<=pages;page++)items.push(...(await read(page)).flatMap(group=>group.items));
      assert.equal(items.length,groups.reduce((sum,g)=>sum+g.count,0));
      return items;
    };
    const eastQueue=await queue(lead);
    for(const [headers,expected] of [[lead,1],[picker,0]]){
      for(const path of ['quality-inspections','putaway-tasks']){
        const r=await server.inject({headers,url:'/api/v1/'+path+'?page=1&lotCode=DASH-IN&openOnly=true'});
        assert.equal(r.statusCode,200,r.body);
        assert.equal(r.json().items.length,path==='quality-inspections'?expected:0,r.body);
        assert.equal(r.json().hasMore,false);
      }
    }
    assert.ok(eastQueue.some(item=>item.lot==='DASH-IN'&&item.quantity==='1'),JSON.stringify(eastQueue));
    assert.ok(!(await queue(picker)).some(item=>item.lot==='DASH-IN'));
    assert.ok(eastRows.some(row=>row.location===receiving.code && row.onHand==='1'));
    assert.ok(!westRows.some(row=>row.location===receiving.code));
    const handling={sku:'DASH-PO',productMarkers:['fragile'],omittedMarkedLots:0,omittedMarkers:[]};
    assert.deepEqual(await stockViaAgent(lead,'inventory.handling'),{...handling,visibleLots:1,
      markedLots:[{lotCode:'DASH-IN',markers:['corrosive']}]});
    assert.deepEqual(await stockViaAgent(picker,'inventory.handling'),{...handling,visibleLots:0,markedLots:[]});
    const agentCatalog=await server.inject({url:'/api/v1/agent/tools',headers:lead});
    assert.equal(agentCatalog.statusCode,200,agentCatalog.body);
    assert.ok(agentCatalog.json().tools.every(tool=>tool.risk==='read'));
    const url='/api/v1/warehouses/east/reorder-schedule';
    const settings={revision:'',intervalMinutes:15,limit:'8'};
    const denied=await server.inject({method:'PUT',url,headers:picker,payload:settings});
    assert.equal(denied.statusCode,403);
    const created=await server.inject({method:'PUT',url,headers:lead,payload:settings});
    assert.equal(created.statusCode,200,created.body);
    const {postgresReorders,tickReorders}=await import('../apps/api/src/reorders.ts');
    const run=()=>tickReorders(postgresReorders(runtimePool),context.tenantId,new Date(created.json().nextAt));
    assert.deepEqual((await Promise.all([run(),run()])).sort(),[false,true]);
    const batch=(await server.inject({url,headers:lead})).json();
    const entry=batch.entries.find(row=>row.productId===tracked.id);
    assert.equal(entry.status,'pending');
    assert.equal(entry.incoming,'4');
    assert.equal(entry.orderQuantity,'8');
    const approve=key=>server.inject({method:'POST',url:'/api/v1/purchase-orders',headers:{...lead,'idempotency-key':key},
      payload:{warehouseId:'east',supplierId,lines:[{sku:tracked.sku,quantity:'8'}],
        reorderApproval:{batchId:batch.batchId,productId:tracked.id}}});
    const orders=await Promise.all([approve('schedule-a'),approve('schedule-b')]);
    assert.deepEqual(orders.map(r=>r.statusCode).sort(),[201,409],orders.map(r=>r.body).join(' '));
    assert.equal(suggestion(await dashboard(lead)),undefined);
    const saved=orders.find(r=>r.statusCode===201).json();
    const cancel=await post('/api/v1/purchase-orders/'+saved.id+'/cancel',{expectedVersion:saved.version},headers('schedule-cancel'));
    assert.equal(cancel.statusCode,200,cancel.body);
    assert.equal(suggestion(await dashboard(lead)).incoming,'4');
  } finally { await server.close(); }
  const allMoves = await get('movements',admin);
  assert.ok(allMoves.some(m=>m.destinationWarehouseCode==='W' && m.sourceWarehouseCode && m.sourceWarehouseCode!=='W'));
  assert.ok((await get('movements',lead)).every(m=>m.destinationWarehouseCode!=='W' && m.sourceWarehouseCode!=='W'));
  assert.deepEqual(full.movements,allMoves.slice(0,8));
  const day = allMoves.find(m=>m.sku===tracked.sku).createdAt.slice(0,10);
  const dates = '?from='+day+'&to='+day;
  const report = await get('reports/movements'+dates,lead);
  assert.ok(report.daily.some(r=>r.date===day && r.kind==='receipt' && r.movementCount>0));
  const capacity = await get('reports/capacity',lead);
  assert.ok(capacity.locations.some(l=>l.locationCode==='E-TINY' && l.capacityCm3==='15'));
  for (const [path,query] of [['movements',dates],['capacity','']]) {
    const url = '/api/v1/reports/'+path+'/export'+query;
    const csv = await app.inject({method:'GET',url,headers:lead});
    assert.match(csv.headers['content-type'],/^text\/csv/);
    const denied = await app.inject({method:'GET',url:url+(query?'&':'?')+'warehouseId=east',headers:picker});
    assert.equal(denied.statusCode,403,denied.body);
  }
  const reader = new PostgresInventoryReadRepository(runtimePool);
  const tenant = context.tenantId;
  await reader.withSnapshot(tenant,async view => {
    const before = await view.getDashboardCounts(tenant,['east']);
    const extra = await post('/api/v1/purchase-orders',{supplierId,warehouseId:'east',lines:[{sku:tracked.sku,quantity:'4'}]},
      headers('dashboard-parallel-order'));
    assert.equal(extra.statusCode,201,extra.body);
    assert.deepEqual(await view.getDashboardCounts(tenant,['east']),before);
    const same = await view.getReplenishmentSuggestions(tenant,east.inventory,['east']);
    assert.equal(same.items.find(x=>x.productId===tracked.id).incoming,'4');
    await assert.rejects(view.getDashboardCounts('tenant-b'),/tenant mismatch/);
  });
  const refreshed = await dashboard(lead);
  assert.equal(refreshed.openPurchaseOrderCount,east.openPurchaseOrderCount+1);
  assert.equal(suggestion(refreshed),undefined);
  assert.deepEqual(await reader.listInventory(tenant,day,[]),[]);
  assert.deepEqual(await reader.listMovements(tenant,[]),[]);
  assert.deepEqual(await reader.getReplenishmentSuggestions(tenant,full.inventory,[]),{count:0,items:[]});
}

async function verifyQueue({queue,runtimePool,ownerPool,app,post,admin,lead,leadId}) {
  const tenantId = 'api-test';
  const instant = seconds => new Date(Date.UTC(2040,0,1,0,0,seconds)).toISOString();
  const options = {now:instant(0),limit:1,leaseMs:1000,maxAttempts:1};
  const claims = await Promise.all(['alpha','beta'].map(worker=>queue.claimOutboxEvents(worker,options)));
  assert.deepEqual(claims.map(batch=>batch.length),[1,1]);
  const [[first],[second]] = claims;
  assert.notEqual(first.id,second.id);
  assert.equal(first.tenantId,tenantId);
  assert.equal(first.leaseOwner,'alpha');
  assert.equal(first.leaseExpiresAt,instant(1));
  assert.equal(await queue.acknowledgeOutboxEvent(first.id,'beta',instant(0)),false);
  assert.equal(await queue.acknowledgeOutboxEvent(first.id,'alpha',instant(1)),false);
  assert.equal(await queue.acknowledgeOutboxEvent(second.id,'beta',instant(0)),true);
  const [third] = await queue.claimOutboxEvents('gamma',{...options,now:instant(1)});
  assert.equal(await queue.retryOutboxEvent(third.id,'gamma','retry',instant(3),2,instant(1)),'pending');
  assert.equal(await queue.retryOutboxEvent(third.id,'gamma','late',instant(3),2,instant(1)),null);
  const failed = await queue.listDeadLetters(tenantId);
  assert.equal(failed[0].id,first.id);
  assert.equal(failed[0].attempts,1);
  await assert.rejects(queue.replayDeadLetter({tenantId,actorId:leadId,eventId:first.id,reason:'Retry event'}),{code:'FORBIDDEN'});
  await assert.rejects(queue.listDeadLetters('tenant-b'),{code:'FORBIDDEN'});
  const foreign = new PostgresWorkflowQueueRepository(runtimePool,'tenant-b');
  assert.equal(await foreign.acknowledgeOutboxEvent(first.id,'alpha',instant(0)),false);
  const expiry = {tenantId,approvalId:'approval-check',createdAt:instant(0),scheduledAt:instant(1)};
  const schedule = {tenantId,workflowId:'daily-stock',workflowVersion:1,createdAt:instant(1),scheduledAt:instant(1)};
  await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantId,async client=>{
    await new PostgresJobScheduler(client).enqueueApprovalExpiry(expiry);
    throw new Error('rollback scheduling');
  }),/rollback scheduling/);
  const duplicate = await Promise.all([queue.enqueueApprovalExpiry(expiry),queue.enqueueApprovalExpiry(expiry)]);
  assert.equal(duplicate[0].jobId,duplicate[1].jobId);
  assert.deepEqual(duplicate.map(j=>j.inserted).sort(),[false,true]);
  await assert.rejects(queue.enqueueApprovalExpiry({...expiry,scheduledAt:instant(3)}),/IDEMPOTENCY_CONFLICT/);
  const tick = await queue.enqueueWorkflowSchedule(schedule);
  assert.deepEqual(await queue.claimBackgroundJobs('early',options),[]);
  assert.deepEqual(await foreign.claimBackgroundJobs('other',{now:instant(2)}),[]);
  const [expiryJob] = await queue.claimBackgroundJobs('alpha',{...options,now:instant(1)});
  const [scheduleJob] = await queue.claimBackgroundJobs('beta',{...options,now:instant(1)});

  assert.equal(expiryJob.id,duplicate[0].jobId);
  assert.equal(scheduleJob.id,tick.jobId);
  assert.match(scheduleJob.payload.eventId,/^schedule-[a-f0-9]{64}$/);
  assert.equal(await queue.cancelApprovalExpiry(tenantId,expiry.approvalId,instant(1)),false);
  assert.equal(await queue.completeBackgroundJob(expiryJob.id,'alpha',instant(2)),false);
  assert.equal(await queue.completeBackgroundJob(tick.jobId,'beta',instant(1)),true);
  for (let n=2;n<=5;n++) {
    const [job] = await queue.claimBackgroundJobs('recovery',{...options,now:instant(n)});
    assert.equal(job.id,expiryJob.id);
    assert.equal(job.attempts,n);
    assert.equal(await queue.retryBackgroundJob(job.id,'recovery','failed',instant(n+1),instant(n)),n===5?'dead_lettered':'pending');
  }
  assert.equal((await queue.listDeadLetterJobs(tenantId))[0].targetId,expiry.approvalId);
  for (const [path,id,action] of [['outbox',first.id,'system.outbox.dead_letter.replay'],
    ['background-jobs',expiryJob.id,'system.background_job.dead_letter.replay']]) {
    const url = '/api/v1/'+path+'/dead-letters';
    assert.equal((await app.inject({url,headers:lead})).statusCode,403);
    const listed = await app.inject({url,headers:admin});
    assert.equal(listed.json()[0].id,id);
    const replay = () => post(url+'/'+id+'/replay',{reason:'Problem resolved'},admin);
    const attempts = await Promise.all([replay(),replay()]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409],attempts.map(r=>r.body).join());
    assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.source_audit_id=a.id
      WHERE a.tenant_id=$1 AND a.resource_id=$2 AND a.action=$3`,[tenantId,id,action])).rowCount,1);
  }
  assert.equal(await queue.cancelApprovalExpiry(tenantId,expiry.approvalId,instant(6)),true);
  await queue.enqueueWorkflowSchedule({...schedule,workflowVersion:2});
  assert.equal(await queue.cancelWorkflowSchedules(tenantId,schedule.workflowId,instant(6)),1);
  assert.deepEqual(await queue.claimBackgroundJobs('empty',{now:instant(7)}),[]);
  await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantId,client=>
    client.query('UPDATE public.event_outbox SET payload_json=payload_json')), {code:'42501'});
  await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantId,client=>
    client.query('UPDATE public.background_jobs SET payload_json=payload_json')), {code:'42501'});
}

async function verifyDefinitions({app,post,admin,lead,picker,definitions,ownerPool,runtimePool,actorId,leadId}) {
  const tenantId='api-test', url='/api/v1/workflows';
  const definition = {schemaVersion:1,id:'daily-stock-view',name:'Daily stock',trigger:{type:'interval',everyMinutes:5},
    steps:[{id:'notify',kind:'notification',severity:'info',title:'Review',message:'Review stock.'}]};
  const create = actor=>post(url,{definition,active:true},actor);
  const write = (expectedVersion,active,trigger=definition.trigger)=>app.inject({method:'PUT',url:url+'/'+definition.id,
    headers:admin,payload:{expectedVersion,active,definition:{...definition,trigger}}});
  const jobs = async ()=> (await ownerPool.query(`SELECT status,scheduled_at,payload_json FROM public.background_jobs
    WHERE tenant_id=$1 AND payload_json->>'workflowId'=$2 ORDER BY created_at,id`,[tenantId,definition.id])).rows;
  assert.equal((await create(lead)).statusCode,403);
  await assert.rejects(definitions.create({tenantId,actorId:leadId},{definition,active:true}),{code:'FORBIDDEN'});
  const sample = await post(url+'/dry-run/sample',{definition,details:{}},admin);
  assert.equal(sample.json().status,'dry_run',sample.body);
  assert.deepEqual(await definitions.list(tenantId),[]);
  const attempts = await Promise.all([create(admin),create(admin)]);
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[201,409],attempts.map(r=>r.body).join());
  const initial = attempts.find(r=>r.statusCode===201).json();
  assert.equal(initial.version,1);
  assert.deepEqual((await app.inject({url,headers:lead})).json(),[initial]);
  assert.equal((await app.inject({url,headers:picker})).statusCode,403);
  assert.deepEqual(await definitions.list('tenant-b'),[]);
  const pending = (await jobs()).filter(j=>j.status==='pending');
  assert.equal(pending.length,1);
  assert.equal(pending[0].scheduled_at.getTime(),Date.parse(initial.createdAt)+300000);
  const faulty = new PostgresWorkflowDefinitionRepository({async connect(){
    const client=await runtimePool.connect();
    return {query(sql,args){
      if(sql.includes('INSERT INTO public.event_outbox')) throw new Error('forced outbox failure');
      return client.query(sql,args);
    },release:err=>client.release(err)};
  }});
  await assert.rejects(faulty.update({tenantId,actorId},definition.id,1,{definition,active:true}),/forced outbox failure/);
  assert.deepEqual(await definitions.list(tenantId),[initial]);
  assert.deepEqual((await jobs()).filter(j=>j.status==='pending'),pending);
  const cron = {type:'cron',expression:'0 9 * * *',timeZone:'Europe/Berlin'};
  const edits = await Promise.all([write(1,true,cron),write(1,true,cron)]);
  assert.deepEqual(edits.map(r=>r.statusCode).sort(),[200,409],edits.map(r=>r.body).join());
  assert.equal(edits.find(r=>r.statusCode===409).json().code,'WORKFLOW_VERSION_CONFLICT');
  const current = (await jobs()).filter(j=>j.status==='pending');
  assert.equal(current.length,1);
  assert.equal(current[0].payload_json.workflowVersion,2);
  assert.equal(new Intl.DateTimeFormat('de-DE',{timeZone:cron.timeZone,hour:'2-digit',minute:'2-digit'}).format(current[0].scheduled_at),'09:00');
  const disabled = await write(2,false);
  assert.equal(disabled.json().version,3,disabled.body);
  assert.equal((await jobs()).filter(j=>j.status==='pending').length,0);
  assert.deepEqual((await ownerPool.query(`SELECT version FROM public.workflow_definition_versions
    WHERE tenant_id=$1 AND workflow_id=$2 ORDER BY version`,[tenantId,definition.id])).rows.map(r=>r.version),[1,2,3]);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.id=a.id
    WHERE a.tenant_id=$1 AND a.resource_id=$2 AND a.action LIKE 'workflow.definition.%'`,[tenantId,definition.id])).rowCount,3);
  await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantId,client=>
    client.query('UPDATE public.workflow_definition_versions SET definition_json=definition_json')), {code:'42501'});
  const archive=(actor,expectedVersion)=>post(url+'/'+definition.id+'/archive',{expectedVersion,confirmArchive:true},actor);
  assert.equal((await archive(lead,3)).statusCode,403);
  assert.equal((await archive(admin,2)).statusCode,409);
  assert.equal((await write(3,true)).json().version,4);
  assert.equal((await jobs()).filter(j=>j.status==='pending').length,1);
  const removed=await Promise.all([archive(admin,4),archive(admin,4)]);
  assert.deepEqual(removed.map(r=>r.statusCode).sort(),[200,404],removed.map(r=>r.body).join());
  assert.deepEqual(await definitions.list(tenantId),[]);
  assert.equal((await jobs()).filter(j=>j.status==='pending').length,0);
  assert.equal((await write(4,true)).statusCode,404);
  assert.equal((await create(admin)).statusCode,409);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a JOIN public.event_outbox e ON e.id=a.id
    WHERE a.tenant_id=$1 AND a.resource_id=$2 AND a.action='workflow.definition.archive'`,[tenantId,definition.id])).rowCount,1);
  assert.equal((await ownerPool.query('SELECT version FROM public.workflow_definition_versions WHERE tenant_id=$1 AND workflow_id=$2',
    [tenantId,definition.id])).rowCount,4);
}

async function verifyRuntime({app,post,admin,lead,picker,runtime,submissions,queue,ownerPool,runtimePool,actorId}) {
  const tenantId='api-test';
  const base = Date.now()-60000;
  const at = minutes => new Date(base+minutes*60000).toISOString();
  const notify = {id:'notify',kind:'notification',severity:'info',title:'Review',message:'Original message'};
  const definition = {schemaVersion:1,id:'event-review',name:'Review',trigger:{eventType:'inventory.review.test'},
    steps:[{id:'review',kind:'approval',message:'Confirm review',expiresAfterMinutes:5},notify]};
  const create = async def=>{
    const response = await post('/api/v1/workflows',{definition:def,active:true},admin);
    assert.equal(response.statusCode,201,response.body);
    return response.json();
  };
  await create(definition);
  const get = async (path,headers=lead)=>{
    const response=await app.inject({url:'/api/v1/workflow-'+path,headers});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const emit = id=>withPostgresTenantTransaction(runtimePool,tenantId,client=>
    new PostgresAuditEventWriter(client,tenantId).appendWithId(id,{actorId,action:definition.trigger.eventType,
      resourceType:'inventory_movement',resourceId:id,details:{},occurredAt:at(0)}));
  for (const id of ['approval-one','approval-two','approval-three','approval-four']) await emit(id);
  const batch = await runWorkerBatch(queue,runtime,'event-handler',{now:at(1),limit:100});
  assert.equal(batch.runsCreated,4,JSON.stringify(batch));
  const pending = await get('approvals');
  assert.equal(pending.length,4);
  const [yes,no,late,sweep] = pending;
  const snapshot = await runtime.getApprovalForDecision(tenantId,yes.id);
  assert.equal(await processOutboxEvent(runtime,snapshot.event,at(1)),0);
  assert.equal((await get('runs')).length,4);
  assert.deepEqual(await get('notifications'),[]);
  const update = await app.inject({method:'PUT',url:'/api/v1/workflows/'+definition.id,headers:admin,
    payload:{expectedVersion:1,active:false,definition:{...definition,steps:[{...notify,message:'New message'}]}}});
  assert.equal(update.statusCode,200,update.body);
  const decide = (item,decision,headers=lead,actionDigest=item.actionDigest)=>
    post('/api/v1/workflow-approvals/'+item.id,{decision,actionDigest},headers);
  assert.equal((await decide(yes,'approve',picker)).statusCode,403);
  assert.equal((await decide(yes,'approve',lead,'0'.repeat(64))).statusCode,409);
  const concurrent = await Promise.all([decide(yes,'approve'),decide(yes,'approve',admin)]);
  assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409],concurrent.map(r=>r.body).join());
  assert.equal((await decide(no,'reject')).json().status,'rejected');
  assert.deepEqual((await get('notifications')).map(n=>n.message),['Original message']);
  assert.equal(await runtime.expireApprovalFromJob(tenantId,late.id,at(2)),false);
  assert.equal(await runtime.expireDueApprovals(at(7),1),1);
  const expired = await runWorkerBatch(queue,runtime,'expiry-worker',{now:at(7),limit:100});
  assert.equal(expired.approvalsExpired,1,JSON.stringify(expired));
  assert.equal((await decide(sweep,'approve')).statusCode,409);
  assert.deepEqual((await get('runs')).map(r=>r.status).sort(),['completed','expired','expired','rejected']);
  assert.deepEqual(await get('approvals'),[]);
  assert.equal((await get('notifications')).length,1);
  assert.equal((await ownerPool.query(`SELECT id FROM public.audit_log WHERE tenant_id=$1
    AND actor_id='system:workflow-expirer' AND action='workflow.approval.expired'`,[tenantId])).rowCount,2);
  await assert.rejects(withPostgresTenantTransaction(runtimePool,tenantId,client=>
    new PostgresAuditEventWriter(client,tenantId).append({actorId:'system:workflow-expirer',action:'workflow.approval.approved',
      resourceType:'workflow_approval',resourceId:yes.id})),{code:'23503'});
  const scheduled = await create({...definition,id:'regular-review',trigger:{type:'interval',everyMinutes:5},steps:[notify]});
  const afterCreation = minutes => new Date(Date.parse(scheduled.createdAt)+minutes*60000).toISOString();
  const [tick] = await queue.claimBackgroundJobs('scheduler',{now:afterCreation(21)});
  assert.equal(tick.payload.workflowId,'regular-review');
  const results = await Promise.all([1,2].map(()=>runtime.processScheduledTick(tenantId,tick.payload,tick.scheduledAt,afterCreation(21))));
  assert.deepEqual(results.sort(),[false,true]);
  assert.equal(await queue.completeBackgroundJob(tick.id,'scheduler',afterCreation(21)),true);
  assert.equal((await get('notifications')).length,2);
  assert.equal((await get('runs')).filter(r=>r.eventId===tick.payload.eventId).length,1);
  const [next] = await queue.claimBackgroundJobs('scheduler',{now:afterCreation(26)});
  assert.equal(Date.parse(next.scheduledAt)-Date.parse(tick.scheduledAt),20*60000);
  const disabled = await app.inject({method:'PUT',url:'/api/v1/workflows/regular-review',headers:admin,payload:{
    expectedVersion:1,active:false,definition:{...definition,id:'regular-review',trigger:{type:'interval',everyMinutes:5},steps:[notify]}}});
  assert.equal(disabled.statusCode,200,disabled.body);
  assert.equal(await runtime.processScheduledTick(tenantId,next.payload,next.scheduledAt,afterCreation(26)),false);
  assert.equal(await queue.completeBackgroundJob(next.id,'scheduler',afterCreation(26)),true);
  assert.deepEqual(await new PostgresWorkflowRuntimeRepository(runtimePool,'tenant-b').listRuns('tenant-b'),[]);
  const productFlow = {
    schemaVersion: 1, id: 'product-alert', name: 'New plants', trigger: {eventType:'catalog.product.create'},
    steps: [
      {id:'type',kind:'condition',field:'event.aggregateType',operator:'equals',value:'product'},
      {id:'category',kind:'condition',field:'event.payload.details.category',operator:'equals',value:'Plants'},
      {id:'notify',kind:'notification',severity:'info',title:'New plant',message:'Check the new plant.'},
      {id:'draft',kind:'email_draft',recipient:'team@example.test',subject:'New {{sku}}',message:'Review {{category}}'},
      {id:'rewrite',kind:'brain_rewrite',tone:'friendly'},
      {id:'request',kind:'email_send'},
    ],
  };
  await create(productFlow);
  const productCatalog = new PostgresCatalogRepository(runtimePool);
  for (const category of ['Plants','Tools']) {
    await productCatalog.createProduct({tenantId,actorId},{
      sku:'FLOW-'+category.toUpperCase(),name:'Test '+category,category,uom:'each',reorderPoint:'0',
    });
  }
  await runWorkerBatch(queue,runtime,'product-test',{limit:100,now:at(45)});
  assert.equal((await get('notifications')).filter(n=>n.title==='New plant').length,1);
  assert.equal((await app.inject({url:'/api/v1/workflow-email-drafts',headers:lead})).statusCode,403);
  assert.deepEqual((await get('email-drafts',admin)).map(d=>[d.recipient,d.subject,d.message]),[['team@example.test','New FLOW-PLANTS','Review Plants']]);
  const [original]=await get('email-drafts',admin);
  const rewrite='/api/v1/workflow-email-drafts/'+original.id+'/rewrite';
  const ask={decision:'suggest',actionDigest:original.actionDigest};
  assert.equal((await post(rewrite,ask,lead)).statusCode,403);
  const rewrites=await Promise.all([post(rewrite,ask,admin),post(rewrite,ask,admin)]);
  assert.deepEqual(rewrites.map(r=>r.statusCode).sort(),[200,409],rewrites.map(r=>r.body).join(' '));
  const [review]=await get('email-drafts',admin);
  assert.equal(review.suggestion,'Plant review');
  assert.equal((await post(rewrite,{decision:'discard',actionDigest:review.actionDigest},admin)).statusCode,200);
  const [draft]=await get('email-drafts',admin);
  assert.equal(draft.suggestion,null);
  assert.notEqual(draft.actionDigest,original.actionDigest);
  assert.equal(draft.message,'Review Plants');
  const path='/api/v1/workflow-email-drafts/'+draft.id+'/decision';
  const confirm={decision:'send',actionDigest:draft.actionDigest};
  assert.equal((await post(path,confirm,lead)).statusCode,403);
  const attempts=await Promise.all([post(path,confirm,admin),post(path,confirm,admin)]);
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409],attempts.map(r=>r.body).join(' '));
  assert.equal(submissions.length,1);
  assert.equal((await get('email-drafts',admin))[0].delivery,'accepted');
  assert.deepEqual(await new PostgresWorkflowRuntimeRepository(runtimePool,'tenant-b').listEmailDrafts('tenant-b'),[]);
}

async function verifyOrderDrafts({app,post,admin,customer,runtime,queue,submissions}) {
  const before=submissions.length;
  // Process earlier inventory fixtures before enabling the two new triggers.
  const batch=()=>runWorkerBatch(queue,runtime,'order-test',{limit:100,now:new Date(Date.now()+60000).toISOString()});
  for(let n=0;n<10;n++){
    const result=await batch();
    assert.equal(result.delivered,result.claimed);
    if(result.claimed===0) break;
    assert.ok(n<9,'fixture outbox did not drain');
  }
  for(const [id,eventType] of [['sales','orders.create_and_reserve'],['purchase','procurement.purchase_order.create']]){
    const definition={schemaVersion:1,id,name:id,trigger:{eventType},steps:[
      {id:'warehouse',kind:'condition',field:'event.payload.details.warehouseCode',operator:'equals',value:'E'},
      {id:'draft',kind:'email_draft',recipient:id+'@example.test',subject:'Review {{orderNumber}}',
        message:'Warehouse {{warehouseCode}}'+(id==='sales'?' · {{backorderedQuantity}}':'')},
      {id:'send',kind:'email_send'},
    ]};
    const saved=await post('/api/v1/workflows',{definition,active:true},admin);
    assert.equal(saved.statusCode,201,saved.body);
  }
  const create=async(path,payload)=>{
    const response=await post('/api/v1/'+path,payload,{...admin,'idempotency-key':'flow-'+path});
    assert.equal(response.statusCode,201,response.body);
    return response.json();
  };
  const supplier=await create('suppliers',{name:'Workflow supplier'});
  const input={warehouseId:'east',lines:[{sku:'FLOW-TOOLS',quantity:'1'}]};
  const purchase=await create('purchase-orders',{...input,supplierId:supplier.id});
  const sales=await create('orders',{...input,customerId:customer.id,allowBackorder:true});
  const expected=[
    ['purchase@example.test','Review '+purchase.orderNumber,'Warehouse E','pending'],
    ['sales@example.test','Review '+sales.orderNumber,'Warehouse E · 1','pending'],
  ];
  for(let i=0;i<2;i++){
    const result=await batch();
    assert.equal(result.delivered,result.claimed);
    assert.equal(result.runsCreated,i===0?2:0,JSON.stringify(result));
    const drafts=await app.inject({url:'/api/v1/workflow-email-drafts',headers:admin});
    assert.equal(drafts.statusCode,200,drafts.body);
    assert.deepEqual(drafts.json().filter(d=>expected.some(row=>row[1]===d.subject))
      .map(d=>[d.recipient,d.subject,d.message,d.delivery]).sort(),expected);
    assert.equal(submissions.length,before);
  }
}

async function verifyConnectors({app,post,admin,lead,connectors,runtimePool,actorId,leadId}) {
  const tenantId = 'api-test';
  const base = Date.now() - 10_000;
  const at = ms => new Date(base + ms).toISOString();
  const input = (idempotencyKey,direction='inbound') => ({
    tenantId,actorId,connectorId:'catalog',idempotencyKey,createdAt:at(0),maxAttempts:2,
    request:{tenantId,connectorId:'catalog',idempotencyKey,direction,objectType:'products',mappingVersion:'v1'},
  });
  const first = input('incoming');
  const insertions = await Promise.all([connectors.enqueue(first),connectors.enqueue(first)]);
  const runId = insertions[0].runId;
  assert.equal(insertions[1].runId,runId);
  assert.equal(insertions.filter(r=>r.inserted).length,1);
  await assert.rejects(connectors.enqueue(input('incoming','outbound')),/IDEMPOTENCY_CONFLICT/);
  const secret = input('unsafe');
  secret.request.config = {api_key:'redacted'};
  await assert.rejects(connectors.enqueue(secret),/credential/);
  const claim = (workerId,time) => connectors.claimReady(workerId,{now:at(time),leaseMs:100,limit:1,bindings:[{tenantId,connectorId:'catalog'}]});
  assert.deepEqual(await connectors.claimReady('other',{now:at(1),bindings:[
    {tenantId:'tenant-b',connectorId:'catalog'},{tenantId,connectorId:'unrelated'},
  ]}),[]);
  assert.deepEqual(await connectors.claimReady('empty',{now:at(1),bindings:[]}),[]);
  const claims = (await Promise.all([claim('alpha',1),claim('beta',1)])).flat();
  assert.equal(claims.length,1);
  assert.equal(claims[0].id,runId);
  const result = {status:'partial',records:[{sku:'A'},{sku:'B'}],nextCursor:'page2',
    issues:[{rowNumber:2,code:'missing'},{code:'check'}],
    receipt:{receiptId:'receipt',outcome:'confirmed',remoteVersion:null}};
  const complete = (workerId,time) => connectors.complete({runId,workerId,result,completedAt:at(time)});
  assert.equal(await complete('wrong',50),null);
  assert.equal(await complete(claims[0].leaseOwner,101),null);
  assert.equal((await claim('next',102))[0].attempts,2);
  assert.equal(await complete(claims[0].leaseOwner,103),null);
  await assert.rejects(connectors.complete({runId,workerId:'next',completedAt:at(104),
    result:{...result,receipt:{...result.receipt,receiptId:null}}}),/receipt_id/);
  assert.deepEqual(await connectors.listStagingBatches(tenantId),[]);
  assert.equal(await complete('next',105),'partial');
  assert.equal(await complete('next',106),null);
  const get = (path,headers=admin) => app.inject({method:'GET',url:'/api/v1/bridge/'+path,headers});
  const path = 'connector-staging/batches';
  assert.equal((await get(path,lead)).statusCode,403);
  const response = await get(path);
  assert.equal(response.statusCode,200,response.body);
  const [batch] = response.json();
  assert.equal(batch.runId,runId);
  assert.deepEqual(batch.issues,[result.issues[1]]);
  assert.deepEqual(await connectors.getStagingBatch(tenantId,batch.id),batch);
  assert.deepEqual((await get(path+'/'+batch.id+'/rows')).json(),[
    {rowNumber:1,status:'ready',record:result.records[0],issues:[]},
    {rowNumber:2,status:'needs_review',record:result.records[1],issues:[result.issues[0]]},
  ]);
  assert.deepEqual(await new PostgresConnectorRunRepository(runtimePool,'tenant-b').listStagingRows('tenant-b',batch.id),[]);
  const outbound = await connectors.enqueue(input('remote','outbound'));
  assert.equal((await claim('sender',200))[0].id,outbound.runId);
  assert.deepEqual(await claim('recovery',300),[]);
  assert.equal((await get('connector-runs/outcome-unknown')).json()[0].runId,outbound.runId);
  const replay = id => post('/api/v1/bridge/connector-runs/dead-letters/'+id+'/replay',{reason:'Checked receipt'},admin);
  assert.equal((await replay(outbound.runId)).statusCode,409);
  const bad = await connectors.enqueue(input('retry'));
  assert.equal((await claim('import',310))[0].id,bad.runId);
  const failure = {runId:bad.runId,workerId:'import',errorCode:'CONNECTOR_REMOTE_UNAVAILABLE',
    errorMessage:'Not reachable',retryable:true,retryAt:at(350),failedAt:at(320)};
  assert.equal(await connectors.fail(failure),'pending');
  assert.deepEqual(await claim('import',349),[]);
  assert.equal((await claim('import',350))[0].attempts,2);
  assert.equal(await connectors.fail({...failure,failedAt:at(351)}),'dead_lettered');
  assert.equal((await get('connector-runs/dead-letters')).json()[0].runId,bad.runId);
  await assert.rejects(connectors.replayDeadLetter({tenantId,actorId:leadId,runId:bad.runId,reason:'checked'}),/ACTOR_INVALID/);
  const mapping = {sku:'sku',name:'name',category:'category',uom:'uom',reorderPoint:'reorderPoint'};
  const url = '/api/v1/bridge/connector-staging/batches/';
  assert.equal((await post(url+batch.id+'/preview',mapping,admin)).statusCode,409);
  const product = {sku:'BRIDGE-POSTGRES',name:'Moss',category:'Plants',uom:'pcs',reorderPoint:'1'};
  const ready = await connectors.enqueue(input('valid-import'));
  assert.equal((await claim('loader',400))[0].id,ready.runId);
  assert.equal(await connectors.complete({runId:ready.runId,workerId:'loader',completedAt:at(401),
    result:{...result,status:'succeeded',records:[{...product,copy:'Moss'}],issues:[]}}),'succeeded');
  const staged = (await connectors.listStagingBatches(tenantId)).find(row=>row.runId===ready.runId);
  const preview = await post(url+staged.id+'/preview',mapping,admin);
  assert.equal(preview.json().valid,true,preview.body);
  // A failure in the final staging step must roll back the product and idempotency record.
  const catalog = new PostgresCatalogRepository(runtimePool);
  const key = 'connector.staging.commit:'+staged.id;
  await assert.rejects(catalog.importProducts({tenantId,actorId},key,[{rowNumber:1,input:product}],
    {batchId:batch.id,mapping}),error=>error.code==='CONNECTOR_STAGING_REQUIRES_REVIEW');
  await withPostgresTenantTransaction(runtimePool,tenantId,async client=>{
    assert.equal((await client.query('SELECT id FROM public.products WHERE sku=$1',[product.sku])).rowCount,0);
    assert.equal((await client.query('SELECT action FROM public.catalog_import_idempotency WHERE idempotency_key=$1',[key])).rowCount,0);
  });
  const commit = url+staged.id+'/commit';
  assert.equal((await post(commit,mapping,lead)).statusCode,403);
  const created = await post(commit,mapping,admin);
  assert.equal(created.statusCode,201,created.body);
  assert.equal(created.json().products[0].sku,product.sku);
  assert.equal((await post(commit,mapping,admin)).json().replayed,true);
  assert.equal((await post(commit,{...mapping,name:'copy'},admin)).statusCode,409);
  assert.equal((await connectors.getStagingBatch(tenantId,staged.id)).status,'committed');
  await withPostgresTenantTransaction(runtimePool,tenantId,async client=>{
    assert.equal((await client.query('SELECT batch_id FROM public.connector_staging_commits WHERE batch_id=$1',[staged.id])).rowCount,1);
    assert.equal((await client.query('SELECT id FROM public.products WHERE sku=$1',[product.sku])).rowCount,1);
  });
  const replays = await Promise.all([replay(bad.runId),replay(bad.runId)]);
  assert.deepEqual(replays.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal((await connectors.claimReady('last'))[0].attempts,1);
}

async function verifyWorkerProcess(runtimePool,ownerPool) {
  const env = {...process.env, SQUIRREL_DB_DRIVER:'postgres', SQUIRREL_TENANT_ID:'tenant-b',
    SQUIRREL_RUNTIME_DATABASE_URL:runtimeUrl };
  for (const name of ['SQUIRREL_DB_PATH','SQUIRREL_MIGRATOR_DATABASE_URL','SQUIRREL_TEST_POSTGRES_ADMIN_URL',
    'SQUIRREL_TEST_POSTGRES_RUNTIME_URL']) delete env[name];
  const run = () => promisify(execFile)(process.execPath,['--import','tsx','apps/api/src/worker.ts','--once'],
    {env,timeout:20000,windowsHide:true});
  const ids = [randomUUID(),randomUUID()];
  for (const [index, tenant] of ['tenant-a','tenant-b'].entries()) {
    await withPostgresTenantTransaction(runtimePool,tenant,client =>
      new PostgresAuditEventWriter(client,tenant).appendWithId(ids[index],{
        actorId:index===0?'user-a':'user-b',action:'system.worker.test',resourceType:'worker',
        resourceId:'test',occurredAt:'2000-01-01T00:00:00.000Z',
      }));
  }
  const state = async () => (await ownerPool.query(
    'SELECT tenant_id,status,attempts FROM public.event_outbox WHERE id=ANY($1::text[]) ORDER BY tenant_id',[ids])).rows;
  const before = await state();
  env.SQUIRREL_TENANT_ID = 'missing-tenant';
  await assert.rejects(run(),error=>error.code===1 && /tenant is unavailable/.test(error.stderr));
  env.SQUIRREL_TENANT_ID = 'tenant-b';
  await ownerPool.query('ALTER TABLE public.connector_staging_rows NO FORCE ROW LEVEL SECURITY');
  try {
    await assert.rejects(run(),error=>error.code===1 && /forced row security/.test(error.stderr));
    assert.deepEqual(await state(),before);
  } finally {
    await ownerPool.query('ALTER TABLE public.connector_staging_rows FORCE ROW LEVEL SECURITY');
  }
  const {stdout,stderr} = await run();
  assert.match(stdout,/started with postgres/);
  assert.ok(!(stdout+stderr).includes(new URL(runtimeUrl).password));
  assert.deepEqual(await state(),[
    {tenant_id:'tenant-a',status:'pending',attempts:0},
    {tenant_id:'tenant-b',status:'delivered',attempts:1},
  ]);
}

async function verifyDashboard({app,post,admin,lead,dashboard,registry,ownerPool,runtimePool,actorId}) {
  const tenantId = 'api-test';
  const base = '/api/v1/dashboard/layout';
  const get = async (url,headers=admin) => {
    const response = await app.inject({url,headers});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const save = (expectedVersion,layout,headers=admin) =>
    app.inject({method:'PUT',url:base,headers,payload:{expectedVersion,layout}});
  const publish = draft => post(base+'/publish',{expectedVersion:draft.version,draftRevisionId:draft.revisionId},admin);
  const toggle = (id,enabled,expectedVersion) => app.inject({method:'PATCH',
    url:'/api/v1/modules/'+id+'/lifecycle',headers:admin,payload:{enabled,expectedVersion}});
  const modules = await get('/api/v1/modules');
  const starter=modules.find(item=>item.moduleId==='demo.orders-card');
  assert.equal(starter.lifecycleState,'not_enabled');
  const starterData='/api/v1/modules/'+starter.moduleId+'/data';
  assert.equal((await app.inject({url:starterData,headers:admin})).statusCode,403);
  const activated=await toggle(starter.moduleId,true,starter.stateVersion);
  assert.equal(activated.statusCode,200,activated.body);
  assert.equal(starter.renderer.config.valueKey,'openOrderCount');
  assert.equal((await get(starterData,lead)).openOrderCount,(await get('/api/v1/dashboard',lead)).openOrderCount);
  assert.equal((await toggle(starter.moduleId,false,activated.json().stateVersion)).statusCode,200);
  const visual = modules.find(m=>m.moduleId==='leafypaw.inventory.stock-overview');
  const logic = modules.find(m=>m.moduleId==='leafypaw.inventory.stock-data');
  assert.equal(visual.inUse,true);
  assert.equal(logic.requiredByEnabledModule,true);
  assert.equal((await toggle(visual.moduleId,false,1)).json().code,'MODULE_IN_USE');
  assert.equal((await toggle(logic.moduleId,false,1)).json().code,'MODULE_REQUIRED_BY_ENABLED_MODULE');
  const data = '/api/v1/modules/'+visual.moduleId+'/data';
  assert.equal((await get(data,lead)).unitsOnHand,(await get('/api/v1/dashboard',lead)).onHand);
  const original = (await get(base)).layout;
  const empty = {...original,widgets:[]};
  assert.equal((await save(0,empty,lead)).statusCode,403);
  const race = await Promise.all([save(0,empty),save(0,empty)]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
  assert.equal(race.find(r=>r.statusCode===409).json().code,'LAYOUT_VERSION_CONFLICT');
  const draft = race.find(r=>r.statusCode===201).json();
  assert.equal((await get(base+'/editor')).draft.revisionId,draft.revisionId);
  const published = await publish(draft);
  assert.equal(published.statusCode,201,published.body);
  assert.deepEqual((await get(base)).layout,empty);
  const off = await toggle(visual.moduleId,false,1);
  assert.equal(off.statusCode,200,off.body);
  assert.equal((await save(2,original)).json().code,'MODULE_NOT_ENABLED');
  assert.equal((await toggle(visual.moduleId,true,2)).statusCode,200);
  const updated = registry.list().map(item=>item.moduleId===visual.moduleId ? {...item,version:'9.0.0'} : item);
  const user = {tenantId,actorId};
  assert.equal((await dashboard.setEnabled(user,updated,visual.moduleId,false,3)).lifecycleState,'version_changed');
  await assert.rejects(dashboard.setEnabled(user,updated,visual.moduleId,true,3),e=>e.code==='MODULE_VERSION_MIGRATION_REQUIRED');
  // Only one transaction can win, regardless of which obtains the tenant lock first.
  const [saved,disabled] = await Promise.all([save(2,original),toggle(visual.moduleId,false,3)]);
  let version = 2;
  if (saved.statusCode===201) {
    assert.equal(disabled.json().code,'MODULE_IN_USE');
    version++;
  } else {
    assert.equal(saved.json().code,'MODULE_NOT_ENABLED');
    assert.equal(disabled.statusCode,200,disabled.body);
    assert.equal((await app.inject({url:data,headers:admin})).statusCode,403);
    assert.equal((await toggle(visual.moduleId,true,4)).statusCode,200);
  }
  const restored = await post(base+'/restore/'+published.json().revisionId,{expectedVersion:version},admin);
  assert.equal(restored.statusCode,201,restored.body);
  assert.deepEqual(restored.json().layout,empty);
  version++;
  assert.equal((await get(base+'/history')).length,version);
  assert.equal((await dashboard.getRevision('tenant-b',draft.revisionId)),null);
  const descriptors = registry.list();
  await dashboard.initializeTenant(tenantId,[...descriptors,{...descriptors[0],moduleId:'new.module'}]);
  assert.equal((await dashboard.list(tenantId,[{...descriptors[0],moduleId:'new.module'}]))[0].enabled,false);
  const failure = new PostgresDashboardRepository({
    async connect() {
      const client = await runtimePool.connect();
      return {release:err=>client.release(err),query:(sql,values)=>{
        if (sql.includes('INSERT INTO public.event_outbox')) throw new Error('forced dashboard outbox failure');
        return client.query(sql,values);
      }};
    },
  });
  const context = {tenantId,actorId};
  const saveEmpty = (repo,expectedVersion) => repo.saveDraft({context,expectedVersion,layout:empty,
    createdAt:new Date().toISOString(),assertEnabled:()=>{}});
  await assert.rejects(saveEmpty(failure,version),/forced dashboard outbox failure/);
  assert.equal((await dashboard.getState(tenantId)).currentVersion,version);
  for (let i=0;i<51;i++) await saveEmpty(dashboard,version++);
  assert.equal((await get(base+'/history')).length,20);
  assert.equal((await get(base)).revisionId,published.json().revisionId);
  assert.equal(await dashboard.getRevision(tenantId,draft.revisionId),null);
  const count = await ownerPool.query(`SELECT count(*)::int AS n FROM public.audit_log a
    JOIN public.event_outbox o ON a.id=o.source_audit_id WHERE a.tenant_id=$1 AND a.resource_type='dashboard_layout'`,[tenantId]);
  assert.equal(count.rows[0].n,version);
}

async function traceReport(app, headers, query, expected = 200) {
  const response = await app.inject({headers,url:'/api/v1/reports/recall-trace?'+new URLSearchParams(query)});
  assert.equal(response.statusCode,expected,response.body);
  return response.json();
}

async function verifySerialHistory(app,lead,admin,picker,orderNumber) {
  const selector = {serialNumber:'b-accepted',sku:'serial-order'};
  const report = await traceReport(app,lead,selector);
  assert.equal(report.serial.state,'pending_inspection');
  assert.equal(report.serial.currentLocationCode,'RET-IN');
  assert.equal(report.events[0].returnReason,'Unwanted item');
  assert.equal(report.events[0].customerOrderNumber,orderNumber);
  assert.equal(report.events[1].kind,'shipment');
  assert.equal(report.events[1].customerOrderNumber,orderNumber);
  assert.ok(report.events[1].customerName);
  assert.equal(report.events[0].qualityStatus,'pending');
  assert.ok(report.events.every(event=>event.quantity==='1'));
  const ids = [];
  let cursor;
  do {
    const page = await traceReport(app,lead,{...selector,limit:'1',...(cursor ? {cursor} : {})});
    assert.equal(page.totalEvents,report.events.length);
    assert.equal(page.events.length,1);
    ids.push(page.events[0].id);
    assert.ok(ids.length<=report.events.length);
    cursor = page.nextCursor;
    if (ids.length===1) {
      assert.ok(cursor);
      assert.equal((await traceReport(app,admin,{...selector,cursor},400)).code,'INVALID_RECALL_TRACE_CURSOR');
      assert.equal((await traceReport(app,lead,{serialNumber:'A-PENDING',cursor},400)).code,'INVALID_RECALL_TRACE_CURSOR');
    }
  } while (cursor);
  assert.deepEqual(ids,report.events.map(e=>e.id));
  const lot = {sku:'serial-order',lotCode:'incoming'};
  const visible = await traceReport(app,lead,lot);
  assert.equal(visible.lot.expiryDate,'2035-02-28');
  assert.deepEqual(visible.stockTotals,{onHand:'2',reserved:'0',pendingInspection:'2',available:'0'});
  assert.equal(visible.events[0].serialCount,2);
  assert.equal((await traceReport(app,picker,{...lot,cursor:'bad'},404)).code,'RECALL_TRACE_NOT_FOUND');
  assert.equal((await traceReport(app,picker,selector,404)).code,'RECALL_TRACE_NOT_FOUND');
}

async function verifyTraceBoundaries({app,post,admin,lead,picker,ownerPool,runtimePool,context,catalog,receiving,bin}) {
  const {tenantId,actorId} = context;
  const item = {name:'Trace ambiguity',category:'Tests',uom:'pcs',trackingMode:'serial',reorderPoint:'0'};
  const west = await catalog.createLocation(context,{code:'WEST-TRACE',name:'West returns',warehouseId:'west',kind:'receiving'});
  const selector = {serialNumber:'TRACE-AMBIG'};
  for (const [sku,location] of [['TRACE-A',receiving],['TRACE-B',west]]) {
    await catalog.createProduct(context,{...item,sku});
    const result = await post('/api/v1/receipts',{sku,locationId:location.id,locationScanCode:location.code,
      quantity:'1',lotCode:'TEST',serialNumbers:[selector.serialNumber]}, {...admin,'idempotency-key':'receipt-'+sku});
    assert.equal(result.statusCode,201,result.body);
  }
  assert.equal((await traceReport(app,admin,selector,409)).code,'AMBIGUOUS_RECALL_TRACE_SERIAL');
  const traces=new PostgresRecallTraceRepository(runtimePool);
  const options=await answerTrace(traces,tenantId,['east','west'],selector,'en');
  assert.equal(options.clarification,true);
  assert.match(options.answer,/1\) TRACE-A\n2\) TRACE-B/);
  const selected={...selector,selection:{number:2,prompt:options.answer}};
  const confirmed=await answerTrace(traces,tenantId,['east','west'],selected,'en');
  assert.match(confirmed.answer,/SKU TRACE-B/);
  const stale=await answerTrace(traces,tenantId,['east'],selected,'en');
  assert.equal(stale.clarification,true);
  assert.doesNotMatch(stale.answer,/TRACE-[AB]\b/);
  const limited=await answerTrace(traces,tenantId,['east'],selector,'en');
  assert.match(limited.answer,/SKU TRACE-A/);
  assert.doesNotMatch(limited.answer,/TRACE-B|WEST-TRACE/);
  assert.deepEqual(await answerTrace(traces,tenantId,['east'],{...selector,sku:'TRACE-B'},'en'),
    await answerTrace(traces,tenantId,['east'],{serialNumber:'MISSING'},'en'));
  assert.equal((await traceReport(app,lead,selector)).product.sku,'TRACE-A');
  assert.equal((await traceReport(app,picker,selector)).product.sku,'TRACE-B');
  assert.equal((await traceReport(app,admin,{...selector,sku:'TRACE-B'})).product.sku,'TRACE-B');
  const absent = await traceReport(app,lead,{sku:'TRACE-B',lotCode:'ABSENT'},404);
  const hidden = await traceReport(app,lead,{sku:'TRACE-B',lotCode:'TEST'},404);
  assert.equal(absent.message,hidden.message);
  // A hidden lot must already be absent in the first metadata result, even if a
  // later event or balance filter would have returned the same public error.
  const lotResults=[];
  const scopedReader=new PostgresRecallTraceRepository({
    async connect(){
      const client=await runtimePool.connect();
      return {release:err=>client.release(err),async query(sql,values){
        const result=await client.query(sql,values);
        if(sql.includes('AS lot_id') && sql.includes('lot.lot_code ='))lotResults.push(result.rows.length);
        return result;
      }};
    },
  });
  const westLot={sku:'TRACE-B',lotCode:'TEST'};
  await assert.rejects(scopedReader.getTrace(tenantId,['east'],westLot),{code:'RECALL_TRACE_NOT_FOUND'});
  assert.equal((await scopedReader.getTrace(tenantId,['west'],westLot)).product.sku,'TRACE-B');
  assert.deepEqual(lotResults,[0,1]);
  const product = await catalog.createProduct(context,{...item,sku:'TRACE-PRECISION',trackingMode:'lot'});
  const query = {sku:product.sku,lotCode:'PRECISE'};
  await ownerPool.query(`INSERT INTO public.lots (tenant_id,id,product_id,lot_code,created_at)
    VALUES ($1,'trace-precision',$2,'PRECISE',now())`,[tenantId,product.id]);
  const insert = (id,micros) => ownerPool.query(`INSERT INTO public.inventory_movements
    (tenant_id,id,product_id,lot_id,destination_location_id,quantity_milli,kind,reason,actor_id,created_at)
    VALUES ($1,$2,$3,'trace-precision',$4,1000,'receipt','Trace precision',$5,$6)`,
    [tenantId,id,product.id,bin.id,actorId,'2026-01-02T03:04:05.123'+micros+'Z']);
  await insert('precision-a','001');
  await insert('precision-b','001');
  await insert('precision-c','002');
  const ids = [];
  let cursor;
  for (let i=0;i<3;i++) {
    const page = await traceReport(app,lead,{...query,limit:1,...(cursor ? {cursor} : {})});
    ids.push(page.events[0].id);
    cursor = page.nextCursor;
    if (i===0) {
      const bad = JSON.parse(Buffer.from(cursor,'base64url').toString());
      bad[0]='2026-02-31T12:00:00.000Z';
      const rejected = await traceReport(app,lead,{...query,cursor:Buffer.from(JSON.stringify(bad)).toString('base64url')},400);
      assert.equal(rejected.code,'INVALID_RECALL_TRACE_CURSOR');
    }
  }
  assert.deepEqual(ids,['precision-c','precision-b','precision-a']);
  assert.equal(cursor,null);
  // A concurrent receipt after the count must not change the page within this report.
  let inserted = false;
  const reader = new PostgresRecallTraceRepository({
    async connect() {
      const client = await runtimePool.connect();
      return {release:err=>client.release(err),async query(sql,values) {
        const result = await client.query(sql,values);
        if (!inserted && sql.includes('COUNT(*) AS count')) {
          await insert('precision-d','003');
          inserted = true;
        }
        return result;
      }};
    },
  });
  const snapshot = await reader.getTrace(tenantId,['east'],query);
  assert.ok(inserted);
  assert.equal(snapshot.totalEvents,3);
  assert.deepEqual(snapshot.events.map(event=>event.id),ids);
  assert.equal((await traceReport(app,lead,query)).totalEvents,4);
  await assert.rejects(reader.getTrace('tenant-b',['east'],query),error=>error.code==='RECALL_TRACE_NOT_FOUND');
  // A ledger that would force negative stock must block every repair, even an unrelated mismatch.
  const path = '/api/v1/admin/inventory/projections/rebuild';
  const confirm = {apply:true,confirmation:'REBUILD INVENTORY PROJECTIONS'};
  const missing = await post(path,confirm,admin);
  assert.equal(missing.json().verified,true,missing.body);
  assert.deepEqual(missing.json().updates,{aggregate:1,lot:1});
  await ownerPool.query(`INSERT INTO public.inventory_movements
    (tenant_id,id,product_id,lot_id,source_location_id,quantity_milli,kind,reason,actor_id,created_at)
    VALUES ($1,'trace-negative',$2,'trace-precision',$3,5000,'count_adjustment','Invalid ledger fixture',$4,now())`,
    [tenantId,product.id,bin.id,actorId]);
  const blocked = await post(path,confirm,admin);
  assert.equal(blocked.json().safe,false,blocked.body);
  assert.ok(blocked.json().blockers.includes('NEGATIVE_LEDGER_BALANCE'));
  assert.equal(blocked.json().applied,false);
  assert.equal((await ownerPool.query(`SELECT on_hand_milli::int AS n FROM public.lot_balances
    WHERE tenant_id=$1 AND lot_id='trace-precision'`,[tenantId])).rows[0].n,4000);
}

async function verifyTenantProvisioning({app,post,session,admin,actorId,lead,leadId,runtimePool,ownerPool,registry,grantSql}) {
  const endpoint = '/api/v1/admin/tenants';
  const get = (url,headers) => app.inject({url,headers});
  const status = async headers => (await get(endpoint+'/provisioning',headers)).json().enabled;
  const tenantId = 'created-workspace';
  const adminPassword = randomUUID();
  const request = {tenantId,name:' New   Workspace ',locale:'de',timezone:'Europe/Berlin',
    adminUsername:'Owner',adminDisplayName:'Initial Admin',adminPassword};
  assert.equal(await status(admin),false);
  assert.equal((await post(endpoint,request,admin)).json().code,'TENANT_PROVISIONING_DISABLED');
  const enable = await readFile(new URL('../scripts/postgres-enable-tenant-provisioning.sql',import.meta.url),'utf8');
  await ownerPool.query(enable);
  try {
    assert.equal(await status(admin),true);
    assert.equal((await post(endpoint,request,lead)).statusCode,403);
    const privileges = await runtimePool.query(`SELECT
      has_column_privilege(current_user,'public.tenants','base_currency','INSERT') AS currency,
      has_any_column_privilege(current_user,'public.tenants','UPDATE') AS update_tenant,
      has_table_privilege(current_user,'public.tenants','DELETE') AS delete_tenant`);
    assert.deepEqual(privileges.rows,[{currency:false,update_tenant:false,delete_tenant:false}]);
    const input = {tenantId:'rollback-tenant',name:'Rollback',locale:'en',timezone:'UTC',
      admin:{id:randomUUID(),username:'owner',usernameKey:'owner',displayName:'Owner',passwordHash:'test-hash'}};
    const source = {actorTenantId:'api-test',actorId};
    const modules = registry.list();
    const repo = new PostgresTenantProvisioningRepository(runtimePool,modules);
    for (const id of [leadId,'user-a']) {
      await assert.rejects(repo.createTenant({...source,actorId:id},input),error=>error.code==='TENANT_PROVISIONER_INVALID');
    }
    const failLastWrite = new PostgresTenantProvisioningRepository({
      async connect() {
        const client = await runtimePool.connect();
        return {release:err=>client.release(err),query:(sql,values)=>{
          if (sql.includes('INSERT INTO public.event_outbox') && values[1]===input.tenantId) throw new Error('forced bootstrap failure');
          return client.query(sql,values);
        }};
      },
    },modules);
    await assert.rejects(failLastWrite.createTenant(source,input),/forced bootstrap failure/);
    for (const table of ['user_accounts','dashboard_layout_state','tenant_modules','audit_log','event_outbox']) {
      assert.equal((await ownerPool.query('SELECT tenant_id FROM public.'+table+' WHERE tenant_id=$1',[input.tenantId])).rowCount,0);
    }
    assert.equal((await ownerPool.query('SELECT id FROM public.tenants WHERE id=$1',[input.tenantId])).rowCount,0);
    assert.equal((await ownerPool.query('SELECT id FROM public.audit_log WHERE resource_id=$1',[input.tenantId])).rowCount,0);

    const attempts = await Promise.all([post(endpoint,request,admin),post(endpoint,request,admin)]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[201,409],attempts.map(r=>r.body).join(' '));
    assert.equal(attempts.find(r=>r.statusCode===409).json().code,'TENANT_ALREADY_EXISTS');
    const created = attempts.find(r=>r.statusCode===201);
    assert.equal(created.headers['cache-control'],'no-store');
    assert.deepEqual(created.json(),{tenantId,name:'New Workspace',adminUsername:'owner'});
    const audit = await ownerPool.query(`SELECT a.tenant_id,a.action,a.details_json,o.payload_json FROM public.audit_log a
      JOIN public.event_outbox o ON o.tenant_id=a.tenant_id AND o.source_audit_id=a.id
      WHERE a.resource_id=$1 AND a.resource_type='tenant' ORDER BY a.tenant_id`,[tenantId]);
    assert.deepEqual(audit.rows.map(r=>[r.tenant_id,r.action]),[['api-test','tenant.provision'],[tenantId,'tenant.bootstrap']]);
    assert.ok(!JSON.stringify(audit.rows).includes(adminPassword));
    const login = await post('/api/v1/auth/login',{tenantId,username:'owner',password:adminPassword});
    assert.equal(login.statusCode,200,login.body);
    const owner = session(login);
    assert.equal((await get('/api/v1/auth/me',owner)).json().tenantId,tenantId);
    assert.deepEqual((await get('/api/v1/users',owner)).json().map(user=>user.username),['owner']);
    assert.equal((await get('/api/v1/dashboard/layout/editor',owner)).json().currentVersion,0);
    const installed = (await get('/api/v1/modules',owner)).json();
    assert.equal(installed.length,modules.length);
    assert.deepEqual(installed.filter(m=>m.enabled).map(m=>m.moduleId).sort(),
      ['leafypaw.inventory.stock-data','leafypaw.inventory.stock-overview']);
    assert.equal(await status(owner),false);
    assert.equal((await post(endpoint,{...request,tenantId:'forbidden-child'},owner)).json().code,'TENANT_PROVISIONING_DISABLED');
    await withPostgresTenantTransaction(runtimePool,'api-test',async client=>{
      assert.equal((await client.query('SELECT id FROM public.tenants WHERE id=$1',[tenantId])).rowCount,0);
      assert.equal((await client.query('SELECT id FROM public.user_accounts WHERE tenant_id=$1',[tenantId])).rowCount,0);
    });
  } finally {
    await ownerPool.query(grantSql);
  }
  assert.equal(await status(admin),false);
}

async function verifyProjectionRepair({post,admin,lead,ownerPool,runtimePool,context,product,bin}) {
  const {tenantId} = context;
  const url = '/api/v1/admin/inventory/projections/rebuild';
  const confirm = {apply:true,confirmation:'REBUILD INVENTORY PROJECTIONS'};
  assert.equal((await post(url,{},lead)).statusCode,403);
  assert.equal((await post(url,{apply:true},admin)).json().code,'INVENTORY_REPAIR_CONFIRMATION_REQUIRED');
  const first = await post(url,{},admin);
  assert.equal(first.statusCode,200,first.body);
  assert.equal(first.json().safe,true,first.body);
  assert.deepEqual(first.json().mismatchesBefore,{aggregate:0,lot:0});
  const args = [tenantId,product.id,bin.id];
  const change = async amount => ownerPool.query(`UPDATE public.stock_balances SET on_hand_milli=$4
    WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3`,[...args,amount]);
  const check = async () => (await ownerPool.query(`SELECT b.on_hand_milli::int AS aggregate, l.on_hand_milli::int AS lot
    FROM public.stock_balances b JOIN public.lot_balances l USING (tenant_id,product_id,location_id)
    WHERE b.tenant_id=$1 AND b.product_id=$2 AND b.location_id=$3 AND l.lot_id='later'`,args)).rows[0];
  await change(8500);
  await ownerPool.query("UPDATE public.lot_balances SET on_hand_milli=1500 WHERE tenant_id=$1 AND lot_id='later'",[tenantId]);
  const preview = await post(url,{},admin);
  assert.deepEqual(preview.json().mismatchesBefore,{aggregate:1,lot:1});
  assert.deepEqual(await check(),{aggregate:8500,lot:1500});
  const interleaved = hook => new PostgresInventoryRepairRepository({
    async connect() {
      const client = await runtimePool.connect();
      return {release:err=>client.release(err),async query(sql,values) {
        await hook(sql);
        return client.query(sql,values);
      }};
    },
  });
  const failed = interleaved(async sql=>{
    if (sql.includes('INSERT INTO public.event_outbox')) throw new Error('forced repair failure');
  });
  await assert.rejects(failed.rebuild({...context,apply:true}),/forced repair failure/);
  assert.deepEqual(await check(),{aggregate:8500,lot:1500});
  const stale = interleaved(async sql=>{
    if (sql.includes('INSERT INTO public.stock_balances')) await change(8700);
  });
  await assert.rejects(stale.rebuild({...context,apply:true}),error=>error.code==='INVENTORY_REPAIR_CONFLICT');
  assert.deepEqual(await check(),{aggregate:8700,lot:1500});
  const result = await post(url,confirm,admin);
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().verified,true);
  assert.deepEqual(result.json().updates,{aggregate:1,lot:1});
  assert.deepEqual(await check(),{aggregate:8000,lot:1000});
  assert.equal((await post(url,confirm,admin)).json().applied,false);
  assert.equal((await ownerPool.query(`SELECT a.id FROM public.audit_log a
    JOIN public.event_outbox e ON e.source_audit_id=a.id AND e.tenant_id=a.tenant_id
    WHERE a.tenant_id=$1 AND a.action='inventory.projections.rebuild'`,[tenantId])).rowCount,1);
}
