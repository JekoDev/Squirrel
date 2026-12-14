CREATE TABLE public.user_messages (
  tenant_id text NOT NULL,
  id text NOT NULL,
  sender_id text NOT NULL,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('direct','info','emergency')),
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  confirmation integer NOT NULL CHECK(confirmation IN (0,1)),
  sent_at text NOT NULL,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,sender_id,request_key),
  FOREIGN KEY (tenant_id,sender_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE TABLE public.message_deliveries (
  tenant_id text NOT NULL,
  message_id text NOT NULL,
  recipient_id text NOT NULL,
  read_at text,
  confirmed_at text,
  PRIMARY KEY (tenant_id,message_id,recipient_id),
  FOREIGN KEY (tenant_id,message_id) REFERENCES public.user_messages(tenant_id,id),
  FOREIGN KEY (tenant_id,recipient_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK(confirmed_at IS NULL OR read_at IS NOT NULL)
);
CREATE INDEX message_inbox_idx ON public.message_deliveries(tenant_id,recipient_id,read_at,message_id);
CREATE INDEX message_sent_idx ON public.user_messages(tenant_id,sender_id,sent_at,id);
ALTER TABLE public.user_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY user_messages_tenant_scope ON public.user_messages
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
ALTER TABLE public.message_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY message_deliveries_tenant_scope ON public.message_deliveries
  USING (tenant_id=current_setting('app.tenant_id',true))
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
