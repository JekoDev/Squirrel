ALTER TABLE public.user_accounts ADD COLUMN recovery_hash text
  CHECK (recovery_hash IS NULL OR recovery_hash ~ '^[0-9a-f]{64}$');
