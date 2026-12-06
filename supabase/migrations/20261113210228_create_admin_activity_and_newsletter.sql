-- ============================================================================
-- FLONEA migration 5/7: admin activity history and newsletter sign-ups
--
-- * admin_activity: the Admin → Activity list (and Dashboard "Recent activity").
--   Admins read it, add entries as themselves and may clear it. The checkout adds
--   "order placed" entries through the service role.
-- * newsletter_subscribers: e-mails from the storefront newsletter forms. Sign-ups are
--   written by the backend (service role); admins can read and remove them. Never public.
-- Creates objects only.
-- ============================================================================

create table public.admin_activity (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  actor_id    uuid references auth.users (id) on delete set null,
  actor_label text not null default '' check (char_length(actor_label) <= 160),
  event_type  text not null check (event_type ~ '^[A-Za-z]+\.[A-Za-z]+$' and char_length(event_type) <= 60),
  message     text not null check (char_length(btrim(message)) between 1 and 400),
  target_kind text not null default '' check (char_length(target_kind) <= 40),
  target_id   text not null default '' check (char_length(target_id) <= 200)
);
comment on table public.admin_activity is 'History of Admin changes, e.g. event_type product.update / order.status / settings.update.';
create index admin_activity_created_at_idx on public.admin_activity (created_at desc);
create index admin_activity_actor_id_idx   on public.admin_activity (actor_id);

create table public.newsletter_subscribers (
  id         bigint generated always as identity primary key,
  email      text not null check (char_length(email) <= 254 and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'),
  created_at timestamptz not null default now()
);
comment on table public.newsletter_subscribers is 'Newsletter sign-ups. Inserted by the backend only; readable by admins only.';
create unique index newsletter_subscribers_email_key on public.newsletter_subscribers (lower(email));

alter table public.admin_activity         enable row level security;
alter table public.newsletter_subscribers enable row level security;

create policy "Admins can read activity" on public.admin_activity
  for select to authenticated using ((select private.is_admin()));
create policy "Admins can add activity as themselves" on public.admin_activity
  for insert to authenticated with check ((select private.is_admin()) and actor_id = (select auth.uid()));
create policy "Admins can clear activity" on public.admin_activity
  for delete to authenticated using ((select private.is_admin()));

create policy "Admins can read subscribers" on public.newsletter_subscribers
  for select to authenticated using ((select private.is_admin()));
create policy "Admins can remove subscribers" on public.newsletter_subscribers
  for delete to authenticated using ((select private.is_admin()));

revoke all on table public.admin_activity, public.newsletter_subscribers from anon, authenticated;
grant select, insert, delete on table public.admin_activity to authenticated;
grant select, delete on table public.newsletter_subscribers to authenticated;
grant all on table public.admin_activity, public.newsletter_subscribers to service_role;
