ALTER TABLE public.quality_inspections ADD UNIQUE
  (tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli);
CREATE TABLE public.customer_return_receipts (
  tenant_id text NOT NULL, id text NOT NULL, order_id text NOT NULL, order_line_id text NOT NULL,
  product_id text NOT NULL, lot_id text NOT NULL, receiving_location_id text NOT NULL,
  inventory_movement_id text NOT NULL, quality_inspection_id text NOT NULL,
  quantity_milli bigint NOT NULL CHECK (quantity_milli>0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  actor_id text NOT NULL, received_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,inventory_movement_id),
  UNIQUE (tenant_id,quality_inspection_id),
  FOREIGN KEY (tenant_id,order_id,order_line_id) REFERENCES public.order_lines(tenant_id,order_id,id),
  FOREIGN KEY (tenant_id,order_line_id,product_id) REFERENCES public.order_lines(tenant_id,id,product_id),
  FOREIGN KEY (tenant_id,quality_inspection_id,inventory_movement_id,product_id,lot_id,receiving_location_id,quantity_milli)
    REFERENCES public.quality_inspections(tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX returns_by_line_lot ON public.customer_return_receipts(tenant_id,order_line_id,lot_id);
ALTER TABLE public.customer_return_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_return_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_returns_scope ON public.customer_return_receipts
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
