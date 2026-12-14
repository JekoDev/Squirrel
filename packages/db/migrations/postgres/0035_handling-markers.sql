ALTER TABLE public.products
  ADD COLUMN handling_flags integer NOT NULL DEFAULT 0 CHECK (handling_flags BETWEEN 0 AND 7),
  ADD COLUMN handling_version integer NOT NULL DEFAULT 1 CHECK (handling_version > 0);
ALTER TABLE public.lots
  ADD COLUMN handling_flags integer NOT NULL DEFAULT 0 CHECK (handling_flags BETWEEN 0 AND 7),
  ADD COLUMN handling_version integer NOT NULL DEFAULT 1 CHECK (handling_version > 0);
