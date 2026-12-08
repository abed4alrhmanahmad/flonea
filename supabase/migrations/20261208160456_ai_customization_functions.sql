-- Surcharge, checkout validation and the guest-to-account claim.
-- ── Surcharge: trusted store settings only ──────────────────────────────────
-- Settings live in site_content('navigation').aiStudio.products.<productId>.
-- SAFE ON THE ANONYMOUS QUOTE PATH: public.site_content has a
-- `for select to anon, authenticated using (true)` policy plus a select grant,
-- so a guest quote reads this without widening RLS anywhere.
create or replace function private.customization_surcharge(p_product_id text)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select greatest(0, coalesce(
    (sc.content #>> array['aiStudio', 'products', p_product_id, 'surcharge'])::numeric, 0))
  from public.site_content sc
  where sc.section = 'navigation';
$$;

comment on function private.customization_surcharge is
  'Server-side surcharge for a product. The only trusted source of this number at checkout.';

revoke all on function private.customization_surcharge(text) from public;
grant execute on function private.customization_surcharge(text) to anon, authenticated, service_role;

-- ── Validation: ownership and state, on the ORDER path only ─────────────────
-- Called from place_order, where the VERIFIED customer id exists. Deliberately
-- NOT called from price_cart, so the anonymous quote path never reads this
-- private table and guest quoting keeps working.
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

  -- After a claim the only owner is a customer id, so this single check covers
  -- both "designed while signed in" and "designed as a guest, then claimed".
  -- An unclaimed guest design has customer_id null and is refused here.
  if v_row.customer_id is null or v_row.customer_id <> p_customer_id then
    perform private.checkout_error('customization_forbidden',
      'This personalisation belongs to another account.', p_line);
  end if;

  -- It must be for THIS product and THIS variant, so a cheap product's design
  -- cannot be moved onto an expensive one, or onto a different size.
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
  if v_row.expires_at is not null and v_row.expires_at <= now() then
    perform private.checkout_error('customization_expired',
      'This design has expired. Please personalise the item again.', p_line);
  end if;

  return v_row;
end;
$$;

comment on function private.validate_customization is
  'Checks a customization is real, owned by this customer, for this product+variant, approved, '
  'has a stored preview and is unused. Raises a checkout_error otherwise.';

revoke all on function private.validate_customization(text, text, text, text, text, uuid, integer) from public;
grant execute on function private.validate_customization(text, text, text, text, text, uuid, integer) to service_role;

-- ── Guest-to-account claim ──────────────────────────────────────────────────
-- One conditional UPDATE: every precondition lives in the WHERE clause, so
-- there is no read-then-write window for a race to open, and the row is locked
-- by the UPDATE itself. The digest is cleared on success, so the raw token
-- cannot be replayed to claim the design onto a second account.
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
     set customer_id = p_customer_id, guest_token_hash = null,
         claimed_at = now(), expires_at = null
   where c.id               = p_customization_id
     and c.customer_id      is null       -- not already owned by an account
     and c.guest_token_hash = v_digest    -- the caller really holds the token
     and c.consumed_at      is null       -- not already ordered
     and (c.expires_at is null or c.expires_at > now())
  returning * into v_row;
  if found then
    return v_row;
  end if;

  -- Idempotent retry: already claimed by THIS customer is a success, so a
  -- double-submitted sign-in does not surface an error to the buyer.
  select * into v_row from public.customizations c
   where c.id = p_customization_id and c.customer_id = p_customer_id;
  if found then
    return v_row;
  end if;

  -- Wrong token, someone else's design, already ordered and non-existent are
  -- deliberately indistinguishable, so the response cannot be used to probe
  -- for valid ids.
  raise exception 'customization_claim_failed' using errcode = 'P0001';
end;
$$;

comment on function public.claim_customization is
  'Transfers a guest design to a signed-in customer in one atomic conditional UPDATE. '
  'Clears the token digest so it cannot be replayed. Service role only.';

revoke all on function public.claim_customization(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_customization(uuid, text, uuid) to service_role;
