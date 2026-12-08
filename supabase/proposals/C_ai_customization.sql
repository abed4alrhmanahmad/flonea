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
-- PROPOSAL C (v4) — persist AI customizations with orders.        NOT APPLIED.
-- Target: the STAGING Supabase project only. Never production.
-- ============================================================================
-- Ships in the SAME transaction as C2_ai_customization_checkout.sql, or not at
-- all: without C2 a customized line would price without its surcharge.
--
-- v4 changes (found by re-reviewing v3 against the real schema on disk):
--
--  1. DEFECT FIXED — the v3 owner CHECK made deleting a customer impossible.
--     v3 had:  customer_id references auth.users on delete set null
--              check ((customer_id is not null) <> (guest_token_hash is not null))
--     Deleting an auth user fires an UPDATE on this row setting customer_id to
--     null. The CHECK is re-evaluated on that UPDATE, both sides become null,
--     the constraint fails and THE USER DELETION IS ABORTED. v4 weakens the
--     invariant to "never BOTH owners", which is the part that actually matters
--     for security, and lets an orphaned row survive exactly like
--     order_items.product_id already survives a product deletion.
--
--  2. Guest-to-account CLAIM lifecycle added (public.claim_customization),
--     because ordering requires a signed-in customer: verified in
--     backend/src/services/checkoutService.js, which throws auth_required when
--     there is no session. A guest can design but must sign in to buy, so
--     ownership has to transfer.
--
--  3. claimed_at recorded for audit.
--
-- Carried over from v3: the guest token is stored only as a SHA-256 digest, and
-- preview_path is constrained to a key inside the private bucket.
-- ============================================================================

begin;

-- ── 1. The approved design ──────────────────────────────────────────────────
create table if not exists public.customizations (
  id              uuid primary key default gen_random_uuid(),
  -- Matches order_items: the record survives a product deletion (id goes null,
  -- the name is kept) instead of blocking the admin from deleting the product.
  -- VERIFIED: order_items_product_id_fkey is ON DELETE SET NULL.
  product_id      text references public.products (id) on delete set null,
  product_name    text not null,

  -- Ownership is a signed-in customer OR an opaque guest token, and after a
  -- claim it is the customer. The raw guest token is NEVER stored: only its
  -- SHA-256 hex digest, so a database leak cannot be replayed as an identity.
  -- sha256() is built into Postgres 17 (VERIFIED) - no extension needed.
  customer_id       uuid references auth.users (id) on delete set null,
  guest_token_hash  text,
  claimed_at        timestamptz,

  -- SECURITY INVARIANT: never two owners at once. A row must not be reachable
  -- by both a signed-in customer and anyone holding a guest token.
  -- Deliberately NOT an XOR: see v4 note 1. A row with neither owner is
  -- unusable (validate_customization matches no one) and is kept only so that
  -- an existing order's history survives the customer being deleted.
  constraint customizations_single_owner check (
    not (customer_id is not null and guest_token_hash is not null)
  ),
  constraint customizations_guest_hash_shape check (
    guest_token_hash is null or guest_token_hash ~ '^[0-9a-f]{64}$'
  ),
  -- A claim must leave a customer behind.
  constraint customizations_claim_consistent check (
    claimed_at is null or customer_id is not null
  ),

  -- The variant the design was approved against. Checkout refuses to attach a
  -- customization to any other variant.
  material_id     text,
  color_id        text,
  size_id         text,

  spec            jsonb not null,
  summary         text  not null default '',
  transcript      jsonb not null default '[]'::jsonb,
  revisions_used  smallint not null default 0 check (revisions_used >= 0),

  -- Storage keys, never public URLs and never base64 image data.
  original_ref    text not null default '',   -- catalog image key/path, untouched
  preview_path    text not null,              -- key inside the PRIVATE previews bucket
  constraint customizations_preview_prefix check (
    preview_path like 'customizations/%'
    and preview_path not like '%..%'       -- no traversal out of the prefix
    and preview_path not like '%//%'
    and preview_path !~ '^[a-z]+://'       -- a key, never a URL (so never a public one)
  ),

  -- Recorded for provenance only. Checkout recomputes the charge server-side.
  surcharge       numeric(10, 2) not null default 0 check (surcharge >= 0),
  provider        text not null default '',
  model           text not null default '',

  created_at      timestamptz not null default now(),
  approved_at     timestamptz,
  consumed_at     timestamptz
);

comment on table public.customizations is
  'Approved AI customizations. The spec - not the generated image - is what production is made from. '
  'surcharge here is a record of what was quoted; price_cart recomputes the charged amount.';

create index if not exists customizations_product_idx  on public.customizations (product_id);
create index if not exists customizations_customer_idx on public.customizations (customer_id) where customer_id is not null;
create index if not exists customizations_guest_idx    on public.customizations (guest_token_hash) where guest_token_hash is not null;

-- ── 2. Link from the order line (nullable: existing orders stay valid) ──────
alter table public.order_items
  add column if not exists customization_id uuid references public.customizations (id) on delete restrict;

create index if not exists order_items_customization_idx
  on public.order_items (customization_id) where customization_id is not null;

-- One approved design may be attached to at most ONE order line. Without this a
-- replayed checkout could bill the same design onto two orders.
create unique index if not exists order_items_customization_unique
  on public.order_items (customization_id) where customization_id is not null;

-- ── 3. Guest-to-account claim ───────────────────────────────────────────────
-- Called by the API (service role) right after a guest signs in, with the raw
-- token the browser has held since the design was created.
--
-- The whole transfer is ONE conditional UPDATE: every precondition lives in the
-- WHERE clause, so there is no read-then-write window for a race to open. The
-- row is locked by the UPDATE itself.
--
-- Replay: the digest is cleared on success, so the raw token matches nothing
-- afterwards and cannot be used to claim the design onto a second account.
create or replace function public.claim_customization(
  p_customization_id uuid,
  p_guest_token      text,
  p_customer_id      uuid
) returns public.customizations
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_row    public.customizations;
  v_digest text;
begin
  if p_customer_id is null then
    raise exception 'claim_customization requires a customer id' using errcode = '22023';
  end if;
  if coalesce(p_guest_token, '') = '' then
    raise exception 'claim_customization requires a guest token' using errcode = '22023';
  end if;
  v_digest := encode(sha256(p_guest_token::bytea), 'hex');

  update public.customizations c
     set customer_id      = p_customer_id,
         guest_token_hash = null,
         claimed_at       = now()
   where c.id               = p_customization_id
     and c.customer_id      is null          -- not already owned by an account
     and c.guest_token_hash = v_digest       -- the caller really holds the token
     and c.consumed_at      is null          -- not already ordered
  returning * into v_row;

  if found then
    return v_row;
  end if;

  -- Idempotent retry: already claimed by THIS customer is a success, so a
  -- double-submitted sign-in does not surface an error to the buyer.
  select * into v_row
    from public.customizations c
   where c.id = p_customization_id and c.customer_id = p_customer_id;
  if found then
    return v_row;
  end if;

  -- Everything else is indistinguishable on purpose: wrong token, someone
  -- else's design, already ordered and non-existent all look the same, so the
  -- response cannot be used to probe for valid ids.
  raise exception 'customization_claim_failed' using errcode = 'P0001';
end;
$$;

comment on function public.claim_customization is
  'Transfers a guest design to a signed-in customer in one atomic conditional UPDATE. '
  'Clears the token digest so it cannot be replayed. Service role only.';

-- ── 4. RLS ──────────────────────────────────────────────────────────────────
-- Mirrors the existing orders policies. Writes are service-role only (the API),
-- exactly like order creation today: there is no client insert path at all.
alter table public.customizations enable row level security;

drop policy if exists "Admins can read customizations" on public.customizations;
create policy "Admins can read customizations"
  on public.customizations for select
  to authenticated
  using ((select private.is_admin()));

drop policy if exists "Customers can read their own customizations" on public.customizations;
create policy "Customers can read their own customizations"
  on public.customizations for select
  to authenticated
  using (customer_id is not null and customer_id = (select auth.uid()));

-- Deliberately NO policy for `anon`. A guest's design is read back through the
-- API using the service role after the guest token has been verified, so the
-- token never becomes a database-level credential.
revoke all on public.customizations from anon, authenticated;
grant select on public.customizations to authenticated;

-- The claim runs only from the API's service-role client, like place_order.
-- VERIFIED: public.place_order is granted to postgres + service_role only.
revoke all on function public.claim_customization(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_customization(uuid, text, uuid) to service_role;

commit;

-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- begin;
--   drop function if exists public.claim_customization(uuid, text, uuid);
--   drop index if exists public.order_items_customization_unique;
--   drop index if exists public.order_items_customization_idx;
--   alter table public.order_items drop column if exists customization_id;
--   drop table if exists public.customizations;   -- fails if rows are referenced
-- commit;

-- ============================================================================
-- VALIDATION STATUS
-- ============================================================================
--  NOT parsed by Postgres. NOT applied anywhere. No local database exists and
--  no staging project has been verified yet.
--
--  Verified against the real schema (read-only, on disk + catalog reads):
--    - order_items_product_id_fkey is ON DELETE SET NULL  -> the pattern copied here
--    - order_items_order_id_fkey   is ON DELETE CASCADE   -> deleting an order
--      releases its lines, so admin "delete order" keeps working
--    - pg_catalog.sha256() exists on PostgreSQL 17.11     -> no extension
--    - order_items has NO customization_id today          -> this migration is needed
--    - service_role has rolbypassrls = true               -> claim/validate run unrestricted
--
--  Open question: approved_at is now nullable (a design exists before it is
--  approved). C2's validator rejects a null approved_at at checkout.
-- ============================================================================
