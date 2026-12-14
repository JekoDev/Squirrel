CREATE TABLE public.background_jobs (
  tenant_id text NOT NULL REFERENCES public.tenants(id), id text NOT NULL,
  job_type text NOT NULL CHECK (job_type IN ('workflow.approval.expire','workflow.schedule.tick')),
  payload_json jsonb NOT NULL CHECK (jsonb_typeof(payload_json)='object'),
  idempotency_key varchar(200) NOT NULL, request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','cancelled','dead_lettered')),
  scheduled_at timestamptz NOT NULL, available_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND max_attempts),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
  lease_owner text, lease_expires_at timestamptz, last_error text, completed_at timestamptz,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,idempotency_key),
  CHECK ((status='processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status<>'processing' AND lease_owner IS NULL AND lease_expires_at IS NULL)),
  CHECK ((status IN ('completed','cancelled')) = (completed_at IS NOT NULL)),
  CHECK (CASE WHEN job_type='workflow.approval.expire' THEN
      coalesce(jsonb_typeof(payload_json->'approvalId')='string' AND length(payload_json->>'approvalId') BETWEEN 1 AND 80,false)
    ELSE coalesce(jsonb_typeof(payload_json->'workflowId')='string' AND jsonb_typeof(payload_json->'eventId')='string'
      AND jsonb_typeof(payload_json->'workflowVersion')='number' AND (payload_json->>'workflowVersion') ~ '^[1-9][0-9]*$',false) END)
);
CREATE INDEX background_jobs_ready ON public.background_jobs(tenant_id,available_at,created_at,id) WHERE status='pending';
CREATE INDEX background_jobs_lease ON public.background_jobs(tenant_id,lease_expires_at) WHERE status='processing';
CREATE INDEX event_outbox_tenant_ready ON public.event_outbox(tenant_id,available_at,occurred_at,id) WHERE status='pending';
ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY background_jobs_scope ON public.background_jobs
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
