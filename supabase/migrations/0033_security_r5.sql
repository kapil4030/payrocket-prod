-- 0033 — security review round 5 (docs/29). Opus, Oct 2. Fable applies.
--
-- 1) Server-only tables leave the PostgREST surface. command_execution (every
--    command's stored result: journal exports, refunds, costing) and
--    domain_event_outbox (share.created carries customers' link codes) had a
--    tenant-only policy plus Supabase's default SELECT grant, so ANY member,
--    technicians included, could read them over /rest/v1. Only the commands
--    door (service connection) uses them.
-- 2) Proposals (drafted texts carry share links) are office-only, like the
--    Agent inbox that shows them.
-- 3) The two SECURITY DEFINER money helpers skipped 0016's role rules: a
--    technician calling /rest/v1/rpc/invoice_money_totals saw paid/adjusted/
--    refunded totals for every invoice. They now answer only for invoices the
--    caller could read (same predicate as role_invoice_read).
-- 4) A business's dedicated texting number is unique by its last 10 digits,
--    not by the raw string: "(206) 555-0100" and "+12065550100" were two
--    "different" numbers to the old index but one number to routing.
-- 5) sms_contact: which business last texted which phone from the central
--    number. Replies to the central number route ONLY on this (and real thread
--    messages) — never on "a customer row with this phone exists", which any
--    free signup could create for a stranger's number to capture their replies.
--
-- Pre-check before applying (4 fails if two tenants already share a number):
--   select right(regexp_replace(inbound_number,'\D','','g'),10) n, count(*) from business_settings
--   where inbound_number <> '' group by 1 having count(*) > 1;

-- 1 -------------------------------------------------------------------------
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on command_execution, domain_event_outbox from %I', r);
    end if;
  end loop;
end $$;

-- 2 -------------------------------------------------------------------------
create policy role_proposal_office on proposal as restrictive for all
  using (current_app_role() is distinct from 'technician')
  with check (current_app_role() is distinct from 'technician');

-- 3 -------------------------------------------------------------------------
create or replace function invoice_readable(inv invoice) returns boolean
  language sql stable security definer set search_path = public as $$
    select inv.tenant_id = current_tenant() and (
      current_app_role() is distinct from 'technician'
      or (inv.job_id is not null and (
        exists (select 1 from job j where j.tenant_id = inv.tenant_id and j.id = inv.job_id and j.technician_id = current_app_user())
        or exists (select 1 from job_assignment ja where ja.tenant_id = inv.tenant_id and ja.job_id = inv.job_id and ja.user_id = current_app_user())
      ))
    )
  $$;
revoke all on function invoice_readable(invoice) from public;

create or replace function invoice_paid_cents(inv_id text) returns bigint
  language sql stable security definer set search_path = public as $$
    select coalesce(sum(p.amount_cents), 0)::bigint from payment p
    join invoice i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
    where p.invoice_id = inv_id and p.tenant_id = current_tenant() and p.status = 'succeeded' and invoice_readable(i)
  $$;
revoke all on function invoice_paid_cents(text) from public;

create or replace function invoice_money_totals() returns table (invoice_id text, paid_cents bigint, adjusted_cents bigint, refunded_cents bigint)
  language sql stable security definer set search_path = public as $$
    select i.id,
           coalesce(p.s, 0)::bigint, coalesce(a.s, 0)::bigint, coalesce(r.s, 0)::bigint
    from invoice i
    left join (select invoice_id, sum(amount_cents) s from payment
               where tenant_id = current_tenant() and status = 'succeeded' group by invoice_id) p on p.invoice_id = i.id
    left join (select invoice_id, sum(amount_cents) s from invoice_adjustment
               where tenant_id = current_tenant() group by invoice_id) a on a.invoice_id = i.id
    left join (select refs ->> 'invoice_id' as invoice_id, sum(amount_cents) s from ledger_event
               where tenant_id = current_tenant() and kind::text = 'refund_issued' group by 1) r on r.invoice_id = i.id
    where i.tenant_id = current_tenant() and invoice_readable(i)
  $$;
revoke all on function invoice_money_totals() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function invoice_paid_cents(text), invoice_money_totals(), invoice_readable(invoice) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function invoice_paid_cents(text), invoice_money_totals(), invoice_readable(invoice) to authenticated;
  end if;
end $$;

-- 4 -------------------------------------------------------------------------
create unique index business_settings_inbound_number_digits
  on business_settings (right(regexp_replace(inbound_number, '\D', '', 'g'), 10))
  where inbound_number <> '';

-- 5 -------------------------------------------------------------------------
create table sms_contact (
  tenant_id    text not null references tenant(id),
  phone10      text not null check (phone10 ~ '^\d{7,10}$'),
  last_sent_at timestamptz not null default now(),
  primary key (tenant_id, phone10)
);
create index sms_contact_phone on sms_contact (phone10, last_sent_at desc);
alter table sms_contact enable row level security;   -- no policies: server-only
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on sms_contact from %I', r);
    end if;
  end loop;
end $$;

-- Down (manual):
--   drop table sms_contact; drop index business_settings_inbound_number_digits;
--   restore invoice_paid_cents (0029) and invoice_money_totals (0031) bodies; drop function invoice_readable(invoice);
--   drop policy role_proposal_office on proposal;
--   grant select on command_execution, domain_event_outbox to authenticated;
