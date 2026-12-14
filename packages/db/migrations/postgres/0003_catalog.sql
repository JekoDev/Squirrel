CREATE TABLE public.products (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  sku text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  uom text NOT NULL,
  barcode text,
  internal_barcode text,
  unit_volume_cm3 bigint CHECK (unit_volume_cm3 IS NULL OR unit_volume_cm3 > 0),
  sale_price_minor bigint CHECK (sale_price_minor IS NULL OR sale_price_minor >= 0),
  tax_rate_bps integer CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000),
  tracking_mode text NOT NULL DEFAULT 'lot' CHECK (tracking_mode IN ('none', 'lot', 'serial')),
  reorder_point_milli bigint NOT NULL DEFAULT 0 CHECK (reorder_point_milli >= 0),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sku),
  CHECK (length(sku) BETWEEN 1 AND 120),
  CHECK (length(name) > 0),
  CHECK (length(category) > 0),
  CHECK (length(uom) BETWEEN 1 AND 16),
  CHECK (internal_barcode IS NULL OR internal_barcode ~ '^SQ-[0-9A-F]{16}$'),
  CHECK ((sale_price_minor IS NULL) = (tax_rate_bps IS NULL))
);
CREATE UNIQUE INDEX products_tenant_barcode_uq ON public.products(tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE UNIQUE INDEX products_tenant_internal_barcode_uq ON public.products(tenant_id, internal_barcode) WHERE internal_barcode IS NOT NULL;
CREATE INDEX products_tenant_active_name_idx ON public.products(tenant_id, active, name);

CREATE FUNCTION public.reject_internal_barcode_reassignment() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.internal_barcode IS NOT NULL AND NEW.internal_barcode IS DISTINCT FROM OLD.internal_barcode THEN
    RAISE EXCEPTION 'An assigned Squirrel internal barcode cannot be changed or removed.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER products_internal_barcode_immutable
  BEFORE UPDATE OF internal_barcode ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.reject_internal_barcode_reassignment();

CREATE TABLE public.locations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  warehouse_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('receiving', 'storage', 'pick-face', 'shipping', 'quarantine', 'zone', 'aisle', 'rack')),
  parent_id text,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  capacity_cm3 bigint CHECK (capacity_cm3 IS NULL OR capacity_cm3 > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES public.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES public.locations(tenant_id, id),
  CHECK (length(code) BETWEEN 1 AND 120),
  CHECK (length(name) > 0)
);
CREATE INDEX locations_tenant_parent_idx ON public.locations(tenant_id, parent_id);
CREATE INDEX locations_tenant_warehouse_kind_idx ON public.locations(tenant_id, warehouse_id, kind, active);

-- This projection is read by catalog capacity/deactivation guards. Inventory
-- mutations remain SQLite-only until their PostgreSQL adapter is implemented.
CREATE TABLE public.stock_balances (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  product_id text NOT NULL,
  location_id text NOT NULL,
  on_hand_milli bigint NOT NULL DEFAULT 0 CHECK (on_hand_milli >= 0),
  reserved_milli bigint NOT NULL DEFAULT 0 CHECK (reserved_milli >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, product_id, location_id),
  CHECK (reserved_milli <= on_hand_milli),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES public.locations(tenant_id, id)
);
CREATE INDEX stock_balances_tenant_location_idx ON public.stock_balances(tenant_id, location_id);

CREATE TABLE public.catalog_import_idempotency (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  idempotency_key text NOT NULL,
  action text NOT NULL CHECK (action = 'catalog.products.import'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  response_json text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key),
  CHECK (length(idempotency_key) BETWEEN 1 AND 128)
);

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY products_tenant_scope ON public.products
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.locations FORCE ROW LEVEL SECURITY;
CREATE POLICY locations_tenant_scope ON public.locations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_balances_tenant_scope ON public.stock_balances
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.catalog_import_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_import_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_import_idempotency_tenant_scope ON public.catalog_import_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
