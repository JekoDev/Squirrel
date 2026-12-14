CREATE TABLE public.advance_shipment_notices (
  tenant_id text NOT NULL, id text NOT NULL, purchase_order_id text NOT NULL, order_number text NOT NULL,
  warehouse_id text NOT NULL, warehouse_code text NOT NULL, supplier_id text NOT NULL, supplier_name text NOT NULL,
  expected_arrival date, tracking_reference text CHECK (length(tracking_reference)<=160),
  packages jsonb NOT NULL CHECK (jsonb_typeof(packages)='array' AND jsonb_array_length(packages)<=100),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'announced', version integer NOT NULL DEFAULT 1,
  changed_by text, changed_at timestamptz, cancellation_reason text CHECK (length(cancellation_reason)<=240),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,purchase_order_id,id),
  FOREIGN KEY (tenant_id,purchase_order_id) REFERENCES public.purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,warehouse_id) REFERENCES public.warehouses(tenant_id,id),
  FOREIGN KEY (tenant_id,supplier_id) REFERENCES public.suppliers(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,changed_by) REFERENCES public.user_accounts(tenant_id,id),
  CHECK ((status='announced' AND version=1 AND changed_by IS NULL AND changed_at IS NULL)
    OR (status IN ('arrived','cancelled') AND version=2 AND changed_by IS NOT NULL AND changed_at IS NOT NULL)),
  CHECK (status='cancelled' OR cancellation_reason IS NULL)
);

CREATE UNIQUE INDEX purchase_line_order_identity ON public.purchase_order_lines(tenant_id,purchase_order_id,id);
CREATE TABLE public.advance_shipment_notice_lines (
  tenant_id text NOT NULL, id text NOT NULL, notice_id text NOT NULL, purchase_order_id text NOT NULL,
  purchase_order_line_id text NOT NULL, line_number integer NOT NULL CHECK (line_number BETWEEN 1 AND 50),
  sku_snapshot text NOT NULL, product_name_snapshot text NOT NULL, uom_snapshot text NOT NULL,
  expected_milli bigint NOT NULL CHECK (expected_milli>0),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,notice_id,purchase_order_line_id),
  FOREIGN KEY (tenant_id,purchase_order_id,notice_id) REFERENCES public.advance_shipment_notices(tenant_id,purchase_order_id,id),
  FOREIGN KEY (tenant_id,purchase_order_id,purchase_order_line_id) REFERENCES public.purchase_order_lines(tenant_id,purchase_order_id,id)
);
CREATE INDEX asn_lines_by_order ON public.advance_shipment_notice_lines(tenant_id,purchase_order_id,purchase_order_line_id);

ALTER TABLE public.advance_shipment_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.advance_shipment_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY advance_shipment_notices_scope ON public.advance_shipment_notices
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.advance_shipment_notice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.advance_shipment_notice_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY advance_shipment_notice_lines_scope ON public.advance_shipment_notice_lines
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
