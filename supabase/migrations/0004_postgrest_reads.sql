-- 0004_postgrest_reads.sql — let the signed-in APP read through PostgREST.
--
-- Problem: every RLS policy gates on current_tenant(), which resolved ONLY the
-- server-side GUC `app.tenant_id`. Our own Edge Functions set that GUC (or
-- bypass RLS as service role) — but PostgREST never sets it, so every read
-- from the app matched ZERO rows. The documented read path (app → PostgREST →
-- RLS → 0003 views) could not actually work.
--
-- Fix: current_tenant() falls back to the tenant of the AUTHENTICATED USER —
-- auth.uid() (from the verified JWT) → app_user.auth_user_id → tenant_id.
-- The GUC still wins when set, so nothing changes for the command layer or
-- the tests. A login with no app_user row (e.g. a future customer portal
-- login) resolves to NULL tenant → zero rows, exactly as before.
--
-- SECURITY DEFINER is required: the fallback subquery reads app_user, which
-- is itself RLS-gated on current_tenant() — resolving as the function owner
-- (the migration role, which owns the table and is exempt from its RLS)
-- avoids infinite recursion and leaks nothing beyond the caller's own tenant.

-- Supabase defines auth.uid() (reads the JWT claim); plain-Postgres test
-- environments (PGlite) do not. Create a NULL-returning stub only when the
-- real one is absent, so this migration applies everywhere unchanged.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth') then
    create schema auth;
  end if;
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    create function auth.uid() returns uuid
      language sql stable as 'select null::uuid';
  end if;
end $$;

create or replace function current_tenant() returns text
  language sql stable security definer
  set search_path = public
as $$
  select coalesce(
    nullif(current_setting('app.tenant_id', true), ''),
    (select tenant_id from app_user where auth_user_id = auth.uid() limit 1)
  )
$$;

comment on function current_tenant() is
  'Tenant scope for RLS: the app.tenant_id GUC when our server code sets it, else the tenant of the authenticated user (auth.uid → app_user).';

-- ---------------------------------------------------------------------------
-- Down (manual):
--   create or replace function current_tenant() returns text
--     language sql stable as $$ select current_setting('app.tenant_id', true) $$;
--   -- (drop the auth.uid stub only in environments where this migration created it)
