CREATE TABLE public.lots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  product_id text NOT NULL,
  lot_code text NOT NULL,
  expiry_date date,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, product_id),
  UNIQUE (tenant_id, product_id, lot_code),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  CHECK (length(trim(lot_code)) BETWEEN 1 AND 64)
);
CREATE INDEX lots_tenant_product_expiry_idx ON public.lots(tenant_id, product_id, expiry_date, lot_code);

CREATE TABLE public.lot_balances (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  lot_id text NOT NULL,
  product_id text NOT NULL,
  location_id text NOT NULL,
  on_hand_milli bigint NOT NULL DEFAULT 0 CHECK (on_hand_milli >= 0),
  reserved_milli bigint NOT NULL DEFAULT 0 CHECK (reserved_milli >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, lot_id, location_id),
  CHECK (reserved_milli <= on_hand_milli),
  FOREIGN KEY (tenant_id, lot_id, product_id) REFERENCES public.lots(tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES public.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, location_id) REFERENCES public.stock_balances(tenant_id, product_id, location_id)
);
CREATE INDEX lot_balances_tenant_product_location_idx ON public.lot_balances(tenant_id, product_id, location_id);

ALTER TABLE public.lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lots FORCE ROW LEVEL SECURITY;
CREATE POLICY lots_tenant_scope ON public.lots
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.lot_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lot_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY lot_balances_tenant_scope ON public.lot_balances
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
