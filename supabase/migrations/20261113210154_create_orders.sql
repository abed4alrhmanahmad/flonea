-- ============================================================================
-- FLONEA migration 4/7: orders and order management
--
-- * Guest checkout: orders carry the customer's contact and delivery details; no
--   customer account is required. Orders are created ONLY by public.place_order()
--   (migration 6), which only the service role (the backend) may execute.
-- * Orders, their lines and history are readable by admins only. Customers' private
--   information is never publicly readable.
-- * Every line keeps a snapshot (names, options, prices) so later catalog edits or
--   deletions never change a past order.
-- * Status changes are recorded in order_status_history. Cancelling returns the
--   order's stock; a cancelled order cannot be reopened. Only cancelled orders can
--   be deleted (so stock is never lost silently).
-- * Admins may change only status and payment_status (column privileges).
-- Creates objects only.
-- ============================================================================

create sequence private.order_number_seq as bigint start with 100001;
comment on sequence private.order_number_seq is 'Order numbers FL100001, FL100002, …';
revoke all on sequence private.order_number_seq from public;
grant usage on sequence private.order_number_seq to service_role;

create table public.orders (
  id                   uuid primary key default gen_random_uuid(),
  order_number         text not null unique check (order_number ~ '^FL[0-9]{6,}$'),
  checkout_token       uuid unique,
  status               text not null default 'placed'
                         check (status in ('placed', 'processing', 'shipped', 'delivered', 'cancelled')),
  payment_method_id    text not null references public.payment_methods (id) on update cascade on delete restrict,
  payment_method_name  text not null,
  payment_status       text not null default 'pending' check (payment_status in ('pending', 'paid', 'refunded')),
  customer_email       text not null check (char_length(customer_email) <= 254 and customer_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'),
  customer_phone       text not null check (char_length(customer_phone) between 7 and 40),
  customer_first_name  text not null check (char_length(btrim(customer_first_name)) between 1 and 80),
  customer_last_name   text not null check (char_length(btrim(customer_last_name)) between 1 and 80),
  shipping_address     text not null check (char_length(btrim(shipping_address)) between 1 and 200),
  shipping_apartment   text not null default '' check (char_length(shipping_apartment) <= 120),
  shipping_city        text not null check (char_length(btrim(shipping_city)) between 1 and 100),
  shipping_postal_code text not null default '' check (shipping_postal_code = '' or shipping_postal_code ~ '^[A-Za-z0-9 -]{3,10}$'),
  shipping_country     text not null check (char_length(btrim(shipping_country)) between 1 and 80),
  shipping_method_id   text references public.shipping_methods (id) on update cascade on delete set null,
  shipping_method_name text not null,
  shipping_method_eta  text not null default '',
  notes                text not null default '' check (char_length(notes) <= 1000),
  currency_code        text not null check (currency_code in ('USD', 'EUR', 'GBP', 'AED', 'SAR', 'LBP')),
  item_count           integer not null check (item_count > 0),
  subtotal             numeric(12,2) not null check (subtotal >= 0),
  savings              numeric(12,2) not null default 0 check (savings >= 0),
  merchandise_total    numeric(12,2) not null check (merchandise_total >= 0),
  shipping_total       numeric(12,2) not null check (shipping_total >= 0),
  total                numeric(12,2) not null check (total >= 0),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint orders_totals_consistent
    check (merchandise_total = subtotal - savings and total = merchandise_total + shipping_total)
);
comment on table public.orders is 'Customer orders (guest checkout). Created only by public.place_order(); readable by admins only.';
comment on column public.orders.checkout_token is 'Optional idempotency key sent by the checkout so a retried submission never creates a second order.';
comment on column public.orders.currency_code is 'Display currency at the time of the order.';
create index orders_created_at_idx         on public.orders (created_at desc);
create index orders_status_idx             on public.orders (status);
create index orders_payment_method_id_idx  on public.orders (payment_method_id);
create index orders_shipping_method_id_idx on public.orders (shipping_method_id);

create table public.order_items (
  id                    bigint generated always as identity primary key,
  order_id              uuid not null references public.orders (id) on delete cascade,
  position              smallint not null check (position >= 0),
  line_type             text not null check (line_type in ('product', 'set', 'custom-set')),
  product_id            text references public.products (id) on update cascade on delete set null,
  material_id           text,
  color_id              text,
  size_id               text,
  product_name          text not null,
  options_label         text not null default '',
  image_ref             text not null default '',
  quantity              smallint not null check (quantity between 1 and 10),
  unit_price            numeric(12,2) not null check (unit_price >= 0),
  compare_at_unit_price numeric(12,2),
  line_total            numeric(12,2) not null check (line_total >= 0),
  constraint order_items_position_unique unique (order_id, position),
  constraint order_items_line_total check (line_total = round(unit_price * quantity, 2)),
  constraint order_items_compare_at check (compare_at_unit_price is null or compare_at_unit_price >= unit_price),
  constraint order_items_selection check (
    (line_type = 'custom-set' and material_id is null and color_id is null and size_id is null)
    or (line_type <> 'custom-set' and material_id is not null and color_id is not null and size_id is not null))
);
comment on table public.order_items is
  'Order lines: product = single item, set = ready-made set (compare_at_unit_price = price before the set saving), custom-set = Build a Set line.';
create index order_items_product_id_idx on public.order_items (product_id);

create table public.order_item_components (
  id            bigint generated always as identity primary key,
  order_item_id bigint not null references public.order_items (id) on delete cascade,
  position      smallint not null check (position >= 0),
  role          text check (role in ('pillow', 'duvet')),
  role_label    text not null default '',
  product_id    text references public.products (id) on update cascade on delete set null,
  material_id   text not null,
  color_id      text not null,
  size_id       text not null,
  product_name  text not null,
  details       text not null default '',
  quantity      smallint not null check (quantity between 1 and 10),
  unit_price    numeric(12,2) not null check (unit_price >= 0),
  constraint order_item_components_position_unique unique (order_item_id, position)
);
comment on table public.order_item_components is
  'Contents of set and custom-set lines, per ONE unit of the line (role is set for Build a Set components). Used to return stock when an order is cancelled.';
create index order_item_components_product_id_idx on public.order_item_components (product_id);

create table public.order_status_history (
  id         bigint generated always as identity primary key,
  order_id   uuid not null references public.orders (id) on delete cascade,
  status     text not null check (status in ('placed', 'processing', 'shipped', 'delivered', 'cancelled')),
  note       text not null default '' check (char_length(note) <= 500),
  changed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index order_status_history_order_idx      on public.order_status_history (order_id, created_at);
create index order_status_history_changed_by_idx on public.order_status_history (changed_by);

-- ── Stock return on cancellation ────────────────────────────────────────────
create function private.restock_order(p_order_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r record;
begin
  -- Serialise with concurrent checkouts that touch the same products.
  perform 1
  from public.products p
  where p.id in (
    select oi.product_id from public.order_items oi where oi.order_id = p_order_id
    union
    select c.product_id
    from public.order_item_components c
    join public.order_items oi on oi.id = c.order_item_id
    where oi.order_id = p_order_id
  )
  order by p.id
  for update;

  for r in
    select d.product_id, d.material_id, d.color_id, d.size_id, sum(d.quantity)::integer as quantity
    from (
      select oi.product_id, oi.material_id, oi.color_id, oi.size_id, oi.quantity::integer as quantity
      from public.order_items oi
      where oi.order_id = p_order_id and oi.line_type = 'product'
      union all
      select c.product_id, c.material_id, c.color_id, c.size_id, (c.quantity * oi.quantity)::integer
      from public.order_item_components c
      join public.order_items oi on oi.id = c.order_item_id
      where oi.order_id = p_order_id and oi.line_type in ('set', 'custom-set')
    ) d
    where d.product_id is not null
    group by d.product_id, d.material_id, d.color_id, d.size_id
  loop
    -- Skip variants whose product or options were deleted after the order was placed.
    continue when not exists (select 1 from public.product_materials m where m.product_id = r.product_id and m.id = r.material_id)
               or not exists (select 1 from public.product_colors c where c.product_id = r.product_id and c.id = r.color_id)
               or not exists (select 1 from public.product_sizes s where s.product_id = r.product_id and s.id = r.size_id);

    insert into public.product_variant_settings as v (product_id, material_id, color_id, size_id, stock)
    select r.product_id, r.material_id, r.color_id, r.size_id, least(p.default_stock + r.quantity, 1000000)
    from public.products p
    where p.id = r.product_id
    on conflict (product_id, material_id, color_id, size_id) do update
      set stock = least(
        coalesce(v.stock, (select p2.default_stock from public.products p2 where p2.id = r.product_id)) + r.quantity,
        1000000);
  end loop;
end;
$$;
comment on function private.restock_order(uuid) is 'Returns the stock of every variant in an order (used when the order is cancelled).';
revoke all on function private.restock_order(uuid) from public;
grant execute on function private.restock_order(uuid) to authenticated, service_role;

-- ── Order triggers ──────────────────────────────────────────────────────────
create function private.orders_before_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception using
      errcode = '23514',
      message = 'order_cancelled',
      detail  = 'A cancelled order cannot be reopened: its stock has already been returned.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.orders_before_update() from public;
create trigger orders_before_update before update on public.orders
  for each row execute function private.orders_before_update();

create function private.orders_after_status_change()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.order_status_history (order_id, status, note, changed_by)
  values (
    new.id,
    new.status,
    left(coalesce(current_setting('flonea.status_note', true), ''), 500),
    (select auth.uid())
  );
  if new.status = 'cancelled' then
    perform private.restock_order(new.id);
  end if;
  return null;
end;
$$;
revoke all on function private.orders_after_status_change() from public;
create trigger orders_after_status_change after update of status on public.orders
  for each row when (old.status is distinct from new.status)
  execute function private.orders_after_status_change();

-- ── Admin: change an order's status (with an optional note) ─────────────────
create function public.update_order_status(p_order_id uuid, p_status text, p_note text default '')
returns public.orders
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order public.orders;
  v_note  text := left(btrim(coalesce(p_note, '')), 500);
begin
  if not ((select private.is_admin()) or current_user = 'service_role') then
    raise exception using errcode = '42501', message = 'not_authorized', detail = 'Only FLONEA admins can change an order''s status.';
  end if;
  if p_status is null or p_status not in ('placed', 'processing', 'shipped', 'delivered', 'cancelled') then
    raise exception using errcode = '22023', message = 'invalid_status', detail = format('Unknown order status: %s', coalesce(p_status, 'null'));
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'order_not_found';
  end if;

  if v_order.status = p_status then
    -- Same status: the Admin can still save a note on its own.
    if v_note <> '' then
      insert into public.order_status_history (order_id, status, note, changed_by)
      values (v_order.id, v_order.status, v_note, (select auth.uid()));
    end if;
    return v_order;
  end if;

  perform set_config('flonea.status_note', v_note, true);
  update public.orders set status = p_status where id = p_order_id returning * into v_order;
  perform set_config('flonea.status_note', '', true);
  return v_order;
end;
$$;
comment on function public.update_order_status(uuid, text, text) is
  'Admin/backend: change an order''s status and record it in the history. Cancelling returns stock.';
revoke all on function public.update_order_status(uuid, text, text) from public, anon, authenticated;
grant execute on function public.update_order_status(uuid, text, text) to authenticated, service_role;

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.orders                enable row level security;
alter table public.order_items           enable row level security;
alter table public.order_item_components enable row level security;
alter table public.order_status_history  enable row level security;

create policy "Admins can read orders" on public.orders
  for select to authenticated using ((select private.is_admin()));
create policy "Admins can update orders" on public.orders
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete cancelled orders" on public.orders
  for delete to authenticated using ((select private.is_admin()) and status = 'cancelled');

create policy "Admins can read order items" on public.order_items
  for select to authenticated using ((select private.is_admin()));
create policy "Admins can read order item components" on public.order_item_components
  for select to authenticated using ((select private.is_admin()));

create policy "Admins can read order history" on public.order_status_history
  for select to authenticated using ((select private.is_admin()));
create policy "Admins can add order history" on public.order_status_history
  for insert to authenticated with check ((select private.is_admin()));

-- ── Privileges: no anon access at all; admins change status/payment status only ──
revoke all on table public.orders, public.order_items, public.order_item_components, public.order_status_history
  from anon, authenticated;
grant select, delete on table public.orders to authenticated;
grant update (status, payment_status) on table public.orders to authenticated;
grant select on table public.order_items, public.order_item_components to authenticated;
grant select, insert on table public.order_status_history to authenticated;
grant all on table public.orders, public.order_items, public.order_item_components, public.order_status_history
  to service_role;
