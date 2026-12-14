CREATE TABLE public.cycle_count_adjustments (
  tenant_id text NOT NULL, id text NOT NULL, product_id text NOT NULL, lot_id text NOT NULL, location_id text NOT NULL,
  expected_on_hand_milli bigint NOT NULL CHECK (expected_on_hand_milli>=0),
  expected_balance_version integer NOT NULL CHECK (expected_balance_version>0),
  counted_milli bigint NOT NULL CHECK (counted_milli>=0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240), location_scan_code text NOT NULL,
  requires_review boolean NOT NULL, serial_evidence jsonb NOT NULL,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,id,requires_review),
  CHECK (requires_review OR counted_milli=expected_on_hand_milli),
  CHECK (serial_evidence ?& ARRAY['observed','missing','gained'] AND jsonb_typeof(serial_evidence->'observed')='array'
    AND jsonb_typeof(serial_evidence->'missing')='array' AND jsonb_typeof(serial_evidence->'gained')='array'),
  FOREIGN KEY (tenant_id,lot_id,product_id,location_id) REFERENCES public.lot_balances(tenant_id,lot_id,product_id,location_id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE INDEX cycle_counts_by_location ON public.cycle_count_adjustments(tenant_id,location_id,created_at DESC);

CREATE TABLE public.cycle_count_decisions (
  tenant_id text NOT NULL, count_id text NOT NULL, requires_review boolean NOT NULL DEFAULT true CHECK (requires_review),
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  reason text CHECK (length(reason)<=240), decided_by text NOT NULL, decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  loss_id text, gain_id text,
  PRIMARY KEY (tenant_id,count_id), UNIQUE (tenant_id,loss_id), UNIQUE (tenant_id,gain_id),
  FOREIGN KEY (tenant_id,count_id,requires_review) REFERENCES public.cycle_count_adjustments(tenant_id,id,requires_review),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,loss_id) REFERENCES public.inventory_movements(tenant_id,id),
  FOREIGN KEY (tenant_id,gain_id) REFERENCES public.inventory_movements(tenant_id,id),
  CHECK (decision='approved' OR (reason IS NOT NULL AND length(trim(reason))>=3)),
  CHECK ((decision='approved')=(loss_id IS NOT NULL OR gain_id IS NOT NULL)),
  CHECK (loss_id IS DISTINCT FROM gain_id OR loss_id IS NULL)
);
ALTER TABLE public.cycle_count_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cycle_count_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY cycle_count_adjustments_scope ON public.cycle_count_adjustments
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.cycle_count_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cycle_count_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY cycle_count_decisions_scope ON public.cycle_count_decisions
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
