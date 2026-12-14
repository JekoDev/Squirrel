ALTER TABLE public.user_accounts
  ADD COLUMN totp_secret text,
  ADD COLUMN totp_step bigint,
  ADD CONSTRAINT authenticator_state CHECK (
    (totp_secret IS NULL AND totp_step IS NULL) OR
    (totp_secret IS NOT NULL AND totp_step IS NOT NULL AND totp_step >= 0)
  );
