-- ============================================================================
-- FLONEA migration 2/7: catalog
--
-- Mirrors the frontend's editable product model (src/store/seed.js, src/lib/variants.js):
-- * Every product OWNS its materials, colours and sizes (product_materials / _colors / _sizes).
-- * A variant is one enabled material × colour × size combination. Only overrides are
--   stored (product_variant_settings = the frontend's `variantSettings`): a combination
--   without a row is offered at size price + material surcharge with products.default_stock.
-- * product_variant_restrictions = the frontend's `unavailable` partial-match rules.
-- * Ready-made bedding sets are products of kind 'bundle' whose ordered components
--   (bundle_components) are single products; their variants, prices and stock are derived.
-- * Text ids are kept (cart lines and URLs depend on them).
-- Reads: active products are public. Writes: admins only (RLS) or the service role.
-- Creates objects only; drops or replaces nothing.
-- ============================================================================

-- ── Categories ──────────────────────────────────────────────────────────────
create table public.categories (
  id            text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name          text not null check (char_length(btrim(name)) between 1 and 80),
  singular_name text not null check (char_length(btrim(singular_name)) between 1 and 80),
  blurb         text not null default '' check (char_length(blurb) <= 200),
  image_ref     text not null default '' check (char_length(image_ref) <= 1000),
  -- Which Build a Set step products of this category fill ('pillow' | 'duvet'), if any.
  set_role      text check (set_role in ('pillow', 'duvet')),
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
comment on table public.categories is 'Product categories (data/catalog.js CATEGORIES). set_role maps a category to a Build a Set step.';

-- ── Products ────────────────────────────────────────────────────────────────
create table public.products (
  id                      text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 120),
  slug                    text not null unique
                            check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 120 and slug not in ('new', 'admin')),
  kind                    text not null default 'single' check (kind in ('single', 'bundle')),
  category_id             text not null references public.categories (id) on update cascade on delete restrict,
  name                    text not null check (char_length(btrim(name)) between 1 and 160),
  tagline                 text not null default '' check (char_length(tagline) <= 300),
  description             text not null default '' check (char_length(description) <= 5000),
  status                  text not null default 'draft' check (status in ('active', 'draft', 'archived')),
  is_featured             boolean not null default false,
  is_best_seller          boolean not null default false,
  is_new                  boolean not null default false,
  set_eligible            boolean not null default true,
  sku_prefix              text not null default '' check (sku_prefix ~ '^[A-Za-z0-9-]{0,30}$'),
  images                  text[] not null default '{}' check (cardinality(images) <= 30),
  image_alts              jsonb not null default '{}' check (jsonb_typeof(image_alts) = 'object'),
  specs                   jsonb not null default '[]' check (jsonb_typeof(specs) = 'array'),
  care                    text[] not null default '{}' check (cardinality(care) <= 40),
  rating_average          numeric(3,2) not null default 0 check (rating_average between 0 and 5),
  rating_count            integer not null default 0 check (rating_count >= 0),
  default_stock           integer not null default 10 check (default_stock between 0 and 1000000),
  bundle_discount_percent numeric(5,2) check (bundle_discount_percent between 0 and 90),
  release_date            date not null default current_date,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint products_bundle_discount_matches_kind
    check ((kind = 'bundle') = (bundle_discount_percent is not null))
);
comment on table public.products is 'Products. kind=single owns options and variants; kind=bundle is a ready-made set built from single products.';
comment on column public.products.images is 'Image references: a library key (data/images.js) or an https:// / site-path URL.';
comment on column public.products.default_stock is 'Stock for any variant without an explicit stock level in product_variant_settings.';
comment on column public.products.release_date is 'Date used for the "Newest" sort (frontend createdAt).';
comment on column public.products.rating_average is 'Sample rating shown on the storefront (admin editable).';
create index products_category_id_idx on public.products (category_id);

-- ── Product options (each product owns its own) ─────────────────────────────
create table public.product_materials (
  product_id  text not null references public.products (id) on update cascade on delete cascade,
  id          text not null check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  short_name  text not null default '' check (char_length(short_name) <= 60),
  description text not null default '' check (char_length(description) <= 1000),
  surcharge   numeric(10,2) not null default 0 check (surcharge between -100000 and 100000),
  is_enabled  boolean not null default true,
  sort_order  integer not null default 0,
  primary key (product_id, id)
);

create table public.product_colors (
  product_id text not null references public.products (id) on update cascade on delete cascade,
  id         text not null check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  hex        text not null default '#FFFFFF' check (hex ~* '^#([0-9a-f]{3}|[0-9a-f]{6})$'),
  images     text[] not null default '{}' check (cardinality(images) <= 30),
  is_enabled boolean not null default true,
  sort_order integer not null default 0,
  primary key (product_id, id)
);
comment on column public.product_colors.images is 'Gallery for this colour (frontend colorImages); falls back to products.images.';

create table public.product_sizes (
  product_id text not null references public.products (id) on update cascade on delete cascade,
  id         text not null check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 80),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  dims       text not null default '' check (char_length(dims) <= 80),
  price      numeric(10,2) not null check (price between 0 and 1000000),
  is_enabled boolean not null default true,
  sort_order integer not null default 0,
  primary key (product_id, id)
);

-- ── Variant overrides (frontend variantSettings) ────────────────────────────
create table public.product_variant_settings (
  product_id   text not null references public.products (id) on update cascade on delete cascade,
  material_id  text not null,
  color_id     text not null,
  size_id      text not null,
  stock        integer check (stock between 0 and 1000000),
  price        numeric(10,2) check (price between 0 and 1000000),
  is_available boolean not null default true,
  updated_at   timestamptz not null default now(),
  primary key (product_id, material_id, color_id, size_id),
  foreign key (product_id, material_id) references public.product_materials (product_id, id) on update cascade on delete cascade,
  foreign key (product_id, color_id)    references public.product_colors (product_id, id)    on update cascade on delete cascade,
  foreign key (product_id, size_id)     references public.product_sizes (product_id, id)     on update cascade on delete cascade
);
comment on table public.product_variant_settings is
  'Per-variant overrides. NULL stock = products.default_stock; NULL price = size price + material surcharge; is_available=false withdraws the variant.';
create index product_variant_settings_color_idx on public.product_variant_settings (product_id, color_id);
create index product_variant_settings_size_idx  on public.product_variant_settings (product_id, size_id);

-- ── Restriction rules (frontend `unavailable`) ──────────────────────────────
create table public.product_variant_restrictions (
  id          bigint generated always as identity primary key,
  product_id  text not null references public.products (id) on update cascade on delete cascade,
  material_id text,
  color_id    text,
  size_id     text,
  constraint product_variant_restrictions_one_dimension check (num_nonnulls(material_id, color_id, size_id) >= 1),
  foreign key (product_id, material_id) references public.product_materials (product_id, id) on update cascade on delete cascade,
  foreign key (product_id, color_id)    references public.product_colors (product_id, id)    on update cascade on delete cascade,
  foreign key (product_id, size_id)     references public.product_sizes (product_id, id)     on update cascade on delete cascade
);
comment on table public.product_variant_restrictions is
  'Combinations that are not produced. Each row is a partial match: NULL dimensions match any value.';
create index product_variant_restrictions_material_idx on public.product_variant_restrictions (product_id, material_id);
create index product_variant_restrictions_color_idx    on public.product_variant_restrictions (product_id, color_id);
create index product_variant_restrictions_size_idx     on public.product_variant_restrictions (product_id, size_id);

-- ── Ready-made set contents ─────────────────────────────────────────────────
create table public.bundle_components (
  bundle_product_id    text not null references public.products (id) on update cascade on delete cascade,
  position             smallint not null check (position between 0 and 9),
  component_product_id text not null references public.products (id) on update cascade on delete restrict,
  quantity             smallint not null default 1 check (quantity between 1 and 10),
  primary key (bundle_product_id, position),
  constraint bundle_components_not_self check (component_product_id <> bundle_product_id)
);
comment on table public.bundle_components is
  'Ordered contents of a ready-made set. Position 0 (usually the duvet cover) sets the size/material/colour choices. A product cannot be deleted while a set contains it.';
create index bundle_components_component_idx on public.bundle_components (component_product_id);

-- ── Related products ("You may also like") ──────────────────────────────────
create table public.product_related (
  product_id         text not null references public.products (id) on update cascade on delete cascade,
  related_product_id text not null references public.products (id) on update cascade on delete cascade,
  position           smallint not null default 0 check (position between 0 and 19),
  primary key (product_id, related_product_id),
  constraint product_related_not_self check (product_id <> related_product_id)
);
create index product_related_related_idx on public.product_related (related_product_id);

-- ── Collections ─────────────────────────────────────────────────────────────
create table public.collections (
  id         text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 120),
  title      text not null check (char_length(btrim(title)) between 1 and 120),
  subtitle   text not null default '' check (char_length(subtitle) <= 400),
  image_ref  text not null default '' check (char_length(image_ref) <= 1000),
  is_enabled boolean not null default true,
  is_listed  boolean not null default true,
  -- Core collections are linked across the storefront and feed Build a Set: they cannot be deleted or renamed.
  is_core    boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.collections is 'Collection pages (/collections/:id) with an explicit, ordered product list.';

create table public.collection_products (
  collection_id text not null references public.collections (id) on update cascade on delete cascade,
  product_id    text not null references public.products (id) on update cascade on delete cascade,
  position      integer not null default 0 check (position >= 0),
  primary key (collection_id, product_id)
);
create index collection_products_product_idx on public.collection_products (product_id);

-- ── Integrity triggers ──────────────────────────────────────────────────────
create function private.products_before_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.kind is distinct from old.kind then
    raise exception using errcode = '23514', message = 'A product''s kind (single / bundle) cannot change. Create a new product instead.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.products_before_update() from public;
create trigger products_before_update before update on public.products
  for each row execute function private.products_before_update();

create function private.check_bundle_component()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from public.products p where p.id = new.bundle_product_id and p.kind = 'bundle') then
    raise exception using errcode = '23514', message = 'bundle_components.bundle_product_id must be a product of kind ''bundle''.';
  end if;
  if not exists (select 1 from public.products p where p.id = new.component_product_id and p.kind = 'single') then
    raise exception using errcode = '23514', message = 'A ready-made set can only contain single products, not other sets.';
  end if;
  return new;
end;
$$;
revoke all on function private.check_bundle_component() from public;
create trigger bundle_components_check before insert or update on public.bundle_components
  for each row execute function private.check_bundle_component();

create function private.protect_core_collections()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_core then
      raise exception using errcode = '23514', message = 'Core collections are linked across the storefront and cannot be deleted.';
    end if;
    return old;
  end if;
  if old.is_core and (new.id is distinct from old.id or not new.is_core) then
    raise exception using errcode = '23514', message = 'Core collection URLs cannot change and they stay core collections.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.protect_core_collections() from public;
create trigger collections_protect_core before update or delete on public.collections
  for each row execute function private.protect_core_collections();

create trigger categories_set_updated_at before update on public.categories
  for each row execute function private.set_updated_at();
create trigger product_variant_settings_set_updated_at before update on public.product_variant_settings
  for each row execute function private.set_updated_at();

-- ── Variant pricing view (single source of truth for prices & stock) ────────
create view public.product_variant_offers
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
comment on view public.product_variant_offers is
  'Every enabled combination of single products with its effective price, stock and whether it is offered (lib/variants.js listCombinations). security_invoker: callers only see rows RLS lets them see.';

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.categories                   enable row level security;
alter table public.products                     enable row level security;
alter table public.product_materials            enable row level security;
alter table public.product_colors               enable row level security;
alter table public.product_sizes                enable row level security;
alter table public.product_variant_settings     enable row level security;
alter table public.product_variant_restrictions enable row level security;
alter table public.bundle_components            enable row level security;
alter table public.product_related              enable row level security;
alter table public.collections                  enable row level security;
alter table public.collection_products          enable row level security;

-- Reads. Child rows are visible when their product is visible (the sub-select is itself
-- filtered by the products policy: active products for everyone, all products for admins).
create policy "Categories are public" on public.categories
  for select to anon, authenticated using (true);
create policy "Active products are public; admins see all" on public.products
  for select to anon, authenticated using (status = 'active' or (select private.is_admin()));
create policy "Materials of visible products" on public.product_materials
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = product_materials.product_id));
create policy "Colours of visible products" on public.product_colors
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = product_colors.product_id));
create policy "Sizes of visible products" on public.product_sizes
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = product_sizes.product_id));
create policy "Variant settings of visible products" on public.product_variant_settings
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = product_variant_settings.product_id));
create policy "Restrictions of visible products" on public.product_variant_restrictions
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = product_variant_restrictions.product_id));
create policy "Contents of visible sets" on public.bundle_components
  for select to anon, authenticated using (exists (select 1 from public.products p where p.id = bundle_components.bundle_product_id));
create policy "Related links between visible products" on public.product_related
  for select to anon, authenticated using (
    exists (select 1 from public.products p where p.id = product_related.product_id)
    and exists (select 1 from public.products p where p.id = product_related.related_product_id));
create policy "Enabled collections are public; admins see all" on public.collections
  for select to anon, authenticated using (is_enabled or (select private.is_admin()));
create policy "Visible products of visible collections" on public.collection_products
  for select to anon, authenticated using (
    exists (select 1 from public.collections c where c.id = collection_products.collection_id)
    and exists (select 1 from public.products p where p.id = collection_products.product_id));

-- Admin writes (insert / update / delete), one policy per command.
do $policies$
declare
  t text;
begin
  foreach t in array array[
    'categories', 'products', 'product_materials', 'product_colors', 'product_sizes',
    'product_variant_settings', 'product_variant_restrictions', 'bundle_components',
    'product_related', 'collections', 'collection_products'
  ] loop
    execute format('create policy "Admins can insert" on public.%I for insert to authenticated with check ((select private.is_admin()))', t);
    execute format('create policy "Admins can update" on public.%I for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
    execute format('create policy "Admins can delete" on public.%I for delete to authenticated using ((select private.is_admin()))', t);
  end loop;
end;
$policies$;

-- ── Table privileges (explicit; independent of the project's Data API defaults) ──
revoke all on table
  public.categories, public.products, public.product_materials, public.product_colors,
  public.product_sizes, public.product_variant_settings, public.product_variant_restrictions,
  public.bundle_components, public.product_related, public.collections, public.collection_products,
  public.product_variant_offers
from anon, authenticated;

grant select on table
  public.categories, public.products, public.product_materials, public.product_colors,
  public.product_sizes, public.product_variant_settings, public.product_variant_restrictions,
  public.bundle_components, public.product_related, public.collections, public.collection_products,
  public.product_variant_offers
to anon, authenticated;

grant insert, update, delete on table
  public.categories, public.products, public.product_materials, public.product_colors,
  public.product_sizes, public.product_variant_settings, public.product_variant_restrictions,
  public.bundle_components, public.product_related, public.collections, public.collection_products
to authenticated;

grant all on table
  public.categories, public.products, public.product_materials, public.product_colors,
  public.product_sizes, public.product_variant_settings, public.product_variant_restrictions,
  public.bundle_components, public.product_related, public.collections, public.collection_products,
  public.product_variant_offers
to service_role;
