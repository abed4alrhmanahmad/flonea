-- Recorded in the database as `ai_customizations_probe`. This file exists so the local migration
-- history matches supabase_migrations.schema_migrations exactly - without it, a replay or
-- `supabase db pull/push` would disagree with the project.
--
-- Origin, honestly: this one-line table was submitted only to find out whether the migration tool
-- was usable at all, after larger migrations were being refused. It serves no purpose in the
-- application, holds no data and nothing references it. The very next migration drops it.
create table if not exists public.customizations_probe (id uuid primary key default gen_random_uuid());
