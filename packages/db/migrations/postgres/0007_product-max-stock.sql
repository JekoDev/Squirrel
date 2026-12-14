ALTER TABLE public.products
  ADD COLUMN max_stock_milli bigint CHECK (max_stock_milli IS NULL OR max_stock_milli >= 0);
