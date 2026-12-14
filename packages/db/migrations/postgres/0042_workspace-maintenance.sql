-- Ordinary writes share a transaction lock. The maintenance process takes
-- the exclusive counterpart before reading any state, including active jobs.
CREATE FUNCTION public.squirrel_workspace_write_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  prior_id text;
  next_id text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF TG_TABLE_NAME = 'tenants' THEN prior_id := OLD.id;
    ELSE prior_id := OLD.tenant_id; END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF TG_TABLE_NAME = 'tenants' THEN next_id := NEW.id;
    ELSE next_id := NEW.tenant_id; END IF;
  END IF;
  IF prior_id IS NOT NULL AND NOT pg_try_advisory_xact_lock_shared(hashtextextended('squirrel:maintenance:' || prior_id, 0)) THEN
    RAISE EXCEPTION 'WORKSPACE_MAINTENANCE' USING ERRCODE = 'SQ001';
  END IF;
  IF next_id IS NOT NULL AND next_id IS DISTINCT FROM prior_id
     AND NOT pg_try_advisory_xact_lock_shared(hashtextextended('squirrel:maintenance:' || next_id, 0)) THEN
    RAISE EXCEPTION 'WORKSPACE_MAINTENANCE' USING ERRCODE = 'SQ001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  target text;
BEGIN
  FOR target IN
    SELECT c.relname FROM pg_catalog.pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND (c.relname='tenants' OR EXISTS (
        SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped))
  LOOP
    EXECUTE format('CREATE TRIGGER squirrel_workspace_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.squirrel_workspace_write_guard()', target);
  END LOOP;
END $$;
