ALTER TABLE public.products
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'::text[]
  CHECK (cardinality(tags) <= 20 AND array_position(tags, NULL) IS NULL);

CREATE INDEX products_tenant_tags_gin_idx ON public.products USING gin(tags);
