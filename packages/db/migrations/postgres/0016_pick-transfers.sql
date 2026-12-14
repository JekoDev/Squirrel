-- Earlier owner-imported confirmations have no recorded movement link.
ALTER TABLE public.pick_confirmations ADD COLUMN movement_id text,
  ADD UNIQUE (tenant_id, movement_id),
  ADD UNIQUE (tenant_id, id, reservation_id, movement_id),
  ADD FOREIGN KEY (tenant_id, movement_id) REFERENCES public.inventory_movements(tenant_id, id);
ALTER TABLE public.pick_confirmations ADD CONSTRAINT pick_requires_movement
  CHECK (movement_id IS NOT NULL) NOT VALID;

CREATE TABLE public.pick_confirmation_serial_units (
  tenant_id text NOT NULL, pick_confirmation_id text NOT NULL, reservation_id text NOT NULL,
  movement_id text NOT NULL, serial_unit_id text NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, pick_confirmation_id, serial_unit_id),
  FOREIGN KEY (tenant_id, pick_confirmation_id, reservation_id, movement_id)
    REFERENCES public.pick_confirmations(tenant_id, id, reservation_id, movement_id),
  FOREIGN KEY (tenant_id, reservation_id, serial_unit_id)
    REFERENCES public.reservation_serial_units(tenant_id, reservation_id, serial_unit_id),
  FOREIGN KEY (tenant_id, movement_id, serial_unit_id)
    REFERENCES public.movement_serial_units(tenant_id, movement_id, serial_unit_id)
);
ALTER TABLE public.pick_confirmation_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pick_confirmation_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY pick_serial_scope ON public.pick_confirmation_serial_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
