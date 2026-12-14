CREATE TABLE public.order_confirmations (
  tenant_id text NOT NULL,
  order_id text NOT NULL,
  document_number text NOT NULL UNIQUE,
  snapshot text NOT NULL,
  issued_at timestamptz NOT NULL,
  issued_by text NOT NULL,
  PRIMARY KEY (tenant_id,order_id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES public.orders(tenant_id,id),
  FOREIGN KEY (tenant_id,issued_by) REFERENCES public.user_accounts(tenant_id,id)
);
ALTER TABLE public.order_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY order_confirmations_tenant ON public.order_confirmations
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
