-- 0028_api_roles_read_only.sql — security round 4, P0 (Opus, Sep 28; docs/21).
--
-- The app READS through PostgREST (RLS-scoped) and WRITES only through the
-- commands door (a direct Postgres connection, so these grants never applied
-- to it). But 0001/0002/0006 granted insert/update on money and identity
-- tables to `authenticated`, and Supabase's default privileges grant ALL on
-- every new public table to anon + authenticated. RLS only checked the
-- TENANT, not the role — so any signed-in member could, straight through
-- /rest/v1: PATCH their own role to 'owner', raise their hourly rate (earned
-- pay), insert a payout, mark an invoice paid, set the tax rate, forge an
-- outbox event for the agent, delete customers. Proven live on a test tenant.
--
-- Fix: the API roles keep SELECT and nothing else, on every existing table
-- and on every table created later. No app code writes through /rest/v1
-- (packages/client only GETs there), so nothing legitimate changes.
--
-- Down (manual, NOT recommended): re-grant the specific privileges 0001/0002/0006 gave.

do $$
declare r text;
begin
  foreach r in array array['authenticated', 'anon'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke insert, update, delete, truncate, references, trigger on all tables in schema public from %I', r);
      execute format('revoke usage, update on all sequences in schema public from %I', r);
      execute format('alter default privileges in schema public revoke insert, update, delete, truncate, references, trigger on tables from %I', r);
    end if;
  end loop;
end $$;
