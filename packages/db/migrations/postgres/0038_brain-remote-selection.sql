CREATE TABLE public.tenant_brain_remote_selection (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id),
  destination text NOT NULL CHECK(length(destination)=64),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,updated_by) REFERENCES public.user_accounts(tenant_id,id)
);
ALTER TABLE public.tenant_brain_remote_selection ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_brain_remote_selection FORCE ROW LEVEL SECURITY;
CREATE POLICY brain_remote_selection_tenant ON public.tenant_brain_remote_selection
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
