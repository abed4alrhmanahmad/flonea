-- Sweeps expired, UNCLAIMED, UNORDERED guest designs and returns their preview paths so the API can
-- remove the objects from private Storage.
--
-- A claimed design has expires_at null, and an ordered one has consumed_at set and is referenced by
-- order_items with ON DELETE RESTRICT, so neither can ever be hit by this.
--
-- The DELETE is wrapped in a CTE: `return query` expects a row-returning query, so a bare
-- data-modifying statement is not dependable there. (The first version of this function used
-- `return query delete ...` and silently swept nothing - caught by the live test.)
create or replace function public.purge_expired_customizations()
returns table (id uuid, preview_path text)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  return query
  with doomed as (
    select c.id
      from public.customizations c
     where c.expires_at is not null
       and c.expires_at <= now()
       and c.customer_id is null
       and c.consumed_at is null
       and not exists (select 1 from public.order_items oi where oi.customization_id = c.id)
  ), removed as (
    delete from public.customizations c
     using doomed d
     where c.id = d.id
    returning c.id, c.preview_path
  )
  select removed.id, removed.preview_path from removed;
end;
$$;

comment on function public.purge_expired_customizations is
  'Deletes expired UNCLAIMED, UNORDERED guest designs and returns their preview paths for Storage '
  'cleanup. Never touches a claimed or ordered design. Service role only.';

revoke all on function public.purge_expired_customizations() from public, anon, authenticated;
grant execute on function public.purge_expired_customizations() to service_role;
