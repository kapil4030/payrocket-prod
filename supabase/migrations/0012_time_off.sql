-- 0012 · Time off (docs/15; HANDOFF open request #3)
--
-- A tech marking themselves unavailable had no table to land in, so nothing
-- — dispatch, suggestions, the week planner — could respect it. One row per
-- contiguous block of whole days off (the scheduler is day-granular, so
-- date-range beats timestamps here). Dispatch refuses to assign into it,
-- suggestTechnicianFor skips over it, and planWeek drops days the whole
-- bench is out.

alter type activity_action add value if not exists 'time_off_added';
alter type activity_action add value if not exists 'time_off_removed';

create table time_off (
  tenant_id  text not null references tenant(id),
  id         text not null,
  user_id    text not null,
  start_date date not null,
  end_date   date not null,
  reason     text not null default '',
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id)    references app_user(tenant_id, id),
  foreign key (tenant_id, created_by) references app_user(tenant_id, id),
  constraint time_off_range_valid check (end_date >= start_date),
  constraint time_off_range_sane check (end_date - start_date <= 60)
);

create index time_off_user_window on time_off (tenant_id, user_id, start_date, end_date);

alter table time_off enable row level security;
create policy tenant_isolation on time_off
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- The app reads availability via PostgREST; writes go through the commands.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on time_off to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists time_off;
-- (enum values remain, inert.)
