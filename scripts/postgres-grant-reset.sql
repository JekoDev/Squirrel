-- Use a separate, non-owner LOGIN without SUPERUSER, BYPASSRLS or inherited runtime privileges.
-- This operator can reset a workspace and restore the preceding generation.
BEGIN;
DO $$
DECLARE
  op pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO op FROM pg_roles WHERE rolname='squirrel_reset_operator';
  IF NOT FOUND OR NOT op.rolcanlogin OR op.rolsuper OR op.rolbypassrls OR op.rolcreatedb
    OR op.rolcreaterole OR op.rolreplication THEN
    RAISE EXCEPTION 'A dedicated unprivileged operator login is required';
  END IF;
  IF EXISTS (SELECT FROM pg_auth_members WHERE member=op.oid OR roleid=op.oid)
    OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=op.oid)
    OR has_schema_privilege(op.oid,'public','CREATE')
    OR has_table_privilege(op.oid,'public.workspace_reset_log','UPDATE,DELETE,TRUNCATE')
  THEN RAISE EXCEPTION 'Unexpected operator privileges'; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO squirrel_reset_operator;
GRANT EXECUTE ON FUNCTION public.squirrel_journal_reset_allowed(text) TO squirrel_reset_operator;
GRANT SELECT ON public.squirrel_schema_migrations, public.tenants TO squirrel_reset_operator;
GRANT UPDATE (name,locale,timezone,base_currency,created_at,reset_generation,reset_operation)
  ON public.tenants TO squirrel_reset_operator;
GRANT SELECT, INSERT ON public.workspace_reset_log TO squirrel_reset_operator;
GRANT SELECT, INSERT, DELETE ON
  public.advance_shipment_notice_lines,
  public.advance_shipment_notices,
  public.audit_log,
  public.auth_sessions,
  public.background_jobs,
  public.brain_remote_quotas,
  public.qr_login_settings,
  public.product_name_settings,
  public.brain_external_history,
  public.reorder_schedules,
  public.catalog_import_idempotency,
  public.connector_runs,
  public.connector_staging_batches,
  public.connector_staging_commits,
  public.connector_staging_rows,
  public.customer_create_idempotency,
  public.customer_return_receipts,
  public.customers,
  public.cycle_count_adjustments,
  public.cycle_count_decisions,
  public.dashboard_layout_revisions,
  public.dashboard_layout_state,
  public.event_outbox,
  public.inventory_idempotency,
  public.inventory_movements,
  public.locations,
  public.login_rate_limits,
  public.lot_balances,
  public.lots,
  public.message_deliveries,
  public.movement_serial_units,
  public.order_confirmations,
  public.order_lines,
  public.order_package_allocations,
  public.order_package_serial_units,
  public.order_packages,
  public.order_pick_tasks,
  public.orders,
  public.package_shipments,
  public.pending_reset_setup,
  public.pick_confirmation_serial_units,
  public.pick_confirmations,
  public.product_suppliers,
  public.products,
  public.purchase_order_discrepancies,
  public.purchase_order_lines,
  public.purchase_orders,
  public.purchase_receipt_lines,
  public.putaway_task_serial_units,
  public.putaway_tasks,
  public.quality_inspection_serial_units,
  public.quality_inspections,
  public.quality_rejection_dispositions,
  public.reservation_serial_units,
  public.reservations,
  public.serial_units,
  public.stock_balances,
  public.suppliers,
  public.tenant_brain_provider_settings,
  public.tenant_brain_remote_selection,
  public.tenant_modules,
  public.user_accounts,
  public.user_messages,
  public.user_warehouse_access,
  public.warehouse_access_requests,
  public.warehouses,
  public.workflow_approvals,
  public.workflow_definition_versions,
  public.workflow_definitions,
  public.workflow_notifications,
  public.workflow_runs,
  public.workflow_step_runs
  TO squirrel_reset_operator;
GRANT UPDATE (code_hash, expires_ms) ON public.pending_reset_setup TO squirrel_reset_operator;
GRANT UPDATE (recovery_hash) ON public.user_accounts TO squirrel_reset_operator;
GRANT UPDATE (status,lease_owner,lease_expires_at,last_error) ON public.event_outbox,public.background_jobs TO squirrel_reset_operator;
GRANT UPDATE (status,lease_owner,lease_expires_at,last_error,last_error_code,completed_at) ON public.connector_runs TO squirrel_reset_operator;
COMMIT;
