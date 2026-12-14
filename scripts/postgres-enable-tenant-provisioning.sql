-- Optional. Run after postgres-grant-runtime.sql in a dedicated Squirrel database.
-- The application also requires SQUIRREL_TENANT_PROVISIONER_IDS.
GRANT INSERT (id, name, locale, timezone, created_at) ON TABLE public.tenants TO squirrel_runtime;
