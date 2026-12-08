-- ############################################################################
-- SUPERSEDED - DO NOT APPLY THIS FILE.
-- ############################################################################
-- This is a historical DESIGN PROPOSAL, kept only for the rationale it records.
-- The feature SHIPPED on 2026-12-08 as these applied migrations:
--     supabase/migrations/20261208160414_ai_customizations.sql
--     supabase/migrations/20261208160430_ai_customizations_privileges.sql
--     supabase/migrations/20261208160456_ai_customization_functions.sql
--     supabase/migrations/20261208160529_checkout_customizations.sql
--     supabase/migrations/20261208161914_customization_expiry_sweep.sql
-- Those files, not this one, are the source of truth.
--
-- WHAT SHIPPED DIFFERENTLY, and why it matters:
--   * private.price_cart KEPT its original one-argument signature. The PART 3
--     plan below - drop it and recreate it as
--     price_cart(p_lines jsonb, p_owner jsonb default '{}') - was NOT carried
--     out. Following it now would create a SECOND price_cart, both candidates
--     would match the one-argument calls in quote_order and place_order, and
--     Postgres would raise "function private.price_cart(jsonb) is not unique",
--     breaking EVERY quote and EVERY order in the store.
--   * Instead the work was split: price_cart only adds the surcharge (read from
--     store settings, so the anonymous quote path needs no private table), and
--     place_order does all ownership, approval, variant, expiry and single-use
--     validation, where the verified customer id already exists.
--   * The guest-to-account claim, 30-day expiry and the Storage-aware expiry
--     sweep all shipped; the sweep uses a CTE, because `return query delete`
--     silently swept nothing.
--
-- The lines below still say "NOT APPLIED" and refer to a separate staging
-- project. Both are now historical: no staging project was ever created, and
-- the schema was applied to the development project in use.
-- ############################################################################

-- ============================================================================
-- PROPOSAL C2 (v3) — checkout integration for AI customizations.  NOT APPLIED.
-- Target: the STAGING Supabase project only. Never production.
-- Ships in the SAME transaction as C_ai_customization.sql, or not at all.
-- ============================================================================
-- v3 fixes FINDING A, which was a store-breaking defect in v2.
--
--   v2 said: "add an owner argument with a default so existing callers still
--             work:  private.price_cart(p_lines jsonb, p_owner jsonb default '{}')"
--
--   That is WRONG. `create or replace` with a new argument list does not
--   replace anything - it creates a SECOND function. The original
--   private.price_cart(p_lines jsonb) survives, both candidates match a
--   one-argument call, and Postgres raises
--       ERROR: function private.price_cart(jsonb) is not unique
--   Both public.quote_order and public.place_order call it with one argument
--   (VERIFIED: 20261113210857_create_checkout_functions.sql:439 and
--   20261118193221_customer_accounts.sql:203), so EVERY quote and EVERY order
--   in the store would fail. Applying v2 blind would have taken checkout down.
--
--   v3: drop the one-argument function and recreate it with the new signature
--   inside one transaction, then reissue the grants explicitly - dropping a
--   function also drops its ACL, which v2 never mentioned.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- EXACT BEFORE / AFTER
-- ─────────────────────────────────────────────────────────────────────────────
-- BEFORE (live today):
--   private.price_cart(p_lines jsonb) returns jsonb
--     language plpgsql  STABLE  SECURITY INVOKER  set search_path = ''
--   ACL: postgres=X/postgres, anon=X/postgres, authenticated=X/postgres,
--        service_role=X/postgres
--   (from 20261113210857_create_checkout_functions.sql:699,705:
--     revoke all on function private.price_cart(jsonb) from public;
--     grant execute on function private.price_cart(jsonb)
--       to anon, authenticated, service_role;)
--
-- AFTER:
--   private.price_cart(p_lines jsonb, p_owner jsonb default '{}'::jsonb) returns jsonb
--     language plpgsql  STABLE  SECURITY INVOKER  set search_path = ''
--   ACL: identical set of grantees, reissued against the NEW signature:
--     revoke all on function private.price_cart(jsonb, jsonb) from public;
--     grant execute on function private.price_cart(jsonb, jsonb)
--       to anon, authenticated, service_role;
--
--   Volatility, security mode and search_path are deliberately UNCHANGED.
--   anon keeps execute, so the anonymous quote path keeps working.
--
-- Why a default argument is still correct once the old function is gone:
-- quote_order's existing one-argument call resolves unambiguously to the new
-- function with p_owner = '{}'::jsonb, which means "do not check ownership".
-- quote_order therefore needs NO edit at all.
--
-- Dependency note (VERIFIED): plpgsql function bodies are opaque strings to the
-- dependency tracker, so quote_order and place_order do NOT create a pg_depend
-- entry on price_cart. `drop function` succeeds without CASCADE and without
-- touching them. The reverse is also true: nothing warns you if the signature
-- stops matching, which is exactly how the v2 defect would have reached users.
--
-- Locking note: the drop takes a brief ACCESS EXCLUSIVE lock on the function.
-- Concurrent checkouts during the sub-second transaction queue behind it.
-- Apply at a quiet moment.
-- ============================================================================

begin;

-- ════════════════════════════════════════════════════════════════════════════
-- PART 1 — validate a customization for one cart line
-- ════════════════════════════════════════════════════════════════════════════
-- STABLE, because price_cart is STABLE and this only reads. (v2 left the
-- volatility unset, which defaults to VOLATILE - wrong for a read-only helper
-- called from a stable function.)
--
-- Ownership: a signed-in buyer must own the row. The guest path is NOT accepted
-- here, because ordering requires a signed-in customer (checkoutService.js
-- throws auth_required without a session). A guest design must first be claimed
-- with public.claim_customization in proposal C.
create or replace function private.validate_customization(
  p_customization_id text,
  p_product_id       text,
  p_material         text,
  p_color            text,
  p_size             text,
  p_customer_id      uuid,
  p_line             integer
) returns public.customizations
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_row public.customizations;
begin
  if p_customer_id is null then
    perform private.checkout_error('customization_requires_account',
      'Please sign in to order a personalised item.', p_line);
  end if;
  if p_customization_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    perform private.checkout_error('customization_invalid',
      'This personalisation could not be read.', p_line);
  end if;

  select * into v_row from public.customizations c where c.id = p_customization_id::uuid;
  if not found then
    perform private.checkout_error('customization_not_found',
      'This personalisation is no longer available.', p_line);
  end if;

  -- Ownership. After a claim the only owner is a customer id, so this single
  -- check covers both "designed while signed in" and "designed as a guest,
  -- then claimed". An unclaimed guest design has customer_id null and is
  -- refused here, which is the intended outcome.
  if v_row.customer_id is null or v_row.customer_id <> p_customer_id then
    perform private.checkout_error('customization_forbidden',
      'This personalisation belongs to another account.', p_line);
  end if;

  -- It must be for THIS product and THIS variant: otherwise a cheap product's
  -- design could be moved onto an expensive one, or onto a different size.
  if v_row.product_id is distinct from p_product_id then
    perform private.checkout_error('customization_product_mismatch',
      'This personalisation is for a different product.', p_line);
  end if;
  if coalesce(v_row.material_id, p_material) <> p_material
     or coalesce(v_row.color_id, p_color) <> p_color
     or coalesce(v_row.size_id, p_size) <> p_size then
    perform private.checkout_error('customization_variant_mismatch',
      'This personalisation is for a different option.', p_line);
  end if;

  if v_row.approved_at is null then
    perform private.checkout_error('customization_not_approved',
      'Please approve your design before checking out.', p_line);
  end if;
  if coalesce(v_row.preview_path, '') = '' then
    perform private.checkout_error('customization_no_preview',
      'This design has no saved preview.', p_line);
  end if;
  if v_row.consumed_at is not null then
    perform private.checkout_error('customization_already_ordered',
      'This design has already been ordered.', p_line);
  end if;

  return v_row;
end;
$$;

comment on function private.validate_customization is
  'Checks a customization is real, owned by this customer, for this product+variant, approved, '
  'has a stored preview and is unused. Raises a checkout_error otherwise.';

-- ════════════════════════════════════════════════════════════════════════════
-- PART 2 — the surcharge, read from trusted store settings only
-- ════════════════════════════════════════════════════════════════════════════
-- Settings live in site_content('navigation').aiStudio.products.<productId>.
-- The browser never supplies a surcharge, and the value stored on the
-- customization row is treated as a historical record, not as an input.
--
-- SAFE ON THE ANONYMOUS PATH (VERIFIED, and this is the trap v2 fell into with
-- the customizations table): public.site_content has
--   `create policy "Site content is public" ... for select to anon, authenticated using (true)`
-- plus `grant select on table public.site_content to anon, authenticated`
-- (20261113205931_create_store_configuration.sql:128-129,144). A guest quote
-- therefore reads the surcharge without any RLS widening.
create or replace function private.customization_surcharge(p_product_id text)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select greatest(0, coalesce(
    (sc.content #>> array['aiStudio', 'products', p_product_id, 'surcharge'])::numeric,
    0))
  from public.site_content sc
  where sc.section = 'navigation';
$$;

comment on function private.customization_surcharge is
  'Server-side surcharge for a product. The only trusted source of this number at checkout.';

revoke all on function private.validate_customization(text, text, text, text, text, uuid, integer) from public;
grant execute on function private.validate_customization(text, text, text, text, text, uuid, integer)
  to anon, authenticated, service_role;
revoke all on function private.customization_surcharge(text) from public;
grant execute on function private.customization_surcharge(text)
  to anon, authenticated, service_role;

commit;

-- ============================================================================
-- PART 3 — replacing private.price_cart  (the Finding A fix)
-- ============================================================================
-- This file deliberately does NOT inline a rewritten price_cart. The function
-- is ~320 lines and is the authority on every price the store charges; pasting
-- a hand-retyped copy here would be the single most likely way to break
-- ordinary checkout. Generate it instead, on STAGING, and review the diff:
--
--   1.  select pg_get_functiondef('private.price_cart(jsonb)'::regprocedure);
--   2.  Save it, apply the four edits below, keep everything else byte-identical.
--   3.  Review `diff` of the two files. Nothing outside the four edits may move.
--   4.  Apply as ONE transaction:
--
--         begin;
--           drop function private.price_cart(jsonb);
--           -- paste the edited definition, now with the two-argument signature
--           create function private.price_cart(p_lines jsonb,
--                                              p_owner jsonb default '{}'::jsonb)
--           ...
--           revoke all on function private.price_cart(jsonb, jsonb) from public;
--           grant execute on function private.price_cart(jsonb, jsonb)
--             to anon, authenticated, service_role;
--         commit;
--
--   5.  Smoke-test an ordinary (non-customized) guest quote BEFORE anything
--       else. If that fails, roll back and stop.
--
-- ── EDIT 1 — signature ──────────────────────────────────────────────────────
--   -  create function private.price_cart(p_lines jsonb)
--   +  create function private.price_cart(p_lines jsonb,
--   +                                     p_owner jsonb default '{}'::jsonb)
--
-- ── EDIT 2 — declarations (add to the existing DECLARE block) ───────────────
--   +  v_cust      public.customizations;
--   +  v_cust_id   text;
--   +  v_surcharge numeric := 0;
--
-- ── EDIT 3 — reject a customization on a line type that cannot carry one ────
-- Customization is a SINGLE-product feature: the admin settings are per product
-- id, and the design is approved against one material/colour/size. Sets and
-- custom sets must refuse it rather than silently ignore it.
-- ANCHOR - immediately after `v_type := v_line->>'type';` (line ~124):
--   +  if (v_line ? 'customizationId') and nullif(v_line->>'customizationId','') is not null
--   +     and v_type <> 'product' then
--   +    perform private.checkout_error('customization_not_supported',
--   +      'Personalisation is only available on single items.', v_idx);
--   +  end if;
--
-- ── EDIT 4 — price the surcharge, inside the `if v_type = 'product' then` branch
-- ANCHOR - the single-item branch currently reads (lines 153-162):
--         select o.price, o.stock into v_off
--         from public.product_variant_offers o
--         where o.product_id = v_product.id and o.material_id = v_m ...
--         if not found then
--           perform private.checkout_error('variant_unavailable', ...);
--         end if;
--         v_unit := v_off.price;
--
-- REPLACE the single line `v_unit := v_off.price;` with:
--   +  v_cust_id   := nullif(v_line->>'customizationId', '');
--   +  v_surcharge := 0;
--   +  if v_cust_id is not null then
--   +    -- Surcharge first: it comes from store settings, needs no private
--   +    -- table read, and therefore works on the anonymous QUOTE path too.
--   +    v_surcharge := private.customization_surcharge(v_product.id);
--   +    -- Ownership is verified only when an owner is supplied. place_order
--   +    -- supplies it; quote_order does not, so a guest can still price a
--   +    -- cart. No money moves at quote.
--   +    if nullif(p_owner->>'customerId', '') is not null then
--   +      v_cust := private.validate_customization(
--   +        v_cust_id, v_product.id, v_m, v_c, v_s,
--   +        (p_owner->>'customerId')::uuid, v_idx);
--   +    end if;
--   +  end if;
--      v_unit := v_off.price + v_surcharge;
--
-- ── EDIT 5 — carry the id and the charge out to the caller ──────────────────
-- ANCHOR - the item object, which currently ends (lines 354-355):
--         'maxQuantity', least(v_line_stock, c_max_line_qty),
--         'components', v_components));
-- Add two keys before 'components':
--   +      'customizationId', v_cust_id,
--   +      'customizationSurcharge', v_surcharge,
--
-- ── VERIFIED non-changes, each checked against the real body ────────────────
-- * compare-at / savings: v_compare is set to null at the top of every line
--   (line 133) and is only ever assigned in the SET branches (lines 192-240) -
--   never for a single product. So for a customizable line
--   coalesce(v_compare, v_unit) = v_unit, and adding the surcharge to v_unit
--   alone keeps subtotal, savings and merchandise all correct. No edit needed.
--   (If customization is ever extended to sets, the surcharge must be added to
--   v_compare as well, or the surcharge would be reported as a discount.)
-- * stock: demand is aggregated per VARIANT (v_demand, line 166), so two
--   different designs of one variant correctly reserve two units. No edit.
-- * line identity: price_cart emits one item per cart line and the frontend
--   already separates lines by customization id (frontend/src/lib/pricing.js
--   getLineId), so two designs of one variant arrive as two lines and stay two
--   order items. No edit.
-- * quote_order: NO EDIT. Its one-argument call resolves to p_owner = '{}'.
--
-- ── 3b. public.place_order(p_order jsonb) ───────────────────────────────────
-- Current definition: 20261118193221_customer_accounts.sql:63
--
-- 1) Pass the VERIFIED owner through when pricing. v_customer is already taken
--    from the session by the API (checkoutService.js replaces any customerId in
--    the body) and place_order is executable by service_role only.
--    ANCHOR (line 203):  v_cart := private.price_cart(p_order->'lines');
--    BECOMES:
--        v_cart := private.price_cart(
--          p_order->'lines',
--          jsonb_build_object('customerId', v_customer));
--
-- 2) In the order_items INSERT (line 233), add the column and value:
--        ..., line_total, customization_id)
--        values (..., (v_item->>'lineTotal')::numeric,
--                     nullif(v_item->>'customizationId','')::uuid)
--
-- 3) Immediately after the items loop, mark each design used so it cannot be
--    attached to a second order:
--        update public.customizations c
--           set consumed_at = now()
--         where c.id in (select oi.customization_id
--                          from public.order_items oi
--                         where oi.order_id = v_order_id
--                           and oi.customization_id is not null);
--
--    Atomicity: place_order is one plpgsql function, so this runs in the same
--    transaction as the order, its items and the stock reservation. Either all
--    of it commits or none of it does - there is no state where an order exists
--    with an unconsumed design, or a consumed design with no order.
--    Under a concurrent replay the partial unique index in C makes the second
--    insert fail and rolls that whole transaction back.
--
-- NOTE: place_order is STILL SECURITY INVOKER (VERIFIED) and still granted to
-- postgres + service_role only. Ownership validation is safe there because the
-- service role has rolbypassrls = true (VERIFIED), so it sees every
-- customizations row regardless of the RLS policies in C.
--
-- ============================================================================
-- VALIDATION STATUS
-- ============================================================================
--  NOT parsed by Postgres. NOT applied. No staging project verified yet.
--  PART 3 is a procedure to follow on staging, not runnable SQL.
--
--  ALTERNATIVE worth considering before doing any of PART 3: instead of
--  changing the signature at all, place_order could publish the owner with
--      perform set_config('flonea.customization_owner', v_customer::text, true);
--  and price_cart could read current_setting('flonea.customization_owner', true).
--  The third argument makes it transaction-local, so it cannot leak between
--  requests, and anon never sets it (so the quote path behaves exactly as with
--  p_owner = '{}'). That removes the drop/recreate, the grant reissue and the
--  whole ambiguity class - i.e. all of Finding A - at the cost of passing the
--  owner less explicitly. Recommended if the drop makes you uncomfortable.
-- ============================================================================
