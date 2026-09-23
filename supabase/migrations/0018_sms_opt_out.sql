-- 0018_sms_opt_out.sql — STOP means stop (docs/17 #6, docs/18 #8).
--
-- Carrier rules (and the TCPA) require that a STOP reply halts every text to
-- that number and that START restores it. This table is the bookkeeping; the
-- code half lives in _shared/optout.ts: the inbound door records the
-- keywords, and every customer-facing send checks here first. Numbers are
-- stored as their last 10 digits (the same normalization the lead/customer
-- matchers use).

create table sms_opt_out (
  tenant_id    text not null references tenant(id),
  phone_digits text not null check (phone_digits ~ '^[0-9]{7,10}$'),
  opted_out_at timestamptz not null default now(),
  primary key (tenant_id, phone_digits)
);
comment on table sms_opt_out is
  'Numbers that replied STOP, per tenant. Checked before every customer-facing SMS; START clears the row.';

alter table sms_opt_out enable row level security;
create policy tenant_isolation on sms_opt_out
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on sms_opt_out to authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Down (manual):
--   drop table sms_opt_out;
