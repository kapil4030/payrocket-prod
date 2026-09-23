-- 0019_refunds.sql — the refund path exists (docs/17 review; docs/18 round-2
-- carryover). A paid invoice can be refunded in full: the money reversal is
-- a first-class balanced ledger event, the payment row flips to 'refunded'
-- (0001's enum already had it — nothing could ever SET it), and the invoice
-- gets its own terminal status so revenue reads exclude it.

alter type ledger_event_kind add value if not exists 'refund_issued';

-- A refunded payment KEEPS its settle event (the refund event references the
-- payment; the pair tells the whole story). 0001's constraint only knew
-- succeeded-iff-ledger; extend it so refunded rows stay linked.
alter table payment drop constraint payment_ledger_event_iff_succeeded;
alter table payment add constraint payment_ledger_event_iff_succeeded
  check ((status in ('succeeded', 'refunded')) = (ledger_event_id is not null));
alter type invoice_status add value if not exists 'refunded';
alter type activity_action add value if not exists 'payment_refunded';

-- Invoice transitions: paid gains exactly one exit — refunded — which is
-- itself terminal. (0001's guard already carved succeeded → refunded out of
-- the payment invariant, and told voiders to "refund instead".)
create or replace function invoice_status_guard() returns trigger
  language plpgsql as $$
  begin
    if new.status = old.status then return new; end if;
    if old.status = 'paid' and new.status = 'refunded' then return new; end if;
    if old.status in ('paid', 'void', 'refunded') then raise exception 'invoice %: % is terminal', old.id, old.status; end if;
    if new.status = 'void' and exists (select 1 from payment where invoice_id = old.id and status = 'succeeded') then
      raise exception 'invoice %: has a succeeded payment and cannot be voided (refund instead)', old.id;
    end if;
    return new;
  end $$;

-- ---------------------------------------------------------------------------
-- Down (manual): enum values cannot be dropped in place; a reversal would
-- recreate the types without them (no rows carry these values until the
-- feature is used).
