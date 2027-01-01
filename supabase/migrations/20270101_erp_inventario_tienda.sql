-- ERP: inventario de la tienda (solo lectura) y ventas de la tienda copiadas a la tabla privada.
alter table public.finance_cards add column if not exists collection text, add column if not exists store_key text;
create unique index if not exists finance_cards_store_key on public.finance_cards (store_key);

-- Lo que queda disponible en la tienda, publicado o no.
create or replace function public.wizz_erp_store_stock()
returns table (card_id uuid, name text, collection text, price_clp integer, units integer, is_published boolean, detail text)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  return query select c.id, c.title, coalesce(k.name, case when g.name <> 'Fútbol' then g.name end, 'Sin colección'), c.sale_price_clp, i.quantity_available, c.is_published,
      (select string_agg(p.name, ', ' order by p.position) from wizz_pack_items p where p.card_id = c.id and not p.sold)
    from cards c join inventory i on i.card_id = c.id left join collections k on k.id = c.collection_id left join categories g on g.id = c.category_id
   where c.seller_id is null and i.quantity_available > 0 order by c.title, c.id;
end $$;

-- Copia cada unidad vendida en la tienda una sola vez; lo que el dueño corrige después (precio real, costo, canal) no se pisa.
create or replace function public.wizz_erp_sync_sales() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  insert into finance_cards (store_key, name, collection, purpose, source, price_clp, ship_status, is_listed, sold_at, sold_price_clp, sold_channel, notes)
  select s.key, left(s.name, 200), s.col, 'venta', 'Tienda', s.list, 'recibida', true, s.at, s.price, s.channel, s.note from (
    select 'item:' || p.id as key, p.name || ' — ' || c.title as name, 'Cartas a $1.000' as col, c.sale_price_clp as list,
      (coalesce(p.sold_at, now()) at time zone 'America/Santiago')::date as at, coalesce(c.sale_price_clp, 0) as price,
      case when exists (select 1 from wizz_order_picks x join orders o on o.id = x.order_id where x.item_id = p.id and o.status = 'paid') then 'Web' end as channel, null::text as note
      from wizz_pack_items p join cards c on c.id = p.card_id where p.sold and c.seller_id is null
    union all
    select 'card:' || c.id || ':' || u.k, c.title, coalesce(k.name, case when g.name <> 'Fútbol' then g.name end, 'Sin colección'), c.sale_price_clp,
      (coalesce(u.at, i.updated_at) at time zone 'America/Santiago')::date, coalesce(oi.unit_price_clp, c.sale_price_clp, 0),
      case when a.id is not null then 'Subasta' when u.ord is not null then 'Web' end, case when u.at is null then 'Fecha aproximada: la tienda no guardó el día de la venta' end
      from cards c join inventory i on i.card_id = c.id left join collections k on k.id = c.collection_id left join categories g on g.id = c.category_id
      cross join lateral (
        select row_number() over (order by m.created_at, m.id, t) as k, m.created_at as at, m.reference_order_id as ord
          from inventory_movements m, generate_series(1, -m.quantity_change) t where m.card_id = c.id and m.movement_type = 'sale'
        union all
        select 1, null, null where i.quantity_available <= 0 and not exists (select 1 from inventory_movements m where m.card_id = c.id and m.movement_type = 'sale')
      ) u
      left join lateral (select o.unit_price_clp from order_items o where o.order_id = u.ord and o.card_id = c.id limit 1) oi on true
      left join lateral (select w.id from wizz_auctions w where w.order_id = u.ord limit 1) a on true
     where c.seller_id is null and not exists (select 1 from wizz_pack_items p where p.card_id = c.id)
  ) s on conflict (store_key) do nothing;
  get diagnostics n = row_count; return n;
end $$;
revoke all on function public.wizz_erp_store_stock(), public.wizz_erp_sync_sales() from public, anon;
grant execute on function public.wizz_erp_store_stock(), public.wizz_erp_sync_sales() to authenticated;

update public.finance_cards set collection = case
  when name ilike '%Donruss Argentina%' then 'Panini Donruss Argentina' when name ilike '%Stadium Club%' then 'Topps Stadium Club Chrome UEFA Champions League'
  when name ilike '%Match Attax%' then 'Topps Match Attax' when name ilike '%Club World Cup%' then 'FIFA Club World Cup 25' when name ilike '%Prizm Mundial%' then 'Panini Prizm FIFA World Cup 2026'
  when name ilike '%Select%' then 'Panini Select Road to FIFA World Cup 2026' when name ilike '%Merlin%' then 'Topps Merlin' when name ilike '%Topps Chrome%' then 'Topps Chrome UEFA Champions League'
  when name ilike '%Finest%' then 'Topps Finest' when name ilike '%Obsidian%' then 'Panini Obsidian' when name ilike '%Bazooka%' then 'Topps Bazooka' when name ilike '%Topps%' then 'Topps' end
where collection is null and store_key is null;
