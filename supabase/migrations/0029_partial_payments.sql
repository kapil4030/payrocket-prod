-- 0029_partial_payments.sql — O16 (Opus; F5 split, Kapil Sep 28): an invoice
-- can be paid in pieces.
--
-- 1) Invariant 4 generalises. 0001 said "an invoice cannot be paid twice, nor
--    for more than its amount" (a unique index on one succeeded payment per
--    invoice + a per-payment cap). It now reads "the SUM of an invoice's
--    settled payments never exceeds its amount". payment_guard checks the
--    cumulative total and takes a row lock on the invoice first, so two
--    concurrent partial payments serialise instead of both squeezing past.
--    Refunded payments still count (a refunded invoice is terminal anyway).
-- 2) domain_event_type 'invoice.partially_paid' — the receipt for a piece,
--    with the balance still owed. 'invoice.paid' still fires exactly once,
--    on the payment that clears the balance.
-- 3) business_settings.allow_partial_payments (default OFF): whether the
--    customer's /s link may pay less than the balance. Staff recording a
--    check or cash can always record what they were actually handed.
-- 4) invoice_balance view — paid_cents / balance_cents per invoice, derived
--    from settled payments (no stored column to drift). security_invoker, so
--    a caller only sees invoices their RLS already shows them; the paid total
--    comes through a definer function scoped to the caller's tenant, because
--    technicians can't read the payment table (0016) but a tech at the door
--    does need to know what's still owed.
--
-- Down (manual): drop view invoice_balance; drop function invoice_paid_cents;
-- alter table business_settings drop column allow_partial_payments; restore
-- 0001's payment_guard body and
-- `create unique index payment_one_success_per_invoice on payment (invoice_id) where status = 'succeeded'`
-- (only valid while no invoice has two settled payments). The enum value stays, inert.

drop index if exists payment_one_success_per_invoice;

create or replace function payment_guard() returns trigger
  language plpgsql as $$
  declare inv invoice; settled bigint;
  begin
    if tg_op = 'DELETE' then raise exception 'payment is append-only: DELETE refused'; end if;
    if tg_op = 'UPDATE' then
      if new.invoice_id <> old.invoice_id or new.customer_id <> old.customer_id or new.method <> old.method
         or new.amount_cents <> old.amount_cents or new.fee_cents <> old.fee_cents or new.rail <> old.rail
         or new.rail_ref <> old.rail_ref or new.verified <> old.verified or new.created_at <> old.created_at then
        raise exception 'payment %: only status, ledger_event_id and settled_at may change', old.id;
      end if;
      if old.status in ('succeeded', 'failed', 'refunded') and new.status <> old.status
         and not (old.status = 'succeeded' and new.status = 'refunded') then
        raise exception 'payment %: % is terminal', old.id, old.status;   -- invariant 6
      end if;
    end if;
    if new.status = 'succeeded' and (tg_op = 'INSERT' or old.status <> 'succeeded') then
      select * into inv from invoice where id = new.invoice_id for update;   -- serialise pieces
      if inv.status = 'void' then raise exception 'invoice % is void and cannot be paid', inv.id; end if;   -- invariant 5
      if inv.status in ('paid', 'refunded') then
        raise exception 'payment % exceeds invoice %: it is already %', new.id, inv.id, inv.status;   -- invariant 4
      end if;
      select coalesce(sum(amount_cents), 0) into settled from payment
        where invoice_id = new.invoice_id and status in ('succeeded', 'refunded') and id <> new.id;
      if settled + new.amount_cents > inv.amount_cents then
        raise exception 'payment % of % cents exceeds invoice % amount % (% already settled)',
          new.id, new.amount_cents, inv.id, inv.amount_cents, settled;   -- invariant 4
      end if;
    end if;
    return new;
  end $$;

alter type domain_event_type add value if not exists 'invoice.partially_paid';

alter table business_settings add column if not exists allow_partial_payments boolean not null default false;

create or replace function invoice_paid_cents(inv_id text) returns bigint
  language sql stable security definer set search_path = public as $$
    select coalesce(sum(amount_cents), 0)::bigint from payment
    where invoice_id = inv_id and tenant_id = current_tenant() and status = 'succeeded'
  $$;
revoke all on function invoice_paid_cents(text) from public;

create view invoice_balance with (security_invoker = true) as
  select i.tenant_id, i.id as invoice_id,
         invoice_paid_cents(i.id) as paid_cents,
         case when i.status in ('sent', 'overdue') then i.amount_cents - invoice_paid_cents(i.id) else 0 end::bigint as balance_cents
  from invoice i;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function invoice_paid_cents(text) to authenticated;
    grant select on invoice_balance to authenticated;
  end if;
end $$;
