ALTER TABLE public.products
  ADD COLUMN safety_stock_milli bigint NOT NULL DEFAULT 0 CHECK (safety_stock_milli >= 0);
