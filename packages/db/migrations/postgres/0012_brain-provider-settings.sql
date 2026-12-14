CREATE TABLE public.tenant_brain_provider_settings (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider_kind text NOT NULL CHECK (provider_kind IN ('openai-compatible', 'ollama')),
  base_url text NOT NULL CHECK (length(btrim(base_url)) BETWEEN 1 AND 500),
  model text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 200),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES public.user_accounts(tenant_id, id)
);

ALTER TABLE public.tenant_brain_provider_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_brain_provider_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_brain_provider_settings_tenant_scope ON public.tenant_brain_provider_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
