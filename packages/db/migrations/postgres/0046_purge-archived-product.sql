-- Keep direct DELETE off the runtime role. A referenced product remains protected by foreign keys.
CREATE FUNCTION public.purge_archived_product(actor text, product text, expected bigint, confirmation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH removed AS (
    DELETE FROM public.products p
    WHERE p.tenant_id = current_setting('app.tenant_id', true)
      AND p.id = product AND NOT p.active AND p.version = expected AND p.sku = confirmation
      AND EXISTS (SELECT 1 FROM public.user_accounts u
                  WHERE u.tenant_id = p.tenant_id AND u.id = actor AND u.active AND u.role = 'admin')
    RETURNING p.id
  )
  SELECT EXISTS (SELECT 1 FROM removed);
$$;
REVOKE ALL ON FUNCTION public.purge_archived_product(text,text,bigint,text) FROM PUBLIC;
