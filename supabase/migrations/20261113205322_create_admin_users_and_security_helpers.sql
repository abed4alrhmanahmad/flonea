-- ============================================================================
-- FLONEA migration 1/7: private helper schema, admin allow-list, shared helpers
--
-- * `private` holds internal helpers. It is NOT an exposed Data API schema, so
--   nothing in it can be called over /rest/v1.
-- * `public.admin_users` is the allow-list for the Admin Dashboard. It has no
--   API write policies: admins are added/removed only with the service role or
--   SQL, so a signed-in user can never grant themselves admin rights.
-- * `private.is_admin()` is SECURITY INVOKER and relies on the admin_users
--   policy that lets a user read only their own row.
-- Creates objects only; drops or replaces nothing.
-- ============================================================================

create schema private;
comment on schema private is 'FLONEA internal helpers. Not exposed through the Data API.';
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;

-- ── Admin allow-list ────────────────────────────────────────────────────────
create table public.admin_users (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 120),
  created_at   timestamptz not null default now()
);
comment on table public.admin_users is
  'Supabase Auth users allowed to use the FLONEA Admin. Managed only with the service role or SQL (no API write policies).';

alter table public.admin_users enable row level security;

revoke all on table public.admin_users from anon, authenticated;
-- anon/authenticated need SELECT so private.is_admin() can run inside policies;
-- RLS still returns no rows to anon and only the caller's own row to a signed-in user.
grant select on table public.admin_users to anon, authenticated;
grant all on table public.admin_users to service_role;

create policy "Users can read their own admin record"
  on public.admin_users for select
  to authenticated
  using (user_id = (select auth.uid()));

-- ── Helpers ─────────────────────────────────────────────────────────────────
create function private.is_admin()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users au where au.user_id = (select auth.uid())
  );
$$;
comment on function private.is_admin() is
  'True when the current Supabase Auth user is listed in public.admin_users.';
revoke all on function private.is_admin() from public;
grant execute on function private.is_admin() to anon, authenticated, service_role;

create function private.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
comment on function private.set_updated_at() is 'Trigger: stamps updated_at on every UPDATE.';
revoke all on function private.set_updated_at() from public;
