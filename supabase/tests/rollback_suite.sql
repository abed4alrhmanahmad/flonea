do $test$
declare
  v_log     text[] := '{}';
  v_err     text;
  v_state   text;
  v_q       jsonb;
  v_r       jsonb;
  v_n       bigint;
  v_num     numeric;
  v_order   uuid;
  v_order2  uuid;
  v_token   uuid := gen_random_uuid();
  v_admin   uuid := gen_random_uuid();
  v_user    uuid := gen_random_uuid();
  v_seq     record;
  v_seqs    jsonb := '[]'::jsonb;
  v_lines   jsonb := '[
    {"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":2},
    {"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1},
    {"type":"custom-set","quantity":1,"components":[
      {"role":"duvet","productId":"zz-duvet","selection":{"material":"linen","color":"white","size":"king"},"quantity":1},
      {"role":"pillow","productId":"zz-pillowcase","selection":{"material":"cotton","color":"sage","size":"king-pillow"},"quantity":2}]}
  ]';
  v_customer jsonb := '{"email":"Test.Buyer@Example.com","phone":"+961 70 000 000","firstName":"Test","lastName":"Buyer"}';
  v_address  jsonb := '{"address":"1 Test Street","apartment":"","city":"Beirut","postalCode":"","country":"Lebanon"}';
begin
  -- Remember sequence positions (sequences are not transactional; restored at the end).
  for v_seq in
    select s.seqrelid::regclass::text as name
    from pg_sequence s join pg_class c on c.oid = s.seqrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private')
  loop
    execute format('select last_value, is_called from %s', v_seq.name) into v_n, v_err;
    v_seqs := v_seqs || jsonb_build_array(jsonb_build_object('name', v_seq.name, 'last', v_n, 'called', v_err::boolean));
  end loop;
  v_log := array_append(v_log, format('sequences before: %s', v_seqs));
  v_log := array_append(v_log, format('session_user=%s', session_user));

  -- ── Fixtures (as postgres) ──────────────────────────────────────────────
  insert into public.products (id, slug, kind, category_id, name, status, default_stock, images) values
    ('zz-duvet', 'zz-duvet', 'single', 'duvet-covers', 'ZZ Test Duvet', 'active', 5, array['duvetWhite3']),
    ('zz-pillowcase', 'zz-pillowcase', 'single', 'pillowcases', 'ZZ Test Pillowcase', 'active', 10, array['goldPillows']),
    ('zz-pillow', 'zz-pillow', 'single', 'pillows', 'ZZ Test Pillow', 'active', 3, array['pillowPair']),
    ('zz-draft', 'zz-draft', 'single', 'duvet-covers', 'ZZ Draft Duvet', 'draft', 5, '{}');
  insert into public.products (id, slug, kind, category_id, name, status, bundle_discount_percent, images, bundle_color_images)
    values ('zz-set', 'zz-set', 'bundle', 'bedding-sets', 'ZZ Test Set', 'active', 10, array['heroRoom'], '{"white":["duvetWhite3"]}');

  insert into public.product_materials (product_id, id, name, short_name, surcharge, sort_order) values
    ('zz-duvet', 'cotton', 'Organic Cotton', 'Cotton', 0, 1), ('zz-duvet', 'linen', 'Stonewashed Linen', 'Linen', 30, 2),
    ('zz-pillowcase', 'cotton', 'Organic Cotton', 'Cotton', 0, 1), ('zz-pillow', 'cotton', 'Cotton Shell', '', 0, 1),
    ('zz-draft', 'cotton', 'Cotton', '', 0, 1);
  insert into public.product_colors (product_id, id, name, hex, images, sort_order) values
    ('zz-duvet', 'white', 'White', '#FFFFFF', array['duvetWhite1'], 1), ('zz-duvet', 'sage', 'Forest Green', '#4D644F', '{}', 2),
    ('zz-pillowcase', 'white', 'White', '#FFFFFF', '{}', 1), ('zz-pillowcase', 'sage', 'Forest Green', '#4D644F', '{}', 2),
    ('zz-pillow', 'white', 'White', '#FFFFFF', '{}', 1), ('zz-draft', 'white', 'White', '#FFFFFF', '{}', 1);
  insert into public.product_sizes (product_id, id, name, dims, price, sort_order) values
    ('zz-duvet', 'queen', 'Queen', '220 × 240 cm', 89, 1), ('zz-duvet', 'king', 'King', '240 × 260 cm', 99, 2),
    ('zz-pillowcase', 'standard', 'Standard', '50 × 75 cm', 39, 1), ('zz-pillowcase', 'king-pillow', 'King', '50 × 90 cm', 45, 2),
    ('zz-pillow', 'standard', 'Standard', '50 × 75 cm', 49, 1), ('zz-pillow', 'king-pillow', 'King', '50 × 90 cm', 59, 2),
    ('zz-draft', 'queen', 'Queen', '', 50, 1);
  insert into public.product_variant_restrictions (product_id, material_id, color_id) values ('zz-duvet', 'linen', 'sage');
  insert into public.product_variant_settings (product_id, material_id, color_id, size_id, stock, price) values
    ('zz-duvet', 'cotton', 'white', 'king', 2, null),
    ('zz-duvet', 'cotton', 'sage', 'queen', null, 79);
  insert into public.bundle_components (bundle_product_id, position, component_product_id, quantity) values
    ('zz-set', 0, 'zz-duvet', 1), ('zz-set', 1, 'zz-pillowcase', 1), ('zz-set', 2, 'zz-pillow', 2);

  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at) values
    (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-admin@example.invalid', now(), now()),
    (v_user,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-user@example.invalid', now(), now());
  insert into public.admin_users (user_id, display_name) values (v_admin, 'ZZ Test Admin');
  v_log := array_append(v_log, 'fixtures ok');

  -- ══ A. Anonymous visitor (publishable key) ═══════════════════════════════
  set local role anon;

  v_q := public.quote_order(jsonb_build_object('lines', v_lines));
  if (v_q #>> '{totals,subtotal}')::numeric <> 623 or (v_q #>> '{totals,savings}')::numeric <> 22.60
     or (v_q #>> '{totals,merchandise}')::numeric <> 600.40 or (v_q #>> '{totals,shipping}')::numeric <> 0
     or (v_q #>> '{totals,total}')::numeric <> 600.40 or (v_q #>> '{totals,itemCount}')::int <> 4 then
    raise exception 'FAIL A1 quote totals: %', v_q->'totals';
  end if;
  if (v_q #>> '{items,1,unitPrice}')::numeric <> 203.40 or (v_q #>> '{items,1,compareAtUnitPrice}')::numeric <> 226
     or (v_q #>> '{items,2,unitPrice}')::numeric <> 219 or (v_q #>> '{items,0,unitPrice}')::numeric <> 89 then
    raise exception 'FAIL A1 line prices: %', v_q->'items';
  end if;
  v_log := array_append(v_log, 'A1 quote: single 89, ready-made set 226→203.40 (10%), custom set 219, total 600.40, free standard shipping');

  v_q := public.quote_order(jsonb_build_object('lines', v_lines, 'shippingMethodId', 'express'));
  if (v_q #>> '{totals,shipping}')::numeric <> 18 or (v_q #>> '{totals,total}')::numeric <> 618.40 then
    raise exception 'FAIL A2 express: %', v_q->'totals';
  end if;
  v_q := public.quote_order('{"lines":[{"type":"product","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]}');
  if (v_q #>> '{totals,shipping}')::numeric <> 8 or (v_q #>> '{totals,total}')::numeric <> 57 or (v_q #>> '{totals,amountToFreeShipping}')::numeric <> 51 then
    raise exception 'FAIL A2 threshold: %', v_q->'totals';
  end if;
  v_q := public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"sage","size":"queen"},"quantity":1}]}');
  if (v_q #>> '{items,0,unitPrice}')::numeric <> 79 then raise exception 'FAIL A2 override: %', v_q->'items'; end if;
  v_log := array_append(v_log, 'A2 shipping: express 18; under threshold 8 (51 to free); variant price override 79');

  -- Expected rejections
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-draft","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'product_unavailable' then raise exception 'FAIL A3 draft: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"linen","color":"sage","size":"queen"},"quantity":1}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'variant_unavailable' then raise exception 'FAIL A3 restricted: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":11}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_quantity' then raise exception 'FAIL A3 qty 11: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1.5}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_quantity' then raise exception 'FAIL A3 qty 1.5: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"king"},"quantity":3}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'insufficient_stock' then raise exception 'FAIL A3 stock: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":2}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'insufficient_stock' then raise exception 'FAIL A3 set stock: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[
      {"type":"product","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":2},
      {"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'insufficient_stock' then raise exception 'FAIL A3 combined stock: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"set","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_line' then raise exception 'FAIL A3 type tamper: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"custom-set","quantity":1,"components":[
      {"role":"duvet","productId":"zz-pillowcase","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1},
      {"role":"pillow","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_set' then raise exception 'FAIL A3 wrong role: %', v_err; end if;
  v_err := null; begin perform public.quote_order('{"lines":[{"type":"custom-set","quantity":1,"components":[
      {"role":"duvet","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}]}');
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_set' then raise exception 'FAIL A3 incomplete set: %', v_err; end if;
  v_log := array_append(v_log, 'A3 rejected: draft product, restricted variant, qty 11, qty 1.5, over-stock, set over-stock, combined over-stock, type tampering, wrong set step, incomplete set');

  -- Data access as anon
  v_err := null; begin perform 1 from public.orders; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon read orders: %', v_err; end if;
  v_err := null; begin insert into public.orders (order_number) values ('FL999999'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon insert order: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'lines', v_lines));
  exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon place_order: %', v_err; end if;
  v_err := null; begin update public.products set name = 'hacked' where id = 'zz-duvet'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon update product: %', v_err; end if;
  v_err := null; begin perform 1 from public.newsletter_subscribers; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon newsletter: %', v_err; end if;
  v_err := null; begin perform 1 from public.admin_activity; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL A4 anon activity: %', v_err; end if;
  select count(*) into v_n from public.admin_users;
  if v_n <> 0 then raise exception 'FAIL A4 anon sees admin_users: %', v_n; end if;
  select count(*) into v_n from public.products where id like 'zz-%';
  if v_n <> 4 then raise exception 'FAIL A4 anon product visibility: % (expected 4 active, draft hidden)', v_n; end if;
  select count(*) into v_n from public.product_variant_offers where product_id = 'zz-draft';
  if v_n <> 0 then raise exception 'FAIL A4 anon sees draft variants'; end if;
  select count(*) into v_n from public.payment_methods;
  if v_n <> 1 then raise exception 'FAIL A4 payment methods visible: %', v_n; end if;
  select count(*) into v_n from public.shipping_methods;
  if v_n <> 2 then raise exception 'FAIL A4 enabled shipping methods: % (pickup should be hidden)', v_n; end if;
  v_log := array_append(v_log, 'A4 anon: no access to orders/activity/newsletter, cannot insert orders, cannot call place_order, cannot edit products, sees 0 admin rows, draft product hidden, disabled pick-up hidden');
  reset role;

  -- ══ B. Signed-in non-admin user ══════════════════════════════════════════
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  set local role authenticated;
  select count(*) into v_n from public.orders;
  if v_n <> 0 then raise exception 'FAIL B1 non-admin sees orders'; end if;
  select count(*) into v_n from public.products where id = 'zz-draft';
  if v_n <> 0 then raise exception 'FAIL B1 non-admin sees draft'; end if;
  update public.products set name = 'hacked' where id = 'zz-duvet';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL B1 non-admin updated a product'; end if;
  v_err := null; begin insert into public.products (id, slug, category_id, name) values ('zz-evil', 'zz-evil', 'pillows', 'Evil'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL B1 non-admin insert product: %', v_err; end if;
  v_err := null; begin insert into public.admin_users (user_id) values (v_user); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL B1 self-promotion to admin: %', v_err; end if;
  v_err := null; begin perform public.update_order_status(gen_random_uuid(), 'shipped'); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'not_authorized' then raise exception 'FAIL B1 non-admin status change: %', v_err; end if;
  v_err := null; begin perform public.place_order('{}'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL B1 non-admin place_order: %', v_err; end if;
  delete from public.admin_activity; get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL B1 non-admin cleared activity'; end if;
  update public.store_settings set store_name = 'Hacked'; get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL B1 non-admin changed settings'; end if;
  v_q := public.quote_order(jsonb_build_object('lines', v_lines));
  if (v_q #>> '{totals,total}')::numeric <> 600.40 then raise exception 'FAIL B1 quote as user'; end if;
  v_log := array_append(v_log, 'B1 signed-in non-admin: 0 orders visible, draft hidden, product/settings updates affect 0 rows, cannot insert products, cannot make itself admin, cannot change order status, cannot place orders directly, can quote');
  reset role;

  -- ══ C. Backend (service_role): place the order ═══════════════════════════
  set local role service_role;
  v_r := public.place_order(jsonb_build_object('customerId', v_user, 'checkoutToken', v_token, 'customer', v_customer, 'shippingAddress', v_address,
           'shippingMethodId', 'standard', 'notes', 'Rolled-back test order', 'expectedTotal', 600.40, 'lines', v_lines));
  v_order := (v_r->>'orderId')::uuid;
  -- Migration 11: an order without a customer account is refused (no guest checkout).
  v_err := null; begin perform public.place_order(jsonb_build_object('checkoutToken', gen_random_uuid(), 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'lines', v_lines));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'auth_required' then raise exception 'FAIL C1b order without customer: %', v_err; end if;
  if (select customer_id from public.orders where id = v_order) is distinct from v_user then raise exception 'FAIL C1b order not linked to its customer'; end if;
  if (v_r->>'duplicate')::boolean or (v_r #>> '{totals,total}')::numeric <> 600.40 or v_r->>'orderNumber' !~ '^FL[0-9]{6,}$'
     or v_r #>> '{paymentMethod,id}' <> 'cash_on_delivery' or jsonb_array_length(v_r->'items') <> 3 then
    raise exception 'FAIL C1 place_order result: %', v_r;
  end if;
  v_log := array_append(v_log, format('C1 order %s placed: total 600.40, Cash on Delivery, 3 lines', v_r->>'orderNumber'));
  reset role;

  -- Verify what was written (as postgres)
  select count(*) into v_n from public.orders where id = v_order and customer_email = 'test.buyer@example.com' and status = 'placed'
    and payment_status = 'pending' and subtotal = 623 and savings = 22.60 and merchandise_total = 600.40 and shipping_total = 0 and total = 600.40 and item_count = 4;
  if v_n <> 1 then raise exception 'FAIL C2 order row'; end if;
  select count(*) into v_n from public.order_item_components c join public.order_items i on i.id = c.order_item_id where i.order_id = v_order;
  if v_n <> 5 then raise exception 'FAIL C2 components: %', v_n; end if;
  select count(*) into v_n from public.order_status_history where order_id = v_order;
  if v_n <> 1 then raise exception 'FAIL C2 history: %', v_n; end if;
  select count(*) into v_n from public.admin_activity where target_id = v_order::text and event_type = 'order.create';
  if v_n <> 1 then raise exception 'FAIL C2 activity: %', v_n; end if;
  if (select stock from public.product_variant_offers where product_id='zz-duvet' and material_id='cotton' and color_id='white' and size_id='queen') <> 2
     or (select stock from public.product_variant_offers where product_id='zz-pillow' and material_id='cotton' and color_id='white' and size_id='standard') <> 1
     or (select stock from public.product_variant_offers where product_id='zz-pillowcase' and material_id='cotton' and color_id='white' and size_id='standard') <> 9
     or (select stock from public.product_variant_offers where product_id='zz-pillowcase' and material_id='cotton' and color_id='sage' and size_id='king-pillow') <> 8
     or (select stock from public.product_variant_offers where product_id='zz-duvet' and material_id='linen' and color_id='white' and size_id='king') <> 4 then
    raise exception 'FAIL C2 stock deduction';
  end if;
  v_log := array_append(v_log, 'C2 stored: email normalised, totals consistent, 5 set components, history + activity written, stock reserved (duvet 5→2, pillow 3→1, pillowcases 10→9 / 10→8, linen duvet 5→4)');

  set local role service_role;
  v_r := public.place_order(jsonb_build_object('customerId', v_user, 'checkoutToken', v_token, 'customer', v_customer, 'shippingAddress', v_address,
           'shippingMethodId', 'standard', 'expectedTotal', 600.40, 'lines', v_lines));
  if not (v_r->>'duplicate')::boolean or (v_r->>'orderId')::uuid <> v_order then raise exception 'FAIL C3 idempotency: %', v_r; end if;
  select count(*) into v_n from public.orders;
  if v_n <> 1 then raise exception 'FAIL C3 duplicate order created'; end if;
  v_log := array_append(v_log, 'C3 same checkout token returns the same order (no duplicate, no extra stock taken)');

  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'expectedTotal', 1.00,
      'lines', '[{"type":"product","productId":"zz-pillowcase","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]'::jsonb));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'price_changed' then raise exception 'FAIL C4 tampered total: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer || '{"email":"not-an-email"}', 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'lines', v_lines));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_email' then raise exception 'FAIL C4 email: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer || '{"phone":"12"}', 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'lines', v_lines));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_phone' then raise exception 'FAIL C4 phone: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address || '{"country":"Atlantis"}', 'shippingMethodId', 'standard', 'lines', v_lines));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'invalid_country' then raise exception 'FAIL C4 country: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'pickup',
      'lines', '[{"type":"product","productId":"zz-pillowcase","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]'::jsonb));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'shipping_method_unavailable' then raise exception 'FAIL C4 disabled shipping: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'standard', 'paymentMethodId', 'card', 'lines', v_lines));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'payment_method_unavailable' then raise exception 'FAIL C4 payment: %', v_err; end if;
  v_err := null; begin perform public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'standard',
      'lines', '[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":3}]'::jsonb));
  exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'insufficient_stock' then raise exception 'FAIL C4 oversell after reservation: %', v_err; end if;
  v_r := public.place_order(jsonb_build_object('customerId', v_user, 'customer', v_customer, 'shippingAddress', v_address, 'shippingMethodId', 'express',
           'lines', '[{"type":"product","productId":"zz-pillowcase","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]'::jsonb));
  v_order2 := (v_r->>'orderId')::uuid;
  if (v_r #>> '{totals,total}')::numeric <> 57 then raise exception 'FAIL C4 second order total: %', v_r->'totals'; end if;
  select count(*) into v_n from public.orders;
  if v_n <> 2 then raise exception 'FAIL C4 rejected orders left rows behind: % orders', v_n; end if;
  v_log := array_append(v_log, 'C4 rejected: tampered total, bad email, bad phone, undeliverable country, disabled pick-up, unknown payment method, overselling reserved stock; nothing written for rejected orders');
  reset role;

  -- ══ D. Admin ═════════════════════════════════════════════════════════════
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;
  select count(*) into v_n from public.orders;
  if v_n <> 2 then raise exception 'FAIL D1 admin order visibility: %', v_n; end if;
  select count(*) into v_n from public.products where id like 'zz-%';
  if v_n <> 5 then raise exception 'FAIL D1 admin product visibility: %', v_n; end if;

  perform public.update_order_status(v_order, 'processing', 'Packed for the courier');
  perform public.update_order_status(v_order, 'processing', 'Customer asked for evening delivery');
  select count(*) into v_n from public.order_status_history where order_id = v_order and changed_by = v_admin;
  if v_n <> 2 then raise exception 'FAIL D2 history: %', v_n; end if;
  if (select note from public.order_status_history where order_id = v_order and status = 'processing' order by id limit 1) <> 'Packed for the courier' then
    raise exception 'FAIL D2 note not recorded';
  end if;
  v_err := null; begin update public.orders set total = 1 where id = v_order; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL D2 admin edited total: %', v_err; end if;
  v_err := null; begin update public.orders set customer_email = 'x@example.com' where id = v_order; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL D2 admin edited customer: %', v_err; end if;
  update public.orders set payment_status = 'paid' where id = v_order; get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL D2 payment status'; end if;
  delete from public.orders where id = v_order2; get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL D2 deleted a non-cancelled order'; end if;
  v_log := array_append(v_log, 'D2 admin: sees all orders and drafts, status changes + notes recorded with admin id, cannot edit totals or customer details, can mark paid, cannot delete an active order');

  perform public.update_order_status(v_order, 'cancelled', 'Customer cancelled');
  reset role;
  if (select stock from public.product_variant_offers where product_id='zz-duvet' and material_id='cotton' and color_id='white' and size_id='queen') <> 5
     or (select stock from public.product_variant_offers where product_id='zz-pillow' and material_id='cotton' and color_id='white' and size_id='standard') <> 3
     or (select stock from public.product_variant_offers where product_id='zz-pillowcase' and material_id='cotton' and color_id='white' and size_id='standard') <> 9
     or (select stock from public.product_variant_offers where product_id='zz-pillowcase' and material_id='cotton' and color_id='sage' and size_id='king-pillow') <> 10
     or (select stock from public.product_variant_offers where product_id='zz-duvet' and material_id='linen' and color_id='white' and size_id='king') <> 5 then
    raise exception 'FAIL D3 restock after cancel';
  end if;
  set local role authenticated;
  v_err := null; begin perform public.update_order_status(v_order, 'placed'); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'order_cancelled' then raise exception 'FAIL D3 reopen cancelled: %', v_err; end if;
  delete from public.orders where id = v_order; get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL D3 delete cancelled order'; end if;
  select count(*) into v_n from public.order_items where order_id = v_order;
  if v_n <> 0 then raise exception 'FAIL D3 cascade'; end if;
  v_log := array_append(v_log, 'D3 cancel returned all stock (second order''s pillowcase stays reserved: 9), cancelled order cannot be reopened, cancelled order deleted with its lines');

  -- Catalog integrity as admin
  insert into public.products (id, slug, kind, category_id, name, bundle_discount_percent) values ('zz-bundle2', 'zz-bundle2', 'bundle', 'bedding-sets', 'ZZ Bundle 2', 5);
  v_err := null; begin insert into public.bundle_components (bundle_product_id, position, component_product_id) values ('zz-bundle2', 0, 'zz-set'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 set inside set: %', v_err; end if;
  v_err := null; begin update public.products set kind = 'bundle' where id = 'zz-duvet'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 kind change: %', v_err; end if;
  v_err := null; begin delete from public.products where id = 'zz-pillow'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23503' then raise exception 'FAIL D4 delete product used in a set: %', v_err; end if;
  v_err := null; begin delete from public.collections where id = 'pillows'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 delete core collection: %', v_err; end if;
  v_err := null; begin update public.collections set id = 'pillows-2' where id = 'pillows'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 rename core collection: %', v_err; end if;
  v_err := null; begin insert into public.product_variant_settings (product_id, material_id, color_id, size_id, stock) values ('zz-duvet', 'cotton', 'white', 'queen', -1)
    on conflict (product_id, material_id, color_id, size_id) do update set stock = -1; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 negative stock: %', v_err; end if;
  v_err := null; begin insert into public.product_variant_settings (product_id, material_id, color_id, size_id) values ('zz-duvet', 'silk', 'white', 'queen'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23503' then raise exception 'FAIL D4 variant for unknown option: %', v_err; end if;
  v_err := null; begin insert into public.admin_users (user_id) values (v_user); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL D4 admin added admin via API: %', v_err; end if;
  insert into public.admin_activity (actor_id, actor_label, event_type, message) values (v_admin, 'ZZ Test Admin', 'product.update', 'Test entry');
  v_err := null; begin insert into public.admin_activity (actor_id, event_type, message) values (v_user, 'product.update', 'Spoofed'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then raise exception 'FAIL D4 spoofed activity actor: %', v_err; end if;
  update public.store_settings set low_stock_threshold = 5; get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL D4 admin settings update'; end if;
  v_err := null; begin update public.store_settings set default_country = 'Atlantis'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 default country check: %', v_err; end if;
  v_err := null; begin update public.set_builder_roles set max_quantity = 2 where role = 'duvet'; exception when others then v_err := sqlstate; end;
  if v_err is distinct from '23514' then raise exception 'FAIL D4 two duvets per set: %', v_err; end if;
  v_log := array_append(v_log, 'D4 integrity: set inside set, kind change, deleting a product used in a set, deleting/renaming a core collection, negative stock, unknown option, admin-granting via API, spoofed activity actor, invalid default country and 2 duvets per set are all refused; admin settings update works');
  reset role;

  -- ── Restore sequences, then roll everything back ─────────────────────────
  for v_seq in select value as s from jsonb_array_elements(v_seqs) loop
    perform setval((v_seq.s->>'name')::regclass, (v_seq.s->>'last')::bigint, (v_seq.s->>'called')::boolean);
  end loop;

  raise exception 'ALL TESTS PASSED (rolled back) :: %', array_to_string(v_log, ' || ');
end;
$test$;
