CREATE TABLE public.reorder_schedules (
  tenant_id text NOT NULL,
  warehouse_id text NOT NULL,
  revision text NOT NULL,
  interval_minutes integer NOT NULL CHECK (interval_minutes BETWEEN 0 AND 43200),
  limit_milli bigint NOT NULL CHECK (limit_milli BETWEEN 1 AND 9000000000000),
  next_at text NOT NULL,
  checked_at text,
  batch_id text NOT NULL,
  entries text NOT NULL,
  PRIMARY KEY (tenant_id,warehouse_id),
  FOREIGN KEY (tenant_id,warehouse_id) REFERENCES public.warehouses(tenant_id,id)
);
CREATE INDEX reorder_due ON public.reorder_schedules(tenant_id,next_at) WHERE interval_minutes>0;
ALTER TABLE public.reorder_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reorder_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY reorder_tenant ON public.reorder_schedules
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.reorder_schedules
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();
