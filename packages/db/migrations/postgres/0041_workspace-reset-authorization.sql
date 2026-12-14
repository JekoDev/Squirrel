ALTER TABLE public.tenants ADD COLUMN reset_generation integer NOT NULL DEFAULT 0 CHECK (reset_generation >= 0);
ALTER TABLE public.auth_sessions ADD COLUMN reset_grant_hash text
  CHECK (reset_grant_hash IS NULL OR reset_grant_hash ~ '^[0-9a-f]{64}$');
