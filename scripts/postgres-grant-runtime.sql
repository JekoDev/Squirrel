-- Run after migrations as a database administrator or a role with grant options
-- on the public schema and every affected object.
-- This targets a Squirrel-dedicated database and removes PUBLIC access from public objects.
-- The runtime role must be created separately with a password supplied through
-- the database's secure credential workflow.
BEGIN;

DO $$
DECLARE
  runtime_role pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO runtime_role FROM pg_roles WHERE rolname = 'squirrel_runtime';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SQUIRREL_RUNTIME_ROLE_MISSING: create squirrel_runtime first';
  END IF;
  IF NOT runtime_role.rolcanlogin OR runtime_role.rolsuper OR runtime_role.rolcreatedb OR runtime_role.rolcreaterole
     OR runtime_role.rolreplication OR runtime_role.rolbypassrls THEN
    RAISE EXCEPTION 'SQUIRREL_RUNTIME_ROLE_PRIVILEGED: runtime role must be login-capable and have no elevated attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = runtime_role.oid OR roleid = runtime_role.oid
  ) THEN
    RAISE EXCEPTION 'SQUIRREL_RUNTIME_ROLE_MEMBERSHIP: keep the runtime role outside other role memberships';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datdba = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_type WHERE typowner = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_extension WHERE extowner = runtime_role.oid)
     OR EXISTS (SELECT 1 FROM pg_largeobject_metadata WHERE lomowner = runtime_role.oid) THEN
    RAISE EXCEPTION 'SQUIRREL_RUNTIME_ROLE_OWNS_OBJECTS: runtime role must not own database objects';
  END IF;
END
$$;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM squirrel_runtime;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM squirrel_runtime;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM squirrel_runtime;
REVOKE ALL PRIVILEGES ON SCHEMA public FROM squirrel_runtime;
REVOKE CREATE ON SCHEMA public FROM squirrel_runtime;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO squirrel_runtime;

-- Applying the baseline also turns off optional tenant provisioning.
REVOKE INSERT (id, name, locale, timezone, created_at) ON TABLE public.tenants FROM squirrel_runtime;
GRANT SELECT ON TABLE public.tenants TO squirrel_runtime;
GRANT SELECT, DELETE ON TABLE public.pending_reset_setup TO squirrel_runtime;
GRANT SELECT (tenant_id) ON TABLE public.workspace_reset_log TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.customers, public.customer_create_idempotency TO squirrel_runtime;
GRANT UPDATE (name, name_key, email, phone, address_line1, address_line2, postal_code, city, region, country,
  active, version, updated_at) ON TABLE public.customers TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.orders, public.order_lines, public.reservations,
  public.reservation_serial_units, public.order_pick_tasks, public.inventory_idempotency TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.quality_inspections, public.quality_inspection_serial_units, public.customer_return_receipts TO squirrel_runtime;
GRANT SELECT ON TABLE public.pick_confirmations TO squirrel_runtime;
GRANT UPDATE (status) ON TABLE public.orders, public.reservations TO squirrel_runtime;
GRANT UPDATE (status, updated_at) ON TABLE public.reservation_serial_units TO squirrel_runtime;
GRANT UPDATE (status, assigned_user_id, assigned_by, assigned_at, version, updated_at)
  ON TABLE public.order_pick_tasks TO squirrel_runtime;
GRANT UPDATE (reserved_milli, version, updated_at) ON TABLE public.stock_balances, public.lot_balances TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.warehouses TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.products, public.locations TO squirrel_runtime;
GRANT EXECUTE ON FUNCTION public.purge_archived_product(text,text,bigint,text) TO squirrel_runtime;
GRANT INSERT ON TABLE public.lots, public.serial_units TO squirrel_runtime;
GRANT SELECT ON TABLE public.lots, public.lot_balances TO squirrel_runtime;
GRANT UPDATE (context_note) ON TABLE public.products, public.lots, public.locations TO squirrel_runtime;
GRANT UPDATE (handling_flags, handling_version) ON TABLE public.products, public.lots TO squirrel_runtime;
GRANT SELECT ON TABLE public.inventory_movements TO squirrel_runtime;
GRANT SELECT ON TABLE public.serial_units, public.movement_serial_units TO squirrel_runtime;
GRANT INSERT ON TABLE public.stock_balances, public.lot_balances, public.inventory_movements, public.movement_serial_units TO squirrel_runtime;
GRANT UPDATE (on_hand_milli) ON TABLE public.stock_balances, public.lot_balances TO squirrel_runtime;
GRANT UPDATE (location_id, quantity_milli) ON TABLE public.reservations TO squirrel_runtime;
GRANT UPDATE (reservation_id) ON TABLE public.reservation_serial_units TO squirrel_runtime;
GRANT INSERT ON TABLE public.pick_confirmations TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.pick_confirmation_serial_units TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.order_package_allocations, public.package_shipments TO squirrel_runtime;
GRANT SELECT ON TABLE public.order_packages, public.order_package_serial_units TO squirrel_runtime;
GRANT INSERT (tenant_id,id,order_id,package_code,status,created_by,created_at),
  UPDATE (status,voided_by,voided_at,void_reason,shipped_at) ON TABLE public.order_packages TO squirrel_runtime;
GRANT INSERT, UPDATE (status) ON TABLE public.order_package_serial_units TO squirrel_runtime;
GRANT UPDATE (shipped_milli) ON TABLE public.order_lines, public.pick_confirmations TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.putaway_tasks, public.putaway_task_serial_units, public.quality_rejection_dispositions TO squirrel_runtime;
GRANT UPDATE (pending_milli,accepted_milli,held_milli,rejected_milli,status,reason,quarantine_location_id,updated_by,updated_at)
  ON TABLE public.quality_inspections TO squirrel_runtime;
GRANT UPDATE (status,updated_at) ON TABLE public.quality_inspection_serial_units, public.putaway_task_serial_units TO squirrel_runtime;
GRANT UPDATE (completed_milli,status,updated_by,updated_at) ON TABLE public.putaway_tasks TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.cycle_count_adjustments, public.cycle_count_decisions TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (status,version,resolved_by,resolved_at,resolution_note,resolution_action)
  ON TABLE public.purchase_order_discrepancies TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.advance_shipment_notice_lines TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (status,version,changed_by,changed_at,cancellation_reason)
  ON TABLE public.advance_shipment_notices TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.suppliers, public.purchase_orders, public.purchase_receipt_lines TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE (supplier_sku,unit_cost_minor,currency_code,order_multiple_milli,
  minimum_order_milli,lead_time_days,preferred,version,updated_by,updated_at)
  ON TABLE public.product_suppliers TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.purchase_order_lines TO squirrel_runtime;
GRANT UPDATE (supplier_id,warehouse_id,status,expected_date,version,updated_at) ON TABLE public.purchase_orders TO squirrel_runtime;
GRANT UPDATE (line_number,product_id,sku_snapshot,name_snapshot,uom_snapshot,ordered_milli,received_milli,
  supplier_sku_snapshot,supplier_unit_cost_minor,supplier_currency_code) ON TABLE public.purchase_order_lines TO squirrel_runtime;
GRANT UPDATE (shipped_at) ON TABLE public.orders TO squirrel_runtime;
GRANT UPDATE (name, category, barcode, internal_barcode, tags, unit_volume_cm3, sale_price_minor, tax_rate_bps, tax_profile,
  reorder_point_milli, safety_stock_milli, max_stock_milli, rotation_policy, active, version)
  ON TABLE public.products TO squirrel_runtime;
GRANT UPDATE (name, parent_id, active, version, capacity_cm3) ON TABLE public.locations TO squirrel_runtime;
GRANT SELECT ON TABLE public.stock_balances TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.catalog_import_idempotency TO squirrel_runtime;
GRANT UPDATE (response_json) ON TABLE public.catalog_import_idempotency TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.brain_external_history TO squirrel_runtime;
GRANT UPDATE (sealed, outcome) ON TABLE public.brain_external_history TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.order_confirmations TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (daily_limit, usage_day, used) ON TABLE public.brain_remote_quotas TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (enabled, revision) ON TABLE public.qr_login_settings TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (allow_duplicates, revision) ON TABLE public.product_name_settings TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE public.reorder_schedules TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.user_messages, public.message_deliveries TO squirrel_runtime;
GRANT UPDATE (read_at, confirmed_at) ON TABLE public.message_deliveries TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.user_accounts TO squirrel_runtime;
GRANT UPDATE (password_hash, recovery_hash, totp_secret, totp_step, display_name, role, active) ON TABLE public.user_accounts TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.auth_sessions TO squirrel_runtime;
GRANT UPDATE (revoked_at, reset_grant_hash) ON TABLE public.auth_sessions TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_warehouse_access TO squirrel_runtime;
GRANT UPDATE (access_level, updated_at) ON TABLE public.user_warehouse_access TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.warehouse_access_requests TO squirrel_runtime;
GRANT UPDATE (status, decision_by, decision_reason, decided_at) ON TABLE public.warehouse_access_requests TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.tenant_brain_remote_selection TO squirrel_runtime;
GRANT UPDATE (destination, updated_by, updated_at) ON TABLE public.tenant_brain_remote_selection TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.tenant_brain_provider_settings TO squirrel_runtime;
GRANT UPDATE (provider_kind, base_url, model, updated_by, updated_at) ON TABLE public.tenant_brain_provider_settings TO squirrel_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.login_rate_limits TO squirrel_runtime;
GRANT UPDATE (failures, window_started_at_ms, updated_at_ms) ON TABLE public.login_rate_limits TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.workflow_definitions, public.workflow_definition_versions TO squirrel_runtime;
GRANT UPDATE (name,trigger_event_type,current_version,active,updated_at,archived_at) ON TABLE public.workflow_definitions TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.workflow_runs, public.workflow_step_runs,
  public.workflow_approvals, public.workflow_notifications TO squirrel_runtime;
GRANT UPDATE (status,updated_at,completed_at) ON TABLE public.workflow_runs TO squirrel_runtime;
GRANT UPDATE (status,result_json,completed_at) ON TABLE public.workflow_step_runs TO squirrel_runtime;
GRANT UPDATE (status,decided_by,decided_at) ON TABLE public.workflow_approvals TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.connector_runs, public.connector_staging_batches, public.connector_staging_rows TO squirrel_runtime;
GRANT UPDATE (status, attempts, available_at, lease_owner, lease_expires_at, last_error_code, last_error, result_json, completed_at, updated_at)
  ON TABLE public.connector_runs TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.connector_staging_commits TO squirrel_runtime;
GRANT UPDATE (status) ON TABLE public.connector_staging_batches TO squirrel_runtime;
GRANT SELECT, INSERT ON TABLE public.dashboard_layout_state, public.dashboard_layout_revisions, public.tenant_modules TO squirrel_runtime;
GRANT UPDATE (current_version, published_revision_id, draft_revision_id, updated_at) ON TABLE public.dashboard_layout_state TO squirrel_runtime;
GRANT UPDATE (module_version, enabled, version, updated_by, updated_at) ON TABLE public.tenant_modules TO squirrel_runtime;
GRANT DELETE ON TABLE public.dashboard_layout_revisions TO squirrel_runtime;
GRANT INSERT ON TABLE public.audit_log, public.event_outbox TO squirrel_runtime;
-- The admin reset preview counts rows under forced RLS. Keep audit payloads private.
GRANT SELECT (tenant_id) ON TABLE public.audit_log TO squirrel_runtime;
GRANT SELECT, UPDATE (status,attempts,available_at,lease_owner,lease_expires_at,last_error,completed_at)
  ON TABLE public.event_outbox TO squirrel_runtime;
GRANT SELECT, INSERT, UPDATE (status,attempts,available_at,lease_owner,lease_expires_at,last_error,completed_at,updated_at)
  ON TABLE public.background_jobs TO squirrel_runtime;

REVOKE ALL ON TABLE public.squirrel_schema_migrations FROM squirrel_runtime;

DO $$
BEGIN
  IF has_schema_privilege('squirrel_runtime', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'SQUIRREL_PUBLIC_SCHEMA_CREATE: revoke CREATE on schema public from PUBLIC before granting runtime access';
  END IF;
END
$$;

COMMIT;
