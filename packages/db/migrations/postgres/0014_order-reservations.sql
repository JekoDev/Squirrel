ALTER TABLE public.serial_units ADD UNIQUE (tenant_id, id, product_id, lot_id);
ALTER TABLE public.inventory_movements ADD UNIQUE (tenant_id, id, product_id, lot_id, destination_location_id);
ALTER TABLE public.lot_balances ADD UNIQUE (tenant_id, lot_id, product_id, location_id);

CREATE TABLE public.quality_inspections (
  tenant_id text NOT NULL, id text NOT NULL, inventory_movement_id text NOT NULL,
  product_id text NOT NULL, lot_id text NOT NULL, receipt_location_id text NOT NULL,
  quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  pending_milli bigint NOT NULL CHECK (pending_milli >= 0),
  accepted_milli bigint NOT NULL DEFAULT 0 CHECK (accepted_milli >= 0),
  held_milli bigint NOT NULL DEFAULT 0 CHECK (held_milli >= 0),
  rejected_milli bigint NOT NULL DEFAULT 0 CHECK (rejected_milli >= 0),
  status text NOT NULL CHECK (status IN ('pending','held','accepted','rejected','mixed')),
  reason text, quarantine_location_id text, created_by text NOT NULL, updated_by text NOT NULL,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, inventory_movement_id),
  UNIQUE (tenant_id, id, product_id, lot_id),
  CHECK (pending_milli + accepted_milli + held_milli + rejected_milli = quantity_milli),
  FOREIGN KEY (tenant_id, inventory_movement_id, product_id, lot_id, receipt_location_id)
    REFERENCES public.inventory_movements(tenant_id, id, product_id, lot_id, destination_location_id),
  FOREIGN KEY (tenant_id, quarantine_location_id) REFERENCES public.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES public.user_accounts(tenant_id, id)
);
CREATE INDEX inspection_pending_stock ON public.quality_inspections(tenant_id, lot_id, receipt_location_id) WHERE pending_milli > 0;

CREATE TABLE public.quality_inspection_serial_units (
  tenant_id text NOT NULL, quality_inspection_id text NOT NULL, serial_unit_id text NOT NULL,
  product_id text NOT NULL, lot_id text NOT NULL, updated_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','held','accepted','rejected')),
  PRIMARY KEY (tenant_id, quality_inspection_id, serial_unit_id),
  FOREIGN KEY (tenant_id, quality_inspection_id, product_id, lot_id) REFERENCES public.quality_inspections(tenant_id, id, product_id, lot_id),
  FOREIGN KEY (tenant_id, serial_unit_id, product_id, lot_id) REFERENCES public.serial_units(tenant_id, id, product_id, lot_id)
);
CREATE INDEX inspection_serial_latest ON public.quality_inspection_serial_units(tenant_id, serial_unit_id, updated_at DESC);

CREATE TABLE public.reservations (
  tenant_id text NOT NULL, id text NOT NULL, order_line_id text NOT NULL, product_id text NOT NULL,
  lot_id text NOT NULL, location_id text NOT NULL, quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  status text NOT NULL CHECK (status IN ('active','fulfilled','released')), created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, id, product_id, lot_id),
  FOREIGN KEY (tenant_id, order_line_id, product_id) REFERENCES public.order_lines(tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, lot_id, product_id, location_id) REFERENCES public.lot_balances(tenant_id, lot_id, product_id, location_id)
);
CREATE INDEX reservations_order_line ON public.reservations(tenant_id, order_line_id);

CREATE TABLE public.reservation_serial_units (
  tenant_id text NOT NULL, reservation_id text NOT NULL, serial_unit_id text NOT NULL,
  product_id text NOT NULL, lot_id text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('active','fulfilled','released')),
  PRIMARY KEY (tenant_id, reservation_id, serial_unit_id),
  FOREIGN KEY (tenant_id, reservation_id, product_id, lot_id) REFERENCES public.reservations(tenant_id, id, product_id, lot_id),
  FOREIGN KEY (tenant_id, serial_unit_id, product_id, lot_id) REFERENCES public.serial_units(tenant_id, id, product_id, lot_id)
);
CREATE UNIQUE INDEX one_active_serial_reservation ON public.reservation_serial_units(tenant_id, serial_unit_id) WHERE status = 'active';

CREATE TABLE public.order_pick_tasks (
  tenant_id text NOT NULL, id text NOT NULL, order_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('open','assigned','in_progress','completed','cancelled')),
  assigned_user_id text, assigned_by text, assigned_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_user_id) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_by) REFERENCES public.user_accounts(tenant_id, id)
);

CREATE TABLE public.inventory_idempotency (
  tenant_id text NOT NULL REFERENCES public.tenants(id), idempotency_key varchar(128) NOT NULL,
  action text NOT NULL, request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response_json jsonb NOT NULL CHECK (jsonb_typeof(response_json) = 'object'), created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key)
);

ALTER TABLE public.quality_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quality_inspections FORCE ROW LEVEL SECURITY;
CREATE POLICY quality_inspections_tenant_scope ON public.quality_inspections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.quality_inspection_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quality_inspection_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY quality_inspection_serial_units_tenant_scope ON public.quality_inspection_serial_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY reservations_tenant_scope ON public.reservations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.reservation_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY reservation_serial_units_tenant_scope ON public.reservation_serial_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_pick_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_pick_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY order_pick_tasks_tenant_scope ON public.order_pick_tasks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE public.inventory_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_idempotency_tenant_scope ON public.inventory_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
