-- 0003_auth_and_views.sql — auth linkage + the app's two read views.
-- Why: the commands Edge Function needs to turn a Supabase login (auth.uid())
-- into an app_user + tenant; the thin app reads derived state and posts
-- commands (ADR-2), so its two heaviest screens get views instead of
-- app-composed joins. Operations spine only — no payment/rail changes.
--
-- Reversible: down script commented at the bottom.

-- ---------------------------------------------------------------- auth linkage
-- One login ↔ one person. Global uniqueness (not per-tenant): a Supabase auth
-- uid identifies exactly one app_user; multi-tenant memberships would model as
-- separate logins until we decide otherwise.
alter table app_user add column auth_user_id uuid;
create unique index app_user_auth_uid on app_user (auth_user_id) where auth_user_id is not null;

-- ---------------------------------------------------------------- read views
-- security_invoker: the view runs with the caller's RLS, same as `balances`.

-- The dispatch board's row: a job with its crew name and everyone going,
-- lead first. line_items excluded on purpose (pricing visibility is decided
-- app-side per role; the board doesn't need money).
create view job_with_assignees with (security_invoker = true) as
select
  j.id, j.tenant_id, j.customer_id, j.crew_id, j.estimate_id,
  j.title, j.trade, j.status, j.date, j.start_at, j.end_at, j.address,
  c.name  as crew_name,
  c.color as crew_color,
  cu.name as customer_name,
  coalesce(a.assignees, '[]'::jsonb) as assignees
from job j
left join crew c  on c.tenant_id  = j.tenant_id and c.id  = j.crew_id
join customer cu  on cu.tenant_id = j.tenant_id and cu.id = j.customer_id
left join lateral (
  select jsonb_agg(jsonb_build_object(
           'user_id', ja.user_id,
           'name',    u.name,
           'role',    ja.role,
           'clock_in_at',  ja.clock_in_at,
           'clock_out_at', ja.clock_out_at)
         order by (ja.role = 'lead') desc, ja.created_at) as assignees
  from job_assignment ja
  join app_user u on u.tenant_id = ja.tenant_id and u.id = ja.user_id
  where ja.tenant_id = j.tenant_id and ja.job_id = j.id
) a on true;

-- The Leads badge + inbox header in one cheap row per tenant.
create view lead_inbox with (security_invoker = true) as
select
  tenant_id,
  count(*) filter (where status = 'new')                          as new_count,
  count(*) filter (where status in ('new', 'contacted'))          as open_count,
  count(*) filter (where status = 'converted'
                     and decided_at > now() - interval '30 days') as converted_30d
from lead
group by tenant_id;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on job_with_assignees, lead_inbox to authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------- down (reversal)
-- drop view lead_inbox;
-- drop view job_with_assignees;
-- drop index app_user_auth_uid;
-- alter table app_user drop column auth_user_id;
