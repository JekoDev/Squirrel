CREATE TABLE public.qr_login_settings (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id),
  enabled boolean NOT NULL,
  revision text NOT NULL CHECK (length(revision)=36)
);
ALTER TABLE public.qr_login_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qr_login_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY qr_login_tenant ON public.qr_login_settings
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.qr_login_settings
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();
