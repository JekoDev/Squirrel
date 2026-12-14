CREATE TABLE public.inventory_movements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  kind text NOT NULL CHECK (kind IN ('opening_balance', 'receipt', 'transfer', 'shipment', 'count_adjustment')),
  product_id text NOT NULL,
  lot_id text NOT NULL,
  source_location_id text,
  destination_location_id text,
  quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  reference text,
  actor_id text NOT NULL,
  idempotency_key text,
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  FOREIGN KEY (tenant_id, lot_id, product_id) REFERENCES public.lots(tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, source_location_id) REFERENCES public.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, destination_location_id) REFERENCES public.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.user_accounts(tenant_id, id),
  CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  CHECK (
    (kind IN ('opening_balance', 'receipt') AND source_location_id IS NULL AND destination_location_id IS NOT NULL)
    OR (kind = 'transfer' AND source_location_id IS NOT NULL AND destination_location_id IS NOT NULL
      AND source_location_id <> destination_location_id)
    OR (kind = 'shipment' AND source_location_id IS NOT NULL AND destination_location_id IS NULL)
    OR (kind = 'count_adjustment' AND ((source_location_id IS NULL) <> (destination_location_id IS NULL)))
  )
);
CREATE INDEX inventory_movements_tenant_created_idx ON public.inventory_movements(tenant_id, created_at DESC, id);
CREATE INDEX inventory_movements_tenant_product_lot_idx ON public.inventory_movements(tenant_id, product_id, lot_id, created_at, id);

CREATE FUNCTION public.reject_inventory_movement_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'INVENTORY_MOVEMENT_APPEND_ONLY' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.reject_inventory_movement_mutation();
CREATE TRIGGER inventory_movements_no_truncate
  BEFORE TRUNCATE ON public.inventory_movements
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_inventory_movement_mutation();

ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_movements_tenant_scope ON public.inventory_movements
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
