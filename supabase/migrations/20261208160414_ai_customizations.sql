-- ============================================================================
-- AI customizations: persist an approved AI design and attach it to one order.
-- ============================================================================
-- Ownership is an opaque guest token digest until the buyer signs in, then a
-- customer id. Ordering already requires a signed-in customer (see
-- backend/src/services/checkoutService.js), so a guest design is transferred by
-- public.claim_customization before it can be bought.

create table if not exists public.customizations (
  id              uuid primary key default gen_random_uuid(),
  -- Matches order_items: the record survives a product deletion (id goes null,
  -- the name is kept) instead of blocking the admin from deleting the product.
  product_id      text references public.products (id) on delete set null,
  product_name    text not null,

  -- The raw guest token is NEVER stored, only its SHA-256 hex digest, so a
  -- database leak cannot be replayed as a guest identity. sha256() is built
  -- into Postgres 17 - no extension required.
  customer_id       uuid references auth.users (id) on delete set null,
  guest_token_hash  text,
  claimed_at        timestamptz,
  expires_at        timestamptz,

  -- SECURITY INVARIANT: never two owners at once. Deliberately NOT an XOR:
  -- deleting an auth user sets customer_id to null, an XOR would be re-checked
  -- on that UPDATE and would abort the account deletion. A row with neither
  -- owner is unusable (validate_customization matches nobody) and is kept only
  -- so an existing order's history survives, exactly as order_items.product_id
  -- already survives a product deletion.
  constraint customizations_single_owner check (
    not (customer_id is not null and guest_token_hash is not null)
  ),
  constraint customizations_guest_hash_shape check (
    guest_token_hash is null or guest_token_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint customizations_claim_consistent check (
    claimed_at is null or customer_id is not null
  ),

  -- The variant the design was approved against. Checkout refuses to attach a
  -- customization to any other variant.
  material_id     text,
  color_id        text,
  size_id         text,

  spec            jsonb not null default '{}'::jsonb,
  summary         text  not null default '',
  transcript      jsonb not null default '[]'::jsonb,
  revisions_used  smallint not null default 0 check (revisions_used >= 0),

  -- Storage keys, never public URLs and never base64 image data.
  original_ref    text not null default '',
  preview_path    text not null default '',
  constraint customizations_preview_prefix check (
    preview_path = ''
    or (preview_path like 'customizations/%'
        and preview_path not like '%..%'          -- no traversal out of the prefix
        and preview_path not like '%//%'
        and preview_path !~ '^[a-z]+://')         -- a key, never a (public) URL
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
  'surcharge here records what was quoted; price_cart recomputes the charged amount.';

comment on column public.customizations.expires_at is
  'Unclaimed guest designs expire (30 days). Null once claimed or ordered: those are kept forever.';

create index if not exists customizations_product_idx  on public.customizations (product_id);
create index if not exists customizations_customer_idx on public.customizations (customer_id) where customer_id is not null;
create index if not exists customizations_guest_idx    on public.customizations (guest_token_hash) where guest_token_hash is not null;
create index if not exists customizations_expiry_idx   on public.customizations (expires_at) where expires_at is not null;

-- ── Link from the order line (nullable: existing orders stay valid) ─────────
alter table public.order_items
  add column if not exists customization_id uuid references public.customizations (id) on delete restrict;

create index if not exists order_items_customization_idx
  on public.order_items (customization_id) where customization_id is not null;

-- One design may be attached to at most ONE order line. This is what makes
-- concurrent double-use impossible: the second insert fails and rolls back.
create unique index if not exists order_items_customization_unique
  on public.order_items (customization_id) where customization_id is not null;

-- ── RLS: mirrors the existing orders policies ───────────────────────────────
alter table public.customizations enable row level security;

drop policy if exists "Admins can read customizations" on public.customizations;
create policy "Admins can read customizations"
  on public.customizations for select to authenticated
  using ((select private.is_admin()));

drop policy if exists "Customers can read their own customizations" on public.customizations;
create policy "Customers can read their own customizations"
  on public.customizations for select to authenticated
  using (customer_id is not null and customer_id = (select auth.uid()));

-- Deliberately NO policy for anon: a guest's design is read back through the API
-- with the service role after the token has been verified, so the token never
-- becomes a database-level credential.
