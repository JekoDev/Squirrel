ALTER TABLE public.reservations ADD UNIQUE (tenant_id, id, order_line_id, product_id);
CREATE TABLE public.pick_confirmations (
  tenant_id text NOT NULL, id text NOT NULL, order_line_id text NOT NULL,
  reservation_id text NOT NULL, product_id text NOT NULL, location_id text NOT NULL,
  quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
  shipped_milli bigint NOT NULL DEFAULT 0 CHECK (shipped_milli BETWEEN 0 AND quantity_milli),
  actor_id text NOT NULL, picked_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id, order_line_id, product_id)
    REFERENCES public.reservations(tenant_id, id, order_line_id, product_id),
  FOREIGN KEY (tenant_id, product_id, location_id) REFERENCES public.stock_balances(tenant_id, product_id, location_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.user_accounts(tenant_id, id)
);
CREATE INDEX pick_confirmations_by_line ON public.pick_confirmations(tenant_id, order_line_id);
CREATE INDEX pick_confirmations_by_reservation ON public.pick_confirmations(tenant_id, reservation_id);
ALTER TABLE public.pick_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pick_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY pick_confirmations_scope ON public.pick_confirmations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Only cancellation is supported until the shipment transaction is available.
CREATE FUNCTION public.guard_order_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'reserved' OR NEW.status <> 'cancelled'
     OR EXISTS (SELECT 1 FROM public.order_lines l WHERE l.tenant_id = OLD.tenant_id AND l.order_id = OLD.id
       AND (l.shipped_milli > 0 OR EXISTS (SELECT 1 FROM public.pick_confirmations p
          WHERE p.tenant_id = l.tenant_id AND p.order_line_id = l.id)
         OR EXISTS (SELECT 1 FROM public.reservations r WHERE r.tenant_id = l.tenant_id
           AND r.order_line_id = l.id AND r.status = 'active'))) THEN
    RAISE EXCEPTION 'ORDER_TRANSITION_DENIED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_guard_cancellation BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_order_cancellation();
