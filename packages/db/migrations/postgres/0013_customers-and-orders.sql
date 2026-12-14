CREATE TABLE public.customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  name_key text NOT NULL CHECK (length(name_key) > 0),
  email varchar(254), phone varchar(48), address_line1 varchar(180), address_line2 varchar(180),
  postal_code varchar(24), city varchar(100), region varchar(100), country varchar(80),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  CONSTRAINT customers_tenant_name_key UNIQUE (tenant_id, name_key),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.user_accounts(tenant_id, id)
);

CREATE TABLE public.customer_create_idempotency (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  idempotency_key varchar(128) NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response_json jsonb NOT NULL CHECK (jsonb_typeof(response_json) = 'object'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key)
);

CREATE TABLE public.orders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  warehouse_id text NOT NULL,
  customer_id text,
  customer_name text NOT NULL CHECK (length(trim(customer_name)) BETWEEN 1 AND 160),
  order_number text NOT NULL,
  currency_code text NOT NULL DEFAULT 'EUR' CHECK (currency_code ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN ('reserved', 'shipped', 'cancelled')),
  created_at timestamptz NOT NULL,
  shipped_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_number),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES public.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES public.customers(tenant_id, id)
);
CREATE INDEX orders_customer_warehouse_idx ON public.orders(tenant_id, customer_id, warehouse_id);

CREATE TABLE public.order_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  order_id text NOT NULL,
  product_id text NOT NULL,
  requested_milli bigint NOT NULL CHECK (requested_milli > 0),
  shipped_milli bigint NOT NULL DEFAULT 0 CHECK (shipped_milli BETWEEN 0 AND requested_milli),
  unit_price_minor bigint CHECK (unit_price_minor >= 0),
  tax_rate_bps integer CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id)
);
CREATE INDEX order_lines_order_idx ON public.order_lines(tenant_id, order_id);

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY customers_tenant_scope ON public.customers
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.customer_create_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_create_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_create_idempotency_tenant_scope ON public.customer_create_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY orders_tenant_scope ON public.orders
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY order_lines_tenant_scope ON public.order_lines
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
