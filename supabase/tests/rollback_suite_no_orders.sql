-- FLONEA behavioural test suite WITHOUT order placement (option 2).
-- * One DO block = one transaction; it always ends with RAISE EXCEPTION, so every change rolls back.
-- * No nextval/setval, no place_order, no inserts into sequence-backed tables
--   (orders, order_items, order_item_components, order_status_history, admin_activity,
--   newsletter_subscribers, product_variant_restrictions).
-- * Output: the final error message lists every check as PASS or FAIL.
do $t$
declare
  r text[] := '{}'; e text; n bigint; q jsonb;
  v_admin uuid := gen_random_uuid(); v_user uuid := gen_random_uuid();
  L jsonb := '[
    {"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":2},
    {"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1},
    {"type":"custom-set","quantity":1,"components":[
      {"role":"duvet","productId":"zz-duvet","selection":{"material":"linen","color":"white","size":"king"},"quantity":1},
      {"role":"pillow","productId":"zz-pillowcase","selection":{"material":"cotton","color":"sage","size":"king-pillow"},"quantity":2}]}]';
begin
  -- fixtures (no sequence-backed tables)
  insert into public.products (id, slug, kind, category_id, name, status, default_stock, images) values
    ('zz-duvet','zz-duvet','single','duvet-covers','ZZ Duvet','active',5,array['duvetWhite3']),
    ('zz-pillowcase','zz-pillowcase','single','pillowcases','ZZ Pillowcase','active',10,'{}'),
    ('zz-pillow','zz-pillow','single','pillows','ZZ Pillow','active',3,'{}'),
    ('zz-draft','zz-draft','single','duvet-covers','ZZ Draft','draft',5,'{}');
  insert into public.products (id, slug, kind, category_id, name, status, bundle_discount_percent) values ('zz-set','zz-set','bundle','bedding-sets','ZZ Set','active',10);
  insert into public.product_materials (product_id,id,name,surcharge) values ('zz-duvet','cotton','Cotton',0),('zz-duvet','linen','Linen',30),('zz-pillowcase','cotton','Cotton',0),('zz-pillow','cotton','Cotton',0),('zz-draft','cotton','Cotton',0);
  insert into public.product_colors (product_id,id,name,hex) values ('zz-duvet','white','White','#FFFFFF'),('zz-duvet','sage','Sage','#4D644F'),('zz-pillowcase','white','White','#FFFFFF'),('zz-pillowcase','sage','Sage','#4D644F'),('zz-pillow','white','White','#FFFFFF'),('zz-draft','white','White','#FFFFFF');
  insert into public.product_sizes (product_id,id,name,price) values ('zz-duvet','queen','Queen',89),('zz-duvet','king','King',99),('zz-pillowcase','standard','Standard',39),('zz-pillowcase','king-pillow','King',45),('zz-pillow','standard','Standard',49),('zz-pillow','king-pillow','King',59),('zz-draft','queen','Queen',50);
  insert into public.product_variant_settings (product_id,material_id,color_id,size_id,stock,price,is_available) values
    ('zz-duvet','cotton','white','king',2,null,true),('zz-duvet','cotton','sage','queen',null,79,true),('zz-duvet','linen','sage','queen',null,null,false);
  insert into public.bundle_components values ('zz-set',0,'zz-duvet',1),('zz-set',1,'zz-pillowcase',1),('zz-set',2,'zz-pillow',2);
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at) values
    (v_admin,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','zz-admin@example.invalid',now(),now()),
    (v_user,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','zz-user@example.invalid',now(),now());
  insert into public.admin_users (user_id) values (v_admin);

  -- ═ anon ═
  set local role anon;
  q := public.quote_order(jsonb_build_object('lines', L));
  r := r || case when (q#>>'{totals,subtotal}')::numeric=623 and (q#>>'{totals,savings}')::numeric=22.60 and (q#>>'{totals,total}')::numeric=600.40 and (q#>>'{totals,shipping}')::numeric=0 and (q#>>'{totals,itemCount}')::int=4
    then 'PASS A1 cart total 600.40 (subtotal 623, savings 22.60, free shipping, 4 items)' else 'FAIL A1 '||(q->'totals')::text end;
  r := r || case when (q#>>'{items,0,unitPrice}')::numeric=89 then 'PASS A2 single item 89' else 'FAIL A2 '||(q#>>'{items,0,unitPrice}') end;
  r := r || case when (q#>>'{items,1,compareAtUnitPrice}')::numeric=226 and (q#>>'{items,1,unitPrice}')::numeric=203.40 then 'PASS A3 Full Set 226 -> 203.40 (10% discount)' else 'FAIL A3 '||(q->'items'->1)::text end;
  r := r || case when (q#>>'{items,2,unitPrice}')::numeric=219 and q#>>'{items,2,compareAtUnitPrice}' is null then 'PASS A4 custom set 219 (no discount)' else 'FAIL A4 '||(q->'items'->2)::text end;
  q := public.quote_order(jsonb_build_object('lines', L, 'shippingMethodId','express'));
  r := r || case when (q#>>'{totals,shipping}')::numeric=18 and (q#>>'{totals,total}')::numeric=618.40 then 'PASS A5 express shipping 18' else 'FAIL A5 '||(q->'totals')::text end;
  q := public.quote_order('{"lines":[{"type":"product","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]}');
  r := r || case when (q#>>'{totals,shipping}')::numeric=8 and (q#>>'{totals,amountToFreeShipping}')::numeric=51 then 'PASS A6 below threshold: shipping 8, 51 to free' else 'FAIL A6 '||(q->'totals')::text end;
  q := public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"sage","size":"queen"},"quantity":1}]}');
  r := r || case when (q#>>'{items,0,unitPrice}')::numeric=79 then 'PASS A7 variant price override 79' else 'FAIL A7' end;
  q := public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"linen","color":"white","size":"queen"},"quantity":1}]}');
  r := r || case when (q#>>'{items,0,unitPrice}')::numeric=119 then 'PASS A8 material surcharge 89+30=119' else 'FAIL A8' end;

  -- expected rejections
  e:=null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-draft","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='product_unavailable' then 'PASS A9 draft product rejected' else 'FAIL A9 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"linen","color":"sage","size":"queen"},"quantity":1}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='variant_unavailable' then 'PASS A10 withdrawn variant rejected' else 'FAIL A10 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"king"},"quantity":3}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='insufficient_stock' then 'PASS A11 over-stock rejected (2 left)' else 'FAIL A11 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":2}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='insufficient_stock' then 'PASS A12 Full Set stock = scarcest item (pillows 3/2=1)' else 'FAIL A12 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":2},{"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='insufficient_stock' then 'PASS A13 combined demand across lines rejected' else 'FAIL A13 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"product","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":11}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='invalid_quantity' then 'PASS A14 qty 11 rejected' else 'FAIL A14 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"set","productId":"zz-duvet","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='invalid_line' then 'PASS A15 line-type tampering rejected' else 'FAIL A15 '||coalesce(e,'no error') end;
  e:=null; begin perform public.quote_order('{"lines":[{"type":"custom-set","quantity":1,"components":[{"role":"duvet","productId":"zz-pillowcase","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1},{"role":"pillow","productId":"zz-pillow","selection":{"material":"cotton","color":"white","size":"standard"},"quantity":1}]}]}'); exception when others then e:=sqlerrm; end;
  r := r || case when e='invalid_set' then 'PASS A16 wrong Build a Set step rejected' else 'FAIL A16 '||coalesce(e,'no error') end;

  -- anon access
  e:=null; begin perform 1 from public.orders; exception when others then e:=sqlstate; end;
  r := r || case when e='42501' then 'PASS A17 anon cannot read orders' else 'FAIL A17 '||coalesce(e,'readable') end;
  -- A18: a blocked UPDATE may raise 42501 (no privilege) or affect 0 rows (RLS filter); both PASS
  -- only if the product name is still the original afterwards.
  e:=null; n:=null; begin update public.products set name='x' where id='zz-duvet'; get diagnostics n = row_count; exception when others then e:=sqlstate; end;
  r := r || case when (e='42501' or (e is null and n=0)) and (select name from public.products where id='zz-duvet')='ZZ Duvet'
    then 'PASS A18 anon cannot edit products ('||coalesce('sqlstate '||e, n||' rows')||', name unchanged)' else 'FAIL A18 '||coalesce(e,'rows='||n) end;
  select count(*) into n from public.products where id like 'zz-%';
  r := r || case when n=4 then 'PASS A19 anon sees 4 active products, draft hidden' else 'FAIL A19 '||n end;
  select count(*) into n from public.admin_users;
  r := r || case when n=0 then 'PASS A20 anon sees 0 admin rows' else 'FAIL A20 '||n end;
  r := r || case when not has_function_privilege('anon','public.place_order(jsonb)','EXECUTE') then 'PASS A21 anon has no EXECUTE on place_order (privilege check, not called)' else 'FAIL A21' end;
  reset role;

  -- ═ signed-in non-admin ═
  perform set_config('request.jwt.claims', json_build_object('sub',v_user,'role','authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.products where id='zz-draft';
  r := r || case when n=0 then 'PASS B1 non-admin cannot see draft' else 'FAIL B1' end;
  update public.products set name='hacked' where id='zz-duvet'; get diagnostics n = row_count;
  r := r || case when n=0 then 'PASS B2 non-admin product update affects 0 rows' else 'FAIL B2' end;
  update public.store_settings set store_name='Hacked'; get diagnostics n = row_count;
  r := r || case when n=0 then 'PASS B3 non-admin settings update affects 0 rows' else 'FAIL B3' end;
  e:=null; begin insert into public.products (id,slug,category_id,name) values ('zz-evil','zz-evil','pillows','Evil'); exception when others then e:=sqlstate; end;
  r := r || case when e='42501' then 'PASS B4 non-admin insert blocked by RLS' else 'FAIL B4 '||coalesce(e,'allowed') end;
  e:=null; begin insert into public.admin_users (user_id) values (v_user); exception when others then e:=sqlstate; end;
  r := r || case when e='42501' then 'PASS B5 cannot promote self to admin' else 'FAIL B5 '||coalesce(e,'allowed') end;
  select count(*) into n from public.orders;
  r := r || case when n=0 then 'PASS B6 non-admin sees 0 orders' else 'FAIL B6' end;
  e:=null; begin perform public.update_order_status(gen_random_uuid(),'shipped'); exception when others then e:=sqlerrm; end;
  r := r || case when e='not_authorized' then 'PASS B7 non-admin status change refused' else 'FAIL B7 '||coalesce(e,'allowed') end;
  q := public.quote_order(jsonb_build_object('lines', L));
  r := r || case when (q#>>'{totals,total}')::numeric=600.40 then 'PASS B8 non-admin quote 600.40' else 'FAIL B8' end;
  reset role;

  -- ═ admin ═
  perform set_config('request.jwt.claims', json_build_object('sub',v_admin,'role','authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.products where id like 'zz-%';
  r := r || case when n=5 then 'PASS C1 admin sees all 5 incl. draft' else 'FAIL C1 '||n end;
  update public.products set tagline='Edited' where id='zz-duvet'; get diagnostics n = row_count;
  r := r || case when n=1 then 'PASS C2 admin can edit product' else 'FAIL C2' end;
  insert into public.products (id,slug,kind,category_id,name,bundle_discount_percent) values ('zz-set2','zz-set2','bundle','bedding-sets','ZZ Set 2',5);
  r := r || 'PASS C3 admin can create product'::text;
  e:=null; begin insert into public.bundle_components values ('zz-set2',0,'zz-set',1); exception when others then e:=sqlstate; end;
  r := r || case when e='23514' then 'PASS C4 set inside set refused' else 'FAIL C4 '||coalesce(e,'allowed') end;
  e:=null; begin update public.products set kind='bundle' where id='zz-duvet'; exception when others then e:=sqlstate; end;
  r := r || case when e='23514' then 'PASS C5 kind change refused' else 'FAIL C5 '||coalesce(e,'allowed') end;
  e:=null; begin delete from public.products where id='zz-pillow'; exception when others then e:=sqlstate; end;
  r := r || case when e='23503' then 'PASS C6 product in a set cannot be deleted' else 'FAIL C6 '||coalesce(e,'allowed') end;
  e:=null; begin delete from public.collections where id='pillows'; exception when others then e:=sqlstate; end;
  r := r || case when e='23514' then 'PASS C7 core collection delete refused' else 'FAIL C7 '||coalesce(e,'allowed') end;
  e:=null; begin update public.product_variant_settings set stock=-1 where product_id='zz-duvet' and size_id='king'; exception when others then e:=sqlstate; end;
  r := r || case when e='23514' then 'PASS C8 negative stock refused' else 'FAIL C8 '||coalesce(e,'allowed') end;
  update public.product_variant_settings set stock=1 where product_id='zz-duvet' and material_id='cotton' and color_id='white' and size_id='king'; get diagnostics n = row_count;
  r := r || case when n=1 then 'PASS C9 admin can set stock' else 'FAIL C9' end;
  e:=null; begin insert into public.admin_users (user_id) values (v_user); exception when others then e:=sqlstate; end;
  r := r || case when e='42501' then 'PASS C10 admin cannot add admins via API' else 'FAIL C10 '||coalesce(e,'allowed') end;
  update public.store_settings set low_stock_threshold=5; get diagnostics n = row_count;
  r := r || case when n=1 then 'PASS C11 admin can update settings' else 'FAIL C11' end;
  e:=null; begin update public.set_builder_roles set max_quantity=2 where role='duvet'; exception when others then e:=sqlstate; end;
  r := r || case when e='23514' then 'PASS C12 two duvets per set refused' else 'FAIL C12 '||coalesce(e,'allowed') end;
  update public.products set bundle_discount_percent=20 where id='zz-set';
  q := public.quote_order('{"lines":[{"type":"set","productId":"zz-set","selection":{"material":"cotton","color":"white","size":"queen"},"quantity":1}]}');
  r := r || case when (q#>>'{items,0,unitPrice}')::numeric=180.80 then 'PASS C13 admin discount change to 20% reprices set to 180.80' else 'FAIL C13 '||(q#>>'{items,0,unitPrice}') end;
  reset role;

  -- ═ service_role ═
  set local role service_role;
  q := public.quote_order(jsonb_build_object('lines', L));
  r := r || case when (q#>>'{items,1,unitPrice}')::numeric=180.80 then 'PASS D1 service_role quote sees updated set price' else 'FAIL D1' end;
  r := r || case when has_function_privilege('service_role','public.place_order(jsonb)','EXECUTE') then 'PASS D2 service_role holds EXECUTE on place_order (not called)' else 'FAIL D2' end;
  reset role;

  raise exception 'SUITE DONE (rolled back) :: % passed, % failed :: %',
    (select count(*) from unnest(r) x where x like 'PASS%'), (select count(*) from unnest(r) x where x like 'FAIL%'), array_to_string(r, ' || ');
end $t$;
