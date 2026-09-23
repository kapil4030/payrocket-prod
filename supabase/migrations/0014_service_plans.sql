-- 0014 · Maintenance plans (recurring service agreements)
--
-- The repeat-revenue engine the prototype had and the pulse only
-- approximated ("do customers come back"). One row per agreement: what we
-- do, how often, for how much. The daily detector generates each visit's
-- JOB a few days ahead of next_visit_on and rolls the date forward — the
-- job then flows through the normal spine (assign → complete → invoice),
-- so plan revenue is ordinary ledger revenue, never a parallel money path.

alter type activity_action add value if not exists 'plan_created';
alter type activity_action add value if not exists 'plan_cancelled';

create type service_plan_status as enum ('active', 'paused', 'cancelled');

create table service_plan (
  tenant_id         text not null references tenant(id),
  id                text not null,
  customer_id       text not null,
  name              text not null,
  trade             text not null default '',
  cadence_months    int not null,
  visit_price_cents bigint not null,
  line_items        jsonb not null default '[]'::jsonb,
  status            service_plan_status not null default 'active',
  next_visit_on     date not null,
  last_generated_on date,
  created_at        timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, customer_id) references customer(tenant_id, id),
  constraint plan_cadence_sane check (cadence_months between 1 and 24),
  constraint plan_price_nonneg check (visit_price_cents >= 0),
  constraint plan_name_nonblank check (length(trim(name)) > 0)
);

create index service_plan_due on service_plan (tenant_id, next_visit_on) where status = 'active';

alter table service_plan enable row level security;
create policy tenant_isolation on service_plan
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on service_plan to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists service_plan;
-- drop type if exists service_plan_status;
-- (activity_action values remain, inert.)
