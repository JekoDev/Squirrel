CREATE TABLE public.tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  locale text NOT NULL DEFAULT 'en',
  timezone text NOT NULL DEFAULT 'Europe/Berlin',
  base_currency text NOT NULL DEFAULT 'EUR' CHECK (length(base_currency) = 3),
  created_at timestamptz NOT NULL
);

CREATE TABLE public.user_accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  username text NOT NULL,
  username_key text NOT NULL,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'warehouse_manager', 'operator', 'viewer')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, username_key)
);

CREATE TABLE public.warehouses (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  timezone text NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE public.auth_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  user_id text NOT NULL,
  session_token_hash text NOT NULL UNIQUE CHECK (session_token_hash ~ '^[a-f0-9]{64}$'),
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.user_accounts(tenant_id, id)
);

CREATE INDEX auth_sessions_expiry_idx ON public.auth_sessions(tenant_id, expires_at);
CREATE INDEX auth_sessions_user_idx ON public.auth_sessions(tenant_id, user_id);

CREATE TABLE public.user_warehouse_access (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  user_id text NOT NULL,
  warehouse_id text NOT NULL,
  access_level text NOT NULL CHECK (access_level IN ('view', 'edit')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id, warehouse_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES public.warehouses(tenant_id, id)
);

CREATE TABLE public.login_rate_limits (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  scope text NOT NULL CHECK (scope IN ('account', 'network')),
  key_hash text NOT NULL CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  failures integer NOT NULL CHECK (failures >= 0),
  window_started_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  PRIMARY KEY (tenant_id, scope, key_hash)
);

CREATE TABLE public.audit_log (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.user_accounts(tenant_id, id)
);

CREATE TABLE public.event_outbox (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  source_audit_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  payload_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'processing', 'delivered', 'dead_lettered', 'skipped')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  occurred_at timestamptz NOT NULL,
  available_at timestamptz NOT NULL,
  lease_owner text,
  lease_expires_at timestamptz,
  last_error text,
  completed_at timestamptz,
  CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (status <> 'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
  CHECK ((status IN ('delivered', 'skipped') AND completed_at IS NOT NULL)
      OR (status NOT IN ('delivered', 'skipped') AND completed_at IS NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_audit_id) REFERENCES public.audit_log(tenant_id, id)
);

CREATE INDEX event_outbox_ready_idx ON public.event_outbox(status, available_at, occurred_at);
CREATE INDEX event_outbox_lease_idx ON public.event_outbox(status, lease_expires_at);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_tenant_scope ON public.tenants
  USING (id = current_setting('app.tenant_id', true))
  WITH CHECK (id = current_setting('app.tenant_id', true));

ALTER TABLE public.user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY user_accounts_read_scope ON public.user_accounts FOR SELECT
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (
      SELECT 1
      FROM public.auth_sessions AS session_lookup
      WHERE session_lookup.tenant_id = user_accounts.tenant_id
        AND session_lookup.user_id = user_accounts.id
        AND session_lookup.session_token_hash = current_setting('app.session_token_hash', true)
        AND session_lookup.revoked_at IS NULL
        AND session_lookup.expires_at > statement_timestamp()
    )
  );
CREATE POLICY user_accounts_write_scope ON public.user_accounts FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses FORCE ROW LEVEL SECURITY;
CREATE POLICY warehouses_tenant_scope ON public.warehouses
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_sessions_read_scope ON public.auth_sessions FOR SELECT
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR session_token_hash = current_setting('app.session_token_hash', true)
  );
CREATE POLICY auth_sessions_write_scope ON public.auth_sessions FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.user_warehouse_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_warehouse_access FORCE ROW LEVEL SECURITY;
CREATE POLICY user_warehouse_access_tenant_scope ON public.user_warehouse_access
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.login_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_rate_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY login_rate_limits_tenant_scope ON public.login_rate_limits
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_tenant_scope ON public.audit_log
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY event_outbox_tenant_scope ON public.event_outbox
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
