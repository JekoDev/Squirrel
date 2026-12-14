CREATE TABLE public.warehouse_access_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  requester_id text NOT NULL,
  warehouse_id text NOT NULL,
  requested_access_level text NOT NULL CHECK (requested_access_level IN ('view', 'edit')),
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'denied')),
  note text,
  decision_by text,
  decision_reason text,
  created_at timestamptz NOT NULL,
  decided_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, requester_id) REFERENCES public.user_accounts(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES public.warehouses(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, decision_by) REFERENCES public.user_accounts(tenant_id, id),
  CHECK ((status = 'pending' AND decision_by IS NULL AND decided_at IS NULL)
      OR (status <> 'pending' AND decision_by IS NOT NULL AND decided_at IS NOT NULL))
);

CREATE UNIQUE INDEX warehouse_access_requests_pending_user_warehouse_idx
  ON public.warehouse_access_requests(tenant_id, requester_id, warehouse_id)
  WHERE status = 'pending';
CREATE INDEX warehouse_access_requests_visible_idx
  ON public.warehouse_access_requests(tenant_id, status, created_at DESC, id);
CREATE INDEX warehouse_access_requests_warehouse_idx
  ON public.warehouse_access_requests(tenant_id, warehouse_id, status, created_at);

ALTER TABLE public.warehouse_access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_access_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY warehouse_access_requests_tenant_scope ON public.warehouse_access_requests
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
