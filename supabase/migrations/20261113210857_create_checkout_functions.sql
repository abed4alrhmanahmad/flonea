-- ============================================================================
-- FLONEA migration 7: secure checkout (pricing, quote, order placement)
--
-- The browser never decides a price. Cart lines carry identifiers only — exactly the
-- frontend's stored cart format (src/lib/cart.js):
--   { "type": "product" | "set", "productId", "selection": { "material", "color", "size" }, "quantity" }
--   { "type": "custom-set", "components": [{ "role", "productId", "selection", "quantity" }], "quantity" }
-- and the database recomputes every price, set saving, stock check, shipping cost and
-- total from the live catalog, following src/lib/pricing.js, src/lib/variants.js and
-- src/lib/customSet.js:
--   * single item   = size price + material surcharge, or the variant's price override
--   * ready-made set = sum of its items' prices × quantities, minus the set's discount %
--   * custom set    = sum of its components' regular prices (no set discount)
--   * shipping      = method price; 0 for "free over threshold" methods at/above the threshold
--
-- public.quote_order(jsonb)  read-only; callable by the storefront (anon/authenticated)
--                            to show validated totals before ordering.
-- public.place_order(jsonb)  creates the order and reserves stock atomically. Executable
--                            ONLY by service_role, i.e. the backend — never from the browser.
-- Errors are raised with SQLSTATE P0001 and a machine-readable message (e.g.
-- insufficient_stock, price_changed); `detail` holds a customer-friendly sentence and
-- `hint` names the cart line ("line 2").
-- Creates functions only.
-- ============================================================================

-- ── Small helpers ───────────────────────────────────────────────────────────
create function private.checkout_error(p_code text, p_detail text, p_line integer default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception using
    errcode = 'P0001',
    message = p_code,
    detail  = coalesce(p_detail, ''),
    hint    = case when p_line is null then '' else format('line %s', p_line) end;
end;
$$;

-- Whole JSON number → integer; NULL for anything else (strings, decimals, booleans …).
create function private.json_int(p jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'number' then
    case when (p::text)::numeric = trunc((p::text)::numeric) and abs((p::text)::numeric) <= 2147483647
         then (p::text)::numeric::integer end
  end;
$$;

-- Labels and image for one single-product variant (order snapshots).
create function private.variant_labels(p_product_id text, p_material text, p_color text, p_size text,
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

-- ── Pricing engine ──────────────────────────────────────────────────────────
create function private.price_cart(p_lines jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c_max_lines    constant integer := 50;
  c_max_line_qty constant integer := 10;  -- MAX_LINE_QUANTITY in src/data/catalog.js
  c_no_limit     constant integer := 2147483647;
  v_line         jsonb;
  v_comp         jsonb;
  v_idx          integer := 0;
  v_type         text;
  v_qty          integer;
  v_cqty         integer;
  v_product      public.products;
  v_cp           public.products;
  v_role         public.set_builder_roles;
  v_roles_seen   text[];
  v_role_count   integer;
  v_m text; v_c text; v_s text;
  v_cm text; v_cc text; v_cs text;
  v_lead         text;
  v_off          record;
  v_lab          record;
  v_bc           record;
  v_unit         numeric;
  v_compare      numeric;
  v_line_stock   integer;
  v_name         text;
  v_options      text;
  v_image        text;
  v_details      text;
  v_pos          integer;
  v_components   jsonb;
  v_items        jsonb := '[]'::jsonb;
  v_demand       jsonb := '{}'::jsonb;
  v_demand_list  jsonb := '[]'::jsonb;
  v_key          text;
  v_dem          record;
  v_stock        integer;
  v_subtotal     numeric := 0;
  v_savings      numeric := 0;
  v_item_count   integer := 0;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    perform private.checkout_error('empty_cart', 'Your cart is empty.');
  end if;
  if jsonb_array_length(p_lines) > c_max_lines then
    perform private.checkout_error('too_many_lines', format('A cart can hold at most %s lines.', c_max_lines));
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_idx := v_idx + 1;
    if jsonb_typeof(v_line) <> 'object' then
      perform private.checkout_error('invalid_line', 'A cart line is malformed.', v_idx);
    end if;
    v_type := v_line->>'type';
    v_qty  := private.json_int(v_line->'quantity');
    if v_qty is null or v_qty < 1 or v_qty > c_max_line_qty then
      perform private.checkout_error('invalid_quantity', format('Quantities must be whole numbers from 1 to %s.', c_max_line_qty), v_idx);
    end if;
    v_components := '[]'::jsonb;
    v_compare := null;

    if v_type in ('product', 'set') then
      v_m := v_line #>> '{selection,material}';
      v_c := v_line #>> '{selection,color}';
      v_s := v_line #>> '{selection,size}';
      if v_m is null or v_c is null or v_s is null then
        perform private.checkout_error('invalid_selection', 'Please choose a size, material and colour.', v_idx);
      end if;

      select * into v_product from public.products p where p.id = v_line->>'productId';
      if not found or v_product.status <> 'active' then
        perform private.checkout_error('product_unavailable', 'This product is no longer available.', v_idx);
      end if;
      if (v_type = 'product') <> (v_product.kind = 'single') then
        perform private.checkout_error('invalid_line', 'The cart line type does not match the product.', v_idx);
      end if;
      v_name := v_product.name;

      if v_type = 'product' then
        -- ── Single item ──
        select o.price, o.stock into v_off
        from public.product_variant_offers o
        where o.product_id = v_product.id and o.material_id = v_m and o.color_id = v_c and o.size_id = v_s
          and o.is_offered and o.price >= 0;
        if not found then
          perform private.checkout_error('variant_unavailable', format('%s is not available in this combination.', v_product.name), v_idx);
        end if;
        v_unit := v_off.price;
        v_line_stock := v_off.stock;
        select * into v_lab from private.variant_labels(v_product.id, v_m, v_c, v_s);
        v_options := concat_ws(' · ', v_lab.size_name, v_lab.material_label, v_lab.color_label);
        v_image := coalesce(v_lab.color_image, v_product.images[1], '');
        v_key := concat_ws('|', v_product.id, v_m, v_c, v_s);
        v_demand := jsonb_set(v_demand, array[v_key], to_jsonb(coalesce((v_demand->>v_key)::integer, 0) + v_qty));

      else
        -- ── Ready-made set (lib/variants.js expandBundle) ──
        select bc.component_product_id into v_lead
        from public.bundle_components bc
        where bc.bundle_product_id = v_product.id
        order by bc.position
        limit 1;
        if v_lead is null or exists (
          select 1
          from public.bundle_components bc
          left join public.products p on p.id = bc.component_product_id
          where bc.bundle_product_id = v_product.id
            and (p.id is null or p.status <> 'active' or p.kind <> 'single')
        ) then
          perform private.checkout_error('product_unavailable', format('%s is not available right now.', v_product.name), v_idx);
        end if;
        -- The selection must be one of the first item's offered options.
        if not exists (select 1 from public.product_variant_offers o where o.product_id = v_lead and o.is_offered and o.material_id = v_m)
           or not exists (select 1 from public.product_variant_offers o where o.product_id = v_lead and o.is_offered and o.color_id = v_c)
           or not exists (select 1 from public.product_variant_offers o where o.product_id = v_lead and o.is_offered and o.size_id = v_s) then
          perform private.checkout_error('variant_unavailable', format('%s is not available in this combination.', v_product.name), v_idx);
        end if;

        v_compare := 0;
        v_line_stock := c_no_limit;
        for v_bc in
          select bc.position, bc.component_product_id as product_id, bc.quantity::integer as quantity, p.category_id, p.name
          from public.bundle_components bc
          join public.products p on p.id = bc.component_product_id
          where bc.bundle_product_id = v_product.id
          order by bc.position
        loop
          -- Duvet covers follow the bed size; pillow products use the matching pillow size
          -- (PILLOW_SIZE_FOR_BED in src/data/catalog.js).
          v_cs := case
            when v_bc.category_id = 'duvet-covers' then v_s
            when v_s in ('single', 'double', 'queen') then 'standard'
            when v_s in ('king', 'super-king') then 'king-pillow'
          end;
          -- Same material / colour as chosen, or the item's only one (lib/variants.js resolveComponentSelection).
          select
            case when bool_or(o.material_id = v_m) then v_m when count(distinct o.material_id) = 1 then min(o.material_id) end,
            case when bool_or(o.color_id = v_c)    then v_c when count(distinct o.color_id) = 1    then min(o.color_id) end
          into v_cm, v_cc
          from public.product_variant_offers o
          where o.product_id = v_bc.product_id and o.is_offered;

          select o.price, o.stock into v_off
          from public.product_variant_offers o
          where o.product_id = v_bc.product_id and o.material_id = v_cm and o.color_id = v_cc and o.size_id = v_cs
            and o.is_offered and o.price >= 0;
          if not found then
            perform private.checkout_error('variant_unavailable', format('%s is not available in this combination.', v_product.name), v_idx);
          end if;

          v_compare := v_compare + v_off.price * v_bc.quantity;
          v_line_stock := least(v_line_stock, floor(v_off.stock::numeric / v_bc.quantity)::integer);
          select * into v_lab from private.variant_labels(v_bc.product_id, v_cm, v_cc, v_cs);
          v_components := v_components || jsonb_build_array(jsonb_build_object(
            'position', v_bc.position, 'role', null, 'roleLabel', '',
            'productId', v_bc.product_id, 'name', v_bc.name,
            'materialId', v_cm, 'colorId', v_cc, 'sizeId', v_cs,
            'quantity', v_bc.quantity, 'unitPrice', v_off.price,
            'details', concat_ws(' · ', v_lab.size_name, v_lab.color_label)));
          v_key := concat_ws('|', v_bc.product_id, v_cm, v_cc, v_cs);
          v_demand := jsonb_set(v_demand, array[v_key], to_jsonb(coalesce((v_demand->>v_key)::integer, 0) + v_bc.quantity * v_qty));
        end loop;

        v_compare := round(v_compare, 2);
        v_unit := round(v_compare * (1 - v_product.bundle_discount_percent / 100), 2);
        if v_product.bundle_discount_percent = 0 then
          v_compare := null;
        end if;
        select * into v_lab from private.variant_labels(v_lead, v_m, v_c, v_s);
        v_options := concat_ws(' · ', v_lab.size_name, v_lab.material_label, v_lab.color_label);
        v_image := coalesce(v_product.bundle_color_images -> v_c ->> 0, v_product.images[1], '');
      end if;

    elsif v_type = 'custom-set' then
      -- ── Build a Set (lib/customSet.js resolveSet) ──
      v_m := null; v_c := null; v_s := null;
      v_product := null;
      if jsonb_typeof(v_line->'components') is distinct from 'array' then
        perform private.checkout_error('invalid_set', 'A custom set is malformed.', v_idx);
      end if;
      select count(*) into v_role_count from public.set_builder_roles;
      if jsonb_array_length(v_line->'components') <> v_role_count then
        perform private.checkout_error('invalid_set', 'A custom set needs one Pillows & Pillowcases product and one duvet cover.', v_idx);
      end if;

      v_roles_seen := '{}';
      v_unit := 0;
      v_line_stock := c_no_limit;
      v_image := '';
      for v_comp in select value from jsonb_array_elements(v_line->'components') loop
        if jsonb_typeof(v_comp) <> 'object' then
          perform private.checkout_error('invalid_set', 'A custom set is malformed.', v_idx);
        end if;
        select * into v_role from public.set_builder_roles r where r.role = v_comp->>'role';
        if not found or v_role.role = any (v_roles_seen) then
          perform private.checkout_error('invalid_set', 'A custom set needs one Pillows & Pillowcases product and one duvet cover.', v_idx);
        end if;
        v_roles_seen := v_roles_seen || v_role.role;

        v_cqty := private.json_int(v_comp->'quantity');
        if v_cqty is null or v_cqty < 1 or v_cqty > least(v_role.max_quantity, c_max_line_qty) then
          perform private.checkout_error('invalid_quantity',
            format('Please choose between 1 and %s of each item in your set.', least(v_role.max_quantity, c_max_line_qty)), v_idx);
        end if;

        select * into v_cp from public.products p where p.id = v_comp->>'productId';
        if not found or v_cp.status <> 'active' or v_cp.kind <> 'single' or not v_cp.set_eligible then
          perform private.checkout_error('product_unavailable', 'An item in your custom set is no longer available.', v_idx);
        end if;
        if (select cat.set_role from public.categories cat where cat.id = v_cp.category_id) is distinct from v_role.role then
          perform private.checkout_error('invalid_set', format('%s cannot be used for this step of a custom set.', v_cp.name), v_idx);
        end if;

        v_cm := v_comp #>> '{selection,material}';
        v_cc := v_comp #>> '{selection,color}';
        v_cs := v_comp #>> '{selection,size}';
        select o.price, o.stock into v_off
        from public.product_variant_offers o
        where o.product_id = v_cp.id and o.material_id = v_cm and o.color_id = v_cc and o.size_id = v_cs
          and o.is_offered and o.price >= 0;
        if not found then
          perform private.checkout_error('variant_unavailable', format('%s is not available in this combination.', v_cp.name), v_idx);
        end if;
        if v_off.stock < v_cqty then
          perform private.checkout_error('insufficient_stock',
            case when v_off.stock <= 0 then format('%s is sold out in this option.', v_cp.name)
                 else format('Only %s of %s left in this option.', v_off.stock, v_cp.name) end, v_idx);
        end if;

        v_unit := v_unit + v_off.price * v_cqty;
        v_line_stock := least(v_line_stock, floor(v_off.stock::numeric / v_cqty)::integer);
        select * into v_lab from private.variant_labels(v_cp.id, v_cm, v_cc, v_cs);
        v_details := concat_ws(' · ',
          case when v_lab.size_dims <> '' then format('%s (%s)', v_lab.size_name, v_lab.size_dims) else v_lab.size_name end,
          v_lab.material_label, v_lab.color_label);
        v_pos := case v_role.role when 'pillow' then 0 else 1 end;
        if v_role.role = 'duvet' or v_image = '' then
          v_image := coalesce(v_lab.color_image, v_cp.images[1], '');
        end if;
        v_components := v_components || jsonb_build_array(jsonb_build_object(
          'position', v_pos, 'role', v_role.role,
          'roleLabel', case v_role.role when 'pillow' then 'Pillows & Pillowcases' else 'Duvet Cover' end,
          'productId', v_cp.id, 'name', v_cp.name,
          'materialId', v_cm, 'colorId', v_cc, 'sizeId', v_cs,
          'quantity', v_cqty, 'unitPrice', v_off.price, 'details', v_details));
        v_key := concat_ws('|', v_cp.id, v_cm, v_cc, v_cs);
        v_demand := jsonb_set(v_demand, array[v_key], to_jsonb(coalesce((v_demand->>v_key)::integer, 0) + v_cqty * v_qty));
      end loop;

      v_unit := round(v_unit, 2);
      v_name := 'Custom Bedding Set';
      select string_agg(format('%s × %s (%s)', c->>'quantity', c->>'name', c->>'details'), ' + ' order by (c->>'position')::integer)
      into v_options
      from jsonb_array_elements(v_components) c;

    else
      perform private.checkout_error('invalid_line', 'Unknown cart line type.', v_idx);
    end if;

    if v_line_stock <= 0 then
      perform private.checkout_error('insufficient_stock', format('%s is sold out in this option.', v_name), v_idx);
    end if;
    if v_qty > v_line_stock then
      perform private.checkout_error('insufficient_stock', format('Only %s of %s left in this option.', v_line_stock, v_name), v_idx);
    end if;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'position', v_idx - 1,
      'type', v_type,
      'productId', v_product.id,
      'materialId', v_m, 'colorId', v_c, 'sizeId', v_s,
      'name', v_name,
      'options', coalesce(v_options, ''),
      'imageRef', coalesce(v_image, ''),
      'quantity', v_qty,
      'unitPrice', v_unit,
      'compareAtUnitPrice', v_compare,
      'lineTotal', round(v_unit * v_qty, 2),
      'lineCompareTotal', round(coalesce(v_compare, v_unit) * v_qty, 2),
      'savings', round((coalesce(v_compare, v_unit) - v_unit) * v_qty, 2),
      'maxQuantity', least(v_line_stock, c_max_line_qty),
      'components', v_components));
    v_subtotal   := v_subtotal + round(coalesce(v_compare, v_unit) * v_qty, 2);
    v_savings    := v_savings + round((coalesce(v_compare, v_unit) - v_unit) * v_qty, 2);
    v_item_count := v_item_count + v_qty;
  end loop;

  -- The same variant can appear in several lines (e.g. a duvet cover on its own and in a set).
  for v_dem in select key, value::integer as quantity from jsonb_each_text(v_demand) loop
    select o.stock into v_stock
    from public.product_variant_offers o
    where o.product_id = split_part(v_dem.key, '|', 1) and o.material_id = split_part(v_dem.key, '|', 2)
      and o.color_id = split_part(v_dem.key, '|', 3) and o.size_id = split_part(v_dem.key, '|', 4);
    if v_stock is null or v_stock < v_dem.quantity then
      perform private.checkout_error('insufficient_stock',
        'Some items in your cart are not available in the combined quantity requested. Please reduce the quantity.');
    end if;
    v_demand_list := v_demand_list || jsonb_build_array(jsonb_build_object(
      'productId', split_part(v_dem.key, '|', 1), 'materialId', split_part(v_dem.key, '|', 2),
      'colorId', split_part(v_dem.key, '|', 3), 'sizeId', split_part(v_dem.key, '|', 4),
      'quantity', v_dem.quantity));
  end loop;

  return jsonb_build_object(
    'items', v_items,
    'demand', v_demand_list,
    'itemCount', v_item_count,
    'subtotal', round(v_subtotal, 2),
    'savings', round(v_savings, 2),
    'merchandise', round(v_subtotal - v_savings, 2));
end;
$$;
comment on function private.price_cart(jsonb) is
  'Validates cart lines against the live catalog and prices them (single items, ready-made sets, custom sets). Raises P0001 on any problem.';

-- ── Shipping ────────────────────────────────────────────────────────────────
create function private.quote_shipping(p_method_id text, p_merchandise numeric)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_method    public.shipping_methods;
  v_threshold numeric;
  v_cost      numeric;
  v_free      boolean;
begin
  select * into v_method from public.shipping_methods sm where sm.id = p_method_id and sm.is_enabled;
  if not found then
    perform private.checkout_error('shipping_method_unavailable', 'Please choose an available delivery method.');
  end if;
  select ss.free_shipping_threshold into v_threshold from public.store_settings ss where ss.id;
  if v_threshold is null then
    perform private.checkout_error('store_not_configured', 'Checkout is not available right now.');
  end if;
  v_cost := case
    when p_merchandise <= 0 then 0
    when v_method.free_over_threshold and p_merchandise >= v_threshold then 0
    else v_method.price
  end;
  select exists (select 1 from public.shipping_methods sm where sm.is_enabled and sm.free_over_threshold) into v_free;
  return jsonb_build_object(
    'id', v_method.id, 'name', v_method.name, 'eta', v_method.eta, 'cost', v_cost,
    'amountToFreeShipping', case when v_free then greatest(0, v_threshold - p_merchandise) else 0 end);
end;
$$;

-- ── Public quote (read-only) ────────────────────────────────────────────────
create function public.quote_order(p_order jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_cart      jsonb;
  v_ship      jsonb;
  v_method_id text;
  v_merch     numeric;
begin
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    perform private.checkout_error('invalid_order', 'The order request is malformed.');
  end if;
  v_cart := private.price_cart(p_order->'lines');
  v_merch := (v_cart->>'merchandise')::numeric;
  v_method_id := coalesce(
    nullif(p_order->>'shippingMethodId', ''),
    (select sm.id from public.shipping_methods sm where sm.is_enabled order by sm.sort_order, sm.id limit 1));
  v_ship := private.quote_shipping(v_method_id, v_merch);
  return jsonb_build_object(
    'items', v_cart->'items',
    'shippingMethod', v_ship - 'amountToFreeShipping',
    'currencyCode', (select ss.currency_code from public.store_settings ss where ss.id),
    'totals', jsonb_build_object(
      'subtotal', v_cart->'subtotal',
      'savings', v_cart->'savings',
      'merchandise', v_merch,
      'shipping', v_ship->'cost',
      'total', v_merch + (v_ship->>'cost')::numeric,
      'itemCount', v_cart->'itemCount',
      'amountToFreeShipping', v_ship->'amountToFreeShipping'));
end;
$$;
comment on function public.quote_order(jsonb) is
  'Read-only: validates and prices a cart ({ lines, shippingMethodId? }) exactly as place_order will. Safe for the storefront.';

-- ── Order summary returned to the backend (no customer details) ─────────────
create function private.order_summary(p_order_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'orderId', o.id,
    'orderNumber', o.order_number,
    'createdAt', o.created_at,
    'status', o.status,
    'currencyCode', o.currency_code,
    'paymentMethod', jsonb_build_object('id', o.payment_method_id, 'name', o.payment_method_name, 'status', o.payment_status),
    'shippingMethod', jsonb_build_object('id', o.shipping_method_id, 'name', o.shipping_method_name, 'eta', o.shipping_method_eta),
    'totals', jsonb_build_object(
      'subtotal', o.subtotal, 'savings', o.savings, 'merchandise', o.merchandise_total,
      'shipping', o.shipping_total, 'total', o.total, 'itemCount', o.item_count),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'type', i.line_type, 'productId', i.product_id, 'name', i.product_name,
               'options', i.options_label, 'imageRef', i.image_ref, 'quantity', i.quantity,
               'unitPrice', i.unit_price, 'total', i.line_total) order by i.position)
      from public.order_items i where i.order_id = o.id), '[]'::jsonb))
  from public.orders o
  where o.id = p_order_id;
$$;

-- ── Order placement (backend only) ──────────────────────────────────────────
create function public.place_order(p_order jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token     uuid;
  v_existing  uuid;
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

  -- Idempotency: the same checkout token never creates a second order.
  if coalesce(p_order->>'checkoutToken', '') <> '' then
    if (p_order->>'checkoutToken') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform private.checkout_error('invalid_checkout_token', 'The checkout token is not a valid UUID.');
    end if;
    v_token := (p_order->>'checkoutToken')::uuid;
    perform pg_advisory_xact_lock(hashtextextended('flonea.checkout:' || v_token::text, 0));
    select o.id into v_existing from public.orders o where o.checkout_token = v_token;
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
    order_number, checkout_token, payment_method_id, payment_method_name,
    customer_email, customer_phone, customer_first_name, customer_last_name,
    shipping_address, shipping_apartment, shipping_city, shipping_postal_code, shipping_country,
    shipping_method_id, shipping_method_name, shipping_method_eta, notes, currency_code,
    item_count, subtotal, savings, merchandise_total, shipping_total, total)
  values (
    v_number, v_token, v_payment.id, v_payment.name,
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
  'Backend only (service_role): validates, prices and records a guest order, reserves stock and returns a summary. Payload: { checkoutToken?, customer, shippingAddress, shippingMethodId, paymentMethodId?, notes?, expectedTotal?, lines }.';

-- ── Execute privileges ──────────────────────────────────────────────────────
-- Helpers in the private (non-exposed) schema: needed by quote_order under the caller's role.
revoke all on function private.checkout_error(text, text, integer) from public;
revoke all on function private.json_int(jsonb) from public;
revoke all on function private.variant_labels(text, text, text, text) from public;
revoke all on function private.price_cart(jsonb) from public;
revoke all on function private.quote_shipping(text, numeric) from public;
revoke all on function private.order_summary(uuid) from public;
grant execute on function private.checkout_error(text, text, integer)       to anon, authenticated, service_role;
grant execute on function private.json_int(jsonb)                           to anon, authenticated, service_role;
grant execute on function private.variant_labels(text, text, text, text)    to anon, authenticated, service_role;
grant execute on function private.price_cart(jsonb)                         to anon, authenticated, service_role;
grant execute on function private.quote_shipping(text, numeric)             to anon, authenticated, service_role;
grant execute on function private.order_summary(uuid)                       to service_role;

-- Public API: quote for everyone; placing orders for the backend only.
revoke all on function public.quote_order(jsonb) from public, anon, authenticated;
grant execute on function public.quote_order(jsonb) to anon, authenticated, service_role;
revoke all on function public.place_order(jsonb) from public, anon, authenticated;
grant execute on function public.place_order(jsonb) to service_role;
