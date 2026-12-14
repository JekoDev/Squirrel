-- The state row is also the first-boot marker and the per-tenant lock for module changes.
CREATE TABLE public.dashboard_layout_revisions (
  tenant_id text NOT NULL REFERENCES public.tenants(id), id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('draft','published')),
  layout_json jsonb NOT NULL CHECK (jsonb_typeof(layout_json)='object'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,version),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE TABLE public.dashboard_layout_state (
  tenant_id text PRIMARY KEY REFERENCES public.tenants(id),
  current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  published_revision_id text, draft_revision_id text, updated_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,published_revision_id) REFERENCES public.dashboard_layout_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,draft_revision_id) REFERENCES public.dashboard_layout_revisions(tenant_id,id)
);
CREATE TABLE public.tenant_modules (
  tenant_id text NOT NULL REFERENCES public.dashboard_layout_state(tenant_id),
  module_id text NOT NULL, module_version text NOT NULL, enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  updated_by text, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,module_id),
  FOREIGN KEY (tenant_id,updated_by) REFERENCES public.user_accounts(tenant_id,id)
);

ALTER TABLE public.dashboard_layout_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_layout_state FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_layout_state_scope ON public.dashboard_layout_state
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.dashboard_layout_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_layout_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_layout_revisions_scope ON public.dashboard_layout_revisions
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.tenant_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_modules_scope ON public.tenant_modules
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
