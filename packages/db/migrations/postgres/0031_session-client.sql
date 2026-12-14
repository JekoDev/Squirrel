ALTER TABLE public.auth_sessions ADD COLUMN client_label text
  CHECK (client_label IS NULL OR length(client_label) BETWEEN 1 AND 64);
