CREATE TABLE public.pending_reset_setup (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id),
  generation integer NOT NULL CHECK (generation > 0),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_ms bigint NOT NULL CHECK (expires_ms > 0)
);

ALTER TABLE public.pending_reset_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_reset_setup FORCE ROW LEVEL SECURITY;
CREATE POLICY pending_reset_setup_scope ON public.pending_reset_setup
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.pending_reset_setup
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();
