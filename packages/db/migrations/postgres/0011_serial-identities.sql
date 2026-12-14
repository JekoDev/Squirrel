CREATE TABLE public.serial_units (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  product_id text NOT NULL,
  lot_id text NOT NULL,
  serial_number text NOT NULL CHECK (length(trim(serial_number)) BETWEEN 1 AND 120),
  serial_key text NOT NULL CHECK (length(serial_key) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, serial_key),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.products(tenant_id, id),
  FOREIGN KEY (tenant_id, lot_id, product_id) REFERENCES public.lots(tenant_id, id, product_id)
);
CREATE INDEX serial_units_tenant_lot_idx ON public.serial_units(tenant_id, lot_id, serial_key);
CREATE INDEX serial_units_tenant_serial_key_idx ON public.serial_units(tenant_id, serial_key);

CREATE FUNCTION public.require_serial_tracked_product() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM public.products
    WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND tracking_mode = 'serial'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SERIAL_TRACKING_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER serial_units_require_serial_product
  BEFORE INSERT ON public.serial_units
  FOR EACH ROW EXECUTE FUNCTION public.require_serial_tracked_product();

CREATE FUNCTION public.guard_product_serial_tracking_mode() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tracking_mode = 'serial' AND NEW.tracking_mode <> 'serial'
    AND EXISTS (SELECT 1 FROM public.serial_units WHERE tenant_id = OLD.tenant_id AND product_id = OLD.id) THEN
    RAISE EXCEPTION 'SERIAL_IDENTITIES_REQUIRE_SERIAL_TRACKING' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER products_keep_serial_tracking_with_identities
  BEFORE UPDATE OF tracking_mode ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.guard_product_serial_tracking_mode();

CREATE TABLE public.movement_serial_units (
  tenant_id text NOT NULL REFERENCES public.tenants(id),
  movement_id text NOT NULL,
  serial_unit_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, movement_id, serial_unit_id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES public.inventory_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, serial_unit_id) REFERENCES public.serial_units(tenant_id, id)
);
CREATE INDEX movement_serial_units_tenant_serial_idx
  ON public.movement_serial_units(tenant_id, serial_unit_id, created_at);

CREATE FUNCTION public.validate_movement_serial_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.inventory_movements AS movement
    JOIN public.serial_units AS serial
      ON serial.tenant_id = movement.tenant_id AND serial.id = NEW.serial_unit_id
    JOIN public.products AS product
      ON product.tenant_id = movement.tenant_id AND product.id = movement.product_id
    WHERE movement.tenant_id = NEW.tenant_id AND movement.id = NEW.movement_id
      AND serial.product_id = movement.product_id AND serial.lot_id = movement.lot_id
      AND product.tracking_mode = 'serial'
  ) THEN
    RAISE EXCEPTION 'SERIAL_MOVEMENT_PRODUCT_LOT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER movement_serial_units_validate_identity
  BEFORE INSERT ON public.movement_serial_units
  FOR EACH ROW EXECUTE FUNCTION public.validate_movement_serial_identity();

CREATE FUNCTION public.reject_serial_evidence_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'SERIAL_EVIDENCE_APPEND_ONLY' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER serial_units_append_only
  BEFORE UPDATE OR DELETE ON public.serial_units
  FOR EACH ROW EXECUTE FUNCTION public.reject_serial_evidence_mutation();
CREATE TRIGGER serial_units_no_truncate
  BEFORE TRUNCATE ON public.serial_units
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_serial_evidence_mutation();
CREATE TRIGGER movement_serial_units_append_only
  BEFORE UPDATE OR DELETE ON public.movement_serial_units
  FOR EACH ROW EXECUTE FUNCTION public.reject_serial_evidence_mutation();
CREATE TRIGGER movement_serial_units_no_truncate
  BEFORE TRUNCATE ON public.movement_serial_units
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_serial_evidence_mutation();

ALTER TABLE public.serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY serial_units_tenant_scope ON public.serial_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.movement_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.movement_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY movement_serial_units_tenant_scope ON public.movement_serial_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
