CREATE TABLE public.connector_runs (
  tenant_id text NOT NULL, id text NOT NULL, connector_id text NOT NULL, actor_id text NOT NULL,
  request_json jsonb NOT NULL, request_hash text NOT NULL, idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','processing','succeeded','partial','outcome_unknown','dead_lettered','cancelled')),
  attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 100),
  available_at timestamptz NOT NULL, lease_owner text, lease_expires_at timestamptz,
  last_error_code text, last_error text, result_json jsonb, completed_at timestamptz,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (attempts BETWEEN 0 AND max_attempts AND (status <> 'pending' OR attempts < max_attempts)),
  CHECK ((status='processing') = (lease_owner IS NOT NULL) AND (status='processing') = (lease_expires_at IS NOT NULL)),
  CHECK ((status IN ('processing','pending')) = (completed_at IS NULL)),
  CHECK ((request_json->>'direction' IN ('inbound','outbound') AND request_json->>'tenantId'=tenant_id
    AND request_json->>'connectorId'=connector_id AND request_json->>'idempotencyKey'=idempotency_key) IS TRUE)
);
CREATE INDEX connector_ready ON public.connector_runs(tenant_id,available_at,created_at,id) WHERE status='pending';
CREATE INDEX connector_expired ON public.connector_runs(tenant_id,lease_expires_at,id) WHERE status='processing';
CREATE INDEX connector_review ON public.connector_runs(tenant_id,status,updated_at DESC,id DESC);

CREATE TABLE public.connector_staging_batches (
  tenant_id text NOT NULL, id text NOT NULL, run_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','committed','discarded')),
  row_count integer NOT NULL CHECK (row_count >= 0), issues_json jsonb NOT NULL,
  next_cursor text, receipt_id text NOT NULL, remote_version text, created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,run_id),
  FOREIGN KEY (tenant_id,run_id) REFERENCES public.connector_runs(tenant_id,id)
);
CREATE INDEX connector_batches_recent ON public.connector_staging_batches(tenant_id,created_at DESC,id DESC);
CREATE TABLE public.connector_staging_rows (
  tenant_id text NOT NULL, batch_id text NOT NULL, row_number integer NOT NULL CHECK (row_number > 0),
  record_json jsonb NOT NULL, issues_json jsonb NOT NULL CHECK (jsonb_typeof(issues_json)='array'),
  PRIMARY KEY (tenant_id,batch_id,row_number),
  FOREIGN KEY (tenant_id,batch_id) REFERENCES public.connector_staging_batches(tenant_id,id)
);

ALTER TABLE public.connector_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connector_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY connector_runs_scope ON public.connector_runs
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.connector_staging_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connector_staging_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY connector_staging_batches_scope ON public.connector_staging_batches
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.connector_staging_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connector_staging_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY connector_staging_rows_scope ON public.connector_staging_rows
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
