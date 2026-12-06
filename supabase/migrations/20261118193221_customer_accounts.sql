-- ============================================================================
-- FLONEA migration 11: customer accounts
--
-- * orders.customer_id links an order to the Supabase Auth user who placed it.
--   Existing (guest) orders keep customer_id = null: they are never assigned to an
--   account automatically. Deleting an account keeps its orders (set null).
-- * place_order() now REQUIRES customerId (set by the backend from the verified
--   session) and records it. Everything else in checkout (validation, pricing,
--   discounts, shipping, stock reservation, payment methods) is unchanged.
-- * RLS: a signed-in customer can READ only their own orders, lines and set
--   contents. Customers get no insert/update/delete rights (existing policies for
--   those are admin-only), and never admin rights.
-- * customer_order_history(): the status timeline (status + time only — Admin
--   notes are not shown to customers) of one of the caller's own orders.
-- Admin policies, grants and functions are untouched.
-- ============================================================================

alter table public.orders
  add column customer_id uuid references auth.users (id) on delete set null;
comment on column public.orders.customer_id is
  'Customer account (auth.users) that placed the order; null for guest orders placed before accounts existed.';
create index orders_customer_id_idx on public.orders (customer_id, created_at desc);

-- ── RLS: customers read their own orders ────────────────────────────────────
create policy "Customers can read their own orders" on public.orders
  for select to authenticated
  using (customer_id = (select auth.uid()));

create policy "Customers can read their own order items" on public.order_items
  for select to authenticated
  using (exists (
    select 1 from public.orders o
    where o.id = order_items.order_id and o.customer_id = (select auth.uid())));

create policy "Customers can read their own order item components" on public.order_item_components
  for select to authenticated
  using (exists (
    select 1 from public.order_items i
    join public.orders o on o.id = i.order_id
    where i.id = order_item_components.order_item_id and o.customer_id = (select auth.uid())));

-- ── Status timeline for the customer (no Admin notes, no admin ids) ─────────
create function public.customer_order_history(p_order_id uuid)
returns table (status text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select h.status, h.created_at
  from public.order_status_history h
  join public.orders o on o.id = h.order_id
  where h.order_id = p_order_id
    and o.customer_id = (select auth.uid())
  order by h.created_at, h.id;
$$;
comment on function public.customer_order_history(uuid) is
  'Signed-in customer: status changes (status, time) of one of their own orders. Returns nothing for anyone else''s order.';
revoke all on function public.customer_order_history(uuid) from public, anon;
grant execute on function public.customer_order_history(uuid) to authenticated;

-- ── Checkout: orders are placed by signed-in customers only ─────────────────
create or replace function public.place_order(p_order jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token     uuid;
  v_existing  uuid;
  v_existing_customer uuid;
  v_customer  uuid;
  v_settings  public.store_settings;
  v_payment   public.payment_methods;
  v_email     text;
  v_phone     text;
  v_first     text;
  v_last      text;
  v_address   text;
  v_apartment text;
  v_city      text;
  v_postal    text;
  v_country   text;
  v_notes     text;
  v_lines     jsonb;
  v_ids       text[];
  v_cart      jsonb;
  v_ship      jsonb;
  v_merch     numeric;
  v_shipping  numeric;
  v_total     numeric;
  v_order_id  uuid;
  v_number    text;
  v_item      jsonb;
  v_item_id   bigint;
  v_dem       jsonb;
  v_default   integer;
  v_line_count integer;
begin
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    perform private.checkout_error('invalid_order', 'The order request is malformed.');
  end if;

  -- Every order belongs to a signed-in customer. The backend puts the id of the VERIFIED session here
  -- (never a value from the browser); only the service role can run this function.
  if coalesce(p_order->>'customerId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    perform private.checkout_error('auth_required', 'Please sign in to place your order.');
  end if;
  v_customer := (p_order->>'customerId')::uuid;

  -- Idempotency: the same checkout token never creates a second order.
  if coalesce(p_order->>'checkoutToken', '') <> '' then
    if (p_order->>'checkoutToken') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform private.checkout_error('invalid_checkout_token', 'The checkout token is not a valid UUID.');
    end if;
    v_token := (p_order->>'checkoutToken')::uuid;
    perform pg_advisory_xact_lock(hashtextextended('flonea.checkout:' || v_token::text, 0));
    select o.id, o.customer_id into v_existing, v_existing_customer from public.orders o where o.checkout_token = v_token;
    if v_existing is not null and v_existing_customer is distinct from v_customer then
      perform private.checkout_error('invalid_checkout_token', 'This checkout has expired. Please refresh the page and try again.');
    end if;
    if v_existing is not null then
      return private.order_summary(v_existing) || jsonb_build_object('duplicate', true);
    end if;
  end if;

  select * into v_settings from public.store_settings ss where ss.id;
  if not found then
    perform private.checkout_error('store_not_configured', 'Checkout is not available right now.');
  end if;

  -- Customer and delivery details (same rules as src/lib/validation.js validateCheckout).
  v_email     := lower(btrim(coalesce(p_order #>> '{customer,email}', '')));
  v_phone     := btrim(coalesce(p_order #>> '{customer,phone}', ''));
  v_first     := btrim(coalesce(p_order #>> '{customer,firstName}', ''));
  v_last      := btrim(coalesce(p_order #>> '{customer,lastName}', ''));
  v_address   := btrim(coalesce(p_order #>> '{shippingAddress,address}', ''));
  v_apartment := btrim(coalesce(p_order #>> '{shippingAddress,apartment}', ''));
  v_city      := btrim(coalesce(p_order #>> '{shippingAddress,city}', ''));
  v_postal    := btrim(coalesce(p_order #>> '{shippingAddress,postalCode}', ''));
  v_country   := btrim(coalesce(p_order #>> '{shippingAddress,country}', ''));
  v_notes     := btrim(coalesce(p_order->>'notes', ''));

  if char_length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then
    perform private.checkout_error('invalid_email', 'Please enter a valid email address, e.g. name@example.com.');
  end if;
  if char_length(v_phone) > 40 or v_phone !~ '^\+?[0-9\s()-]+$'
     or char_length(regexp_replace(v_phone, '[^0-9]', '', 'g')) not between 7 and 15 then
    perform private.checkout_error('invalid_phone', 'Please enter a valid phone number (7–15 digits, e.g. +961 70 000 000).');
  end if;
  if char_length(v_first) not between 1 and 80 then
    perform private.checkout_error('invalid_first_name', 'Please enter your first name.');
  end if;
  if char_length(v_last) not between 1 and 80 then
    perform private.checkout_error('invalid_last_name', 'Please enter your last name.');
  end if;
  if char_length(v_address) not between 1 and 200 then
    perform private.checkout_error('invalid_address', 'Please enter your street address.');
  end if;
  if char_length(v_apartment) > 120 then
    perform private.checkout_error('invalid_apartment', 'The apartment / floor field is too long.');
  end if;
  if char_length(v_city) not between 1 and 100 then
    perform private.checkout_error('invalid_city', 'Please enter your city.');
  end if;
  if v_postal <> '' and v_postal !~ '^[A-Za-z0-9 -]{3,10}$' then
    perform private.checkout_error('invalid_postal_code', 'Please enter a valid postal code.');
  end if;
  if not (v_country = any (v_settings.checkout_countries)) then
    perform private.checkout_error('invalid_country', 'We do not deliver to this country yet.');
  end if;
  if char_length(v_notes) > 1000 then
    perform private.checkout_error('invalid_notes', 'Order notes can be at most 1,000 characters.');
  end if;

  -- Payment method: the one requested, or the first enabled one (today: Cash on Delivery).
  select * into v_payment
  from public.payment_methods pm
  where pm.is_enabled
    and pm.id = coalesce(nullif(p_order->>'paymentMethodId', ''),
                         (select x.id from public.payment_methods x where x.is_enabled order by x.sort_order, x.id limit 1));
  if not found then
    perform private.checkout_error('payment_method_unavailable', 'This payment method is not available.');
  end if;

  -- Lock every product the cart touches (including the contents of ready-made sets) so
  -- concurrent checkouts cannot sell the same stock twice.
  v_lines := case when jsonb_typeof(p_order->'lines') = 'array' then p_order->'lines' else '[]'::jsonb end;
  select coalesce(array_agg(distinct s.product_id), '{}') into v_ids
  from (
    select l->>'productId' as product_id from jsonb_array_elements(v_lines) l
    union all
    select c->>'productId'
    from jsonb_array_elements(v_lines) l,
         jsonb_array_elements(case when jsonb_typeof(l->'components') = 'array' then l->'components' else '[]'::jsonb end) c
  ) s
  where s.product_id is not null;
  v_ids := v_ids || array(select bc.component_product_id from public.bundle_components bc where bc.bundle_product_id = any (v_ids));
  perform 1 from public.products p where p.id = any (v_ids) order by p.id for update;

  -- Price everything from the live catalog (raises on any problem).
  v_cart := private.price_cart(p_order->'lines');
  v_merch := (v_cart->>'merchandise')::numeric;
  v_ship := private.quote_shipping(nullif(p_order->>'shippingMethodId', ''), v_merch);
  v_shipping := (v_ship->>'cost')::numeric;
  v_total := v_merch + v_shipping;

  -- The customer confirmed a total; refuse if prices or availability changed since.
  if jsonb_typeof(p_order->'expectedTotal') = 'number'
     and round((p_order->>'expectedTotal')::numeric, 2) <> v_total then
    perform private.checkout_error('price_changed',
      format('Prices or availability changed while you were checking out. Your new total is %s.', v_total));
  end if;

  v_number := 'FL' || nextval('private.order_number_seq')::text;
  insert into public.orders (
    order_number, checkout_token, customer_id, payment_method_id, payment_method_name,
    customer_email, customer_phone, customer_first_name, customer_last_name,
    shipping_address, shipping_apartment, shipping_city, shipping_postal_code, shipping_country,
    shipping_method_id, shipping_method_name, shipping_method_eta, notes, currency_code,
    item_count, subtotal, savings, merchandise_total, shipping_total, total)
  values (
    v_number, v_token, v_customer, v_payment.id, v_payment.name,
    v_email, v_phone, v_first, v_last,
    v_address, v_apartment, v_city, v_postal, v_country,
    v_ship->>'id', v_ship->>'name', coalesce(v_ship->>'eta', ''), v_notes, v_settings.currency_code,
    (v_cart->>'itemCount')::integer, (v_cart->>'subtotal')::numeric, (v_cart->>'savings')::numeric,
    v_merch, v_shipping, v_total)
  returning id into v_order_id;

  for v_item in select value from jsonb_array_elements(v_cart->'items') loop
    insert into public.order_items (
      order_id, position, line_type, product_id, material_id, color_id, size_id,
      product_name, options_label, image_ref, quantity, unit_price, compare_at_unit_price, line_total)
    values (
      v_order_id, (v_item->>'position')::smallint, v_item->>'type', v_item->>'productId',
      v_item->>'materialId', v_item->>'colorId', v_item->>'sizeId',
      v_item->>'name', v_item->>'options', v_item->>'imageRef', (v_item->>'quantity')::smallint,
      (v_item->>'unitPrice')::numeric, (v_item->>'compareAtUnitPrice')::numeric, (v_item->>'lineTotal')::numeric)
    returning id into v_item_id;

    insert into public.order_item_components (
      order_item_id, position, role, role_label, product_id, material_id, color_id, size_id,
      product_name, details, quantity, unit_price)
    select v_item_id, (c->>'position')::smallint, c->>'role', coalesce(c->>'roleLabel', ''), c->>'productId',
           c->>'materialId', c->>'colorId', c->>'sizeId', c->>'name', coalesce(c->>'details', ''),
           (c->>'quantity')::smallint, (c->>'unitPrice')::numeric
    from jsonb_array_elements(v_item->'components') c;
  end loop;

  -- Reserve stock (a variant without an explicit level starts from the product's default stock).
  for v_dem in select value from jsonb_array_elements(v_cart->'demand') loop
    select p.default_stock into v_default from public.products p where p.id = v_dem->>'productId';
    insert into public.product_variant_settings as v (product_id, material_id, color_id, size_id, stock)
    values (v_dem->>'productId', v_dem->>'materialId', v_dem->>'colorId', v_dem->>'sizeId',
            v_default - (v_dem->>'quantity')::integer)
    on conflict (product_id, material_id, color_id, size_id) do update
      set stock = coalesce(v.stock, v_default) - (v_dem->>'quantity')::integer;
  end loop;

  insert into public.order_status_history (order_id, status, note)
  values (v_order_id, 'placed', 'Order placed at checkout.');

  v_line_count := jsonb_array_length(v_cart->'items');
  insert into public.admin_activity (actor_label, event_type, message, target_kind, target_id)
  values ('storefront checkout', 'order.create',
          format('Order %s placed (%s line%s, %s %s).', v_number, v_line_count,
                 case when v_line_count = 1 then '' else 's' end, v_total, v_settings.currency_code),
          'order', v_order_id::text);

  return private.order_summary(v_order_id) || jsonb_build_object('duplicate', false);
end;
$$;

comment on function public.place_order(jsonb) is
  'Backend only (service_role): validates, prices and records an order for a signed-in customer (customerId from the verified session), reserves stock and returns a summary. Payload: { customerId, checkoutToken?, customer, shippingAddress, shippingMethodId, paymentMethodId?, notes?, expectedTotal?, lines }.';
-- create or replace keeps the existing privileges; restated for clarity.
revoke all on function public.place_order(jsonb) from public, anon, authenticated;
grant execute on function public.place_order(jsonb) to service_role;
