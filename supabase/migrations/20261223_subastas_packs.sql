-- Subastas de packs: una subasta puede tener una o varias cartas. Las cartas siguen en el catálogo, marcadas "en subasta".
create table public.wizz_auction_cards (
  auction_id uuid not null references public.wizz_auctions(id) on delete cascade,
  card_id uuid not null references public.cards(id),
  title text not null, image_path text, price integer not null default 0, position smallint not null default 0,
  held boolean not null default true, -- la subasta tiene reservada una unidad de esta carta
  primary key (auction_id, card_id)
);
create unique index wizz_auction_cards_one on public.wizz_auction_cards (card_id) where held;
alter table public.wizz_auction_cards enable row level security;
revoke all on public.wizz_auction_cards from anon, authenticated;
insert into public.wizz_auction_cards (auction_id, card_id, title, image_path, held)
  select id, card_id, title, image_path, status in ('open', 'awaiting_payment') from public.wizz_auctions;
update public.cards set is_published = true where id in (select card_id from public.wizz_auctions where hid_card and status in ('open', 'awaiting_payment'));

drop function public.wizz_auction_show_card(uuid);
drop function public.wizz_admin_auction_create(uuid, integer, integer, timestamptz);
drop function public.wizz_auction_claim_emails();
alter table public.wizz_auctions drop column card_id, drop column image_path, drop column hid_card;

-- Cierra sin venta: devuelve las unidades reservadas.
create or replace function public.wizz_auction_release(p_auction uuid, p_status text) returns void language plpgsql security definer set search_path to 'public' as $$
declare a record;
begin
  select * into a from wizz_auctions where id = p_auction for update;
  if a.order_id is not null then perform wizz_cancel_payment_order(a.order_id); end if;
  update wizz_auctions set status = p_status, closed_at = now(), pay_due_at = null, winner_id = null, winner_name = null, final_price = null where id = p_auction;
  update inventory set quantity_reserved = greatest(0, quantity_reserved - 1), updated_at = now()
   where card_id in (select card_id from wizz_auction_cards where auction_id = p_auction and held);
  update wizz_auction_cards set held = false where auction_id = p_auction;
end $$;

create or replace function public.wizz_auction_board() returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare me uuid := auth.uid(); v jsonb;
begin
  if exists (select 1 from wizz_auctions where status = 'open' and ends_at <= now()) then perform wizz_auction_tick(); end if;
  select coalesce(jsonb_agg(x.j order by x.o, x.t), '[]') into v from (
    select case when a.status = 'open' then 0 else 1 end o,
      case when a.status = 'open' then extract(epoch from a.ends_at) else -extract(epoch from a.ends_at) end t,
      jsonb_build_object('id', a.id, 'title', a.title, 'subtitle', a.subtitle,
        'cards', (select jsonb_agg(jsonb_build_object('title', c.title, 'image', c.image_path, 'price', c.price) order by c.position) from wizz_auction_cards c where c.auction_id = a.id), 'start_price', a.start_price, 'step', a.step,
        'starts_at', a.starts_at, 'ends_at', a.ends_at,
        'state', case when a.status <> 'open' then a.status when a.starts_at > now() then 'scheduled' else 'live' end,
        'price', coalesce(a.final_price, top.amount), 'minimum', coalesce(top.amount + a.step, a.start_price), 'winner', a.winner_name,
        'bid_count', (select count(*) from wizz_auction_bids b where b.auction_id = a.id),
        'bids', (select coalesce(jsonb_agg(jsonb_build_object('name', b.name, 'amount', b.amount, 'at', b.created_at, 'mine', b.user_id is not distinct from me and me is not null) order by b.amount desc), '[]')
                 from (select * from wizz_auction_bids where auction_id = a.id order by amount desc limit 8) b),
        'my_state', case when me is null then null when a.status in ('awaiting_payment', 'paid') and a.winner_id = me then 'winner'
                    when a.status <> 'open' then null when top.user_id = me then 'leading'
                    when exists (select 1 from wizz_auction_bids b where b.auction_id = a.id and b.user_id = me) then 'outbid' end)
      || case when me is not null and a.winner_id = me then jsonb_build_object('pay_due_at', a.pay_due_at, 'transfer_claimed', a.transfer_claimed_at is not null) else '{}' end j
    from wizz_auctions a left join lateral (select amount, user_id from wizz_auction_bids where auction_id = a.id order by amount desc limit 1) top on true
    where a.status in ('open', 'awaiting_payment') or (a.status in ('paid', 'expired') and a.closed_at > now() - interval '14 days')) x;
  return jsonb_build_object('now', now(), 'auctions', v,
    'fee_permille', coalesce((select fee_permille from wizz_payment_settings where provider = 'mercadopago'), 0),
    'me', case when me is null then null else jsonb_build_object('active', exists (select 1 from wizz_profiles where user_id = me and confirmed),
      'strikes', wizz_auction_strike_count(me), 'admin', is_wizz_admin()) end);
end $$;

-- Reparte el precio final entre las cartas del pack según su precio de catálogo (la primera se lleva el redondeo).
create function public.wizz_auction_order_items(p_auction uuid, p_order uuid, p_total integer) returns void language sql security definer set search_path to 'public' as $$
  with c as (select card_id, position, floor(p_total::numeric * greatest(price, 1) / sum(greatest(price, 1)) over ())::int part from wizz_auction_cards where auction_id = p_auction)
  insert into order_items (order_id, card_id, quantity, unit_price_clp)
  select p_order, card_id, 1, part + case when row_number() over (order by position) = 1 then p_total - (sum(part) over ())::int else 0 end from c $$;

create or replace function public.wizz_auction_order(p_auction uuid, p_user uuid) returns table(order_id uuid, order_number bigint, total integer, payment_url text, due timestamptz)
language plpgsql security definer set search_path to 'public' as $$
declare a record; p record; v_permille integer; v_fee integer := 0; v_id uuid;
begin
  select * into a from wizz_auctions w where w.id = p_auction and w.winner_id = p_user and w.status = 'awaiting_payment' for update;
  if not found or a.pay_due_at <= now() then raise exception 'NO_CORRESPONDE'; end if;
  if a.transfer_claimed_at is not null then raise exception 'TRANSFERENCIA_EN_REVISION'; end if;
  v_id := a.order_id;
  if v_id is null then
    select * into p from wizz_profiles where user_id = p_user;
    select fee_permille into v_permille from wizz_payment_settings where provider = 'mercadopago';
    if coalesce(v_permille, 0) > 0 then v_fee := ceil(a.final_price * 1000.0 / (1000 - v_permille)) - a.final_price; end if;
    insert into orders (status, payment_provider, customer_name, customer_email, customer_phone, shipping_address, customer_notes, expires_at, subtotal_clp, payment_fee_clp, total_clp)
    values ('awaiting_payment', 'mercadopago', btrim(p.first_name || ' ' || p.last_name), p.email, p.phone, jsonb_build_object('city', p.city, 'address', p.address),
      'Subasta ganada: ' || a.title, a.pay_due_at + interval '1 hour', a.final_price, v_fee, a.final_price + v_fee) returning orders.id into v_id;
    perform wizz_auction_order_items(p_auction, v_id, a.final_price);
    update wizz_auctions w set order_id = v_id where w.id = p_auction;
  end if;
  return query select o.id, o.order_number, o.total_clp, o.payment_url, a.pay_due_at from orders o where o.id = v_id;
end $$;

-- Mantiene la subasta al día con su pedido: pagado la completa; anulado le devuelve las unidades reservadas.
create or replace function public.wizz_auction_order_changed() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  if new.status = 'paid' then
    update wizz_auctions set status = 'paid' where order_id = new.id and status = 'awaiting_payment' returning id into v_id;
    if found then update wizz_auction_cards set held = false where auction_id = v_id; end if;
  elsif new.status = 'cancelled' then
    update wizz_auctions set order_id = null where order_id = new.id and status = 'awaiting_payment' returning id into v_id;
    if found then
      update inventory set quantity_reserved = quantity_reserved + 1, updated_at = now()
       where card_id in (select card_id from wizz_auction_cards where auction_id = v_id and held);
    end if;
  end if;
  return new;
end $$;

create function public.wizz_auction_claim_emails() returns table(id bigint, kind text, amount integer, strikes integer, title text, winner_name text, final_price integer, ends_at timestamptz, pay_due_at timestamptz, email text, first_name text, winner_email text, winner_phone text)
language sql security definer set search_path to 'public' as $$
  with c as (update wizz_auction_emails set claimed_at = now(), attempts = attempts + 1 where id in (
      select e.id from wizz_auction_emails e where e.sent_at is null and e.attempts < 5 and (e.claimed_at is null or e.claimed_at < now() - interval '5 minutes')
      order by e.id limit 20 for update skip locked) returning *)
  select c.id, c.kind, c.amount, c.strikes, a.title, a.winner_name, a.final_price, a.ends_at, a.pay_due_at, p.email, p.first_name, w.email, w.phone
  from c join wizz_auctions a on a.id = c.auction_id left join wizz_profiles p on p.user_id = c.user_id left join wizz_profiles w on w.user_id = a.winner_id order by c.id $$;

-- Cartas que el catálogo debe mostrar "en subasta": las que no tienen otra unidad libre para vender.
create function public.wizz_auctioned_cards() returns table(card_id uuid, auction_id uuid) language sql stable security definer set search_path to 'public' as $$
  select c.card_id, c.auction_id from wizz_auction_cards c join inventory i on i.card_id = c.card_id where c.held and i.quantity_available <= i.quantity_reserved $$;

create or replace function public.wizz_admin_auctions() returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  perform wizz_auction_tick();
  return jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'price', c.sale_price_clp,
        'image', (select storage_path from card_images x where x.card_id = c.id order by display_order, (storage_path ~* '\.webp$') desc limit 1)) order by c.title), '[]') from cards c join inventory i on i.card_id = c.id
      where c.is_published and c.seller_id is null and i.quantity_available > i.quantity_reserved
        and not exists (select 1 from wizz_pack_items pi where pi.card_id = c.id)
        and not exists (select 1 from wizz_auction_cards a where a.card_id = c.id and a.held)),
    'auctions', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select a.id, a.title, a.status, a.start_price, a.step, a.starts_at, a.ends_at, a.winner_name, a.final_price, a.offer_round, a.pay_due_at,
        (select jsonb_agg(c.title order by c.position) from wizz_auction_cards c where c.auction_id = a.id) cards, a.transfer_claimed_at, a.created_at,
        p.email winner_email, p.phone winner_phone, o.order_number, o.payment_provider,
        (select coalesce(jsonb_agg(jsonb_build_object('name', b.name, 'amount', b.amount, 'at', b.created_at, 'email', bp.email) order by b.amount desc), '[]')
         from wizz_auction_bids b left join wizz_profiles bp on bp.user_id = b.user_id where b.auction_id = a.id) bids
      from wizz_auctions a left join wizz_profiles p on p.user_id = a.winner_id left join orders o on o.id = a.order_id order by a.created_at desc limit 100) x),
    'strikes', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', btrim(p.first_name || ' ' || p.last_name), 'email', p.email, 'title', a.title, 'at', s.created_at,
        'total', wizz_auction_strike_count(s.user_id)) order by p.email, s.created_at), '[]')
      from wizz_auction_strikes s join wizz_profiles p on p.user_id = s.user_id join wizz_auctions a on a.id = s.auction_id where s.removed_at is null));
end $$;

create function public.wizz_admin_auction_create(p_cards uuid[], p_title text, p_start_price integer, p_step integer, p_starts_at timestamptz) returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_start timestamptz := greatest(coalesce(p_starts_at, now()), now()); v_id uuid; v_cards uuid[]; n integer; v_sum integer; c record;
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  select array_agg(x order by o) into v_cards from (select x, min(o) o from unnest(p_cards) with ordinality u(x, o) where x is not null group by x) d;
  n := coalesce(cardinality(v_cards), 0);
  if n = 0 then raise exception 'Elige al menos una carta.'; end if;
  if n > 20 then raise exception 'Un pack puede tener hasta 20 cartas.'; end if;
  if v_start > now() + interval '60 days' then raise exception 'La fecha de inicio está demasiado lejos.'; end if;
  if p_start_price is null or p_start_price not between 500 and 10000000 then raise exception 'El precio inicial debe ser de $500 o más.'; end if;
  if p_step is null or p_step not between 100 and 1000000 then raise exception 'El aumento mínimo debe ser de $100 o más.'; end if;
  perform 1 from inventory where card_id = any(v_cards) order by card_id for update;
  if (select count(*) from cards cd join inventory i on i.card_id = cd.id where cd.id = any(v_cards) and cd.is_published and cd.seller_id is null and i.quantity_available > i.quantity_reserved
      and not exists (select 1 from wizz_pack_items pi where pi.card_id = cd.id)
      and not exists (select 1 from wizz_auction_cards ac where ac.card_id = cd.id and ac.held)) <> n then
    raise exception 'Una de las cartas no está disponible para subastar. Actualiza la página.';
  end if;
  select sum(coalesce(sale_price_clp, 0)) into v_sum from cards where id = any(v_cards);
  select title, concat_ws(' · ', nullif(team_name, ''), nullif(variant, '')) sub into c from cards where id = v_cards[1];
  insert into wizz_auctions (title, subtitle, start_price, step, starts_at, ends_at)
  values (left(coalesce(nullif(btrim(p_title), ''), case when n = 1 then c.title else 'Pack de ' || n || ' cartas' end), 150),
    case when n = 1 then c.sub else 'Pack de ' || n || ' cartas. Por separado cuestan $' || replace(to_char(v_sum, 'FM999,999,999'), ',', '.') || '.' end,
    p_start_price, p_step, v_start, v_start + interval '24 hours') returning id into v_id;
  insert into wizz_auction_cards (auction_id, card_id, title, image_path, price, position)
  select v_id, cd.id, cd.title, (select storage_path from card_images x where x.card_id = cd.id order by display_order, (storage_path ~* '\.webp$') desc limit 1),
    coalesce(cd.sale_price_clp, 0), array_position(v_cards, cd.id) from cards cd where cd.id = any(v_cards);
  update inventory set quantity_reserved = quantity_reserved + 1, updated_at = now() where card_id = any(v_cards);
  return v_id;
end $$;

create or replace function public.wizz_admin_auction_transfer(p_auction uuid, p_ok boolean) returns void language plpgsql security definer set search_path to 'public' as $$
declare a record; p record; v_order uuid;
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  select * into a from wizz_auctions where id = p_auction and status = 'awaiting_payment' for update;
  if not found then raise exception 'Esta subasta no está esperando pago.'; end if;
  if not p_ok then
    if a.transfer_claimed_at is null then raise exception 'El plazo para pagar sigue corriendo.'; end if;
    perform wizz_auction_unpaid(p_auction); perform wizz_auction_dispatch(); return;
  end if;
  if a.order_id is not null then perform wizz_cancel_payment_order(a.order_id); end if;
  select * into p from wizz_profiles where user_id = a.winner_id;
  insert into orders (status, payment_provider, customer_name, customer_email, customer_phone, shipping_address, customer_notes, subtotal_clp, total_clp, paid_at)
  values ('paid', 'transferencia', btrim(p.first_name || ' ' || p.last_name), p.email, p.phone, jsonb_build_object('city', p.city, 'address', p.address),
    'Subasta ganada: ' || a.title, a.final_price, a.final_price, now()) returning id into v_order;
  perform wizz_auction_order_items(p_auction, v_order, a.final_price);
  update inventory set quantity_available = greatest(0, quantity_available - 1), quantity_reserved = greatest(0, quantity_reserved - 1), updated_at = now()
   where card_id in (select card_id from wizz_auction_cards where auction_id = p_auction);
  insert into inventory_movements (card_id, movement_type, quantity_change, reference_order_id, notes)
  select card_id, 'sale', -1, v_order, 'Subasta pagada por transferencia' from wizz_auction_cards where auction_id = p_auction;
  update wizz_auction_cards set held = false where auction_id = p_auction;
  update wizz_auctions set status = 'paid', order_id = v_order where id = p_auction;
  perform wizz_auction_mail(p_auction, a.winner_id, 'paid', a.final_price);
  perform wizz_auction_dispatch();
end $$;

revoke all on function public.wizz_auction_order_items(uuid, uuid, integer), public.wizz_auction_claim_emails(), public.wizz_auctioned_cards(),
  public.wizz_admin_auction_create(uuid[], text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.wizz_auction_order_items(uuid, uuid, integer), public.wizz_auction_claim_emails(), public.wizz_auctioned_cards(),
  public.wizz_admin_auction_create(uuid[], text, integer, integer, timestamptz) to service_role;
grant execute on function public.wizz_auctioned_cards() to anon, authenticated;
grant execute on function public.wizz_admin_auction_create(uuid[], text, integer, integer, timestamptz) to authenticated;
