# 03 — Data model & event catalog (migration 001)

Purpose: the Postgres schema for the wedge spine plus the ledger and agent event catalogs; this document *is* migration 001.

## Conventions (apply to every table)

| Rule | Detail |
|---|---|
| ids | `text` ULID, time-ordered (prototype: `Date.now()`/random — replaced). |
| money | `bigint` cents end to end; dollars only at display (prototype converts at the UI edge with `toCents`). |
| tenancy | `tenant_id text not null references tenant(id)` on every table but `tenant`. RLS on all: `tenant_id = current_setting('app.tenant_id')`; service role bypasses for rail webhooks only. |
| time | `timestamptz` + `created_at default now()`; calendar fields (`job.date`, `invoice.due_on`) are `date`. |
| mutability | `ledger_event`, `ledger_posting`, `payment`, `activity_log` are append-only (REVOKE UPDATE/DELETE; trigger raises). Everything else updates in place. |
| enums | Postgres `enum` types; transitions in the service layer, terminal states by trigger (invariants below). |

## Tables

**tenant** — the business.
`id`, `name`, `slug` (unique), `trades text[]`, `stripe_account_id`, `stripe_financial_account_id`, `wisetack_merchant_id`, `trust_overrides jsonb` (owner's dial: `{action_kind: trust}`; may only tighten), `created_at`.

**user** — one row per login, any role.
`id`, `tenant_id`, `role` (`owner|dispatcher|technician|customer`), `name`, `phone`, `email`, `customer_id` (null unless role=customer), `created_at`. Unique `(tenant_id, phone)`.

**customer**
`id`, `tenant_id`, `name`, `phone`, `email`, `address`, `property_notes`, `stripe_customer_id`, `payment_method_on_file jsonb` (brand, last4, `stripe_pm_id`; never PAN), `bnpl_preapproval jsonb` (`status`, `approved_cents`, `decided_at`, `wisetack_ref`), `flag` (`none|frustrated|vip`), `created_at`.

**job**
`id`, `tenant_id`, `customer_id`, `technician_id` (→ user, null), `estimate_id` (null), `title`, `trade`, `status` (`unscheduled|scheduled|en_route|in_progress|completed|invoiced|paid`), `date`, `start_at`, `end_at`, `address`, `notes`, `checklist jsonb`, `line_items jsonb` (`[{description, qty, unit_cents}]`), `photo_keys text[]`, `created_at` (recurrence/maintenance plans: phase 2), `updated_at`. Index `(tenant_id, date, technician_id)`.

**estimate** — financing-by-default is a UI rule; the table only stores the amount.
`id`, `tenant_id`, `customer_id`, `job_id` (null until approved), `invoice_id` (null), `title`, `trade`, `line_items jsonb`, `notes`, `total_cents`, `status` (`draft|sent|approved|declined|expired`), `financing_shown bool`, `sent_at`, `decided_at`, `created_at`. Check: `total_cents >= 0`.

**invoice**
`id`, `tenant_id`, `customer_id`, `job_id` (null = standalone), `estimate_id` (null), `title`, `line_items jsonb`, `amount_cents`, `status` (`draft|sent|paid|overdue|void`), `issued_on`, `due_on`, `paid_via` (`card|ach|check|cash|financing`, null), `paid_at`, `reminders jsonb` (`[{method, sent_at}]`), `created_at`. `overdue` is derived (`sent` + `due_on < today`) — stored for indexing, recomputed nightly. Partial unique index: one non-void invoice per `job_id`.

**payment** — one rail attempt; the ledger event is created only on success.
`id`, `tenant_id`, `invoice_id`, `customer_id`, `method` (`card|ach|check|cash|financing`), `amount_cents`, `fee_cents`, `status` (`pending|succeeded|failed|refunded`), `rail` (`stripe|wisetack|manual`), `rail_ref` (PaymentIntent / loan id / check image key), `ledger_event_id` (null until succeeded), `verified bool` (card/ach/financing = true; check/cash = false — feeds underwriting), `created_at`, `settled_at`. Unique `(rail, rail_ref)` — webhook idempotency.

**payout** — a technician cash-out from the Payrocket balance.
`id`, `tenant_id`, `technician_id`, `amount_cents`, `fee_cents`, `fee_paid_by` (`technician|business`), `destination` (`card|bank`), `speed` (`instant|standard`), `status` (`requested|approved|sent|settled|failed`), `stripe_transfer_id`, `ledger_event_id`, `approved_by` (→ user), `created_at`, `settled_at`.

**financing_advance** — a working-capital offer and its life.
`id`, `tenant_id`, `status` (`offered|accepted|funded|repaying|repaid|expired|declined`), `amount_cents`, `fee_cents`, `factor_rate numeric(5,4)`, `remittance_rate numeric(5,4)`, `inputs jsonb` (`FinancingOffer.inputs` snapshot), `reasons text[]`, `stripe_capital_ref`, `offered_at`, `funded_at`, `repaid_at`, `draw_event_id`. Remittances are ledger events referencing `advance_id`; outstanding balance is derived, never stored.

**ledger_event** — the source of truth for money.
`id`, `tenant_id`, `kind` (enum below), `at timestamptz`, `amount_cents` (headline, `>= 0`), `memo`, `method` (null unless payment), `refs jsonb` (`invoice_id, job_id, customer_id, technician_id, payment_id, payout_id, advance_id`), `idempotency_key` (unique per tenant), `created_at`. Index `(tenant_id, at)`.

**ledger_posting**
`id`, `tenant_id`, `event_id` (→ ledger_event, on delete restrict), `account text` (chart below; tech accounts templated `tech:{user_id}:card|payable`), `delta_cents bigint` (positive = balance up), `seq smallint`. Balances, GPV, aging and the offer are `sum(delta_cents)` over this table — no table stores a cash balance.

**proposal** — the agent's Notice→Decide→Act record.
`id`, `tenant_id`, `event jsonb` (DomainEvent), `action jsonb` (AgentAction), `trust` (`auto|draft|human`), `rationale`, `status` (`pending|executed|approved|dismissed|failed`), `decided_by` (→ user, null when auto), `executed_at`, `created_at`. Index `(tenant_id, status, created_at)`.

**activity_log** — append-only audit trail.
`id`, `tenant_id`, `actor_id` (→ user; a system user for the agent), `actor_role`, `action` (the `ActivityAction` enum; wedge subset: `job_*`, `estimate_*`, `invoice_*`, `payment_received`, `payout_*`, `financing_*`, `agent_acted`, `agent_approved`), `entity_type`, `entity_id`, `description`, `proposal_id` (null), `created_at`.

## Ledger chart of accounts

Convention (prototype's, kept): balance = plain sum of deltas; asset-like and expense accounts run positive, liability, revenue and counterparty accounts run negative while money is owed.

| Account | Normal sign | Meaning |
|---|---|---|
| `business:cash` | + | Payrocket balance (mirrors the Stripe Treasury financial account; reconciled nightly) |
| `business:receivables` | + | invoices issued, not collected |
| `business:revenue` | − | earned revenue |
| `business:expenses` | + | fees, bills, tech card spend |
| `business:financing_liability` | − | advance outstanding |
| `tech:{id}:card` | + | technician's Issuing card balance |
| `tech:{id}:payable` | − | earned, not yet paid out |
| `external:customer`, `external:bank`, `external:lender` | − | counterparties (customer money, outside bank, Stripe Capital) |
| `external:processor` | − | Stripe/Wisetack fees — **added in production** (prototype folds fees into `external:bank`) |
| `business:payroll_expense`, `business:tax_withheld`, `external:vendor`, `external:tax_authority` | | reserved in the enum; no writers in wedge |

## Event catalog

**Ledger events** (kind → postings; `c` = amount_cents, `f` = fee_cents).

| kind | Postings | Trigger |
|---|---|---|
| `opening_balance` | cash +c · external:bank −c | tenant onboarding |
| `invoice_issued` | receivables +c · revenue −c | invoice `draft→sent` |
| `invoice_voided` | receivables −c · revenue +c | invoice `sent→void` (only if no succeeded payment) |
| `payment_received` | cash +(c−f) · receivables −c · expenses +f · external:processor −f… sums to 0 | payment `→succeeded` (prototype omits fee; production books it) |
| `payout` | cash −(c+f) · `tech:{id}:card` or external:bank +c · expenses +f (business pays) or external:processor +f (tech pays) | payout `→sent` |
| `financing_draw` | cash +c · financing_liability −c | advance `→funded` |
| `financing_remittance` | cash −(p+f) · financing_liability +p · expenses +f | daily sweep from Stripe Capital |
| `payroll_run`, `bill_paid`, `expense_logged` | as in prototype `post.ts` | enum values reserved, no writers in wedge |

**Domain events** the agent consumes (from `src/agent/types.ts`; every payload carries `at` and, in production, `tenant_id`).

| type | Payload | Typical policy output (trust) |
|---|---|---|
| `job.created` | job_id, technician_id, trade, date | `assign_job` (auto); `notify_owner` (human) when no tech fits |
| `job.completed` | job_id, customer_id, technician_id, has_invoice, amount_cents, title | `draft_invoice` (draft) |
| `job.at_risk` | job_id, customer_id, minutes_late | `reply_customer` delay text (draft), ≥ 15 min late |
| `invoice.overdue` | invoice_id, customer_id, amount_cents, days_overdue, reminders_sent, days_since_last_reminder | `send_reminder` (auto: email, then SMS); `notify_owner` (human) after two ignored or if customer flagged |
| `invoice.paid` | invoice_id, customer_id, amount_cents, method | closes open reminders; no policy in prototype |
| `message.received` | thread_id, customer_id, text | `reply_customer` (auto for lookups, draft otherwise); `page_oncall` (auto: emergency); `notify_owner` (human: complaint) |
| `cashflow.negative` | week_of, projected_cents, drivers[] | `explain_cashflow` (auto) |
| `payout.requested` *(new)* | payout_id, technician_id, amount_cents, speed | `approve_payout` (auto under owner cap, else draft) |
| `financing.offer_ready` *(new)* | advance_id, amount_cents, fee_cents | `notify_owner` (auto) — acceptance is always human |

Domain events are emitted transactionally with the row change via an outbox table (`domain_event_outbox`: `id, tenant_id, type, payload jsonb, published_at`) so no policy runs on an uncommitted fact.

## Invariants — the tests migration 001 must pass

| # | Invariant | Enforcement |
|---|---|---|
| 1 | Every ledger_event's postings sum to zero | deferrable constraint trigger at commit; `tests/ledger.test.ts` `assertBalanced` ported |
| 2 | Money is never edited, only appended | REVOKE UPDATE/DELETE on ledger_event, ledger_posting, payment, activity_log; correction = reversing event |
| 3 | `amount_cents >= 0` on every event, invoice, payment, payout, advance | CHECK |
| 4 | An invoice cannot be paid twice | partial unique index on `payment(invoice_id) where status='succeeded'`; sum of succeeded payments ≤ amount_cents |
| 5 | An invoice with a succeeded payment cannot be voided; a void invoice cannot be paid | trigger on status change |
| 6 | Terminal statuses are terminal: invoice `paid|void`, payout `settled|failed`, advance `repaid|expired|declined` | trigger |
| 7 | Every postings' `tenant_id` equals its event's; every ref id resolves inside the same tenant | trigger + composite FKs `(tenant_id, id)` |
| 8 | Rail webhooks are idempotent | unique `(rail, rail_ref)`; unique `ledger_event.idempotency_key` |
| 9 | A payout never overdraws: `balance(business:cash) − amount − fee ≥ 0` at commit | serializable txn + trigger |
| 10 | GPV counts every `payment_received`; advance sizing weights `verified = false` (check/cash) at half (`underwrite.ts`) | pure function over postings; unit-tested against seed |
| 11 | `trust_overrides` may only move `auto→draft→human`, never looser | CHECK via function on update |
| 12 | Every `proposal` with `status = executed|approved` has exactly one `activity_log` row | test, not constraint |

## Open questions

1. Does Stripe Treasury report settled balance granularly enough to reconcile `business:cash` per event, or only per day (which decides whether pending card funds need a `business:cash_pending` account)?
2. Should check capture create a `pending` payment that posts nothing until deposit clears, or post immediately with `verified = false` and reverse on bounce? (Current answer: the former.)
