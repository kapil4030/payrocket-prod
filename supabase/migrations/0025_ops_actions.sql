-- 0025_ops_actions.sql — operator actions from the ops console, maker/checker
-- (docs/19 #22). An operator REQUESTS an action on a tenant with a reason; a
-- DIFFERENT operator approves or rejects it; the console's server applies an
-- approved action and records the outcome. Cross-tenant, operator-only: RLS on
-- with no policies, so only the service role (the console's /api routes, after
-- their admin-allowlist gate) can read or write. The database, not the UI,
-- refuses self-approval and edits to a decided request.
--
-- Reverse: drop table ops_action; drop function ops_action_guard(); drop function ops_action_no_delete();

create table ops_action (
  id            text primary key,
  tenant_id     text not null references tenant(id),
  kind          text not null check (kind in ('site.unpublish', 'site.republish')),
  reason        text not null check (length(trim(reason)) >= 5 and length(reason) <= 500),
  requested_by  text not null,             -- operator email (server-verified)
  requested_at  timestamptz not null default now(),
  status        text not null default 'pending'
                check (status in ('pending', 'rejected', 'applied', 'failed')),
  decided_by    text,
  decided_at    timestamptz,
  result        text not null default '',
  constraint ops_action_four_eyes check (decided_by is null or lower(decided_by) <> lower(requested_by)),
  constraint ops_action_decided_iff check ((status = 'pending') = (decided_by is null and decided_at is null))
);
create index ops_action_pending on ops_action (status, requested_at desc);
create index ops_action_tenant on ops_action (tenant_id, requested_at desc);

-- Only pending → decided, once; nothing else about a request ever changes.
create function ops_action_guard() returns trigger
  language plpgsql as $$
  begin
    if old.status <> 'pending' then raise exception 'ops_action %: already %', old.id, old.status; end if;
    if new.id <> old.id or new.tenant_id <> old.tenant_id or new.kind <> old.kind or new.reason <> old.reason
       or new.requested_by <> old.requested_by or new.requested_at <> old.requested_at then
      raise exception 'ops_action %: a request is immutable; file a new one', old.id;
    end if;
    return new;
  end $$;
create trigger ops_action_guard before update on ops_action for each row execute function ops_action_guard();
-- The trail is append-only: a mistaken request is rejected, never deleted.
create function ops_action_no_delete() returns trigger
  language plpgsql as $$ begin raise exception 'ops_action is append-only'; end $$;
create trigger ops_action_no_delete before delete on ops_action for each row execute function ops_action_no_delete();

alter table ops_action enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on ops_action from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on ops_action from anon;
  end if;
end $$;
