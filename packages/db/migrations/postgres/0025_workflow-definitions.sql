CREATE TABLE public.workflow_definitions (
  tenant_id text NOT NULL, id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  name text NOT NULL, trigger_event_type text NOT NULL, current_version integer NOT NULL CHECK (current_version>0),
  active boolean NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX workflow_active_triggers ON public.workflow_definitions(tenant_id,trigger_event_type,id) WHERE active;
CREATE TABLE public.workflow_definition_versions (
  tenant_id text NOT NULL, workflow_id text NOT NULL, version integer NOT NULL CHECK (version>0),
  definition_json jsonb NOT NULL CHECK (jsonb_typeof(definition_json)='object'
    AND definition_json ? 'id' AND (definition_json->>'id') IS NOT DISTINCT FROM workflow_id),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,workflow_id,version),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES public.workflow_definitions(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id)
);
ALTER TABLE public.workflow_definitions ADD CONSTRAINT workflow_current_version
  FOREIGN KEY (tenant_id,id,current_version) REFERENCES public.workflow_definition_versions(tenant_id,workflow_id,version)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.workflow_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_definitions_scope ON public.workflow_definitions
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.workflow_definition_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_definition_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_definition_versions_scope ON public.workflow_definition_versions
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
