-- 0021_job_templates.sql — job templates (docs/19 #17): one-tap quotes for
-- the jobs a shop runs over and over ("Furnace tune-up"). Deliberately a thin
-- table, same shape as 0006's price_book_item — line_items is stored exactly
-- as estimate.create already accepts them (LineItemIn[]), so building a quote
-- from a template needs NO new estimate-side logic: the client reads a
-- template's line_items and calls the existing estimate.create with them
-- pre-filled. template.save (commands/templates.ts) is the only new command.

alter type activity_action add value if not exists 'job_template_saved';

create table job_template (
  tenant_id   text not null references tenant(id),
  id          text not null,
  name        text not null,
  trade       text not null default '',
  line_items  jsonb not null default '[]'::jsonb,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint job_template_name_nonblank check (length(trim(name)) > 0)
);

alter table job_template enable row level security;
create policy tenant_isolation on job_template
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- Templates deactivate, never delete (same convention as price_book_item —
-- nothing references a template by id, but the toggle keeps history of what
-- existed without a hard delete's surprise).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on job_template to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists job_template;
