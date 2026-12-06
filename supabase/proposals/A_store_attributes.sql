-- ============================================================================
-- PROPOSAL — NOT APPLIED. Requires the owner's explicit approval before it is run.
--
-- FLONEA migration 11: centralized store attributes (categories, sizes, colours, materials)
--
-- What changes
--   * categories gets is_active.
--   * New store-wide libraries: attribute_sizes, attribute_colors, attribute_materials, plus
--     attribute_size_categories (which sizes apply to which product type).
--   * product_sizes / product_colors / product_materials stay, as the per-product ASSIGNMENT tables.
--     They keep everything product-specific: size price, material surcharge, colour images, the
--     per-product on/off switch and the order. Their descriptive columns (name, dims, hex, short_name,
--     description) are no longer authoritative. They become nullable and are left untouched as a frozen
--     backup until cleanup migration 13 drops them. The library is the only source that gets read.
--   * Each assignment references its library row (FK, ON DELETE RESTRICT). A size, colour or material
--     still used by a product can't be deleted. A trigger also blocks deleting one that appears in a
--     past order.
--   * product_variant_offers (the pricing/stock view used by checkout) and private.variant_labels
--     (order snapshot labels) read from the library. Inactive attributes are no longer offered for sale.
--   * Categories: a product can't be newly placed in, or set Active in, an inactive category, and a
--     category can't be deactivated while it still has active products (nothing disappears silently).
--
-- Preservation (all checked by the assertions below; any mismatch aborts the whole migration)
--   * Every existing id is kept. No product, variant, price, stock, image, restriction or order row is
--     modified.
--   * Library rows are seeded from the current product rows, which carry exactly one definition per id.
--   * The variant offers view and the order labels give exactly the same output before and after.
-- ============================================================================

-- ── Snapshots for the equality assertions at the end ───────────────────────
create temp table _before_offers on commit drop as
  select * from public.product_variant_offers;
create temp table _before_labels on commit drop as
  select o.product_id, o.material_id, o.color_id, o.size_id, l.*
  from public.product_variant_offers o,
       lateral private.variant_labels(o.product_id, o.material_id, o.color_id, o.size_id) l;

-- ── Guard: one definition per option id across products ─────────────────────
do $$
begin
  if exists (select id from public.product_sizes group by id having count(distinct (name, dims)) > 1)
  or exists (select id from public.product_colors group by id having count(distinct (name, hex)) > 1)
  or exists (select id from public.product_materials group by id having count(distinct (name, short_name, description)) > 1) then
    raise exception 'An option id has more than one definition across products; resolve before centralizing.';
  end if;
end $$;

-- ── Categories ──────────────────────────────────────────────────────────────
alter table public.categories add column is_active boolean not null default true;
comment on column public.categories.is_active is
  'Inactive categories are hidden from filters and the product editor. Blocked while active products use them.';

-- ── Sizes ───────────────────────────────────────────────────────────────────
create table public.attribute_sizes (
  id         text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  width      numeric(7,1) check (width > 0 and width <= 10000),
  length     numeric(7,1) check (length > 0 and length <= 10000),
  unit       text not null default 'cm' check (unit in ('cm', 'in')),
  -- Display label, always derived from the structured values (e.g. '220 × 240 cm').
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

-- ── Colours ─────────────────────────────────────────────────────────────────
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

-- ── Materials ───────────────────────────────────────────────────────────────
create table public.attribute_materials (
  id                text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name              text not null check (char_length(btrim(name)) between 1 and 120),
  short_name        text not null default '' check (char_length(short_name) <= 60),
  description       text not null default '' check (char_length(description) <= 1000),
  -- Pre-filled when the material is ASSIGNED to a product. It never changes existing prices;
  -- the surcharge that is charged stays per product (product_materials.surcharge).
  default_surcharge numeric(10,2) not null default 0 check (default_surcharge between -100000 and 100000),
  is_active         boolean not null default true,
  sort_order        integer not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
comment on table public.attribute_materials is 'Store-wide materials. The charged surcharge stays per product in product_materials.surcharge.';

-- ── Seed the libraries from the current product rows ───────────────────────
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
-- Any size outside the two preset groups goes to the categories that already use it.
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

-- ── Assignment tables reference the libraries ───────────────────────────────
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

-- ── Integrity triggers ──────────────────────────────────────────────────────
-- Attributes that appear in past orders can't be deleted (deactivate instead). Order rows keep text
-- snapshots, so this protects reporting and traceability rather than readability.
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

-- A category can't be deactivated while active products use it.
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

-- Products can't be newly placed in, or made active in, an inactive category.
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

-- ── Pricing view and order labels read the libraries ────────────────────────
-- Same columns and types as before; only inactive library entries are additionally excluded.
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

-- ── Row Level Security and privileges (same pattern as the catalog) ─────────
alter table public.attribute_sizes           enable row level security;
alter table public.attribute_size_categories enable row level security;
alter table public.attribute_colors          enable row level security;
alter table public.attribute_materials       enable row level security;

-- Everyone can read every attribute, including inactive ones: existing products, carts and orders
-- still need their labels. Only names, dimensions and colours are stored here.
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

-- ── Assertions: nothing that customers or orders see has changed ────────────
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
