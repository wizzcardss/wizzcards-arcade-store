-- Cartas de las páginas a $1.000 que también van en una subasta: quedan bloqueadas mientras dure,
-- pasan a vendidas si la subasta se paga y vuelven a la venta si caduca o se cancela.
alter table public.wizz_pack_items add column auction_id uuid references public.wizz_auctions(id) on delete set null;

create function public.wizz_auction_hold_picks(p_auction uuid, p_items uuid[]) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform 1 from inventory where card_id in (select card_id from wizz_pack_items where id = any(p_items)) order by card_id for update;
  update wizz_pack_items set auction_id = p_auction, reserved_order = null, reserved_until = '9999-12-31'
   where id = any(p_items) and not sold and (reserved_until is null or reserved_until < now());
  if (select count(*) from wizz_pack_items where id = any(p_items) and auction_id = p_auction) <> cardinality(p_items) then raise exception 'Una de las cartas a $1.000 ya no está disponible.'; end if;
  update inventory i set quantity_reserved = quantity_reserved + s.n, updated_at = now()
    from (select card_id, count(*)::int n from wizz_pack_items where id = any(p_items) group by card_id) s where i.card_id = s.card_id;
end $$;

create function public.wizz_auction_picks_closed() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare r record; v_paid boolean := new.status = 'paid';
begin
  for r in select card_id, count(*)::int n, count(*) filter (where v_paid and not sold)::int n_sold, string_agg(name, ', ' order by position) names from wizz_pack_items where auction_id = new.id group by card_id loop
    update inventory set quantity_reserved = greatest(0, quantity_reserved - r.n), quantity_available = quantity_available - r.n_sold, updated_at = now() where card_id = r.card_id;
    update wizz_pack_items set sold = sold or v_paid, sold_at = coalesce(sold_at, case when v_paid then now() end), auction_id = null, reserved_until = null where card_id = r.card_id and auction_id = new.id;
    if r.n_sold > 0 then
      insert into inventory_movements (card_id, movement_type, quantity_change, reference_order_id, notes) values (r.card_id, 'sale', -r.n_sold, new.order_id, 'Vendida en subasta: ' || r.names);
      perform wizz_pack_sync(r.card_id);
    end if;
  end loop;
  return new;
end $$;
create trigger wizz_auction_picks_closed after update of status on public.wizz_auctions for each row
  when (old.status is distinct from new.status and new.status in ('paid', 'expired', 'cancelled')) execute function public.wizz_auction_picks_closed();

revoke all on function public.wizz_auction_hold_picks(uuid, uuid[]), public.wizz_auction_picks_closed() from public, anon, authenticated;
grant execute on function public.wizz_auction_hold_picks(uuid, uuid[]) to service_role;

-- El pago con tarjeta no puede llevarse una carta en subasta: solo cuenta la fecha de la reserva.
do $$
declare v text := pg_get_functiondef('public.wizz_create_payment_order(text, jsonb, text, text, text, text, text)'::regprocedure); v_old text := '(reserved_order is null or reserved_until is null or reserved_until < now())';
begin
  if position(v_old in v) = 0 then raise exception 'wizz_create_payment_order cambió: revisar la condición de reserva.'; end if;
  execute replace(v, v_old, '(reserved_until is null or reserved_until < now())');
end $$;
