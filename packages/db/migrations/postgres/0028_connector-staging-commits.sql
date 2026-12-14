CREATE TABLE public.connector_staging_commits (
  tenant_id text NOT NULL, batch_id text NOT NULL, actor_id text NOT NULL,
  mapping_json jsonb NOT NULL, mapping_hash text NOT NULL,
  product_count integer NOT NULL CHECK (product_count BETWEEN 1 AND 500),
  committed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,batch_id),
  FOREIGN KEY (tenant_id,batch_id) REFERENCES public.connector_staging_batches(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);

ALTER TABLE public.connector_staging_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connector_staging_commits FORCE ROW LEVEL SECURITY;
CREATE POLICY connector_staging_commits_scope ON public.connector_staging_commits
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
