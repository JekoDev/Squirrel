CREATE TABLE public.putaway_tasks (
  tenant_id text NOT NULL, id text NOT NULL, quality_inspection_id text NOT NULL,
  product_id text NOT NULL, lot_id text NOT NULL, source_location_id text NOT NULL,
  suggested_destination_id text, suggestion_reason text NOT NULL,
  quantity_milli bigint NOT NULL CHECK (quantity_milli>0),
  completed_milli bigint NOT NULL DEFAULT 0 CHECK (completed_milli BETWEEN 0 AND quantity_milli),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
  created_by text NOT NULL, updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,id,quality_inspection_id),
  CHECK ((status='completed')=(completed_milli=quantity_milli)),
  FOREIGN KEY (tenant_id,quality_inspection_id,product_id,lot_id) REFERENCES public.quality_inspections(tenant_id,id,product_id,lot_id),
  FOREIGN KEY (tenant_id,lot_id,product_id,source_location_id) REFERENCES public.lot_balances(tenant_id,lot_id,product_id,location_id),
  FOREIGN KEY (tenant_id,suggested_destination_id) REFERENCES public.locations(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,updated_by) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX putaway_open_source ON public.putaway_tasks(tenant_id,source_location_id,lot_id) WHERE status='open';

CREATE TABLE public.putaway_task_serial_units (
  tenant_id text NOT NULL, putaway_task_id text NOT NULL, quality_inspection_id text NOT NULL, serial_unit_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,putaway_task_id,serial_unit_id),
  UNIQUE (tenant_id,quality_inspection_id,serial_unit_id),
  FOREIGN KEY (tenant_id,putaway_task_id,quality_inspection_id) REFERENCES public.putaway_tasks(tenant_id,id,quality_inspection_id),
  FOREIGN KEY (tenant_id,quality_inspection_id,serial_unit_id) REFERENCES public.quality_inspection_serial_units(tenant_id,quality_inspection_id,serial_unit_id)
);
CREATE UNIQUE INDEX serial_open_task ON public.putaway_task_serial_units(tenant_id,serial_unit_id) WHERE status='open';

CREATE TABLE public.quality_rejection_dispositions (
  tenant_id text NOT NULL, id text NOT NULL, quality_inspection_id text NOT NULL, inventory_movement_id text NOT NULL,
  quantity_milli bigint NOT NULL CHECK (quantity_milli>0), reason text NOT NULL, actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,inventory_movement_id),
  FOREIGN KEY (tenant_id,quality_inspection_id) REFERENCES public.quality_inspections(tenant_id,id),
  FOREIGN KEY (tenant_id,inventory_movement_id) REFERENCES public.inventory_movements(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX dispositions_by_inspection ON public.quality_rejection_dispositions(tenant_id,quality_inspection_id);
ALTER TABLE public.putaway_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.putaway_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY putaway_tasks_scope ON public.putaway_tasks
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.putaway_task_serial_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.putaway_task_serial_units FORCE ROW LEVEL SECURITY;
CREATE POLICY putaway_task_serial_units_scope ON public.putaway_task_serial_units
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.quality_rejection_dispositions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quality_rejection_dispositions FORCE ROW LEVEL SECURITY;
CREATE POLICY quality_rejection_dispositions_scope ON public.quality_rejection_dispositions
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
