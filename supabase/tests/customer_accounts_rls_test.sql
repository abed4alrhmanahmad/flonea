-- ============================================================================
-- FLONEA — customer accounts (migration 11) RLS test.
-- Run in Supabase → SQL Editor. It creates two temporary customers, their orders and a
-- guest order, acts as each role, and ALWAYS ends with an exception, so every change is
-- rolled back (nothing is saved; no order number is consumed).
-- Expected result: an error message starting "RESULT: PASS" listing 0 failures.
-- ============================================================================
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  oa uuid; ob uuid; og uuid; n int;
  admin_id uuid := (select user_id from public.admin_users order by created_at limit 1);
  fails text[] := '{}';
  log text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email) values
    (a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-a-' || a || '@test.invalid'),
    (b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-b-' || b || '@test.invalid');
  insert into public.orders (order_number, customer_id, payment_method_id, payment_method_name, customer_email, customer_phone, customer_first_name, customer_last_name, shipping_address, shipping_city, shipping_country, shipping_method_name, currency_code, item_count, subtotal, merchandise_total, shipping_total, total)
  values ('FL999901', a, 'cash_on_delivery', 'Cash on Delivery', 'a@test.invalid', '+96170000000', 'A', 'A', 'x', 'Beirut', 'Lebanon', 'Std', 'USD', 1, 10, 10, 0, 10) returning id into oa;
  insert into public.orders (order_number, customer_id, payment_method_id, payment_method_name, customer_email, customer_phone, customer_first_name, customer_last_name, shipping_address, shipping_city, shipping_country, shipping_method_name, currency_code, item_count, subtotal, merchandise_total, shipping_total, total)
  values ('FL999902', b, 'cash_on_delivery', 'Cash on Delivery', 'b@test.invalid', '+96170000000', 'B', 'B', 'x', 'Beirut', 'Lebanon', 'Std', 'USD', 1, 10, 10, 0, 10) returning id into ob;
  insert into public.orders (order_number, customer_id, payment_method_id, payment_method_name, customer_email, customer_phone, customer_first_name, customer_last_name, shipping_address, shipping_city, shipping_country, shipping_method_name, currency_code, item_count, subtotal, merchandise_total, shipping_total, total)
  values ('FL999903', null, 'cash_on_delivery', 'Cash on Delivery', 'guest@test.invalid', '+96170000000', 'G', 'G', 'x', 'Beirut', 'Lebanon', 'Std', 'USD', 1, 10, 10, 0, 10) returning id into og;
  insert into public.order_items (order_id, position, line_type, material_id, color_id, size_id, product_name, quantity, unit_price, line_total) values
    (oa, 0, 'product', 'm', 'c', 's', 'A item', 1, 10, 10), (ob, 0, 'product', 'm', 'c', 's', 'B item', 1, 10, 10), (og, 0, 'product', 'm', 'c', 's', 'G item', 1, 10, 10);
  insert into public.order_status_history (order_id, status, note) values (oa, 'placed', 'INTERNAL ADMIN NOTE');

  -- ── Customer A ──────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.orders where order_number like 'FL9999%';
  if n <> 1 then fails := fails || format('A should see exactly 1 test order, saw %s', n); end if;
  select count(*) into n from public.orders where id in (ob, og);
  if n <> 0 then fails := fails || 'A can see another customer''s or a guest order'; end if;
  select count(*) into n from public.order_items where order_id in (oa, ob, og);
  if n <> 1 then fails := fails || format('A should see 1 order line, saw %s', n); end if;
  select count(*) into n from public.order_status_history;
  if n <> 0 then fails := fails || 'A can read order_status_history (Admin notes)'; end if;
  select count(*) into n from public.customer_order_history(oa);
  if n < 1 then fails := fails || 'A cannot read own timeline'; end if;
  select count(*) into n from public.customer_order_history(ob);
  if n <> 0 then fails := fails || 'A can read B''s timeline'; end if;
  update public.orders set status = 'shipped' where id in (oa, ob); get diagnostics n = row_count;
  if n <> 0 then fails := fails || 'A changed an order status'; end if;
  delete from public.orders where id in (oa, ob, og); get diagnostics n = row_count;
  if n <> 0 then fails := fails || 'A deleted an order'; end if;
  begin update public.orders set customer_id = a where id = ob; fails := fails || 'A could reassign an order'; exception when insufficient_privilege then null; end;
  begin update public.orders set notes = 'x' where id = oa; fails := fails || 'A could edit order details'; exception when insufficient_privilege then null; end;
  begin insert into public.order_status_history (order_id, status, note) values (oa, 'delivered', 'x'); fails := fails || 'A could add history'; exception when insufficient_privilege then null; end;
  begin perform public.update_order_status(oa, 'delivered', ''); fails := fails || 'A could run update_order_status'; exception when others then null; end;
  begin perform public.place_order('{}'::jsonb); fails := fails || 'A could run place_order directly'; exception when insufficient_privilege then null; end;
  if (select private.is_admin()) then fails := fails || 'A is admin'; end if;
  reset role;

  -- ── Anonymous ───────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin select count(*) into n from public.orders; fails := fails || 'anon can read orders'; exception when insufficient_privilege then null; end;
  begin perform public.customer_order_history(oa); fails := fails || 'anon can run customer_order_history'; exception when insufficient_privilege then null; end;
  reset role;

  -- ── Admin (unchanged rights) ────────────────────────────────────────────────
  if admin_id is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from public.orders where order_number like 'FL9999%';
    if n <> 3 then fails := fails || format('admin should see all 3 test orders, saw %s', n); end if;
    perform public.update_order_status(oa, 'processing', 'test');
    select count(*) into n from public.order_status_history where order_id = oa;
    if n < 2 then fails := fails || 'admin status change not recorded'; end if;
    reset role;
    -- The customer now sees the new status in the timeline.
    perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    set local role authenticated;
    if not exists (select 1 from public.customer_order_history(oa) where status = 'processing') then fails := fails || 'customer does not see the admin status change'; end if;
    if (select status from public.orders where id = oa) <> 'processing' then fails := fails || 'customer sees a stale status'; end if;
    reset role;
  else
    log := log || 'no admin user: admin checks skipped';
  end if;

  -- Deleting an account keeps its orders as guest orders.
  delete from auth.users where id = b;
  if (select customer_id from public.orders where id = ob) is not null then fails := fails || 'deleting an account did not unlink its order'; end if;

  raise exception 'RESULT: % — % failure(s)%', case when cardinality(fails) = 0 then 'PASS' else 'FAIL' end, cardinality(fails),
    case when cardinality(fails) = 0 then '' else ': ' || array_to_string(fails, '; ') end || case when cardinality(log) > 0 then ' (' || array_to_string(log, '; ') || ')' else '' end;
end $test$;
