-- 0031_payment_adjustments.sql — manual money corrections (Kapil, Sep 28:
-- "allow the business to manually adjust a payment or refund"). Three moves,
-- each a first-class balanced ledger event, never an edited row:
--
-- 1) Partial refund of a paid invoice — refund_issued for less than the
--    payment. Per-payment refunded totals are derived from the ledger
--    (refund_issued events carry refs.payment_id); a trigger refuses any
--    refund that would take a payment's refunds past its amount.
-- 2) Balance write-off ("adjust") — part of an OPEN balance forgiven
--    (discount after the fact, goodwill, short-pay). New ledger kind
--    invoice_adjusted + an append-only invoice_adjustment row (who, why).
--    Invariant 4 becomes: settled payments + write-offs ≤ invoice amount.
-- 3) Reverse a payment recorded in error (bounced check, wrong invoice) —
--    new ledger kind payment_reversed (cash back down, receivable reopens),
--    payment status 'reversed'. A paid invoice whose credit drops below its
--    amount may reopen (paid → sent/overdue); nothing else leaves 'paid'
--    except a refund.
--
-- Down (manual): drop view invoice_balance and recreate 0029's; drop
-- functions invoice_money_totals / refund_cap_guard / invoice_credit_ok / invoice_adjustment_guard;
-- drop table invoice_adjustment; restore 0029's payment_guard and 0019's
-- invoice_status_guard and payment_ledger_event_iff_succeeded. Enum values stay (inert).

alter type ledger_event_kind add value if not exists 'invoice_adjusted';
alter type ledger_event_kind add value if not exists 'payment_reversed';
alter type payment_status add value if not exists 'reversed';
alter type activity_action add value if not exists 'invoice_adjusted';
alter type activity_action add value if not exists 'payment_reversed';

-- A reversed payment keeps its settle event (the reversal references it).
alter table payment drop constraint payment_ledger_event_iff_succeeded;
alter table payment add constraint payment_ledger_event_iff_succeeded
  check ((status::text in ('succeeded', 'refunded', 'reversed')) = (ledger_event_id is not null));

create table invoice_adjustment (
  id              text primary key,
  tenant_id       text not null references tenant(id),
  invoice_id      text not null,
  amount_cents    bigint not null check (amount_cents > 0),
  tax_cents       bigint not null check (tax_cents >= 0 and tax_cents <= amount_cents),
  reason          text not null check (length(trim(reason)) between 1 and 300),
  actor_id        text not null,
  ledger_event_id text not null,
  created_at      timestamptz not null default now(),
  foreign key (tenant_id, invoice_id)      references invoice(tenant_id, id),
  foreign key (tenant_id, ledger_event_id) references ledger_event(tenant_id, id)
);
create index invoice_adjustment_invoice on invoice_adjustment (tenant_id, invoice_id);
create trigger invoice_adjustment_append_only before update or delete on invoice_adjustment
  for each row execute function reject_mutation();
alter table invoice_adjustment enable row level security;
create policy tenant_isolation on invoice_adjustment
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());
create policy role_money_read on invoice_adjustment as restrictive for select
  using (current_app_role() is distinct from 'technician');

-- Invariant 4, generalised again: payments + write-offs never exceed the invoice.
create or replace function invoice_credit_ok(inv_id text, extra bigint, skip_payment text, skip_adjustment text) returns void
  language plpgsql as $$
  declare inv invoice; credited bigint;
  begin
    select * into inv from invoice where id = inv_id for update;   -- serialise pieces
    if inv.status = 'void' then raise exception 'invoice % is void and cannot be paid', inv.id; end if;   -- invariant 5
    if inv.status in ('paid', 'refunded') then
      raise exception 'credit exceeds invoice %: it is already %', inv.id, inv.status;   -- invariant 4
    end if;
    select coalesce((select sum(amount_cents) from payment
                      where invoice_id = inv_id and status::text in ('succeeded', 'refunded') and id is distinct from skip_payment), 0)
         + coalesce((select sum(amount_cents) from invoice_adjustment
                      where invoice_id = inv_id and id is distinct from skip_adjustment), 0)
      into credited;
    if credited + extra > inv.amount_cents then
      raise exception '% cents exceeds invoice % amount % (% already credited)', extra, inv.id, inv.amount_cents, credited;   -- invariant 4
    end if;
  end $$;

create or replace function payment_guard() returns trigger
  language plpgsql as $$
  begin
    if tg_op = 'DELETE' then raise exception 'payment is append-only: DELETE refused'; end if;
    if tg_op = 'UPDATE' then
      if new.invoice_id <> old.invoice_id or new.customer_id <> old.customer_id or new.method <> old.method
         or new.amount_cents <> old.amount_cents or new.fee_cents <> old.fee_cents or new.rail <> old.rail
         or new.rail_ref <> old.rail_ref or new.verified <> old.verified or new.created_at <> old.created_at then
        raise exception 'payment %: only status, ledger_event_id and settled_at may change', old.id;
      end if;
      if old.status::text in ('succeeded', 'failed', 'refunded', 'reversed') and new.status <> old.status
         and not (old.status = 'succeeded' and new.status::text in ('refunded', 'reversed')) then
        raise exception 'payment %: % is terminal', old.id, old.status;   -- invariant 6
      end if;
    end if;
    if new.status = 'succeeded' and (tg_op = 'INSERT' or old.status <> 'succeeded') then
      perform invoice_credit_ok(new.invoice_id, new.amount_cents, new.id, null);
    end if;
    return new;
  end $$;

create or replace function invoice_adjustment_guard() returns trigger
  language plpgsql as $$
  begin
    perform invoice_credit_ok(new.invoice_id, new.amount_cents, null, new.id);
    return new;
  end $$;
create trigger invoice_adjustment_guard before insert on invoice_adjustment
  for each row execute function invoice_adjustment_guard();

-- A payment's refunds never exceed the payment (partial refunds add up).
create or replace function refund_cap_guard() returns trigger
  language plpgsql as $$
  declare pay_amount bigint; refunded bigint;
  begin
    if new.kind::text <> 'refund_issued' or (new.refs ->> 'payment_id') is null then return new; end if;
    select amount_cents into pay_amount from payment where tenant_id = new.tenant_id and id = new.refs ->> 'payment_id';
    if pay_amount is null then return new; end if;
    select coalesce(sum(amount_cents), 0) into refunded from ledger_event
      where tenant_id = new.tenant_id and kind::text = 'refund_issued' and refs ->> 'payment_id' = new.refs ->> 'payment_id';
    if refunded + new.amount_cents > pay_amount then
      raise exception 'refund of % cents exceeds payment % (% of % already refunded)',
        new.amount_cents, new.refs ->> 'payment_id', refunded, pay_amount;
    end if;
    return new;
  end $$;
create trigger ledger_event_refund_cap before insert on ledger_event
  for each row execute function refund_cap_guard();

-- Invoice transitions: paid → refunded (0019), and now paid → sent/overdue
-- only when a reversal really dropped the credit below the amount.
create or replace function invoice_status_guard() returns trigger
  language plpgsql as $$
  declare credited bigint;
  begin
    if new.status = old.status then return new; end if;
    if old.status = 'paid' and new.status = 'refunded' then return new; end if;
    if old.status = 'paid' and new.status in ('sent', 'overdue') then
      select coalesce((select sum(amount_cents) from payment where invoice_id = old.id and status = 'succeeded'), 0)
           + coalesce((select sum(amount_cents) from invoice_adjustment where invoice_id = old.id), 0)
        into credited;
      if credited < old.amount_cents then return new; end if;
      raise exception 'invoice %: paid in full — only a reversed payment can reopen it', old.id;
    end if;
    if old.status in ('paid', 'void', 'refunded') then raise exception 'invoice %: % is terminal', old.id, old.status; end if;
    if new.status = 'void' and exists (select 1 from payment where invoice_id = old.id and status = 'succeeded') then
      raise exception 'invoice %: has a succeeded payment and cannot be voided (refund instead)', old.id;
    end if;
    return new;
  end $$;

-- invoice_balance gains adjusted + refunded (columns appended; 0029's stay put).
-- O18: 0029's view called a definer function per row per column (4–5
-- subqueries × every invoice listed). One set-returning definer function now
-- aggregates the caller's tenant once and the view joins it — same RLS story
-- (invoice rows via security_invoker; money totals scoped to current_tenant()).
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
    where i.tenant_id = current_tenant()
  $$;
revoke all on function invoice_money_totals() from public;

-- Postgres can't drop columns via create-or-replace; the column list only grows, so replace in place.
create or replace view invoice_balance with (security_invoker = true) as
  select i.tenant_id, i.id as invoice_id,
         coalesce(t.paid_cents, 0)::bigint as paid_cents,
         case when i.status in ('sent', 'overdue')
              then i.amount_cents - coalesce(t.paid_cents, 0) - coalesce(t.adjusted_cents, 0) else 0 end::bigint as balance_cents,
         coalesce(t.adjusted_cents, 0)::bigint as adjusted_cents,
         coalesce(t.refunded_cents, 0)::bigint as refunded_cents
  from invoice i left join invoice_money_totals() t on t.invoice_id = i.id;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function invoice_money_totals() to authenticated;
    grant select on invoice_balance, invoice_adjustment to authenticated;
  end if;
end $$;
