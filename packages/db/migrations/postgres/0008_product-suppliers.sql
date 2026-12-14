CREATE TABLE public.suppliers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL,
  name_key text NOT NULL,
  email text,
  phone text,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name_key),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES public.user_accounts(tenant_id, id),
  CHECK (length(trim(name)) BETWEEN 1 AND 160)
);
CREATE INDEX suppliers_tenant_active_name_idx ON public.suppliers(tenant_id, active, name);

CREATE TABLE public.product_suppliers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  product_id text NOT NULL,
  supplier_id text NOT NULL,
  supplier_sku text,
  unit_cost_minor bigint CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
  currency_code text NOT NULL DEFAULT 'EUR' CHECK (currency_code ~ '^[A-Z]{3}$'),
  order_multiple_milli bigint NOT NULL DEFAULT 1000 CHECK (order_multiple_milli > 0),
  minimum_order_milli bigint NOT NULL DEFAULT 1000 CHECK (minimum_order_milli > 0),
  lead_time_days integer CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 3650),
  preferred boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, supplier_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES public.suppliers(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES public.user_accounts(tenant_id, id)
);
CREATE INDEX product_suppliers_tenant_product_idx ON public.product_suppliers(tenant_id, product_id, preferred DESC, supplier_id);
CREATE INDEX product_suppliers_tenant_supplier_idx ON public.product_suppliers(tenant_id, supplier_id, product_id);
CREATE UNIQUE INDEX product_suppliers_one_preferred_uq ON public.product_suppliers(tenant_id, product_id) WHERE preferred;
CREATE UNIQUE INDEX product_suppliers_supplier_sku_uq ON public.product_suppliers(tenant_id, supplier_id, supplier_sku)
  WHERE supplier_sku IS NOT NULL AND length(trim(supplier_sku)) > 0;

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY suppliers_tenant_scope ON public.suppliers
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.product_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY product_suppliers_tenant_scope ON public.product_suppliers
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
