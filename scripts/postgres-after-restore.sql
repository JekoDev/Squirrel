-- Run only against an isolated, restored cluster, before bringing up any writers.
-- psql requires target_cluster and recovery_generation. See docs/encrypted-backups.md.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
SET LOCAL lock_timeout = '5s';
SELECT set_config('squirrel.target_cluster', :'target_cluster', true),
       set_config('squirrel.recovery_generation', :'recovery_generation', true);
DO $guard$
DECLARE
  next_generation integer := current_setting('squirrel.recovery_generation')::integer;
BEGIN
  IF current_setting('squirrel.target_cluster') IS DISTINCT FROM
     (SELECT system_identifier::text FROM pg_control_system()) THEN
    RAISE EXCEPTION 'Unexpected recovery cluster';
  END IF;
  LOCK TABLE public.tenants, public.user_accounts, public.auth_sessions,
    public.pending_reset_setup, public.event_outbox, public.background_jobs,
    public.connector_runs IN ACCESS EXCLUSIVE MODE;
  IF next_generation NOT BETWEEN 1 AND 2147483645 OR
     EXISTS (SELECT FROM public.tenants WHERE reset_generation >= next_generation) THEN
    RAISE EXCEPTION 'Recovery generation must exceed every archived generation';
  END IF;
  IF EXISTS (SELECT FROM public.pending_reset_setup) THEN
    RAISE EXCEPTION 'Pending workspace reset requires separate recovery review';
  END IF;
END $guard$;

UPDATE public.auth_sessions SET revoked_at=clock_timestamp(),reset_grant_hash=NULL
  WHERE revoked_at IS NULL;
UPDATE public.user_accounts SET recovery_hash=NULL WHERE recovery_hash IS NOT NULL;
-- Keep uninitialized workspaces eligible for their private first-account flow.
UPDATE public.tenants t SET reset_generation=current_setting('squirrel.recovery_generation')::integer
  WHERE EXISTS (SELECT FROM public.user_accounts u WHERE u.tenant_id=t.id);
UPDATE public.event_outbox SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,
  last_error='RESTORE_REVIEW' WHERE status IN ('pending','processing');
UPDATE public.background_jobs SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,
  last_error='RESTORE_REVIEW' WHERE status IN ('pending','processing');
UPDATE public.connector_runs SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,
  completed_at=clock_timestamp(),last_error_code='RESTORE_REVIEW',last_error='RESTORE_REVIEW'
  WHERE status IN ('pending','processing');
COMMIT;
