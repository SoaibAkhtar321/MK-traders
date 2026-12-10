-- =============================================================================
-- MK TRADERS — PROFILES LEAST-PRIVILEGE GRANTS
-- Migration 0033 (NOTE: renumber if your local history already uses 0033)
--
-- Customer profile writes go exclusively through the verified Worker
-- (/api/customer/profile, service_role). Browser roles therefore need SELECT only.
-- The signup trigger (SECURITY DEFINER, migration 0004) is unaffected by these revokes.
-- Existing RLS policies and user_roles protections are not touched.
-- =============================================================================

revoke all on table public.profiles from anon;
revoke all on table public.profiles from authenticated;
grant select on table public.profiles to authenticated;

-- REVOKE on a table also clears column-level grants, but make that explicit and verifiable.
do $$
declare
  col record;
begin
  for col in
    select a.attname
    from pg_attribute a
    where a.attrelid = 'public.profiles'::regclass
      and a.attnum > 0
      and not a.attisdropped
  loop
    execute format('revoke insert (%I), update (%I), references (%I) on public.profiles from anon, authenticated', col.attname, col.attname, col.attname);
  end loop;
end $$;

-- Fail the migration if anything beyond SELECT remains for client roles.
do $$
begin
  if exists (
    select 1
    from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name = 'profiles'
      and grantee in ('anon', 'authenticated')
      and not (grantee = 'authenticated' and privilege_type = 'SELECT')
  ) then
    raise exception 'public.profiles still has non-SELECT table privileges for client roles';
  end if;
  if exists (
    select 1
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'profiles'
      and grantee in ('anon', 'authenticated')
      and privilege_type <> 'SELECT'
  ) then
    raise exception 'public.profiles still has non-SELECT column privileges for client roles';
  end if;
end $$;

-- service_role (Worker) keeps its existing privileges.
