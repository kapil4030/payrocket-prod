-- 0002_operations_spine.sql — leads, crews, multi-assignee jobs, business settings.
-- Why: Sep 1 decision — money flows are deferred; production builds the OPERATIONS
-- spine first (leads → customers → estimates → jobs/scheduling → invoicing). The
-- prototype already ships leads and crews (docs/15, implemented Sep 1); this brings
-- the schema level with it. No payment/rail changes anywhere in this migration.
--
-- Conventions follow 0001: app-generated ULID text ids, tenant_id on every table,
-- composite (tenant_id, id) uniqueness for tenant-scoped FKs, RLS policy per table.
--
-- Reversible: the full down script is at the bottom of this file (commented).

-- ---------------------------------------------------------------- enums
create type lead_source      as enum ('text', 'email', 'website', 'phone', 'referral', 'other');
create type lead_status      as enum ('new', 'contacted', 'converted', 'archived');
create type assignment_role  as enum ('lead', 'member');
create type commission_split as enum ('hours', 'equal', 'role');

-- New activity kinds for the spine. Added, never used, in this migration
-- (Postgres forbids using an enum value in the transaction that adds it).
alter type activity_action add value if not exists 'customer_created';
alter type activity_action add value if not exists 'estimate_created';
alter type activity_action add value if not exists 'lead_created';
alter type activity_action add value if not exists 'lead_converted';
alter type activity_action add value if not exists 'crew_created';
alter type activity_action add value if not exists 'invoice_created';
alter type activity_action add value if not exists 'settings_updated';
alter type domain_event_type add value if not exists 'lead.created';
alter type domain_event_type add value if not exists 'estimate.approved';

-- ---------------------------------------------------------------- lead
-- Inbound work requests (texts, emails, website forms) captured before a
-- customer exists. Converting creates the customer (+ optionally a draft
-- estimate) and stamps the links here — a lead is never deleted, it's decided.
create table lead (
  id                     text primary key,
  tenant_id              text not null references tenant(id),
  source                 lead_source not null,
  name                   text not null,
  phone                  text,
  email                  text,
  trade                  text not null default '',
  message                text not null default '',
  status                 lead_status not null default 'new',
  converted_customer_id  text,
  converted_estimate_id  text,
  created_at             timestamptz not null default now(),
  decided_at             timestamptz,
  unique (tenant_id, id),
  constraint lead_contactable check (phone is not null or email is not null),
  constraint lead_converted_has_customer check (status <> 'converted' or converted_customer_id is not null),
  foreign key (tenant_id, converted_customer_id) references customer(tenant_id, id),
  foreign key (tenant_id, converted_estimate_id) references estimate(tenant_id, id)
);
create index lead_tenant_status on lead (tenant_id, status, created_at);

-- ---------------------------------------------------------------- crew
-- A persistent team dispatch assigns as a unit (docs/15). The lead is the
-- customer-facing member who closes crew jobs (owner decision, Sep 1).
create table crew (
  id            text primary key,
  tenant_id     text not null references tenant(id),
  name          text not null,
  color         text not null default '#2E8A8A',
  lead_user_id  text not null,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, lead_user_id) references app_user(tenant_id, id)
);

create table crew_member (
  tenant_id  text not null references tenant(id),
  crew_id    text not null,
  user_id    text not null,
  position   int not null default 0,   -- display order; the lead conventionally first
  primary key (tenant_id, crew_id, user_id),
  foreign key (tenant_id, crew_id) references crew(tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references app_user(tenant_id, id)
);
create index crew_member_by_user on crew_member (tenant_id, user_id);

-- ---------------------------------------------------------------- job_assignment
-- Who actually goes on a job instance (docs/15: "crew is the default; assignees
-- are the truth"). job.technician_id remains as the denormalized lead for every
-- existing read path; commands keep the two in sync. Clock times are per person,
-- which is what makes the by-hours commission split honest later.
create table job_assignment (
  tenant_id     text not null references tenant(id),
  job_id        text not null,
  user_id       text not null,
  role          assignment_role not null default 'member',
  clock_in_at   timestamptz,
  clock_out_at  timestamptz,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, job_id, user_id),
  constraint assignment_clock_order check (clock_out_at is null or clock_in_at is not null and clock_out_at >= clock_in_at),
  foreign key (tenant_id, job_id)  references job(tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references app_user(tenant_id, id)
);
-- At most one lead per job, enforced by the database; commands guarantee at least one.
create unique index job_assignment_one_lead on job_assignment (tenant_id, job_id) where role = 'lead';
create index job_assignment_by_user on job_assignment (tenant_id, user_id);

-- The crew scheduled to a job (the scheduling unit); assignees are the instance truth.
alter table job add column crew_id text;
alter table job add foreign key (tenant_id, crew_id) references crew(tenant_id, id);

-- ---------------------------------------------------------------- business_settings
-- One row per tenant; owner-editable operating rules (prototype's CrewSettings).
-- Defaults are the Sep 1 owner decisions: by-hours commission, lead-only close.
create table business_settings (
  tenant_id             text primary key references tenant(id),
  commission_split      commission_split not null default 'hours',
  any_member_can_close  boolean not null default false,
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------- RLS (same policy as 0001)
do $$
declare t text;
begin
  foreach t in array array['lead','crew','crew_member','job_assignment','business_settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = current_tenant()) with check (tenant_id = current_tenant())', t);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on lead, crew, crew_member, job_assignment, business_settings to authenticated;
    grant insert, update on lead, crew, crew_member, job_assignment, business_settings to authenticated;
    grant delete on crew_member, job_assignment to authenticated;  -- membership edits; leads/crews are decided or deactivated, never deleted
  end if;
end $$;

-- ---------------------------------------------------------------- down (reversal)
-- drop table business_settings;
-- alter table job drop column crew_id;
-- drop table job_assignment;
-- drop table crew_member;
-- drop table crew;
-- drop table lead;
-- drop type commission_split; drop type assignment_role; drop type lead_status; drop type lead_source;
-- (added enum VALUES on activity_action/domain_event_type cannot be dropped; they are inert if unused.)
