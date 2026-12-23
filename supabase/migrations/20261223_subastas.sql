-- Subastas de 24 horas. La página y el administrador solo entran por las funciones de abajo; las tablas no se leen directo.
create table public.wizz_auctions (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.cards(id),
  title text not null, subtitle text not null default '', image_path text,
  start_price integer not null check (start_price between 500 and 10000000),
  step integer not null default 500 check (step between 100 and 1000000),
  starts_at timestamptz not null, ends_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'awaiting_payment', 'paid', 'expired', 'cancelled')),
  winner_id uuid references auth.users(id) on delete set null,
  winner_name text, final_price integer,
  offer_round smallint not null default 0, -- 1: ganador, 2: segunda oferta
  pay_due_at timestamptz, transfer_claimed_at timestamptz,
  order_id uuid references public.orders(id) on delete set null,
  hid_card boolean not null default false, -- la carta se sacó del catálogo mientras dura la subasta
  created_at timestamptz not null default now(), closed_at timestamptz,
  check (ends_at > starts_at)
);
create unique index wizz_auctions_one_per_card on public.wizz_auctions (card_id) where status in ('open', 'awaiting_payment');
create index wizz_auctions_order on public.wizz_auctions (order_id);

create table public.wizz_auction_bids (
  id bigint generated always as identity primary key,
  auction_id uuid not null references public.wizz_auctions(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  name text not null, amount integer not null, created_at timestamptz not null default now(),
  unique (auction_id, amount)
);
create table public.wizz_auction_strikes (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  auction_id uuid not null references public.wizz_auctions(id) on delete cascade,
  created_at timestamptz not null default now(), removed_at timestamptz,
  unique (auction_id, user_id)
);
create index wizz_auction_strikes_user on public.wizz_auction_strikes (user_id);
-- Correos por enviar (user_id vacío = la tienda). Los despacha la función wizzcards-auctions.
create table public.wizz_auction_emails (
  id bigint generated always as identity primary key,
  auction_id uuid not null references public.wizz_auctions(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  kind text not null, amount integer, strikes integer,
  created_at timestamptz not null default now(), claimed_at timestamptz, sent_at timestamptz, attempts smallint not null default 0
);
create index wizz_auction_emails_pending on public.wizz_auction_emails (id) where sent_at is null;
alter table public.wizz_auctions enable row level security;
alter table public.wizz_auction_bids enable row level security;
alter table public.wizz_auction_strikes enable row level security;
alter table public.wizz_auction_emails enable row level security;
revoke all on public.wizz_auctions, public.wizz_auction_bids, public.wizz_auction_strikes, public.wizz_auction_emails from anon, authenticated;

create function public.wizz_auction_strike_count(p_user uuid) returns integer language sql stable security definer set search_path to 'public' as $$
  select count(*)::int from wizz_auction_strikes where user_id = p_user and removed_at is null $$;

create function public.wizz_auction_mail(p_auction uuid, p_user uuid, p_kind text, p_amount integer default null, p_strikes integer default null)
returns void language sql security definer set search_path to 'public' as $$
  insert into wizz_auction_emails (auction_id, user_id, kind, amount, strikes) values (p_auction, p_user, p_kind, p_amount, p_strikes) $$;

-- Despierta a la función que envía los correos.
create function public.wizz_auction_dispatch() returns void language plpgsql security definer set search_path to 'public', 'extensions' as $$
begin
  perform net.http_post(url := 'https://vvrfjlsfhbivpbnweujk.supabase.co/functions/v1/wizzcards-auctions',
    headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"action":"run"}'::jsonb);
exception when others then null;
end $$;

-- Vuelve a mostrar la carta sin avisar como "carta nueva" a los clientes.
create function public.wizz_auction_show_card(p_card uuid) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update cards set is_published = true where id = p_card and not is_published;
  update wizz_fav_queue set processed = true where card_id = p_card;
end $$;

-- Cierra sin venta: devuelve la unidad reservada y la carta al catálogo.
create function public.wizz_auction_release(p_auction uuid, p_status text) returns void language plpgsql security definer set search_path to 'public' as $$
declare a record;
begin
  select * into a from wizz_auctions where id = p_auction for update;
  if a.order_id is not null then perform wizz_cancel_payment_order(a.order_id); end if;
  update wizz_auctions set status = p_status, closed_at = now(), pay_due_at = null, winner_id = null, winner_name = null, final_price = null where id = p_auction;
  update inventory set quantity_reserved = greatest(0, quantity_reserved - 1), updated_at = now() where card_id = a.card_id;
  if a.hid_card then perform wizz_auction_show_card(a.card_id); end if;
end $$;

-- El adjudicado no pagó: strike al ganador original y se ofrece una vez a la segunda persona.
create function public.wizz_auction_unpaid(p_auction uuid) returns void language plpgsql security definer set search_path to 'public' as $$
declare a record; b record; n integer;
begin
  select * into a from wizz_auctions where id = p_auction and status = 'awaiting_payment' for update;
  if not found then return; end if;
  if a.order_id is not null then perform wizz_cancel_payment_order(a.order_id); end if;
  if a.offer_round = 1 and a.winner_id is not null then
    insert into wizz_auction_strikes (user_id, auction_id) values (a.winner_id, p_auction) on conflict do nothing;
    n := wizz_auction_strike_count(a.winner_id);
    perform wizz_auction_mail(p_auction, a.winner_id, 'strike', a.final_price, n);
  end if;
  if a.offer_round = 1 then
    select * into b from wizz_auction_bids where auction_id = p_auction and user_id is not null and user_id is distinct from a.winner_id
      and wizz_auction_strike_count(user_id) < 3 order by amount desc limit 1;
    if found then
      update wizz_auctions set winner_id = b.user_id, winner_name = b.name, final_price = b.amount, offer_round = 2,
        pay_due_at = now() + interval '24 hours', transfer_claimed_at = null where id = p_auction;
      perform wizz_auction_mail(p_auction, b.user_id, 'second', b.amount);
      perform wizz_auction_mail(p_auction, null, 'store_second', b.amount);
      return;
    end if;
  end if;
  perform wizz_auction_release(p_auction, 'expired');
  perform wizz_auction_mail(p_auction, null, 'store_unsold');
end $$;

-- Reloj: cierra las que terminaron y revisa los plazos de pago (con 30 minutos de gracia por si el aviso del banco se demora).
create function public.wizz_auction_tick() returns void language plpgsql security definer set search_path to 'public' as $$
declare a record; b record;
begin
  for a in select id from wizz_auctions where status = 'open' and ends_at <= now() for update skip locked loop
    select * into b from wizz_auction_bids where auction_id = a.id and user_id is not null order by amount desc limit 1;
    if found then
      update wizz_auctions set status = 'awaiting_payment', winner_id = b.user_id, winner_name = b.name, final_price = b.amount,
        offer_round = 1, pay_due_at = now() + interval '24 hours', closed_at = now() where id = a.id;
      perform wizz_auction_mail(a.id, b.user_id, 'won', b.amount);
      perform wizz_auction_mail(a.id, null, 'store_won', b.amount);
    else
      perform wizz_auction_release(a.id, 'expired');
      perform wizz_auction_mail(a.id, null, 'store_none');
    end if;
  end loop;
  for a in select id from wizz_auctions where status = 'awaiting_payment' and transfer_claimed_at is null
    and pay_due_at + interval '30 minutes' <= now() for update skip locked loop
    perform wizz_auction_unpaid(a.id);
  end loop;
  if exists (select 1 from wizz_auction_emails where sent_at is null and attempts < 5 and (claimed_at is null or claimed_at < now() - interval '5 minutes'))
    or exists (select 1 from wizz_auctions where status = 'awaiting_payment' and order_id is not null and pay_due_at <= now()) then
    perform wizz_auction_dispatch();
  end if;
end $$;

-- Lo que ve la página: subastas, ofertas y la situación de quien mira. Nunca entrega correos ni ids de otras personas.
create function public.wizz_auction_board() returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare me uuid := auth.uid(); v jsonb;
begin
  if exists (select 1 from wizz_auctions where status = 'open' and ends_at <= now()) then perform wizz_auction_tick(); end if;
  select coalesce(jsonb_agg(x.j order by x.o, x.t), '[]') into v from (
    select case when a.status = 'open' then 0 else 1 end o,
      case when a.status = 'open' then extract(epoch from a.ends_at) else -extract(epoch from a.ends_at) end t,
      jsonb_build_object('id', a.id, 'title', a.title, 'subtitle', a.subtitle, 'image', a.image_path, 'start_price', a.start_price, 'step', a.step,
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

create function public.wizz_auction_bid(p_auction uuid, p_amount integer) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a record; top record; v_name text; v_min integer; v_ends timestamptz;
begin
  select btrim(p.first_name || ' ' || case when p.last_name <> '' then upper(left(btrim(p.last_name), 1)) || '.' else '' end)
    into v_name from wizz_profiles p where p.user_id = auth.uid() and p.confirmed;
  if not found then raise exception 'Para ofertar necesitas una cuenta de cliente activada.'; end if;
  if is_wizz_admin() then raise exception 'La tienda no puede ofertar en sus propias subastas.'; end if;
  if wizz_auction_strike_count(auth.uid()) >= 3 then raise exception 'Tienes 3 strikes por subastas sin pagar, así que ya no puedes participar.'; end if;
  select * into a from wizz_auctions where id = p_auction for update;
  if not found or a.status <> 'open' or a.ends_at <= clock_timestamp() then raise exception 'Esta subasta ya terminó.'; end if;
  if a.starts_at > clock_timestamp() then raise exception 'Esta subasta todavía no empieza.'; end if;
  select * into top from wizz_auction_bids where auction_id = p_auction order by amount desc limit 1;
  if top.user_id = auth.uid() then raise exception 'Ya vas ganando. Te avisaremos si alguien te supera.'; end if;
  v_min := coalesce(top.amount + a.step, a.start_price);
  if p_amount is null or p_amount < v_min then raise exception 'Tu oferta tiene que ser de $% o más.', replace(to_char(v_min, 'FM999,999,999'), ',', '.'); end if;
  if p_amount > 10000000 then raise exception 'Revisa el monto: es demasiado alto.'; end if;
  insert into wizz_auction_bids (auction_id, user_id, name, amount) values (p_auction, auth.uid(), coalesce(nullif(v_name, ''), 'Cliente'), p_amount);
  v_ends := greatest(a.ends_at, clock_timestamp() + interval '2 minutes');
  update wizz_auctions set ends_at = v_ends where id = p_auction;
  if top.user_id is not null then
    -- Si ya hay un aviso sin enviar para esa persona, solo se actualiza el monto.
    update wizz_auction_emails set amount = p_amount where auction_id = p_auction and user_id = top.user_id and kind = 'outbid' and claimed_at is null;
    if not found then perform wizz_auction_mail(p_auction, top.user_id, 'outbid', p_amount); end if;
    perform wizz_auction_dispatch();
  end if;
  return jsonb_build_object('extended', v_ends > a.ends_at);
end $$;

-- El ganador avisa que ya transfirió: se detiene el plazo hasta que la tienda lo revise.
create function public.wizz_auction_claim_transfer(p_auction uuid) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update wizz_auctions set transfer_claimed_at = now() where id = p_auction and winner_id = auth.uid() and status = 'awaiting_payment'
    and transfer_claimed_at is null and pay_due_at > now();
  if not found then raise exception 'Esta subasta no está esperando tu pago.'; end if;
  perform wizz_auction_mail(p_auction, null, 'store_transfer', (select final_price from wizz_auctions where id = p_auction));
  perform wizz_auction_dispatch();
end $$;

-- Pedido para pagar con tarjeta (solo lo llama el servidor). Toma la unidad que la subasta ya tenía reservada.
create function public.wizz_auction_order(p_auction uuid, p_user uuid) returns table(order_id uuid, order_number bigint, total integer, payment_url text, due timestamptz)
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
    insert into order_items (order_id, card_id, quantity, unit_price_clp) values (v_id, a.card_id, 1, a.final_price);
    update wizz_auctions w set order_id = v_id where w.id = p_auction;
  end if;
  return query select o.id, o.order_number, o.total_clp, o.payment_url, a.pay_due_at from orders o where o.id = v_id;
end $$;

-- Mantiene la subasta al día con su pedido: pagado la completa; anulado le devuelve la unidad reservada.
create function public.wizz_auction_order_changed() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare a record;
begin
  if new.status = 'paid' then
    update wizz_auctions set status = 'paid' where order_id = new.id and status = 'awaiting_payment' returning card_id, hid_card into a;
    if found and a.hid_card then perform wizz_auction_show_card(a.card_id); end if; -- queda en "Cartas vendidas"
  elsif new.status = 'cancelled' then
    update wizz_auctions set order_id = null where order_id = new.id and status = 'awaiting_payment' returning card_id into a;
    if found then update inventory set quantity_reserved = quantity_reserved + 1, updated_at = now() where card_id = a.card_id; end if;
  end if;
  return new;
end $$;
create trigger wizz_auction_order_changed after update of status on public.orders
  for each row when (old.status is distinct from new.status) execute function public.wizz_auction_order_changed();

-- Correos por enviar: los toma de a uno por proceso para no repetirlos.
create function public.wizz_auction_claim_emails() returns table(id bigint, kind text, amount integer, strikes integer, title text, image_path text, winner_name text, final_price integer, ends_at timestamptz, pay_due_at timestamptz, email text, first_name text, winner_email text, winner_phone text)
language sql security definer set search_path to 'public' as $$
  with c as (update wizz_auction_emails set claimed_at = now(), attempts = attempts + 1 where id in (
      select e.id from wizz_auction_emails e where e.sent_at is null and e.attempts < 5 and (e.claimed_at is null or e.claimed_at < now() - interval '5 minutes')
      order by e.id limit 20 for update skip locked) returning *)
  select c.id, c.kind, c.amount, c.strikes, a.title, a.image_path, a.winner_name, a.final_price, a.ends_at, a.pay_due_at, p.email, p.first_name, w.email, w.phone
  from c join wizz_auctions a on a.id = c.auction_id left join wizz_profiles p on p.user_id = c.user_id left join wizz_profiles w on w.user_id = a.winner_id order by c.id $$;

-- ---- Administración ----
create function public.wizz_admin_auctions() returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  perform wizz_auction_tick();
  return jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'price', c.sale_price_clp) order by c.title), '[]') from cards c join inventory i on i.card_id = c.id
      where c.is_published and c.seller_id is null and i.quantity_available > i.quantity_reserved
        and not exists (select 1 from wizz_pack_items pi where pi.card_id = c.id)
        and not exists (select 1 from wizz_auctions a where a.card_id = c.id and a.status in ('open', 'awaiting_payment'))),
    'auctions', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select a.id, a.title, a.status, a.start_price, a.step, a.starts_at, a.ends_at, a.winner_name, a.final_price, a.offer_round, a.pay_due_at, a.transfer_claimed_at, a.created_at,
        p.email winner_email, p.phone winner_phone, o.order_number, o.payment_provider,
        (select coalesce(jsonb_agg(jsonb_build_object('name', b.name, 'amount', b.amount, 'at', b.created_at, 'email', bp.email) order by b.amount desc), '[]')
         from wizz_auction_bids b left join wizz_profiles bp on bp.user_id = b.user_id where b.auction_id = a.id) bids
      from wizz_auctions a left join wizz_profiles p on p.user_id = a.winner_id left join orders o on o.id = a.order_id order by a.created_at desc limit 100) x),
    'strikes', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', btrim(p.first_name || ' ' || p.last_name), 'email', p.email, 'title', a.title, 'at', s.created_at,
        'total', wizz_auction_strike_count(s.user_id)) order by p.email, s.created_at), '[]')
      from wizz_auction_strikes s join wizz_profiles p on p.user_id = s.user_id join wizz_auctions a on a.id = s.auction_id where s.removed_at is null));
end $$;

create function public.wizz_admin_auction_create(p_card uuid, p_start_price integer, p_step integer, p_starts_at timestamptz) returns uuid language plpgsql security definer set search_path to 'public' as $$
declare c record; v_start timestamptz := greatest(coalesce(p_starts_at, now()), now()); v_hide boolean; v_id uuid;
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  if v_start > now() + interval '60 days' then raise exception 'La fecha de inicio está demasiado lejos.'; end if;
  if p_start_price is null or p_start_price not between 500 and 10000000 then raise exception 'El precio inicial debe ser de $500 o más.'; end if;
  if p_step is null or p_step not between 100 and 1000000 then raise exception 'El aumento mínimo debe ser de $100 o más.'; end if;
  select cd.*, i.quantity_available qa, i.quantity_reserved qr into c from cards cd join inventory i on i.card_id = cd.id
   where cd.id = p_card and cd.is_published and cd.seller_id is null for update of i;
  if not found or c.qa - c.qr < 1 or exists (select 1 from wizz_pack_items where card_id = p_card) then raise exception 'Esa carta no está disponible para subastar.'; end if;
  if exists (select 1 from wizz_auctions where card_id = p_card and status in ('open', 'awaiting_payment')) then raise exception 'Esa carta ya está en una subasta.'; end if;
  v_hide := c.qa - c.qr = 1;
  insert into wizz_auctions (card_id, title, subtitle, image_path, start_price, step, starts_at, ends_at, hid_card)
  values (p_card, c.title, concat_ws(' · ', nullif(c.team_name, ''), nullif(c.variant, '')),
    (select storage_path from card_images where card_id = p_card order by display_order, (storage_path ~* '\.webp$') desc limit 1),
    p_start_price, p_step, v_start, v_start + interval '24 hours', v_hide) returning id into v_id;
  update inventory set quantity_reserved = quantity_reserved + 1, updated_at = now() where card_id = p_card;
  if v_hide then update cards set is_published = false where id = p_card; end if;
  return v_id;
end $$;

create function public.wizz_admin_auction_cancel(p_auction uuid) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  perform 1 from wizz_auctions where id = p_auction and status = 'open' for update;
  if not found then raise exception 'Solo se puede cancelar una subasta que no ha terminado.'; end if;
  perform wizz_auction_release(p_auction, 'cancelled');
end $$;

-- p_ok: llegó la transferencia. Si no llegó, cuenta como no pagada.
create function public.wizz_admin_auction_transfer(p_auction uuid, p_ok boolean) returns void language plpgsql security definer set search_path to 'public' as $$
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
  insert into order_items (order_id, card_id, quantity, unit_price_clp) values (v_order, a.card_id, 1, a.final_price);
  update inventory set quantity_available = greatest(0, quantity_available - 1), quantity_reserved = greatest(0, quantity_reserved - 1), updated_at = now() where card_id = a.card_id;
  insert into inventory_movements (card_id, movement_type, quantity_change, reference_order_id, notes) values (a.card_id, 'sale', -1, v_order, 'Subasta pagada por transferencia');
  update wizz_auctions set status = 'paid', order_id = v_order where id = p_auction;
  if a.hid_card then perform wizz_auction_show_card(a.card_id); end if;
  perform wizz_auction_mail(p_auction, a.winner_id, 'paid', a.final_price);
  perform wizz_auction_dispatch();
end $$;

create function public.wizz_admin_strike_remove(p_id bigint) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_wizz_admin() then raise exception 'no autorizado'; end if;
  update wizz_auction_strikes set removed_at = now() where id = p_id and removed_at is null;
end $$;

-- Permisos: todo cerrado salvo lo que usa cada página.
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'wizz\_auction%' or p.proname like 'wizz\_admin\_auction%' or p.proname = 'wizz_admin_strike_remove') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant execute on function public.wizz_auction_board() to anon, authenticated;
grant execute on function public.wizz_auction_bid(uuid, integer), public.wizz_auction_claim_transfer(uuid), public.wizz_admin_auctions(),
  public.wizz_admin_auction_create(uuid, integer, integer, timestamptz), public.wizz_admin_auction_cancel(uuid),
  public.wizz_admin_auction_transfer(uuid, boolean), public.wizz_admin_strike_remove(bigint) to authenticated;

-- Cada minuto: cierre de subastas, plazos de pago y correos pendientes.
select cron.schedule('wizz-subastas', '* * * * *', 'select public.wizz_auction_tick()');
