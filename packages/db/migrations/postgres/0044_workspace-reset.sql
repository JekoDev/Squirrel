ALTER TABLE public.tenants ADD COLUMN reset_operation text
  CHECK (reset_operation IS NULL OR reset_operation ~ '^[0-9a-f]{64}$');

CREATE TABLE public.workspace_reset_log (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  operation_id text NOT NULL CHECK (operation_id ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  generation integer NOT NULL CHECK (generation > 0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  result text NOT NULL CHECK (result='completed'),
  PRIMARY KEY (tenant_id,operation_id),
  UNIQUE (tenant_id,generation)
);
ALTER TABLE public.workspace_reset_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_reset_log FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_reset_log_scope ON public.workspace_reset_log
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.workspace_reset_log
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();

-- A transaction-local setting alone never authorizes a journal change.
-- Only an operator with a fresh log row and the exclusive workspace lock
-- can remove this tenant's append-only entries. Updates and truncation fail.
CREATE FUNCTION public.squirrel_journal_reset_allowed(workspace text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF current_setting('app.reset_operation',true) IS NULL
    OR NOT has_table_privilege(current_user,'public.workspace_reset_log','INSERT')
    OR NOT has_column_privilege(current_user,'public.tenants','reset_generation','UPDATE')
    OR NOT pg_try_advisory_xact_lock(hashtextextended('squirrel:maintenance:'||workspace,0))
  THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT FROM public.workspace_reset_log l JOIN public.tenants t ON t.id=l.tenant_id
    WHERE l.tenant_id=workspace AND l.xmin=pg_current_xact_id()::xid
      AND l.operation_id=current_setting('app.reset_operation',true)
      AND l.generation=t.reset_generation+1
  );
END $$;

CREATE OR REPLACE FUNCTION public.reject_inventory_movement_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF public.squirrel_journal_reset_allowed(OLD.tenant_id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'INVENTORY_MOVEMENT_APPEND_ONLY' USING ERRCODE = '23514';
END $$;
CREATE OR REPLACE FUNCTION public.reject_serial_evidence_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF public.squirrel_journal_reset_allowed(OLD.tenant_id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'SERIAL_EVIDENCE_APPEND_ONLY' USING ERRCODE = '23514';
END $$;
