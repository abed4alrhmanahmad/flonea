-- ============================================================================
-- PROPOSAL — NOT APPLIED. Requires the owner's explicit approval. Depends on proposal A.
--
-- FLONEA migration 12: atomic product saves + attribute reordering
--
-- Why: the backend saves a product today in 7+ separate requests (product row, three option upserts,
-- three option deletes, restriction delete+insert, variant upserts/deletes, related delete+insert,
-- collection memberships). A failure part-way leaves the product half-updated. The worst case is
-- restrictions or related products deleted but never re-inserted. There is also a small race: variant
-- rows are planned from a read and written later, so stock reserved by an order in between could be
-- overwritten.
--
-- Fix: one function, one transaction. It runs as the calling admin (security invoker), so every
-- statement is still checked by RLS. It locks the product row the same way place_order does, so it
-- serializes with checkout. Variant changes are applied field-by-field inside that lock: only the
-- fields the admin changed are written, and stock never goes stale.
--
-- Payload (built by the backend from the existing, unchanged zod validation):
-- {
--   "mode": "create" | "update",
--   "product": { products columns as backend mappers/catalog.js productRow() },
--   "options": { "sizes":     [{ "id", "price", "is_enabled", "sort_order" }],
--                "colors":    [{ "id", "images", "is_enabled", "sort_order" }],
--                "materials": [{ "id", "surcharge", "is_enabled", "sort_order" }] },
--   "restrictions":    [{ "material_id", "color_id", "size_id" }],
--   "variant_changes": [{ "material_id", "color_id", "size_id", "set": { "stock"?, "price"?, "available"? } }],
--   "related":  ["product-id", ...],
--   "bundle":   [{ "component_product_id", "quantity" }],
--   "collection_ids": ["collection-id", ...] | null   (null = leave memberships unchanged)
-- }
-- ============================================================================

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

  -- Same lock rule as place_order: every product this save touches (itself, related products, set
  -- items), in id order, FOR UPDATE. A save and a checkout therefore run one after the other and can
  -- never deadlock on each other. Stock a checkout reserved is always seen by the save below.
  perform 1 from public.products p
  where p.id = any (array[v_id]
    || array(select x.item from jsonb_array_elements_text(coalesce(p_payload->'related', '[]'::jsonb)) as x(item))
    || array(select b.item->>'component_product_id' from jsonb_array_elements(coalesce(p_payload->'bundle', '[]'::jsonb)) as b(item)))
  order by p.id
  for update;

  -- ── Product row ──────────────────────────────────────────────────────────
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
    -- Same lock as place_order: a save and a checkout touching this product run one after the other.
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
    -- Inactive attributes can't be newly assigned. Assignments that already exist are kept as they are.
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

    -- Assignments (product-specific values only; names, dimensions and colours live in the libraries).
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

    -- Removing an assignment never touches the library row. Its variant settings and rules cascade
    -- away exactly as they do today.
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

    -- Variant overrides: only the fields the admin changed, applied to the row as it is now.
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
    -- A row with no overrides left means "use the defaults", the same as no row.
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

-- Display order for one attribute list in one statement.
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
