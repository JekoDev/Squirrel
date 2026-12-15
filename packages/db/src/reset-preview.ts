import type { DatabaseSync } from 'node:sqlite';
import { sqliteTransaction } from './sqlite-transaction.ts';
import { withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from './postgres-tenant-transaction.ts';

type Driver = 'sqlite' | 'postgres';
type Table = { name: string; scoped: boolean };
const shared = [
  'pending_reset_setup',
  'qr_login_settings',
  'product_name_settings',
  'reorder_schedules',
  'brain_remote_quotas','brain_external_history',
  'order_confirmations',
  'tenant_brain_remote_selection',
  'message_deliveries','user_messages',
  'advance_shipment_notice_lines','advance_shipment_notices','audit_log','auth_sessions','background_jobs',
  'connector_runs','connector_staging_batches','connector_staging_commits','connector_staging_rows',
  'customer_return_receipts','customers','cycle_count_adjustments','dashboard_layout_revisions',
  'dashboard_layout_state','event_outbox','inventory_movements','locations','login_rate_limits',
  'lot_balances','lots','movement_serial_units','order_lines','order_package_allocations',
  'order_package_serial_units','order_packages','order_pick_tasks','orders','pick_confirmation_serial_units',
  'pick_confirmations','product_suppliers','products','purchase_order_discrepancies','purchase_order_lines',
  'purchase_orders','purchase_receipt_lines','putaway_task_serial_units','putaway_tasks',
  'quality_inspection_serial_units','quality_inspections','quality_rejection_dispositions',
  'reservation_serial_units','reservations','serial_units','stock_balances','suppliers',
  'tenant_brain_provider_settings','tenant_modules','user_accounts','user_warehouse_access',
  'warehouse_access_requests','warehouses','workflow_approvals','workflow_definition_versions',
  'workflow_definitions','workflow_notifications','workflow_runs','workflow_step_runs',
];
const specific = {
  sqlite: ['advance_shipment_notice_package_contents','advance_shipment_notice_packages',
    'cycle_count_adjustment_movements','cycle_count_serial_additions','cycle_count_serial_units',
    'idempotency_records','module_registry_tenants','pending_first_setup'],
  postgres: ['catalog_import_idempotency','customer_create_idempotency','cycle_count_decisions',
    'inventory_idempotency','package_shipments'],
};

export function resetTableNames(driver: Driver) {
  return [...shared, ...specific[driver]].sort();
}

// Only names in the reviewed manifest may reach SQL. Never interpolate a catalog or request value.
export function reviewedResetTables(driver: Driver, tables: readonly Table[]) {
  const scoped = resetTableNames(driver);
  const expected = new Map(scoped.map(name => [name, true]));
  expected.set('tenants', false);
  // Operator history survives reset and restore. Never export or clear it.
  expected.set('workspace_reset_log',true);
  expected.set(driver === 'sqlite' ? 'app_migrations' : 'squirrel_schema_migrations', false);
  for (const table of tables) {
    if (!expected.has(table.name) || expected.get(table.name) !== table.scoped) return null;
    expected.delete(table.name);
  }
  return expected.size === 0 ? scoped : null;
}

// Status filters are fixed by the two database contracts. Rows in different
// tables can describe the same job, so keep counts separate.
const unsettled = new Map([
  ['orders', "status = 'reserved'"],
  ['purchase_orders', "status IN ('open','partially_received')"],
  ['putaway_tasks', "status = 'open'"],
  ['quality_inspections', "status = 'open'"],
  ['workflow_runs', "status IN ('running','waiting_approval')"],
  ['workflow_approvals', "status = 'pending'"],
  ['background_jobs', "status IN ('pending','processing','dead_lettered')"],
  ['event_outbox', "status IN ('pending','processing','dead_lettered')"],
  ['connector_runs', "status IN ('pending','processing','partial','outcome_unknown','dead_lettered')"],
]);
function aggregates(name:string) {
  const condition=unsettled.get(name);
  // PostgreSQL resolves leading NULL-only UNION branches as text without an explicit type.
  return 'count(tenant_id) AS records, '+(condition ? 'count(*) FILTER (WHERE '+condition+')' : 'CAST(NULL AS BIGINT)')+' AS outstanding';
}
type Count = { name: string; records: number; outstanding: number | null };
// A count preview is informational. It confers no permission to erase records.
function preview(tenantId: string, counts: Count[] | null) {
  if (!counts || counts.some(row => !Number.isSafeInteger(row.records) || row.records < 0 ||
      (row.outstanding !== null && (!Number.isSafeInteger(row.outstanding) || row.outstanding < 0 || row.outstanding > row.records))))
    return { tenantId, status: 'schema_review_required' as const, counts: [], canReset: false as const };
  return { tenantId, status: 'preview_only' as const, counts, canReset: false as const };
}

export function sqliteResetPreview(db: DatabaseSync, tenantId: string) {
  return sqliteTransaction(db, () => {
    const tables = db.prepare(`SELECT t.name,
      EXISTS(SELECT 1 FROM pragma_table_info(t.name, 'main') WHERE name = 'tenant_id') AS scoped
      FROM main.sqlite_schema t WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_*'`).all();
    const names = reviewedResetTables('sqlite',tables.map(row=>({name:String(row.name), scoped:row.scoped===1})));
    if (!names) return preview(tenantId,null);
    return preview(tenantId,names.map(name=>{
      const row=db.prepare('SELECT '+aggregates(name)+' FROM main.'+name+' WHERE tenant_id = ?').get(tenantId);
      return {name,records:Number(row?.records),outstanding:row?.outstanding===null ? null : Number(row?.outstanding)};
    }));
  },'read-snapshot');
}

export function postgresResetPreview(pool: PostgresConnectionPool, tenantId: string) {
  return withPostgresTenantTransaction(pool,tenantId,client=>postgresResetPreviewInTransaction(client,tenantId),'read-snapshot');
}

export async function postgresResetPreviewInTransaction(client:PostgresQueryClient,tenantId:string) {
    // pg_catalog includes relations that are invisible to the runtime via information_schema.
    const catalog = await client.query(`SELECT c.relname AS name,
      EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
        AND NOT a.attisdropped AND a.attname='tenant_id'
        AND has_column_privilege(c.oid,a.attnum,'SELECT')) AS scoped
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','f','m')`) as {rows:Table[]};
    const names = reviewedResetTables('postgres',catalog.rows);
    if (!names) return preview(tenantId,null);
    const sql = names.map(name=>"SELECT '"+name+"' AS name, "+aggregates(name)+" FROM public."+name+" WHERE tenant_id = $1");
    const result = await client.query(sql.join(' UNION ALL '),[tenantId]) as {rows:{name:string;records:string;outstanding:string|null}[]};
    if (result.rows.length !== names.length) return preview(tenantId,null);
    return preview(tenantId,result.rows.map(row=>({name:row.name,records:Number(row.records),
      outstanding:row.outstanding===null ? null : Number(row.outstanding)})));
}
