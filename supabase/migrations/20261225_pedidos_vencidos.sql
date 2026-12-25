-- Suelta cada minuto las cartas de pedidos con tarjeta que nadie pagó (antes solo ocurría al empezar otro pago).
select cron.schedule('wizz-pedidos-vencidos', '* * * * *', 'select public.wizz_release_expired_orders()');

-- El cliente tiene 24 horas para pagar con tarjeta; si el pago no llega, la carta vuelve a la venta.
do $$
declare v text := pg_get_functiondef('public.wizz_create_payment_order(text, jsonb, text, text, text, text, text)'::regprocedure);
begin
  if position('interval ''1 hour''' in v) = 0 or position('interval ''75 minutes''' in v) = 0 then raise exception 'wizz_create_payment_order cambió: revisar los plazos.'; end if;
  execute replace(replace(v, 'interval ''1 hour''', 'interval ''24 hours'''), 'interval ''75 minutes''', 'interval ''24 hours 15 minutes''');
end $$;
