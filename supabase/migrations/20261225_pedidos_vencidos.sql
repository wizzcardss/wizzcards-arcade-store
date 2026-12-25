-- Suelta cada minuto las cartas de pedidos con tarjeta que nadie pagó (antes solo ocurría al empezar otro pago).
select cron.schedule('wizz-pedidos-vencidos', '* * * * *', 'select public.wizz_release_expired_orders()');

-- El cliente tiene 24 horas para pagar con tarjeta; si el pago no llega, la carta vuelve a la venta.
do $$
declare v text := pg_get_functiondef('public.wizz_create_payment_order(text, jsonb, text, text, text, text, text)'::regprocedure);
begin
  if position('interval ''1 hour''' in v) = 0 or position('interval ''75 minutes''' in v) = 0 then raise exception 'wizz_create_payment_order cambió: revisar los plazos.'; end if;
  execute replace(replace(v, 'interval ''1 hour''', 'interval ''24 hours'''), 'interval ''75 minutes''', 'interval ''24 hours 15 minutes''');
end $$;

do $$
declare v text := pg_get_functiondef('public.wizz_create_payment_order(text, jsonb, text, text, text, text, text)'::regprocedure); a text := 'perform wizz_release_expired_orders();'; b text := 'if jsonb_typeof(p_items) <> ''array'' or jsonb_array_length(p_items) not between 1 and 30 then raise exception ''CARRITO_INVALIDO''; end if;';
begin
  if position(a in v) = 0 or position(b in v) = 0 then raise exception 'wizz_create_payment_order cambió: revisar.'; end if;
  execute replace(v, b, b || '
  -- Si el mismo cliente vuelve a intentar el pago, su intento anterior no debe bloquearle las cartas.
  perform wizz_cancel_payment_order(o.id) from orders o
   where o.status = ''awaiting_payment'' and lower(o.customer_email) = lower(p_email) and not exists (select 1 from wizz_auctions w where w.order_id = o.id)
     and exists (select 1 from order_items oi join jsonb_array_elements(p_items) e on (e->>''id'')::uuid = oi.card_id where oi.order_id = o.id);');
end $$;
