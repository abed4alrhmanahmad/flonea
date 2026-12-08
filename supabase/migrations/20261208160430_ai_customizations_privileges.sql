-- Narrow the table privileges on public.customizations.
--
-- Supabase's default grants gave anon and authenticated ALL privileges on the new table. RLS blocks
-- the writes (there is no insert/update/delete policy), but table privileges should not depend on
-- RLS alone: a future policy, or a policy mistake, would immediately expose writes. These mirror
-- public.orders.
--
-- Deliberately NOTHING for anon: a guest's design is read back through the API with the service role
-- after the guest token has been verified, so the token never becomes a database-level credential.
revoke all on public.customizations from anon, authenticated;
grant select on public.customizations to authenticated;
-- The API writes with the service role, exactly like order creation.
grant select, insert, update, delete on public.customizations to service_role;
