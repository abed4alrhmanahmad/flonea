-- ============================================================================
-- PROPOSAL — rollback for proposals B and A (run B's part first). Deploy the previous backend and
-- frontend at the same time (git revert of the feature commit).
--
-- Renames made in Store Attributes are kept: before the libraries are dropped, their current values
-- are copied back into the per-product columns the old code reads. Prices, stock, images,
-- restrictions, variant settings and orders are not touched. Attributes created only in the library
-- and never assigned to a product are lost (nothing references them).
-- ============================================================================

-- ── Undo B ──────────────────────────────────────────────────────────────────
drop function if exists public.admin_reorder_attributes(text, text[]);
drop function if exists public.admin_save_product(jsonb);

-- ── Undo A ──────────────────────────────────────────────────────────────────
-- 1. Copy the authoritative library values back into the per-product columns.
update public.product_sizes s set name = a.name, dims = a.dims from public.attribute_sizes a where a.id = s.id;
update public.product_colors c set name = a.name, hex = a.hex from public.attribute_colors a where a.id = c.id;
update public.product_materials m set name = a.name, short_name = a.short_name, description = a.description
  from public.attribute_materials a where a.id = m.id;

-- 2. Restore the original view and label function (bodies from migration 20261113205711 / 20261113210857).
create or replace view public.product_variant_offers
with (security_invoker = true)
as
select
  p.id  as product_id, m.id as material_id, c.id as color_id, s.id as size_id,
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
join public.product_colors    c on c.product_id = p.id and c.is_enabled
join public.product_sizes     s on s.product_id = p.id and s.is_enabled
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
  select s.name, s.dims, coalesce(nullif(m.short_name, ''), m.name), c.name, c.images[1]
  from public.product_sizes s, public.product_materials m, public.product_colors c
  where s.product_id = p_product_id and s.id = p_size
    and m.product_id = p_product_id and m.id = p_material
    and c.product_id = p_product_id and c.id = p_color;
$$;

-- 3. Triggers, constraints and tables.
drop trigger if exists products_check_category on public.products;
drop trigger if exists categories_check_deactivation on public.categories;
drop function if exists private.check_product_category();
drop function if exists private.check_category_deactivation();

alter table public.product_sizes     drop constraint if exists product_sizes_attribute_fk;
alter table public.product_colors    drop constraint if exists product_colors_attribute_fk;
alter table public.product_materials drop constraint if exists product_materials_attribute_fk;
drop index if exists public.product_sizes_attribute_idx;
drop index if exists public.product_colors_attribute_idx;
drop index if exists public.product_materials_attribute_idx;

alter table public.product_sizes     alter column name set not null, alter column dims set not null;
alter table public.product_colors    alter column name set not null, alter column hex set not null;
alter table public.product_materials alter column name set not null, alter column short_name set not null, alter column description set not null;
comment on column public.product_sizes.name is null;      comment on column public.product_sizes.dims is null;
comment on column public.product_colors.name is null;     comment on column public.product_colors.hex is null;
comment on column public.product_materials.name is null;  comment on column public.product_materials.short_name is null;
comment on column public.product_materials.description is null;

drop table public.attribute_size_categories;
drop table public.attribute_sizes;
drop table public.attribute_colors;
drop table public.attribute_materials;
drop function if exists private.protect_ordered_attribute();

alter table public.categories drop column is_active;
