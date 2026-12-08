-- ============================================================================
-- Wire customizations into pricing and order creation.
-- ============================================================================
-- DESIGN NOTE - why private.price_cart keeps its signature.
--
-- An earlier draft planned to add an owner argument:
--     private.price_cart(p_lines jsonb, p_owner jsonb default '{}'::jsonb)
-- That is a STORE-BREAKING change. `create or replace` with a new argument list
-- does not replace anything: it creates a SECOND function. The original
-- price_cart(jsonb) survives, both candidates match a one-argument call, and
-- Postgres raises "function private.price_cart(jsonb) is not unique". Both
-- quote_order and place_order call it with one argument, so every quote and
-- every order would fail.
--
-- The split below removes the need for the argument entirely:
--   * price_cart        computes only the SURCHARGE, which comes from store
--                       settings and needs no private table read. It therefore
--                       keeps working on the anonymous quote path.
--   * place_order       does all OWNERSHIP, approval and single-use validation,
--                       where the verified customer id already exists.
--
-- So price_cart is replaced with the SAME signature: no drop, no grant changes,
-- no ambiguity, and quote_order needs no edit at all.
--
-- Both functions are edited in place from pg_get_functiondef rather than
-- retyped. price_cart is ~320 lines and decides every price the store charges;
-- a hand-copied version is the most likely way to break ordinary checkout.
-- Every anchor below is asserted to match EXACTLY ONCE, so this migration fails
-- loudly instead of silently half-applying.

do $mig$
declare
  v_src     text;
  v_new     text;
  v_anchors text[];
  v_repls   text[];
  v_count   integer;
  v_i       integer;
begin
  -- ══════════════════════════════════════════════════════════════════════════
  -- 1. private.price_cart(jsonb) - add the server-side surcharge
  -- ══════════════════════════════════════════════════════════════════════════
  v_src := pg_get_functiondef('private.price_cart(jsonb)'::regprocedure);
  v_new := v_src;

  v_anchors := array[
    -- (a) declarations
    'v_item_count   integer := 0;',
    -- (b) read the id once per line, and refuse it on a line type that cannot
    --     carry one: customization is a SINGLE-product feature (settings are
    --     per product id, and a design is approved against one variant).
    'v_type := v_line->>''type'';',
    -- (c) the single-item unit price
    'v_unit := v_off.price;',
    -- (d) carry the id and the charge out to place_order
    '''components'', v_components));'
  ];

  v_repls := array[
    'v_item_count   integer := 0;' || E'\n' ||
    '  v_cust_id      text;' || E'\n' ||
    '  v_surcharge    numeric := 0;',

    'v_type := v_line->>''type'';' || E'\n' ||
    '    v_cust_id := nullif(v_line->>''customizationId'', '''');' || E'\n' ||
    '    v_surcharge := 0;' || E'\n' ||
    '    if v_cust_id is not null and v_type <> ''product'' then' || E'\n' ||
    '      perform private.checkout_error(''customization_not_supported'',' || E'\n' ||
    '        ''Personalisation is only available on single items.'', v_idx);' || E'\n' ||
    '    end if;',

    'v_unit := v_off.price;' || E'\n' ||
    '        if v_cust_id is not null then' || E'\n' ||
    '          -- The surcharge is read from store settings, never from the' || E'\n' ||
    '          -- browser. site_content is readable by anon, so this works on' || E'\n' ||
    '          -- the guest quote path too.' || E'\n' ||
    '          v_surcharge := private.customization_surcharge(v_product.id);' || E'\n' ||
    '          v_unit := v_unit + v_surcharge;' || E'\n' ||
    '        end if;',

    '''customizationId'', v_cust_id,' || E'\n' ||
    '      ''customizationSurcharge'', v_surcharge,' || E'\n' ||
    '      ''components'', v_components));'
  ];

  for v_i in 1 .. array_length(v_anchors, 1) loop
    v_count := (length(v_new) - length(replace(v_new, v_anchors[v_i], '')))
               / length(v_anchors[v_i]);
    if v_count <> 1 then
      raise exception 'price_cart edit %: anchor matched % times, expected exactly 1. Anchor: %',
        v_i, v_count, v_anchors[v_i];
    end if;
    v_new := replace(v_new, v_anchors[v_i], v_repls[v_i]);
  end loop;

  execute v_new;
  raise notice 'private.price_cart(jsonb) replaced (same signature, ACL preserved).';

  -- ══════════════════════════════════════════════════════════════════════════
  -- 2. public.place_order(jsonb) - validate ownership, persist, consume
  -- ══════════════════════════════════════════════════════════════════════════
  v_src := pg_get_functiondef('public.place_order(jsonb)'::regprocedure);
  v_new := v_src;

  v_anchors := array[
    -- (a) validate BEFORE inserting the line
    'insert into public.order_items (',
    -- (b) persist the link
    'compare_at_unit_price, line_total)',
    '(v_item->>''lineTotal'')::numeric)',
    -- (c) consume after every line is inserted
    'from jsonb_array_elements(v_item->''components'') c;' || E'\n' || '  end loop;'
  ];

  v_repls := array[
    -- Ownership, approval, variant match and single-use are all checked here,
    -- against the VERIFIED customer id (v_customer), which the API takes from
    -- the session. place_order is granted to service_role only.
    'if nullif(v_item->>''customizationId'', '''') is not null then' || E'\n' ||
    '      perform private.validate_customization(' || E'\n' ||
    '        v_item->>''customizationId'', v_item->>''productId'',' || E'\n' ||
    '        v_item->>''materialId'', v_item->>''colorId'', v_item->>''sizeId'',' || E'\n' ||
    '        v_customer, (v_item->>''position'')::integer + 1);' || E'\n' ||
    '    end if;' || E'\n' ||
    '    insert into public.order_items (',

    'compare_at_unit_price, line_total, customization_id)',

    '(v_item->>''lineTotal'')::numeric, nullif(v_item->>''customizationId'', '''')::uuid)',

    'from jsonb_array_elements(v_item->''components'') c;' || E'\n' ||
    '  end loop;' || E'\n' || E'\n' ||
    '  -- Mark each design used so it cannot be attached to a second order. This' || E'\n' ||
    '  -- is the same transaction as the order, its items and the stock' || E'\n' ||
    '  -- reservation: either all of it commits or none of it does. Under a' || E'\n' ||
    '  -- concurrent replay the partial unique index on order_items makes the' || E'\n' ||
    '  -- second insert fail and rolls that whole transaction back.' || E'\n' ||
    '  update public.customizations c' || E'\n' ||
    '     set consumed_at = now()' || E'\n' ||
    '   where c.id in (select oi.customization_id' || E'\n' ||
    '                    from public.order_items oi' || E'\n' ||
    '                   where oi.order_id = v_order_id' || E'\n' ||
    '                     and oi.customization_id is not null);'
  ];

  for v_i in 1 .. array_length(v_anchors, 1) loop
    v_count := (length(v_new) - length(replace(v_new, v_anchors[v_i], '')))
               / length(v_anchors[v_i]);
    if v_count <> 1 then
      raise exception 'place_order edit %: anchor matched % times, expected exactly 1. Anchor: %',
        v_i, v_count, v_anchors[v_i];
    end if;
    v_new := replace(v_new, v_anchors[v_i], v_repls[v_i]);
  end loop;

  execute v_new;
  raise notice 'public.place_order(jsonb) replaced (same signature, ACL preserved).';
end
$mig$;

-- ── Post-conditions: fail the migration if anything is not as intended ──────
do $check$
begin
  -- price_cart must still be a SINGLE function with ONE argument, or quote_order
  -- and place_order would hit "is not unique" on their one-argument calls.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname = 'price_cart') <> 1 then
    raise exception 'price_cart is overloaded - checkout would break';
  end if;
  if (select pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname = 'price_cart') <> 1 then
    raise exception 'price_cart no longer takes exactly one argument';
  end if;
  -- anon must keep EXECUTE on the quote path.
  if not has_function_privilege('anon', 'private.price_cart(jsonb)', 'execute') then
    raise exception 'anon lost execute on price_cart - guest quoting would break';
  end if;
  if not has_function_privilege('anon', 'public.quote_order(jsonb)', 'execute') then
    raise exception 'anon lost execute on quote_order';
  end if;
  -- place_order must stay service-role only.
  if has_function_privilege('anon', 'public.place_order(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.place_order(jsonb)', 'execute') then
    raise exception 'place_order became callable by a browser role';
  end if;
  raise notice 'post-conditions OK: price_cart(jsonb) unique, anon can quote, place_order service-role only.';
end
$check$;
