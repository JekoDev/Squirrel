ALTER TABLE public.workflow_definitions ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT workflow_archive_inactive CHECK (archived_at IS NULL OR NOT active);
