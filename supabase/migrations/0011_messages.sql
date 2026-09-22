-- 0011 · Two-way messaging (docs/15 P0.4; HANDOFF open request #1)
--
-- Until now messaging.ts could only SEND — a customer's reply had nowhere in
-- the schema to land, so inbound texts from known customers were mislabeled
-- as new leads. This adds the `message` table: one row per message, threaded
-- by counterpart — a customer thread (tenant × customer, SMS-backed) or a
-- tech thread (tenant × technician, in-app). The agent's message.received /
-- reply_customer machinery (packages/agent, ported Sep 8) finally gets its
-- persistence: inbound rows emit `message.received` through the outbox, and
-- the reply executor writes the outbound row it sends.
--
-- Reads: the app polls via PostgREST (RLS below); writes go through commands.

alter type domain_event_type add value if not exists 'message.received';
alter type activity_action   add value if not exists 'message_sent';
alter type activity_action   add value if not exists 'message_received';

create table message (
  tenant_id    text not null references tenant(id),
  id           text not null,
  -- Exactly one thread key: a customer conversation or a tech conversation.
  customer_id  text,
  tech_user_id text,
  direction    text not null check (direction in ('in', 'out')),
  channel      text not null default 'sms' check (channel in ('sms', 'app')),
  -- Staff author for 'out' rows ('' = the assistant); '' for customer 'in'.
  sender_id    text not null default '',
  body         text not null,
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, customer_id)  references customer(tenant_id, id),
  foreign key (tenant_id, tech_user_id) references app_user(tenant_id, id),
  constraint message_one_thread check ((customer_id is null) <> (tech_user_id is null)),
  constraint message_body_nonblank check (length(trim(body)) > 0)
);

create index message_customer_thread on message (tenant_id, customer_id, created_at)
  where customer_id is not null;
create index message_tech_thread on message (tenant_id, tech_user_id, created_at)
  where tech_user_id is not null;

alter table message enable row level security;
create policy tenant_isolation on message
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- App reads threads via PostgREST; every write goes through the command layer.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on message to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists message;
-- (enum values remain, inert.)
