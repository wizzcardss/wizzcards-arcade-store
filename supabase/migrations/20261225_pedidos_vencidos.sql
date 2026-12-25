-- Suelta cada minuto las cartas de pedidos con tarjeta que nadie pagó (antes solo ocurría al empezar otro pago).
select cron.schedule('wizz-pedidos-vencidos', '* * * * *', 'select public.wizz_release_expired_orders()');
