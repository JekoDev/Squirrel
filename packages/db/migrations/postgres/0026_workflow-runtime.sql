-- Automated expiry has no interactive account. Preserve the account FK on all other audit events.
ALTER TABLE public.audit_log ADD COLUMN account_actor_id text GENERATED ALWAYS AS (
  CASE WHEN actor_id='system:workflow-expirer' AND action='workflow.approval.expired'
    AND resource_type='workflow_approval' THEN NULL ELSE actor_id END
) STORED;
ALTER TABLE public.audit_log ADD CONSTRAINT audit_account_actor
  FOREIGN KEY (tenant_id,account_actor_id) REFERENCES public.user_accounts(tenant_id,id);
ALTER TABLE public.audit_log DROP CONSTRAINT audit_log_tenant_id_actor_id_fkey;

CREATE TABLE public.workflow_runs (
  tenant_id text NOT NULL, id text NOT NULL, workflow_id text NOT NULL, workflow_version integer NOT NULL,
  event_id text NOT NULL, definition_snapshot_json jsonb NOT NULL, event_snapshot_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('running','waiting_approval','completed','rejected','expired','skipped')),
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, completed_at timestamptz,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,workflow_id,event_id),
  FOREIGN KEY (tenant_id,workflow_id,workflow_version)
    REFERENCES public.workflow_definition_versions(tenant_id,workflow_id,version),
  FOREIGN KEY (tenant_id,event_id) REFERENCES public.event_outbox(tenant_id,id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((definition_snapshot_json->>'id') IS NOT DISTINCT FROM workflow_id
    AND (event_snapshot_json->>'tenantId') IS NOT DISTINCT FROM tenant_id
    AND (event_snapshot_json->>'id') IS NOT DISTINCT FROM event_id),
  CHECK ((status IN ('running','waiting_approval'))=(completed_at IS NULL))
);
CREATE INDEX workflow_runs_recent ON public.workflow_runs(tenant_id,created_at DESC,id DESC);
CREATE TABLE public.workflow_step_runs (
  tenant_id text NOT NULL, id text NOT NULL, run_id text NOT NULL, step_id text NOT NULL,
  position integer NOT NULL CHECK (position>=0), input_json jsonb NOT NULL, result_json jsonb,
  status text NOT NULL CHECK (status IN ('completed','waiting_approval','approved','rejected','skipped','expired')),
  created_at timestamptz NOT NULL, completed_at timestamptz,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,run_id,step_id), UNIQUE (tenant_id,run_id,position),
  FOREIGN KEY (tenant_id,run_id) REFERENCES public.workflow_runs(tenant_id,id),
  CHECK ((status='waiting_approval')=(completed_at IS NULL))
);
CREATE TABLE public.workflow_approvals (
  tenant_id text NOT NULL, id text NOT NULL, run_id text NOT NULL, step_id text NOT NULL,
  action_digest text NOT NULL CHECK (action_digest ~ '^[0-9a-f]{64}$'), message text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  requested_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK (expires_at>requested_at),
  decided_at timestamptz, decided_by text,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,run_id,step_id),
  FOREIGN KEY (tenant_id,run_id,step_id) REFERENCES public.workflow_step_runs(tenant_id,run_id,step_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.user_accounts(tenant_id,id),
  CHECK ((status='pending')=(decided_at IS NULL)),
  CHECK ((status IN ('approved','rejected'))=(decided_by IS NOT NULL))
);
CREATE UNIQUE INDEX workflow_pending_step ON public.workflow_approvals(tenant_id,run_id) WHERE status='pending';
CREATE INDEX workflow_due ON public.workflow_approvals(tenant_id,expires_at) WHERE status='pending';
CREATE TABLE public.workflow_notifications (
  tenant_id text NOT NULL, id text NOT NULL, run_id text NOT NULL, step_id text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','notice','warning','critical')),
  title text NOT NULL, message text NOT NULL, created_at timestamptz NOT NULL, read_at timestamptz,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,run_id,step_id),
  FOREIGN KEY (tenant_id,run_id,step_id) REFERENCES public.workflow_step_runs(tenant_id,run_id,step_id)
);
CREATE INDEX workflow_notifications_recent ON public.workflow_notifications(tenant_id,created_at DESC,id DESC);
ALTER TABLE public.workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_runs_scope ON public.workflow_runs
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.workflow_step_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_step_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_step_runs_scope ON public.workflow_step_runs
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.workflow_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_approvals_scope ON public.workflow_approvals
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.workflow_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_notifications_scope ON public.workflow_notifications
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
