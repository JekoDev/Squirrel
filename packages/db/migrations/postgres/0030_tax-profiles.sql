-- Historical rates carry no inferred jurisdiction or source.
ALTER TABLE public.products ADD COLUMN tax_profile text
  CHECK (tax_profile IS NULL OR (tax_rate_bps IS NOT NULL AND jsonb_typeof(tax_profile::jsonb) = 'object'));
ALTER TABLE public.order_lines ADD COLUMN tax_profile text
  CHECK (tax_profile IS NULL OR (tax_rate_bps IS NOT NULL AND jsonb_typeof(tax_profile::jsonb) = 'object'));
