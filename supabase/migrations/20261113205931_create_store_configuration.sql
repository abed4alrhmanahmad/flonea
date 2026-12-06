-- ============================================================================
-- FLONEA migration 3/7: store configuration
--
-- * store_settings      singleton row (Admin → Settings: identity, contact, social,
--                       display currency, free-shipping threshold, low-stock
--                       threshold, checkout countries).
-- * shipping_methods    delivery methods offered at checkout (Admin → Settings).
-- * payment_methods     configurable payment methods. Cash on Delivery is the only
--                       method available today. No card numbers or payment
--                       credentials are ever stored in this database.
-- * set_builder_roles   Build a Set step hints and quantity limits (Admin → Build a Set).
-- * site_content        editable storefront copy per section (Admin → Content), stored
--                       as JSON exactly as the frontend edits it.
-- Reads: public (disabled shipping/payment methods are visible to admins only).
-- Writes: admins only (RLS) or the service role. Creates objects only.
-- ============================================================================

create table public.store_settings (
  id                      boolean primary key default true check (id),
  store_name              text not null default 'FLONEA' check (char_length(btrim(store_name)) between 1 and 60),
  logo_url                text not null default '' check (char_length(logo_url) <= 1000),
  contact_email           text not null default ''
                            check (contact_email = '' or (char_length(contact_email) <= 160 and contact_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$')),
  contact_phone           text not null default '' check (char_length(contact_phone) <= 40),
  contact_hours           text not null default '' check (char_length(contact_hours) <= 160),
  social_instagram        text not null default '' check (social_instagram = '' or (char_length(social_instagram) <= 300 and social_instagram ~ '^https://')),
  social_facebook         text not null default '' check (social_facebook  = '' or (char_length(social_facebook)  <= 300 and social_facebook  ~ '^https://')),
  social_pinterest        text not null default '' check (social_pinterest = '' or (char_length(social_pinterest) <= 300 and social_pinterest ~ '^https://')),
  currency_code           text not null default 'USD' check (currency_code in ('USD', 'EUR', 'GBP', 'AED', 'SAR', 'LBP')),
  free_shipping_threshold numeric(10,2) not null default 100 check (free_shipping_threshold between 0 and 1000000),
  low_stock_threshold     integer not null default 4 check (low_stock_threshold between 0 and 100000),
  checkout_countries      text[] not null check (cardinality(checkout_countries) between 1 and 250),
  default_country         text not null,
  updated_at              timestamptz not null default now(),
  constraint store_settings_default_country_listed check (default_country = any (checkout_countries))
);
comment on table public.store_settings is 'Single row of store-wide settings. currency_code is display only: amounts are never converted.';

create table public.shipping_methods (
  id                  text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 60),
  name                text not null check (char_length(btrim(name)) between 1 and 80),
  eta                 text not null default '' check (char_length(eta) <= 80),
  price               numeric(10,2) not null default 0 check (price between 0 and 100000),
  free_over_threshold boolean not null default false,
  is_enabled          boolean not null default true,
  sort_order          integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
comment on table public.shipping_methods is
  'Delivery methods. A method with free_over_threshold costs 0 when the merchandise total reaches store_settings.free_shipping_threshold.';

create table public.payment_methods (
  id          text primary key check (id ~ '^[a-z0-9]+([_-][a-z0-9]+)*$' and char_length(id) <= 60),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  is_enabled  boolean not null default false,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.payment_methods is
  'Payment methods offered at checkout. Only configuration lives here: card numbers and payment credentials are never stored. Online payments must go through a certified provider.';

create table public.set_builder_roles (
  role         text primary key check (role in ('pillow', 'duvet')),
  hint         text not null default '' check (char_length(hint) <= 300),
  max_quantity smallint not null check (max_quantity between 1 and 10),
  updated_at   timestamptz not null default now(),
  constraint set_builder_roles_one_duvet check (role <> 'duvet' or max_quantity = 1)
);
comment on table public.set_builder_roles is
  'Build a Set steps. Which categories fill each step is categories.set_role; one duvet cover per set is fixed.';

create table public.site_content (
  section    text primary key check (section in ('announcement', 'navigation', 'home', 'footer', 'about')),
  content    jsonb not null check (jsonb_typeof(content) = 'object'),
  updated_at timestamptz not null default now()
);
comment on table public.site_content is
  'Editable storefront copy per section, in the shape of data/content.js DEFAULT_CONTENT. A missing section falls back to the frontend default.';

-- ── updated_at ──────────────────────────────────────────────────────────────
create trigger store_settings_set_updated_at before update on public.store_settings
  for each row execute function private.set_updated_at();
create trigger shipping_methods_set_updated_at before update on public.shipping_methods
  for each row execute function private.set_updated_at();
create trigger payment_methods_set_updated_at before update on public.payment_methods
  for each row execute function private.set_updated_at();
create trigger set_builder_roles_set_updated_at before update on public.set_builder_roles
  for each row execute function private.set_updated_at();
create trigger site_content_set_updated_at before update on public.site_content
  for each row execute function private.set_updated_at();

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.store_settings    enable row level security;
alter table public.shipping_methods  enable row level security;
alter table public.payment_methods   enable row level security;
alter table public.set_builder_roles enable row level security;
alter table public.site_content      enable row level security;

create policy "Store settings are public" on public.store_settings
  for select to anon, authenticated using (true);
create policy "Admins can update store settings" on public.store_settings
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

create policy "Enabled shipping methods are public; admins see all" on public.shipping_methods
  for select to anon, authenticated using (is_enabled or (select private.is_admin()));
create policy "Admins can insert" on public.shipping_methods
  for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can update" on public.shipping_methods
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete" on public.shipping_methods
  for delete to authenticated using ((select private.is_admin()));

-- Payment methods are switched on/off and described by admins; adding a new method
-- needs backend support, so it is done with a migration rather than from the Admin.
create policy "Enabled payment methods are public; admins see all" on public.payment_methods
  for select to anon, authenticated using (is_enabled or (select private.is_admin()));
create policy "Admins can update payment methods" on public.payment_methods
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

create policy "Build a Set settings are public" on public.set_builder_roles
  for select to anon, authenticated using (true);
create policy "Admins can update Build a Set settings" on public.set_builder_roles
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

create policy "Site content is public" on public.site_content
  for select to anon, authenticated using (true);
create policy "Admins can insert" on public.site_content
  for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can update" on public.site_content
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete" on public.site_content
  for delete to authenticated using ((select private.is_admin()));

-- ── Table privileges ────────────────────────────────────────────────────────
revoke all on table public.store_settings, public.shipping_methods, public.payment_methods,
  public.set_builder_roles, public.site_content from anon, authenticated;

grant select on table public.store_settings, public.shipping_methods, public.payment_methods,
  public.set_builder_roles, public.site_content to anon, authenticated;

grant update on table public.store_settings, public.payment_methods, public.set_builder_roles to authenticated;
grant insert, update, delete on table public.shipping_methods, public.site_content to authenticated;

grant all on table public.store_settings, public.shipping_methods, public.payment_methods,
  public.set_builder_roles, public.site_content to service_role;
