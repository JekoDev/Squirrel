CREATE TABLE public.brain_external_history (
  tenant_id text NOT NULL,
  id text NOT NULL,
  actor_id text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  started_at text NOT NULL,
  expires_at text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('started','answered','failed')),
  sealed text NOT NULL,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX brain_history_time ON public.brain_external_history(tenant_id,started_at DESC,id DESC);
CREATE INDEX brain_history_expiry ON public.brain_external_history(tenant_id,expires_at);
ALTER TABLE public.brain_external_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_external_history FORCE ROW LEVEL SECURITY;
CREATE POLICY brain_history_tenant ON public.brain_external_history
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
