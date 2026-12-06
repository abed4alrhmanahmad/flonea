begin;

create temp table dr_results (at timestamptz default clock_timestamp(), phase text, test text, result text, detail text);
grant all on dr_results to anon, authenticated;

create function pg_temp.dr_log(p_phase text, p_test text, p_ok boolean, p_detail text default '')
returns void language sql as $$
  insert into pg_temp.dr_results (phase, test, result, detail)
  values (p_phase, p_test, case when p_ok then 'PASS' else 'FAIL' end, coalesce(p_detail, ''));
$$;

create function pg_temp.dr_info(p_phase text, p_test text, p_detail text)
returns void language sql as $$
  insert into pg_temp.dr_results (phase, test, result, detail) values (p_phase, p_test, 'INFO', coalesce(p_detail, ''));
$$;

select pg_temp.dr_info('Setup', 'Script fingerprint (md5 and length of the SQL text the server received)', md5(current_query()) || ' / ' || length(current_query()) || ' chars');

create function pg_temp.dr_hashes() returns table (t text, n bigint, h text) language sql stable as $$
  select 'products', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.products x
  union all select 'product_sizes', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_sizes x
  union all select 'product_colors', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_colors x
  union all select 'product_materials', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_materials x
  union all select 'product_variant_settings', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_variant_settings x
  union all select 'product_variant_restrictions', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_variant_restrictions x
  union all select 'bundle_components', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.bundle_components x
  union all select 'product_related', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.product_related x
  union all select 'collections', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.collections x
  union all select 'collection_products', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.collection_products x
  union all select 'categories', count(*), md5(coalesce(string_agg(row(x.id, x.name, x.singular_name, x.blurb, x.image_ref, x.set_role, x.sort_order, x.created_at, x.updated_at)::text, '|' order by x.id), '')) from public.categories x
  union all select 'orders', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.orders x
  union all select 'order_items', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.order_items x
  union all select 'order_item_components', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.order_item_components x
  union all select 'order_status_history', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.order_status_history x
  union all select 'admin_activity', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.admin_activity x
  union all select 'store_settings', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.store_settings x
  union all select 'shipping_methods', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.shipping_methods x
  union all select 'payment_methods', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.payment_methods x
  union all select 'set_builder_roles', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.set_builder_roles x
  union all select 'site_content', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.site_content x
  union all select 'newsletter_subscribers', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.newsletter_subscribers x
  union all select 'admin_users', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.admin_users x
$$;

create function pg_temp.dr_schema() returns table (k text) language sql stable as $$
  select 'col ' || c.table_name || '.' || c.column_name || ' ' || c.data_type || ' null=' || c.is_nullable
         || ' def=' || coalesce(c.column_default, '') || ' gen=' || coalesce(c.generation_expression, '')
         || ' cmt=' || coalesce(col_description(format('public.%I', c.table_name)::regclass, c.ordinal_position::int), '')
  from information_schema.columns c where c.table_schema = 'public'
  union all
  select 'con ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
  union all
  select 'idx ' || indexdef from pg_indexes where schemaname = 'public'
  union all
  select 'pol ' || tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ',') || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
  from pg_policies where schemaname = 'public'
  union all
  select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
  union all
  select 'fn ' || p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' acl=' || coalesce(array_to_string(p.proacl, ','), '')
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prokind = 'f'
  union all
  select 'rel ' || c.relname || ' ' || c.relkind || ' rls=' || c.relrowsecurity || ' acl=' || coalesce(array_to_string(c.relacl, ','), '')
         || ' cmt=' || coalesce(obj_description(c.oid, 'pg_class'), '')
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'S', 'p')
  union all
  select 'view ' || viewname || ' ' || md5(definition) from pg_views where schemaname = 'public'
$$;

create function pg_temp.dr_quotes() returns table (k text, r text) language plpgsql as $$
declare
  o     record;
  v_res text;
begin
  for o in
    select 'product' as typ, ov.product_id, ov.material_id, ov.color_id, ov.size_id
    from public.product_variant_offers ov join public.products p on p.id = ov.product_id and p.status = 'active'
    union all
    select 'set', bc.bundle_product_id, ov.material_id, ov.color_id, ov.size_id
    from public.bundle_components bc
    join public.products bp on bp.id = bc.bundle_product_id and bp.status = 'active'
    join public.product_variant_offers ov on ov.product_id = bc.component_product_id
    where bc.position = 0
  loop
    begin
      v_res := public.quote_order(jsonb_build_object('lines', jsonb_build_array(jsonb_build_object(
                 'type', o.typ, 'productId', o.product_id, 'quantity', 1,
                 'selection', jsonb_build_object('material', o.material_id, 'color', o.color_id, 'size', o.size_id)))))::text;
    exception when others then
      v_res := 'ERROR ' || sqlerrm;
    end;
    k := o.typ || ':' || o.product_id || ':' || o.material_id || ':' || o.color_id || ':' || o.size_id;
    r := v_res;
    return next;
  end loop;
end;
$$;

create function pg_temp.dr_state(p_id text) returns text language sql stable as $$
  select md5(jsonb_build_array(
    (select to_jsonb(p) - 'updated_at' from public.products p where p.id = p_id),
    (select jsonb_agg(to_jsonb(s) order by s.id) from public.product_sizes s where s.product_id = p_id),
    (select jsonb_agg(to_jsonb(s) order by s.id) from public.product_colors s where s.product_id = p_id),
    (select jsonb_agg(to_jsonb(s) order by s.id) from public.product_materials s where s.product_id = p_id),
    (select jsonb_agg(jsonb_build_array(r.material_id, r.color_id, r.size_id) order by r.material_id nulls first, r.color_id nulls first, r.size_id nulls first)
       from public.product_variant_restrictions r where r.product_id = p_id),
    (select jsonb_agg(to_jsonb(v) - 'updated_at' order by v.material_id, v.color_id, v.size_id)
       from public.product_variant_settings v where v.product_id = p_id and not (v.stock is null and v.price is null and v.is_available)),
    (select jsonb_agg(x.related_product_id order by x.position) from public.product_related x where x.product_id = p_id),
    (select jsonb_agg(to_jsonb(b) order by b.position) from public.bundle_components b where b.bundle_product_id = p_id),
    (select jsonb_agg(to_jsonb(c) order by c.collection_id) from public.collection_products c where c.product_id = p_id),
    (select jsonb_agg(to_jsonb(o) order by o.material_id, o.color_id, o.size_id) from public.product_variant_offers o where o.product_id = p_id)
  )::text);
$$;

create function pg_temp.dr_payload(p_id text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'mode', 'update',
    'product', to_jsonb(p) - 'created_at' - 'updated_at',
    'options', jsonb_build_object(
      'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'price', s.price, 'is_enabled', s.is_enabled, 'sort_order', s.sort_order) order by s.sort_order, s.id)
                         from public.product_sizes s where s.product_id = p.id), '[]'::jsonb),
      'colors', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'images', to_jsonb(c.images), 'is_enabled', c.is_enabled, 'sort_order', c.sort_order) order by c.sort_order, c.id)
                          from public.product_colors c where c.product_id = p.id), '[]'::jsonb),
      'materials', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'surcharge', m.surcharge, 'is_enabled', m.is_enabled, 'sort_order', m.sort_order) order by m.sort_order, m.id)
                             from public.product_materials m where m.product_id = p.id), '[]'::jsonb)),
    'restrictions', coalesce((select jsonb_agg(jsonb_build_object('material_id', r.material_id, 'color_id', r.color_id, 'size_id', r.size_id) order by r.id)
                              from public.product_variant_restrictions r where r.product_id = p.id), '[]'::jsonb),
    'variant_changes', '[]'::jsonb,
    'related', coalesce((select jsonb_agg(x.related_product_id order by x.position) from public.product_related x where x.product_id = p.id), '[]'::jsonb),
    'bundle', coalesce((select jsonb_agg(jsonb_build_object('component_product_id', b.component_product_id, 'quantity', b.quantity) order by b.position)
                        from public.bundle_components b where b.bundle_product_id = p.id), '[]'::jsonb),
    'collection_ids', coalesce((select jsonb_agg(cp.collection_id order by cp.collection_id) from public.collection_products cp where cp.product_id = p.id), '[]'::jsonb))
  from public.products p where p.id = p_id;
$$;

grant execute on function pg_temp.dr_log(text, text, boolean, text), pg_temp.dr_info(text, text, text), pg_temp.dr_quotes(),
  pg_temp.dr_state(text), pg_temp.dr_payload(text), pg_temp.dr_hashes() to anon, authenticated;

create temp table dr_base_hash    as select * from pg_temp.dr_hashes();
create temp table dr_base_schema  as select * from pg_temp.dr_schema();
create temp table dr_base_offers  as select * from public.product_variant_offers;
create temp table dr_base_labels  as
  select o.product_id, o.material_id, o.color_id, o.size_id, l.*
  from public.product_variant_offers o, lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l;
create temp table dr_base_quotes  as select * from pg_temp.dr_quotes();
create temp table dr_base_categories as select x::text as row_text from public.categories x;
grant select on dr_base_hash, dr_base_offers, dr_base_labels, dr_base_quotes to anon, authenticated;

create function pg_temp.dr_compare(p_phase text) returns void language plpgsql as $$
declare
  v_n integer;
  v_d text;
begin
  select count(*), string_agg(coalesce(b.t, a.t), ', ') into v_n, v_d
  from pg_temp.dr_base_hash b full join pg_temp.dr_hashes() a on a.t = b.t
  where a.h is distinct from b.h or a.n is distinct from b.n;
  perform pg_temp.dr_log(p_phase, 'All data in 23 tables unchanged (products, sizes/colours/materials incl. surcharges and colour images, variant stock and price overrides, restrictions, sets, related, collections, categories, orders, settings, content, activity, admins)',
    v_n = 0, case when v_n = 0 then (select string_agg(t || '=' || n, ' ' order by t) from pg_temp.dr_base_hash) else 'CHANGED: ' || v_d end);

  select count(*) into v_n from (
    (select * from pg_temp.dr_base_offers except all select * from public.product_variant_offers)
    union all
    (select * from public.product_variant_offers except all select * from pg_temp.dr_base_offers)) x;
  perform pg_temp.dr_log(p_phase, 'Every variant''s SKU, base price, price, stock, availability identical (product_variant_offers)',
    v_n = 0, format('%s variant rows compared, %s differ', (select count(*) from pg_temp.dr_base_offers), v_n));

  select count(*) into v_n from (
    (select * from pg_temp.dr_base_labels
     except all
     select o.product_id, o.material_id, o.color_id, o.size_id, l.*
     from public.product_variant_offers o, lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l)
    union all
    (select o.product_id, o.material_id, o.color_id, o.size_id, l.*
     from public.product_variant_offers o, lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l
     except all
     select * from pg_temp.dr_base_labels)) x;
  perform pg_temp.dr_log(p_phase, 'Order snapshot labels identical (size name + dimensions, material label, colour name, colour image)',
    v_n = 0, format('%s label rows compared, %s differ', (select count(*) from pg_temp.dr_base_labels), v_n));

  select count(*) into v_n from pg_temp.dr_base_quotes b full join pg_temp.dr_quotes() q on q.k = b.k where q.r is distinct from b.r;
  perform pg_temp.dr_log(p_phase, 'Checkout quote_order result identical for every sellable variant and every ready-made-set selection',
    v_n = 0, format('%s quotes (%s priced, %s refused exactly as before), %s differ',
      (select count(*) from pg_temp.dr_base_quotes), (select count(*) from pg_temp.dr_base_quotes where r not like 'ERROR%'),
      (select count(*) from pg_temp.dr_base_quotes where r like 'ERROR%'), v_n));
end;
$$;

create temp table _before_offers on commit drop as
  select * from public.product_variant_offers;
create temp table _before_labels on commit drop as
  select o.product_id, o.material_id, o.color_id, o.size_id, l.*
  from public.product_variant_offers o,
       lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l;

do $$
begin
  if exists (select id from public.product_sizes group by id having count(distinct (name, dims)) > 1)
  or exists (select id from public.product_colors group by id having count(distinct (name, hex)) > 1)
  or exists (select id from public.product_materials group by id having count(distinct (name, short_name, description)) > 1) then
    raise exception 'An option id has more than one definition across products; resolve before centralizing.';
  end if;
end $$;

alter table public.categories add column is_active boolean not null default true;
comment on column public.categories.is_active is
  'Inactive categories are hidden from filters and the product editor. Blocked while active products use them.';

create table public.attribute_sizes (
  id         text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  width      numeric(7,1) check (width > 0 and width <= 10000),
  length     numeric(7,1) check (length > 0 and length <= 10000),
  unit       text not null default 'cm' check (unit in ('cm', 'in')),
  dims       text generated always as (
               case when width is null or length is null then ''
                    else trim_scale(width)::text || ' × ' || trim_scale(length)::text || ' ' || unit end
             ) stored,
  is_active  boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attribute_sizes_dims_pair check ((width is null) = (length is null))
);
comment on table public.attribute_sizes is 'Store-wide sizes (Admin → Store Attributes). Prices stay per product in product_sizes.price.';

create table public.attribute_size_categories (
  size_id     text not null references public.attribute_sizes (id) on update cascade on delete cascade,
  category_id text not null references public.categories (id) on update cascade on delete cascade,
  primary key (size_id, category_id)
);
comment on table public.attribute_size_categories is 'Which product types (categories) a size is offered for in the product editor.';
create index attribute_size_categories_category_idx on public.attribute_size_categories (category_id);

create table public.attribute_colors (
  id         text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  hex        text not null check (hex ~* '^#([0-9a-f]{3}|[0-9a-f]{6})$'),
  is_active  boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.attribute_colors is 'Store-wide colours. Per-product colour galleries stay in product_colors.images.';

create table public.attribute_materials (
  id                text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name              text not null check (char_length(btrim(name)) between 1 and 120),
  short_name        text not null default '' check (char_length(short_name) <= 60),
  description       text not null default '' check (char_length(description) <= 1000),
  default_surcharge numeric(10,2) not null default 0 check (default_surcharge between -100000 and 100000),
  is_active         boolean not null default true,
  sort_order        integer not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
comment on table public.attribute_materials is 'Store-wide materials. The charged surcharge stays per product in product_materials.surcharge.';

with ord(id, sort_order) as (values
  ('single', 1), ('double', 2), ('queen', 3), ('king', 4), ('super-king', 5),
  ('standard', 10), ('king-pillow', 11), ('euro', 12), ('cushion', 13), ('lumbar', 14)),
src as (
  select distinct on (s.id) s.id, s.name, s.dims, regexp_match(s.dims, '^([0-9]+(?:\.[0-9])?) × ([0-9]+(?:\.[0-9])?) (cm|in)$') as m
  from public.product_sizes s order by s.id, s.product_id)
insert into public.attribute_sizes (id, name, width, length, unit, sort_order)
select src.id, src.name, (src.m)[1]::numeric, (src.m)[2]::numeric, coalesce((src.m)[3], 'cm'), coalesce(ord.sort_order, 100)
from src left join ord on ord.id = src.id;

insert into public.attribute_size_categories (size_id, category_id)
select s.id, c.category_id
from public.attribute_sizes s
join (values ('bed', 'duvet-covers'), ('pillow', 'pillows'), ('pillow', 'pillowcases')) as c(grp, category_id)
  on c.grp = case when s.id in ('single', 'double', 'queen', 'king', 'super-king') then 'bed'
                  when s.id in ('standard', 'king-pillow', 'euro', 'cushion', 'lumbar') then 'pillow' end
where exists (select 1 from public.categories k where k.id = c.category_id);
insert into public.attribute_size_categories (size_id, category_id)
select distinct s.id, p.category_id
from public.product_sizes s join public.products p on p.id = s.product_id
on conflict do nothing;

with ord(id, sort_order) as (values ('white', 1), ('beige', 2), ('taupe', 3), ('gold', 4), ('sage', 5), ('black', 6))
insert into public.attribute_colors (id, name, hex, sort_order)
select distinct on (c.id) c.id, c.name, upper(c.hex), coalesce(ord.sort_order, 100)
from public.product_colors c left join ord on ord.id = c.id
order by c.id, c.product_id;

with ord(id, sort_order) as (values
  ('organic-cotton', 1), ('bamboo', 2), ('linen', 3), ('percale', 4),
  ('sateen', 5), ('silk-blend', 6), ('mulberry-silk', 7), ('down-alternative', 8))
insert into public.attribute_materials (id, name, short_name, description, sort_order)
select distinct on (m.id) m.id, m.name, m.short_name, m.description, coalesce(ord.sort_order, 100)
from public.product_materials m left join ord on ord.id = m.id
order by m.id, m.product_id;

alter table public.product_sizes
  add constraint product_sizes_attribute_fk foreign key (id) references public.attribute_sizes (id) on update restrict on delete restrict,
  alter column name drop not null,
  alter column dims drop not null;
alter table public.product_colors
  add constraint product_colors_attribute_fk foreign key (id) references public.attribute_colors (id) on update restrict on delete restrict,
  alter column name drop not null,
  alter column hex drop not null;
alter table public.product_materials
  add constraint product_materials_attribute_fk foreign key (id) references public.attribute_materials (id) on update restrict on delete restrict,
  alter column name drop not null,
  alter column short_name drop not null,
  alter column description drop not null;
create index product_sizes_attribute_idx     on public.product_sizes (id);
create index product_colors_attribute_idx    on public.product_colors (id);
create index product_materials_attribute_idx on public.product_materials (id);

comment on column public.product_sizes.name is 'DEPRECATED frozen copy (not read). Authoritative: attribute_sizes. Dropped by migration 13.';
comment on column public.product_sizes.dims is 'DEPRECATED frozen copy (not read). Authoritative: attribute_sizes. Dropped by migration 13.';
comment on column public.product_colors.name is 'DEPRECATED frozen copy (not read). Authoritative: attribute_colors. Dropped by migration 13.';
comment on column public.product_colors.hex is 'DEPRECATED frozen copy (not read). Authoritative: attribute_colors. Dropped by migration 13.';
comment on column public.product_materials.name is 'DEPRECATED frozen copy (not read). Authoritative: attribute_materials. Dropped by migration 13.';
comment on column public.product_materials.short_name is 'DEPRECATED frozen copy (not read). Authoritative: attribute_materials. Dropped by migration 13.';
comment on column public.product_materials.description is 'DEPRECATED frozen copy (not read). Authoritative: attribute_materials. Dropped by migration 13.';

create function private.protect_ordered_attribute()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_used boolean;
begin
  v_used := case tg_argv[0]
    when 'size' then exists (select 1 from public.order_items i where i.size_id = old.id)
                  or exists (select 1 from public.order_item_components c where c.size_id = old.id)
    when 'color' then exists (select 1 from public.order_items i where i.color_id = old.id)
                   or exists (select 1 from public.order_item_components c where c.color_id = old.id)
    else exists (select 1 from public.order_items i where i.material_id = old.id)
      or exists (select 1 from public.order_item_components c where c.material_id = old.id)
  end;
  if v_used then
    raise exception using errcode = '23503', message = format('“%s” appears in past orders and can’t be deleted. Deactivate it instead.', old.name);
  end if;
  return old;
end;
$$;
revoke all on function private.protect_ordered_attribute() from public;
create trigger attribute_sizes_protect_orders before delete on public.attribute_sizes
  for each row execute function private.protect_ordered_attribute('size');
create trigger attribute_colors_protect_orders before delete on public.attribute_colors
  for each row execute function private.protect_ordered_attribute('color');
create trigger attribute_materials_protect_orders before delete on public.attribute_materials
  for each row execute function private.protect_ordered_attribute('material');

create trigger attribute_sizes_set_updated_at before update on public.attribute_sizes
  for each row execute function private.set_updated_at();
create trigger attribute_colors_set_updated_at before update on public.attribute_colors
  for each row execute function private.set_updated_at();
create trigger attribute_materials_set_updated_at before update on public.attribute_materials
  for each row execute function private.set_updated_at();

create function private.check_category_deactivation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if old.is_active and not new.is_active then
    select count(*) into v_count from public.products p where p.category_id = new.id and p.status = 'active';
    if v_count > 0 then
      raise exception using errcode = '23514',
        message = format('%s active %s still %s this category. Move these products to another category or set them to Draft before deactivating it.',
                         v_count, case when v_count = 1 then 'product' else 'products' end, case when v_count = 1 then 'uses' else 'use' end);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.check_category_deactivation() from public;
create trigger categories_check_deactivation before update of is_active on public.categories
  for each row execute function private.check_category_deactivation();

create function private.check_product_category()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT'
      or new.category_id is distinct from old.category_id
      or (new.status = 'active' and old.status is distinct from 'active'))
     and exists (select 1 from public.categories c where c.id = new.category_id and not c.is_active) then
    raise exception using errcode = '23514',
      message = 'This category is inactive. Choose an active category, or reactivate it in Store Attributes.';
  end if;
  return new;
end;
$$;
revoke all on function private.check_product_category() from public;
create trigger products_check_category before insert or update of category_id, status on public.products
  for each row execute function private.check_product_category();

create or replace view public.product_variant_offers
with (security_invoker = true)
as
select
  p.id  as product_id,
  m.id  as material_id,
  c.id  as color_id,
  s.id  as size_id,
  upper(coalesce(nullif(p.sku_prefix, ''), p.id) || '-' || m.id || '-' || c.id || '-' || s.id) as sku,
  round(s.price + m.surcharge, 2)                     as base_price,
  coalesce(v.price, round(s.price + m.surcharge, 2))  as price,
  coalesce(v.stock, p.default_stock)                  as stock,
  v.price is not null                                 as has_price_override,
  v.stock is not null                                 as has_stock_override,
  coalesce(v.is_available, true)                      as is_available,
  r.is_restricted,
  (not r.is_restricted and coalesce(v.is_available, true)) as is_offered
from public.products p
join public.product_materials m on m.product_id = p.id and m.is_enabled
join public.attribute_materials am on am.id = m.id and am.is_active
join public.product_colors    c on c.product_id = p.id and c.is_enabled
join public.attribute_colors  ac on ac.id = c.id and ac.is_active
join public.product_sizes     s on s.product_id = p.id and s.is_enabled
join public.attribute_sizes   az on az.id = s.id and az.is_active
left join public.product_variant_settings v
  on v.product_id = p.id and v.material_id = m.id and v.color_id = c.id and v.size_id = s.id
cross join lateral (
  select exists (
    select 1 from public.product_variant_restrictions x
    where x.product_id = p.id
      and (x.material_id is null or x.material_id = m.id)
      and (x.color_id    is null or x.color_id    = c.id)
      and (x.size_id     is null or x.size_id     = s.id)
  ) as is_restricted
) r
where p.kind = 'single';

create or replace function private.variant_labels(p_product_id text, p_material text, p_color text, p_size text,
  out size_name text, out size_dims text, out material_label text, out color_label text, out color_image text)
language sql
stable
set search_path = ''
as $$
  select az.name, az.dims, coalesce(nullif(am.short_name, ''), am.name), ac.name, c.images[1]
  from public.product_sizes s
  join public.attribute_sizes az on az.id = s.id
  cross join public.product_materials m
  join public.attribute_materials am on am.id = m.id
  cross join public.product_colors c
  join public.attribute_colors ac on ac.id = c.id
  where s.product_id = p_product_id and s.id = p_size
    and m.product_id = p_product_id and m.id = p_material
    and c.product_id = p_product_id and c.id = p_color;
$$;

alter table public.attribute_sizes           enable row level security;
alter table public.attribute_size_categories enable row level security;
alter table public.attribute_colors          enable row level security;
alter table public.attribute_materials       enable row level security;

do $policies$
declare
  t text;
begin
  foreach t in array array['attribute_sizes', 'attribute_size_categories', 'attribute_colors', 'attribute_materials'] loop
    execute format('create policy "Attributes are public" on public.%I for select to anon, authenticated using (true)', t);
    execute format('create policy "Admins can insert" on public.%I for insert to authenticated with check ((select private.is_admin()))', t);
    execute format('create policy "Admins can update" on public.%I for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
    execute format('create policy "Admins can delete" on public.%I for delete to authenticated using ((select private.is_admin()))', t);
  end loop;
end;
$policies$;

revoke all on table public.attribute_sizes, public.attribute_size_categories, public.attribute_colors, public.attribute_materials from anon, authenticated;
grant select on table public.attribute_sizes, public.attribute_size_categories, public.attribute_colors, public.attribute_materials to anon, authenticated;
grant insert, update, delete on table public.attribute_sizes, public.attribute_size_categories, public.attribute_colors, public.attribute_materials to authenticated;
grant all on table public.attribute_sizes, public.attribute_size_categories, public.attribute_colors, public.attribute_materials to service_role;

do $$
begin
  if exists (select 1 from public.attribute_sizes where dims <> coalesce((select s.dims from public.product_sizes s where s.id = attribute_sizes.id limit 1), dims)) then
    raise exception 'A size''s dimensions did not round-trip through width/length/unit.';
  end if;
  if exists (select 1 from public.product_sizes s join public.products p on p.id = s.product_id
             where not exists (select 1 from public.attribute_size_categories x where x.size_id = s.id and x.category_id = p.category_id)) then
    raise exception 'An existing product size is not linked to its product''s category.';
  end if;
  if exists ((select * from _before_offers except select * from public.product_variant_offers)
             union all (select * from public.product_variant_offers except select * from _before_offers)) then
    raise exception 'product_variant_offers changed.';
  end if;
  if exists ((select * from _before_labels
              except select o.product_id, o.material_id, o.color_id, o.size_id, l.*
                     from public.product_variant_offers o, lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l)
             union all
             (select o.product_id, o.material_id, o.color_id, o.size_id, l.*
              from public.product_variant_offers o, lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l
              except select * from _before_labels)) then
    raise exception 'Order snapshot labels changed.';
  end if;
end $$;

select pg_temp.dr_log('A', 'Proposal A executed; all built-in self-checks passed (one definition per id; dimensions round-trip; every product size linked to its category; variant offers identical; order labels identical)', true,
  'An assertion failure would have aborted the whole script here.');

create function public.admin_save_product(p_payload jsonb)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_mode   text  := p_payload->>'mode';
  v_p      jsonb := p_payload->'product';
  v_id     text  := p_payload->'product'->>'id';
  v_kind   text;
  v_opts   jsonb := coalesce(p_payload->'options', '{}'::jsonb);
  v_change jsonb;
  v_set    jsonb;
begin
  if not (select private.is_admin()) then
    raise exception using errcode = '42501', message = 'Admin access is required.';
  end if;
  if v_mode not in ('create', 'update') or v_id is null then
    raise exception using errcode = '22023', message = 'Invalid save request.';
  end if;

  perform 1 from public.products p
  where p.id = any (array[v_id]
    || array(select x.item from jsonb_array_elements_text(coalesce(p_payload->'related', '[]'::jsonb)) as x(item))
    || array(select b.item->>'component_product_id' from jsonb_array_elements(coalesce(p_payload->'bundle', '[]'::jsonb)) as b(item)))
  order by p.id
  for update;

  if v_mode = 'create' then
    insert into public.products (id, slug, kind, category_id, name, tagline, description, status, is_featured, is_best_seller,
      is_new, set_eligible, sku_prefix, images, image_alts, specs, care, rating_average, rating_count, default_stock,
      bundle_discount_percent, release_date, bundle_color_images)
    select r.id, r.slug, r.kind, r.category_id, r.name, r.tagline, r.description, r.status, r.is_featured, r.is_best_seller,
      r.is_new, r.set_eligible, r.sku_prefix, r.images, r.image_alts, r.specs, r.care, r.rating_average, r.rating_count, r.default_stock,
      r.bundle_discount_percent, r.release_date, r.bundle_color_images
    from jsonb_populate_record(null::public.products, v_p) r;
    v_kind := v_p->>'kind';
  else
    select p.kind into v_kind from public.products p where p.id = v_id for update;
    if not found then
      raise exception using errcode = 'P0002', message = 'This product no longer exists.';
    end if;
    update public.products t set (slug, category_id, name, tagline, description, status, is_featured, is_best_seller,
      is_new, set_eligible, sku_prefix, images, image_alts, specs, care, rating_average, rating_count, default_stock,
      bundle_discount_percent, release_date, bundle_color_images)
    = (select r.slug, r.category_id, r.name, r.tagline, r.description, r.status, r.is_featured, r.is_best_seller,
      r.is_new, r.set_eligible, r.sku_prefix, r.images, r.image_alts, r.specs, r.care, r.rating_average, r.rating_count, r.default_stock,
      r.bundle_discount_percent, r.release_date, r.bundle_color_images
      from jsonb_populate_record(null::public.products, v_p) r)
    where t.id = v_id;
  end if;

  if v_kind = 'bundle' then
    delete from public.bundle_components where bundle_product_id = v_id;
    insert into public.bundle_components (bundle_product_id, position, component_product_id, quantity)
    select v_id, (b.ord - 1)::smallint, b.item->>'component_product_id', (b.item->>'quantity')::smallint
    from jsonb_array_elements(coalesce(p_payload->'bundle', '[]'::jsonb)) with ordinality as b(item, ord);
  else
    if exists (select 1 from jsonb_to_recordset(coalesce(v_opts->'sizes', '[]')) o(id text)
               join public.attribute_sizes a on a.id = o.id
               where not a.is_active and not exists (select 1 from public.product_sizes s where s.product_id = v_id and s.id = o.id))
    or exists (select 1 from jsonb_to_recordset(coalesce(v_opts->'colors', '[]')) o(id text)
               join public.attribute_colors a on a.id = o.id
               where not a.is_active and not exists (select 1 from public.product_colors c where c.product_id = v_id and c.id = o.id))
    or exists (select 1 from jsonb_to_recordset(coalesce(v_opts->'materials', '[]')) o(id text)
               join public.attribute_materials a on a.id = o.id
               where not a.is_active and not exists (select 1 from public.product_materials m where m.product_id = v_id and m.id = o.id)) then
      raise exception using errcode = '23514', message = 'An inactive size, colour or material can’t be added to a product. Reactivate it in Store Attributes first.';
    end if;

    insert into public.product_sizes (product_id, id, price, is_enabled, sort_order)
    select v_id, o.id, o.price, coalesce(o.is_enabled, true), coalesce(o.sort_order, 0)
    from jsonb_to_recordset(coalesce(v_opts->'sizes', '[]')) o(id text, price numeric, is_enabled boolean, sort_order integer)
    on conflict (product_id, id) do update set price = excluded.price, is_enabled = excluded.is_enabled, sort_order = excluded.sort_order;

    insert into public.product_colors (product_id, id, images, is_enabled, sort_order)
    select v_id, o.id, coalesce(o.images, '{}'), coalesce(o.is_enabled, true), coalesce(o.sort_order, 0)
    from jsonb_to_recordset(coalesce(v_opts->'colors', '[]')) o(id text, images text[], is_enabled boolean, sort_order integer)
    on conflict (product_id, id) do update set images = excluded.images, is_enabled = excluded.is_enabled, sort_order = excluded.sort_order;

    insert into public.product_materials (product_id, id, surcharge, is_enabled, sort_order)
    select v_id, o.id, coalesce(o.surcharge, 0), coalesce(o.is_enabled, true), coalesce(o.sort_order, 0)
    from jsonb_to_recordset(coalesce(v_opts->'materials', '[]')) o(id text, surcharge numeric, is_enabled boolean, sort_order integer)
    on conflict (product_id, id) do update set surcharge = excluded.surcharge, is_enabled = excluded.is_enabled, sort_order = excluded.sort_order;

    delete from public.product_sizes s where s.product_id = v_id
      and s.id not in (select o.item->>'id' from jsonb_array_elements(coalesce(v_opts->'sizes', '[]')) as o(item));
    delete from public.product_colors c where c.product_id = v_id
      and c.id not in (select o.item->>'id' from jsonb_array_elements(coalesce(v_opts->'colors', '[]')) as o(item));
    delete from public.product_materials m where m.product_id = v_id
      and m.id not in (select o.item->>'id' from jsonb_array_elements(coalesce(v_opts->'materials', '[]')) as o(item));

    delete from public.product_variant_restrictions where product_id = v_id;
    insert into public.product_variant_restrictions (product_id, material_id, color_id, size_id)
    select v_id, r.material_id, r.color_id, r.size_id
    from jsonb_to_recordset(coalesce(p_payload->'restrictions', '[]')) r(material_id text, color_id text, size_id text);

    for v_change in select x.item from jsonb_array_elements(coalesce(p_payload->'variant_changes', '[]')) as x(item) loop
      v_set := coalesce(v_change->'set', '{}'::jsonb);
      insert into public.product_variant_settings as t (product_id, material_id, color_id, size_id, stock, price, is_available)
      values (v_id, v_change->>'material_id', v_change->>'color_id', v_change->>'size_id',
              (v_set->>'stock')::integer, (v_set->>'price')::numeric, coalesce((v_set->>'available')::boolean, true))
      on conflict (product_id, material_id, color_id, size_id) do update set
        stock        = case when v_set ? 'stock'     then excluded.stock        else t.stock end,
        price        = case when v_set ? 'price'     then excluded.price        else t.price end,
        is_available = case when v_set ? 'available' then excluded.is_available else t.is_available end;
    end loop;
    delete from public.product_variant_settings
    where product_id = v_id and stock is null and price is null and is_available;
  end if;

  delete from public.product_related where product_id = v_id;
  insert into public.product_related (product_id, related_product_id, position)
  select v_id, x.related_id, (x.ord - 1)::smallint
  from jsonb_array_elements_text(coalesce(p_payload->'related', '[]'::jsonb)) with ordinality as x(related_id, ord)
  where x.related_id <> v_id;

  if p_payload ? 'collection_ids' and jsonb_typeof(p_payload->'collection_ids') = 'array' then
    delete from public.collection_products cp
    where cp.product_id = v_id
      and cp.collection_id not in (select jsonb_array_elements_text(p_payload->'collection_ids'));
    insert into public.collection_products (collection_id, product_id, position)
    select c.id, v_id, coalesce((select max(cp.position) + 1 from public.collection_products cp where cp.collection_id = c.id), 0)
    from jsonb_array_elements_text(p_payload->'collection_ids') as c(id)
    where not exists (select 1 from public.collection_products cp where cp.collection_id = c.id and cp.product_id = v_id);
  end if;

  return v_id;
end;
$$;
comment on function public.admin_save_product(jsonb) is
  'Creates or updates one product with all its assignments, rules, variant overrides, related products and collection memberships in a single transaction. Runs as the calling admin (RLS applies).';

create function public.admin_reorder_attributes(p_kind text, p_ids text[])
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception using errcode = '42501', message = 'Admin access is required.';
  end if;
  case p_kind
    when 'categories' then update public.categories t set sort_order = o.ord from unnest(p_ids) with ordinality o(id, ord) where t.id = o.id;
    when 'sizes'      then update public.attribute_sizes t set sort_order = o.ord from unnest(p_ids) with ordinality o(id, ord) where t.id = o.id;
    when 'colors'     then update public.attribute_colors t set sort_order = o.ord from unnest(p_ids) with ordinality o(id, ord) where t.id = o.id;
    when 'materials'  then update public.attribute_materials t set sort_order = o.ord from unnest(p_ids) with ordinality o(id, ord) where t.id = o.id;
    else raise exception using errcode = '22023', message = 'Unknown attribute type.';
  end case;
end;
$$;

revoke all on function public.admin_save_product(jsonb) from public, anon;
revoke all on function public.admin_reorder_attributes(text, text[]) from public, anon;
grant execute on function public.admin_save_product(jsonb) to authenticated, service_role;
grant execute on function public.admin_reorder_attributes(text, text[]) to authenticated, service_role;

select pg_temp.dr_log('B', 'Proposal B executed (admin_save_product, admin_reorder_attributes created)',
  (select count(*) from pg_proc where proname in ('admin_save_product', 'admin_reorder_attributes') and pronamespace = 'public'::regnamespace) = 2, '');

select pg_temp.dr_log('A+B', 'Function privileges: anon cannot execute the admin functions; authenticated can (each checks is_admin)',
  not has_function_privilege('anon', 'public.admin_save_product(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.admin_reorder_attributes(text, text[])', 'execute')
  and has_function_privilege('authenticated', 'public.admin_save_product(jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.admin_reorder_attributes(text, text[])', 'execute'), '');

select pg_temp.dr_log('A+B', 'New tables: RLS enabled; anon = SELECT only; authenticated = SELECT/INSERT/UPDATE/DELETE (writes limited to admins by RLS)',
  bool_and(c.relrowsecurity
           and has_table_privilege('anon', c.oid, 'select') and not has_table_privilege('anon', c.oid, 'insert')
           and not has_table_privilege('anon', c.oid, 'update') and not has_table_privilege('anon', c.oid, 'delete')
           and has_table_privilege('authenticated', c.oid, 'insert')),
  string_agg(c.relname || ' (' || (select count(*) from pg_policies p where p.tablename = c.relname and p.schemaname = 'public') || ' policies)', ', ' order by c.relname))
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relname in ('attribute_sizes', 'attribute_size_categories', 'attribute_colors', 'attribute_materials');

select pg_temp.dr_info('A+B', 'Seeded categories (all active)',
  (select string_agg(name || ' [' || id || ', active=' || is_active || coalesce(', Build a Set: ' || set_role, '') || ']', '; ' order by sort_order) from public.categories));
select pg_temp.dr_info('A+B', 'Seeded sizes (name, dimensions, product types)',
  (select string_agg(s.name || ' ' || s.dims || ' [' || coalesce((select string_agg(x.category_id, '/' order by x.category_id) from public.attribute_size_categories x where x.size_id = s.id), '-') || ']', '; ' order by s.sort_order)
   from public.attribute_sizes s));
select pg_temp.dr_info('A+B', 'Seeded colours', (select string_agg(name || ' ' || hex, '; ' order by sort_order) from public.attribute_colors));
select pg_temp.dr_info('A+B', 'Seeded materials (name / short label / default surcharge)',
  (select string_agg(name || ' / ' || short_name || ' / ' || default_surcharge, '; ' order by sort_order) from public.attribute_materials));
select pg_temp.dr_log('A+B', 'Product-specific material surcharges kept per product (examples)',
  (select json_agg(distinct surcharge order by surcharge)::text from public.product_materials where id = 'linen') = '[0.00, 12.00, 30.00]'
  and (select json_agg(distinct surcharge order by surcharge)::text from public.product_materials where id = 'bamboo') = '[0.00, 6.00, 10.00]',
  'linen ' || (select json_agg(distinct surcharge order by surcharge)::text from public.product_materials where id = 'linen')
  || ', bamboo ' || (select json_agg(distinct surcharge order by surcharge)::text from public.product_materials where id = 'bamboo'));

select pg_temp.dr_compare('A+B applied');

select set_config('request.jwt.claims', json_build_object('sub', (select user_id from public.admin_users limit 1), 'role', 'authenticated')::text, true);
set local role authenticated;

do $tests$
declare
  v_ok     boolean;
  v_msg    text;
  v_msg2   text;
  v_detail text;
  v_s0     text;
  v_s1     text;
  v_pl     jsonb;
  v_n      integer;
  v_m      integer;
  v_t      integer;
  v_p      text;
  v_c      text;
  v_row    record;
  v_set    record;
  v_list   text;
begin
  if not (select private.is_admin()) then
    raise exception 'Test setup: the simulated session is not recognised as admin.';
  end if;

  v_ok := null; v_detail := null;
  begin
    v_n := 0; v_t := 0; v_list := '';
    for v_p in select id from public.products order by id loop
      v_t := v_t + 1;
      v_s0 := pg_temp.dr_state(v_p);
      perform public.admin_save_product(pg_temp.dr_payload(v_p));
      v_s1 := pg_temp.dr_state(v_p);
      if v_s0 = v_s1 then v_n := v_n + 1; else v_list := v_list || v_p || ' '; end if;
    end loop;
    v_ok := v_n = v_t;
    v_detail := format('%s of %s products (singles and sets, active and draft) identical after a save: product row, sizes/prices, colours/images, materials/surcharges, restrictions, stock & price overrides, related products, set items, collections and sellable variants%s',
                       v_n, v_t, case when v_list <> '' then '. DIFFER: ' || v_list else '' end);
    raise exception using message = 'dr_undo';
  exception when others then
    if sqlerrm <> 'dr_undo' then v_ok := false; v_detail := 'unexpected error: ' || sqlstate || ' ' || sqlerrm; end if;
  end;
  perform pg_temp.dr_log('B tests (admin)', 'T1 Re-saving every product with unchanged data changes nothing', v_ok, v_detail);

  v_ok := null; v_detail := null;
  begin
    select o.product_id, o.material_id, o.color_id, o.size_id into v_row
    from public.product_variant_offers o join public.products p on p.id = o.product_id and p.status = 'active'
    where o.is_offered order by o.product_id, o.material_id, o.color_id, o.size_id limit 1;
    insert into public.product_variant_settings (product_id, material_id, color_id, size_id, stock, price, is_available)
    values (v_row.product_id, v_row.material_id, v_row.color_id, v_row.size_id, 20, 77, true)
    on conflict (product_id, material_id, color_id, size_id) do update set stock = 20, price = 77, is_available = true;
    update public.product_variant_settings set stock = stock - 3
    where product_id = v_row.product_id and material_id = v_row.material_id and color_id = v_row.color_id and size_id = v_row.size_id;

    v_pl := pg_temp.dr_payload(v_row.product_id) || jsonb_build_object('variant_changes', jsonb_build_array(jsonb_build_object(
              'material_id', v_row.material_id, 'color_id', v_row.color_id, 'size_id', v_row.size_id, 'set', jsonb_build_object('price', 88))));
    perform public.admin_save_product(v_pl);
    select s.stock, s.price, s.is_available into v_set from public.product_variant_settings s
    where s.product_id = v_row.product_id and s.material_id = v_row.material_id and s.color_id = v_row.color_id and s.size_id = v_row.size_id;
    v_ok := v_set.stock = 17 and v_set.price = 88 and v_set.is_available;
    v_detail := format('(a) price-only save: stock %s (the 3 reserved by the order kept), price %s, available %s', v_set.stock, v_set.price, v_set.is_available);

    v_pl := jsonb_set(v_pl, '{variant_changes,0,set}', '{"available": false}');
    perform public.admin_save_product(v_pl);
    select s.stock, s.price, s.is_available into v_set from public.product_variant_settings s
    where s.product_id = v_row.product_id and s.material_id = v_row.material_id and s.color_id = v_row.color_id and s.size_id = v_row.size_id;
    v_ok := v_ok and v_set.stock = 17 and v_set.price = 88 and not v_set.is_available;
    v_detail := v_detail || format('; (b) availability-only save: stock %s, price %s, available %s', v_set.stock, v_set.price, v_set.is_available);

    v_pl := jsonb_set(v_pl, '{variant_changes,0,set}', '{"stock": 50}');
    perform public.admin_save_product(v_pl);
    select s.stock, s.price, s.is_available into v_set from public.product_variant_settings s
    where s.product_id = v_row.product_id and s.material_id = v_row.material_id and s.color_id = v_row.color_id and s.size_id = v_row.size_id;
    v_ok := v_ok and v_set.stock = 50 and v_set.price = 88 and not v_set.is_available;
    v_detail := v_detail || format('; (c) stock-only save: stock %s, price %s, available %s', v_set.stock, v_set.price, v_set.is_available);

    v_pl := jsonb_set(v_pl, '{variant_changes,0,set}', '{"stock": null, "price": null, "available": true}');
    perform public.admin_save_product(v_pl);
    select count(*) into v_n from public.product_variant_settings s
    where s.product_id = v_row.product_id and s.material_id = v_row.material_id and s.color_id = v_row.color_id and s.size_id = v_row.size_id;
    v_ok := v_ok and v_n = 0;
    v_detail := v_detail || format('; (d) reset to defaults: override rows left %s', v_n);
    raise exception using message = 'dr_undo';
  exception when others then
    if sqlerrm <> 'dr_undo' then v_ok := false; v_detail := coalesce(v_detail, '') || ' unexpected error: ' || sqlstate || ' ' || sqlerrm; end if;
  end;
  perform pg_temp.dr_log('B tests (admin)', 'T2 Only fields the admin changed are written; stock reserved by an order meanwhile is kept', v_ok, v_detail);

  v_ok := null; v_detail := null;
  begin
    v_p := 'linen-duvet-cover';
    v_s0 := pg_temp.dr_state(v_p);
    v_pl := pg_temp.dr_payload(v_p);
    v_pl := jsonb_set(v_pl, '{product,name}', '"DRY RUN - MUST NOT PERSIST"');
    v_pl := jsonb_set(v_pl, '{options,sizes}', '[]');           -- would remove every size and its variants
    v_pl := jsonb_set(v_pl, '{restrictions}', '[]');            -- would remove every rule
    v_pl := jsonb_set(v_pl, '{related}', '["linen-pillowcase-set", "does-not-exist"]');   -- fails here (last write)
    v_msg := null;
    begin
      perform public.admin_save_product(v_pl);
    exception when others then
      v_msg := sqlstate || ' ' || sqlerrm;
    end;
    v_s1 := pg_temp.dr_state(v_p);
    v_ok := v_msg is not null and v_s0 = v_s1;
    v_detail := format('save refused with "%s"; name, sizes, restrictions, variants and related products unchanged: %s', coalesce(v_msg, 'NOT REFUSED'), v_s0 = v_s1);
    raise exception using message = 'dr_undo';
  exception when others then
    if sqlerrm <> 'dr_undo' then v_ok := false; v_detail := 'unexpected error: ' || sqlstate || ' ' || sqlerrm; end if;
  end;
  perform pg_temp.dr_log('B tests (admin)', 'T3 A failed save is completely undone (atomic)', v_ok, v_detail);

  v_ok := null; v_detail := null;
  begin
    select p.id, a.id into v_p, v_c
    from public.products p cross join public.attribute_colors a
    where p.kind = 'single' and not exists (select 1 from public.product_colors pc where pc.product_id = p.id and pc.id = a.id)
    order by p.id, a.sort_order limit 1;
    update public.attribute_colors set is_active = false where id = v_c;
    v_pl := pg_temp.dr_payload(v_p);
    v_pl := jsonb_set(v_pl, '{options,colors}', (v_pl #> '{options,colors}') || jsonb_build_array(jsonb_build_object('id', v_c, 'images', '[]'::jsonb, 'is_enabled', true, 'sort_order', 99)));
    v_msg := null;
    begin
      perform public.admin_save_product(v_pl);
    exception when others then
      v_msg := sqlstate || ' ' || sqlerrm;
    end;
    v_ok := v_msg like '23514%';
    v_detail := format('adding inactive colour "%s" to "%s": %s', v_c, v_p, coalesce(v_msg, 'NOT REFUSED'));
    select p.id, a.id into v_p, v_c from public.products p cross join public.attribute_sizes a
    where p.kind = 'single' and not exists (select 1 from public.product_sizes ps where ps.product_id = p.id and ps.id = a.id)
    order by p.id, a.sort_order limit 1;
    update public.attribute_sizes set is_active = false where id = v_c;
    v_pl := pg_temp.dr_payload(v_p);
    v_pl := jsonb_set(v_pl, '{options,sizes}', (v_pl #> '{options,sizes}') || jsonb_build_array(jsonb_build_object('id', v_c, 'price', 10, 'is_enabled', true, 'sort_order', 99)));
    v_msg := null;
    begin perform public.admin_save_product(v_pl); exception when others then v_msg := sqlstate || ' ' || sqlerrm; end;
    v_ok := v_ok and v_msg like '23514%';
    v_detail := v_detail || format('; inactive size "%s" to "%s": %s', v_c, v_p, coalesce(left(v_msg, 5), 'NOT REFUSED'));
    select p.id, a.id into v_p, v_c from public.products p cross join public.attribute_materials a
    where p.kind = 'single' and not exists (select 1 from public.product_materials pm where pm.product_id = p.id and pm.id = a.id)
    order by p.id, a.sort_order limit 1;
    update public.attribute_materials set is_active = false where id = v_c;
    v_pl := pg_temp.dr_payload(v_p);
    v_pl := jsonb_set(v_pl, '{options,materials}', (v_pl #> '{options,materials}') || jsonb_build_array(jsonb_build_object('id', v_c, 'surcharge', 0, 'is_enabled', true, 'sort_order', 99)));
    v_msg := null;
    begin perform public.admin_save_product(v_pl); exception when others then v_msg := sqlstate || ' ' || sqlerrm; end;
    v_ok := v_ok and v_msg like '23514%';
    v_detail := v_detail || format('; inactive material "%s" to "%s": %s', v_c, v_p, coalesce(left(v_msg, 5), 'NOT REFUSED'));
    raise exception using message = 'dr_undo';
  exception when others then
    if sqlerrm <> 'dr_undo' then v_ok := false; v_detail := coalesce(v_detail, '') || ' unexpected error: ' || sqlstate || ' ' || sqlerrm; end if;
  end;
  perform pg_temp.dr_log('B tests (admin)', 'T4 Inactive sizes, colours and materials cannot be assigned to products', v_ok, v_detail);

  v_ok := null; v_detail := null;
  begin
    v_c := 'white';
    select count(distinct pc.product_id) into v_n from public.product_colors pc where pc.id = v_c;
    select count(*) into v_m from public.product_variant_offers o where o.color_id = v_c and o.is_offered;
    select count(*) into v_t from public.product_colors pc where pc.id = v_c;
    update public.attribute_colors set is_active = false where id = v_c;
    v_detail := format('Deactivating "White" affects %s products and withdraws %s sellable variants', v_n, v_m);
    v_ok := (select count(*) from public.product_variant_offers o where o.color_id = v_c) = 0;
    v_ok := v_ok and (select count(*) from public.product_colors pc where pc.id = v_c) = v_t;
    v_detail := v_detail || format('; sellable white variants now %s; product assignments kept %s of %s',
      (select count(*) from public.product_variant_offers o where o.color_id = v_c), (select count(*) from public.product_colors pc where pc.id = v_c), v_t);
    select b.product_id, b.material_id, b.color_id, b.size_id into v_row from pg_temp.dr_base_offers b
    join public.products p on p.id = b.product_id and p.status = 'active' where b.color_id = v_c and b.is_offered limit 1;
    select l.color_label into v_msg from private.variant_labels(v_row.product_id, v_row.material_id, v_row.color_id, v_row.size_id) l;
    v_ok := v_ok and v_msg = 'White';
    v_detail := v_detail || format('; label still reads "%s"', v_msg);
    v_msg := null;
    begin
      perform public.quote_order(jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('type', 'product', 'productId', v_row.product_id, 'quantity', 1,
        'selection', jsonb_build_object('material', v_row.material_id, 'color', v_row.color_id, 'size', v_row.size_id)))));
    exception when others then v_msg := sqlerrm;
    end;
    v_ok := v_ok and v_msg is not null;
    v_detail := v_detail || format('; checkout quote refuses it: "%s"', coalesce(v_msg, 'NOT REFUSED'));
    v_s0 := pg_temp.dr_state(v_row.product_id);
    perform public.admin_save_product(pg_temp.dr_payload(v_row.product_id));
    v_ok := v_ok and v_s0 = pg_temp.dr_state(v_row.product_id);
    v_detail := v_detail || format('; saving "%s" unchanged still works and keeps White: %s', v_row.product_id, v_s0 = pg_temp.dr_state(v_row.product_id));
    update public.attribute_colors set is_active = true where id = v_c;
    select count(*) into v_n from (
      (select * from pg_temp.dr_base_offers except all select * from public.product_variant_offers)
      union all (select * from public.product_variant_offers except all select * from pg_temp.dr_base_offers)) x;
    v_ok := v_ok and v_n = 0;
    v_detail := v_detail || format('; after reactivation %s variant rows differ from before', v_n);
    raise exception using message = 'dr_undo';
  exception when others then
    if sqlerrm <> 'dr_undo' then v_ok := false; v_detail := coalesce(v_detail, '') || ' unexpected error: ' || sqlstate || ' ' || sqlerrm; end if;
  end;
  perform pg_temp.dr_log('B tests (admin)', 'T5 Deactivating a shared colour withdraws its variants everywhere, keeps assignments and labels, and reactivation restores everything', v_ok, v_detail);

end;
$tests$;
reset role;
select set_config('request.jwt.claims', '', true);
do $final$
declare
  v_pass integer;
  v_fail integer;
  v_report text;
begin
  select count(*) filter (where result = 'PASS'), count(*) filter (where result = 'FAIL') into v_pass, v_fail from pg_temp.dr_results;
  select string_agg(format('[%s] %s | %s | %s', result, phase, test, detail), E'\n' order by at) into v_report from pg_temp.dr_results;
  raise exception using
    message = format(E'DRY RUN FINISHED (rolled back, nothing saved): %s PASS, %s FAIL\n%s', v_pass, v_fail, v_report);
end;
$final$;

rollback;
