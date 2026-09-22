-- 0013 · Quote deposits (docs/15 "deposit-asap chain")
--
-- A quote can ask for a deposit; approval then creates and sends the deposit
-- invoice in the same transaction (estimates.ts) and the customer gets the
-- pay link by text. The final job invoice credits a PAID deposit and voids
-- an unpaid one — the ledger stays the single money truth throughout.
-- `invoice.is_deposit` marks the deposit bill so that crediting/voiding
-- never depends on title matching.

alter table estimate add column if not exists deposit_cents bigint not null default 0;
alter table estimate add constraint estimate_deposit_nonneg check (deposit_cents >= 0);

alter table invoice add column if not exists is_deposit boolean not null default false;

-- Down (manual):
-- alter table estimate drop constraint if exists estimate_deposit_nonneg;
-- alter table estimate drop column if exists deposit_cents;
-- alter table invoice drop column if exists is_deposit;
