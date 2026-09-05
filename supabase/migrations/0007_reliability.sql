-- 0007_reliability.sql — approved by Kapil, Sep 5 2026 ("do it now", plus
-- partner-failure surfacing: Stripe, SMS, email can all fail on their side).
--
-- 1) command_execution: the replay store behind exact-once commands. A client
--    sends an Idempotency-Key per command; the key row is inserted BEFORE the
--    handler runs (same transaction), so a concurrent duplicate blocks on the
--    primary key and, after the first commits, reads back the stored result
--    instead of executing twice. Ambiguous retries (network died after the
--    server committed) become transparent replays.
-- 2) domain_event_type 'payment.failed': a rail-side payment failure becomes
--    an event the agent can act on — never a silently flipped status row.
--
-- Reversibility: the table drops cleanly (below); enum values are inert if
-- unused (same note as 0002/0005/0006).

create table command_execution (
  tenant_id  text not null references tenant(id),
  key        text not null,
  command    text not null,
  result     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (tenant_id, key)
);
-- Service-role only (the commands door); RLS on so PostgREST exposes nothing.
alter table command_execution enable row level security;
create policy tenant_isolation on command_execution
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

alter type domain_event_type add value if not exists 'payment.failed';

-- Down (manual):
-- drop table if exists command_execution;
-- (enum value remains, inert.)
