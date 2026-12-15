CREATE TABLE public.product_name_settings (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id),
  allow_duplicates boolean NOT NULL,
  revision text NOT NULL CHECK (length(revision)=36)
);
ALTER TABLE public.product_name_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_name_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY product_names_tenant ON public.product_name_settings
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.product_name_settings
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();
