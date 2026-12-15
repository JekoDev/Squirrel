CREATE TABLE public.brain_remote_quotas (
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  destination text NOT NULL CHECK(length(destination)=64),
  daily_limit integer CHECK(daily_limit BETWEEN 0 AND 10000000),
  usage_day text NOT NULL,
  used integer NOT NULL CHECK(used>=0),
  PRIMARY KEY (tenant_id,user_id,destination),
  FOREIGN KEY (tenant_id,user_id) REFERENCES public.user_accounts(tenant_id,id)
);
ALTER TABLE public.brain_remote_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brain_remote_quotas FORCE ROW LEVEL SECURITY;
CREATE POLICY brain_quota_tenant ON public.brain_remote_quotas
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.brain_remote_quotas
  FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard();
