CREATE TABLE public.purchase_orders (
  tenant_id text NOT NULL, id text NOT NULL, order_number text NOT NULL, supplier_id text NOT NULL, warehouse_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','partially_received','received','cancelled')),
  expected_date date, version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,order_number),
  FOREIGN KEY (tenant_id,supplier_id) REFERENCES public.suppliers(tenant_id,id),
  FOREIGN KEY (tenant_id,warehouse_id) REFERENCES public.warehouses(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX purchase_orders_site ON public.purchase_orders(tenant_id,warehouse_id,created_at DESC);

CREATE TABLE public.purchase_order_lines (
  tenant_id text NOT NULL, id text NOT NULL, purchase_order_id text NOT NULL, line_number integer NOT NULL CHECK (line_number BETWEEN 1 AND 50),
  product_id text NOT NULL, sku_snapshot text NOT NULL, name_snapshot text NOT NULL, uom_snapshot text NOT NULL,
  ordered_milli bigint NOT NULL CHECK (ordered_milli>0), received_milli bigint NOT NULL DEFAULT 0 CHECK (received_milli BETWEEN 0 AND ordered_milli),
  supplier_sku_snapshot text, supplier_unit_cost_minor bigint CHECK (supplier_unit_cost_minor>=0), supplier_currency_code text,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,purchase_order_id,id,product_id),
  UNIQUE (tenant_id,purchase_order_id,line_number) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id,purchase_order_id,product_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id,purchase_order_id) REFERENCES public.purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,product_id) REFERENCES public.products(tenant_id,id)
);

CREATE TABLE public.purchase_receipt_lines (
  tenant_id text NOT NULL, id text NOT NULL, purchase_order_id text NOT NULL, purchase_order_line_id text NOT NULL,
  product_id text NOT NULL, inventory_movement_id text NOT NULL, quality_inspection_id text NOT NULL,
  lot_id text NOT NULL, location_id text NOT NULL, quantity_milli bigint NOT NULL CHECK (quantity_milli>0),
  actor_id text NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,inventory_movement_id), UNIQUE (tenant_id,quality_inspection_id),
  FOREIGN KEY (tenant_id,purchase_order_id,purchase_order_line_id,product_id)
    REFERENCES public.purchase_order_lines(tenant_id,purchase_order_id,id,product_id),
  FOREIGN KEY (tenant_id,quality_inspection_id,inventory_movement_id,product_id,lot_id,location_id,quantity_milli)
    REFERENCES public.quality_inspections(tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX purchase_receipts_by_line ON public.purchase_receipt_lines(tenant_id,purchase_order_id,purchase_order_line_id);
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_orders_scope ON public.purchase_orders
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_order_lines_scope ON public.purchase_order_lines
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.purchase_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipt_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_receipt_lines_scope ON public.purchase_receipt_lines
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
