-- ERP privado de WizzCards (erp.html): solo lo lee y escribe el administrador.
create table if not exists public.finance_cards (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 200),
  purpose text not null default 'venta' check (purpose in ('venta','coleccion','regalo')),
  source text, seller text,
  cost_usd numeric(10,2) check (cost_usd >= 0),
  usd_rate numeric(10,2) check (usd_rate > 0),
  cost_clp integer check (cost_clp >= 0),
  shipping_clp integer not null default 0 check (shipping_clp >= 0),
  price_clp integer check (price_clp >= 0),
  ship_status text not null default 'recibida' check (ship_status in ('pago_pendiente','pagada','en_camino','recibida')),
  is_listed boolean not null default false,
  bought_at date, arrives_from date, arrives_to date,
  sold_at date, sold_price_clp integer check (sold_price_clp >= 0),
  sold_channel text, sold_fee_clp integer not null default 0 check (sold_fee_clp >= 0), buyer text,
  notes text,
  created_at timestamptz not null default now(),
  constraint finance_cards_sale_complete check ((sold_at is null) = (sold_price_clp is null))
);
alter table public.finance_cards enable row level security;
revoke all on public.finance_cards from anon, authenticated;
grant select, insert, update, delete on public.finance_cards to authenticated;
drop policy if exists finance_cards_admin_all on public.finance_cards;
create policy finance_cards_admin_all on public.finance_cards for all to authenticated
  using ((select public.is_wizz_admin())) with check ((select public.is_wizz_admin()));

-- Gastos: se usa la tabla de caja que ya existía.
alter table public.finance_cash_movements add column if not exists category text;
alter table public.finance_cash_movements alter column user_id set default auth.uid();

-- Reparte un envío entre varias cartas en una sola operación; los pesos que sobran van a las primeras.
create or replace function public.wizz_erp_split_shipping(p_ids uuid[], p_total integer) returns integer
language plpgsql security invoker set search_path = '' as $$
declare n integer; done integer;
begin
  select count(*) into n from public.finance_cards where id = any(p_ids);
  if n = 0 or p_total is null or p_total <= 0 then raise exception 'Elige cartas y un monto mayor a cero'; end if;
  with r as (select id, row_number() over (order by created_at, id) k from public.finance_cards where id = any(p_ids))
  update public.finance_cards c set shipping_clp = c.shipping_clp + p_total / n + (case when r.k <= p_total % n then 1 else 0 end)
  from r where r.id = c.id;
  get diagnostics done = row_count;
  return done;
end $$;
revoke all on function public.wizz_erp_split_shipping(uuid[], integer) from public, anon;
grant execute on function public.wizz_erp_split_shipping(uuid[], integer) to authenticated;
