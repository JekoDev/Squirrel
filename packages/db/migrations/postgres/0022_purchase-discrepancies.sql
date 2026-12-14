-- Historical line snapshots survive subsequent edits after resolution.
CREATE TABLE public.purchase_order_discrepancies (
  tenant_id text NOT NULL, id text NOT NULL, purchase_order_id text NOT NULL,
  purchase_order_line_id text NOT NULL, order_number text NOT NULL, line_number integer NOT NULL CHECK (line_number>0),
  sku_snapshot text NOT NULL, warehouse_id text NOT NULL, warehouse_code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('shortage','overage','wrong_item','damaged','documentation','other')),
  expected_milli bigint NOT NULL CHECK (expected_milli>=0),
  observed_milli bigint NOT NULL CHECK (observed_milli>=0),
  note text NOT NULL CHECK (length(note) BETWEEN 3 AND 240),
  reported_by text NOT NULL, reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'open', version integer NOT NULL DEFAULT 1,
  resolved_by text, resolved_at timestamptz, resolution_note text, resolution_action text,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,purchase_order_id) REFERENCES public.purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,warehouse_id) REFERENCES public.warehouses(tenant_id,id),
  FOREIGN KEY (tenant_id,reported_by) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,resolved_by) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (CASE kind WHEN 'shortage' THEN observed_milli<expected_milli
    WHEN 'overage' THEN observed_milli>expected_milli ELSE observed_milli>0 END),
  CHECK ((status='open' AND version=1 AND resolved_by IS NULL AND resolved_at IS NULL
      AND resolution_note IS NULL AND resolution_action IS NULL)
    OR (status='resolved' AND version=2 AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL
      AND resolution_note IS NOT NULL AND length(resolution_note) BETWEEN 3 AND 240
      AND resolution_action IS NOT NULL AND resolution_action IN ('supplier_credit','replacement','refund','no_action','other')))
);
CREATE INDEX open_discrepancies_by_order ON public.purchase_order_discrepancies(tenant_id,purchase_order_id) WHERE status='open';
ALTER TABLE public.purchase_order_discrepancies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_discrepancies FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_discrepancies_scope ON public.purchase_order_discrepancies
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
