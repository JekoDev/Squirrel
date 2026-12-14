ALTER TABLE public.products
  ADD COLUMN rotation_policy text NOT NULL DEFAULT 'fefo'
    CHECK (rotation_policy IN ('fefo', 'fifo', 'lifo'));
