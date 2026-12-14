ALTER TABLE public.order_lines ADD UNIQUE (tenant_id, order_id, id);
ALTER TABLE public.pick_confirmations ADD UNIQUE (tenant_id, order_line_id, id);

CREATE TABLE public.order_packages (
  tenant_id text NOT NULL, id text NOT NULL, order_id text NOT NULL,
  package_code text NOT NULL CHECK (length(trim(package_code)) BETWEEN 1 AND 120),
  status text NOT NULL CHECK (status IN ('packed','void','shipped')),
  created_by text NOT NULL, created_at timestamptz NOT NULL,
  voided_by text, voided_at timestamptz, void_reason text, shipped_at timestamptz,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,order_id,id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES public.orders(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,voided_by) REFERENCES public.user_accounts(tenant_id,id),
  CHECK ((status='shipped') = (shipped_at IS NOT NULL)),
  CHECK ((status='void') = (voided_by IS NOT NULL) AND (status='void') = (voided_at IS NOT NULL)
    AND (status='void') = (void_reason IS NOT NULL) AND length(trim(void_reason)) BETWEEN 3 AND 240)
);
CREATE UNIQUE INDEX package_code_per_order ON public.order_packages(tenant_id,order_id,lower(package_code));

CREATE TABLE public.order_package_allocations (
  tenant_id text NOT NULL, id text NOT NULL, order_id text NOT NULL, package_id text NOT NULL,
  order_line_id text NOT NULL, pick_confirmation_id text NOT NULL, quantity_milli bigint NOT NULL CHECK (quantity_milli>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,id,pick_confirmation_id),
  UNIQUE (tenant_id,package_id,pick_confirmation_id),
  FOREIGN KEY (tenant_id,order_id,package_id) REFERENCES public.order_packages(tenant_id,order_id,id),
  FOREIGN KEY (tenant_id,order_id,order_line_id) REFERENCES public.order_lines(tenant_id,order_id,id),
  FOREIGN KEY (tenant_id,order_line_id,pick_confirmation_id) REFERENCES public.pick_confirmations(tenant_id,order_line_id,id)
);
CREATE INDEX allocations_by_pick ON public.order_package_allocations(tenant_id,pick_confirmation_id);

CREATE TABLE public.order_package_serial_units (
  tenant_id text NOT NULL, package_allocation_id text NOT NULL, pick_confirmation_id text NOT NULL,
  serial_unit_id text NOT NULL, status text NOT NULL CHECK (status IN ('assigned','released','shipped')),
  PRIMARY KEY (tenant_id,package_allocation_id,serial_unit_id),
  FOREIGN KEY (tenant_id,package_allocation_id,pick_confirmation_id) REFERENCES public.order_package_allocations(tenant_id,id,pick_confirmation_id),
  FOREIGN KEY (tenant_id,pick_confirmation_id,serial_unit_id) REFERENCES public.pick_confirmation_serial_units(tenant_id,pick_confirmation_id,serial_unit_id)
);
CREATE UNIQUE INDEX serial_in_one_package ON public.order_package_serial_units(tenant_id,serial_unit_id) WHERE status='assigned';

CREATE TABLE public.package_shipments (
  tenant_id text NOT NULL, package_allocation_id text NOT NULL, movement_id text NOT NULL,
  PRIMARY KEY (tenant_id,package_allocation_id), UNIQUE (tenant_id,movement_id),
  FOREIGN KEY (tenant_id,package_allocation_id) REFERENCES public.order_package_allocations(tenant_id,id),
  FOREIGN KEY (tenant_id,movement_id) REFERENCES public.inventory_movements(tenant_id,id)
);

ALTER TABLE public.order_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_packages FORCE ROW LEVEL SECURITY;
CREATE POLICY order_packages_scope ON public.order_packages
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.order_package_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_package_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY order_package_allocations_scope ON public.order_package_allocations
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.order_package_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_package_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY order_package_serial_units_scope ON public.order_package_serial_units
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.package_shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.package_shipments FORCE ROW LEVEL SECURITY;
CREATE POLICY package_shipments_scope ON public.package_shipments
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));

CREATE FUNCTION public.guard_package_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'packed' OR NEW.status NOT IN ('shipped','void') OR
    (NEW.status='shipped' AND (NOT EXISTS (SELECT 1 FROM public.order_package_allocations a
      WHERE a.tenant_id=OLD.tenant_id AND a.package_id=OLD.id)
    OR EXISTS (SELECT 1 FROM public.order_package_allocations a WHERE a.tenant_id=OLD.tenant_id AND a.package_id=OLD.id
      AND NOT EXISTS (SELECT 1 FROM public.package_shipments s JOIN public.inventory_movements m
        ON m.tenant_id=s.tenant_id AND m.id=s.movement_id
        JOIN public.pick_confirmations p ON p.tenant_id=a.tenant_id AND p.id=a.pick_confirmation_id
        JOIN public.reservations r ON r.tenant_id=p.tenant_id AND r.id=p.reservation_id
        WHERE s.tenant_id=a.tenant_id AND s.package_allocation_id=a.id AND m.kind='shipment'
          AND m.quantity_milli=a.quantity_milli AND m.product_id=p.product_id AND m.lot_id=r.lot_id
          AND m.source_location_id=p.location_id)))) THEN
    RAISE EXCEPTION 'PACKAGE_TRANSITION_DENIED' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER package_transition BEFORE UPDATE ON public.order_packages
  FOR EACH ROW EXECUTE FUNCTION public.guard_package_transition();

DROP TRIGGER orders_guard_cancellation ON public.orders;
CREATE TRIGGER orders_guard_cancellation BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (NEW.status <> 'shipped') EXECUTE FUNCTION public.guard_order_cancellation();
CREATE FUNCTION public.guard_order_shipping() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'reserved' OR NEW.status <> 'shipped' OR NEW.shipped_at IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.order_lines l WHERE l.tenant_id=OLD.tenant_id AND l.order_id=OLD.id)
    OR EXISTS (SELECT 1 FROM public.order_lines l WHERE l.tenant_id=OLD.tenant_id AND l.order_id=OLD.id
      AND (l.shipped_milli <> l.requested_milli OR l.shipped_milli <> COALESCE((
        SELECT sum(a.quantity_milli) FROM public.order_package_allocations a
        JOIN public.order_packages p ON p.tenant_id=a.tenant_id AND p.id=a.package_id
        JOIN public.package_shipments s ON s.tenant_id=a.tenant_id AND s.package_allocation_id=a.id
        WHERE a.tenant_id=l.tenant_id AND a.order_line_id=l.id AND p.status='shipped'),0)
        OR EXISTS (SELECT 1 FROM public.reservations r WHERE r.tenant_id=l.tenant_id AND r.order_line_id=l.id AND r.status='active'))) THEN
    RAISE EXCEPTION 'ORDER_TRANSITION_DENIED' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_guard_shipping BEFORE UPDATE OF status,shipped_at ON public.orders
  FOR EACH ROW WHEN (NEW.status='shipped' OR NEW.shipped_at IS DISTINCT FROM OLD.shipped_at)
  EXECUTE FUNCTION public.guard_order_shipping();
