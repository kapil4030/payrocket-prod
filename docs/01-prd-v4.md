# PRD v4 — Wedge Spine (build-ready)

Purpose: the spec engineers code from for v1. Supersedes PRD v3 for scope; v3 stays the source for segments and tripwires.

**Thesis:** money in the data model before the first customer — v1 ships only the spine from job to working-capital offer.

## Who is on the spine

| Role | What they do on the spine |
|---|---|
| Owner | Approves drafts, watches the Payrocket balance, accepts or declines the working-capital offer, sets the agent trust dial (tighten only). |
| Dispatcher | Creates jobs, accepts or overrides the agent's `assign_job` suggestion; never chases invoices. |
| Technician | Completes the job on the phone, presents the estimate with financing, captures payment, cashes out earned wages to a Payrocket card. |
| Customer | Receives estimate/invoice by SMS link, sees "$X/mo" beside the total, pays by card/ACH/BNPL/check; no app, no login. |

## The spine

Ledger events: `LedgerEventKind` in `src/ledger/types.ts`. Agent actions: `AgentAction.kind` in `src/agent/types.ts`. Integer cents; balances, GPV, aging and the offer are derived from events only.

| # | Step | Screen | User does | System does (agent) | Ledger events | Acceptance criteria |
|---|---|---|---|---|---|---|
| 1 | Create job | `job/new`, `job/[id]` | Dispatcher enters customer, trade, date. | Emits `job.created` → `assign_job` (**auto** — a reversible calendar move; `notify_owner` at **human** when no tech clears the checks; the owner dial can tighten to draft). | none | (a) Job on `schedule` and the tech's phone within seconds. (b) Proposal logged with rationale and trust level. (c) Dispatcher override logged. |
| 2 | Estimate, financing by default | `estimate/new`, `estimate/[id]`, customer link | Tech builds good/better/best; taps Send. Customer sees a monthly payment on every option. | `draft_estimate` (**draft**) pre-fills from job + price book. Wisetack prequal link generated; "$X/mo" shown by default for options ≥ $500 (assumption, configurable). | none | (a) Options ≥ $500 render "$X/mo" with no toggle. (b) Prequal is soft-pull; no ledger event before acceptance. (c) Approval stored with timestamp + IP; approved lines become the job's lines. |
| 3 | Execution + completion | `job/[id]` | Tech taps Start / Complete; adds photos and change-orders. | Emits `job.completed` → `draft_invoice` (**draft**); `notify_owner` if amount deviates > 10% from estimate (assumption). | none | (a) Completion without an invoice always yields a pending `draft_invoice`. (b) Completion time and tech id stored for payable. |
| 4 | Invoice | `invoice/new`, `invoice/[id]` | Tech or owner reviews the draft, taps Send. Customer gets a pay link. | On `invoice.overdue` → `send_reminder` (**auto**: email first, SMS after 3 days; **human** `notify_owner` after two are ignored or when `customerFlag = frustrated`). | `invoice_issued` (receivables +, revenue −) | (a) Postings sum to zero. (b) Void emits `invoice_voided`; the original is never mutated. (c) First reminder sends with no tap; frustrated customers never get an automated one. |
| 5 | Customer pays | `pay/[invoiceId]` (customer), `invoice/[id]/payment` (tech) | Customer picks card, ACH or BNPL; or the tech photographs a check. | Stripe Connect charge/ACH debit; Wisetack funds the loan; check image → remote capture → settlement. Emits `invoice.paid`, which closes reminders. Deposits and partials supported. | `payment_received` (cash +, receivables −) with `method` ∈ card/ach/check/financing | (a) All four methods produce the same `payment_received` shape; only `method` differs. (b) Check posts on settlement, not on photo; shows as pending until then. (c) Receivables reach 0 on full payment. |
| 6 | Payrocket balance | `banking` (Money) | Owner sees available vs. pending, trailing-90-day GPV, aging. | Balance = sum of `business:cash` postings; Stripe Treasury holds the funds. `cashflow.negative` → `explain_cashflow` (**auto**). | none (derived view) | (a) Matches Stripe Treasury to the cent at daily reconciliation; mismatch alerts the owner. (b) GPV = sum of `payment_received` in the window; check/cash count at half weight in underwriting (`derive.ts`, `underwrite.ts`). |
| 7 | Technician payout | `payout` | Tech taps Cash out (instant to card or standard to bank). Owner sets the payable rule. | Earned pay accrues per completed job (`tech:{id}:payable`, reserved in the enum; accrual rule is v1 work). Instant via Issuing card, standard via Connect payout. | `payout` (cash −, `tech:{id}:card` + or external:bank +; fee → expenses or external:bank per `feePaidBy`) | (a) Cash-out ≤ earned pay. (b) Instant payout is instant; 1% fee shown before confirm (Stripe, Aug 2026). (c) Every `payout` references a `payStubId` or `jobId`. |
| 8 | Working-capital offer & draw | `banking` (offer card) | Owner sees amount, flat fee, remittance %; taps Accept. | `src/ledger/underwrite.ts` computes the offer from trailing-90 GPV (prototype gate: 60 days, $10k; production gate: Stripe Capital's ≥ 3 months). Remittance = 12% of daily `payment_received` (`UNDERWRITING.remittanceRate`). | `financing_draw` (cash +, financing_liability −), `financing_remittance` (cash −, liability +, fee → expenses) | (a) No offer below 3 months of in-platform GPV. (b) Offer is a pure function of ledger events. (c) Liability hits 0 exactly when remittances = draw + fee. |

Cross-cutting: every proposal persists `event`, `action`, `trust`, `rationale`, `status`. Complaints are always **human**; emergencies `page_oncall` at **auto**; `reply_customer` is **auto** only for schedule/balance lookups (policy detail in 04). `trustOverrides` can only tighten trust.

## Non-goals for v1

Prototype screens that do **not** ship in v1 (full cut in 07):

| Group | Routes that wait |
|---|---|
| Comms & agent surfaces | `chat/*`, `customer-chat/index`, `alerts`, `search` (`agent` inbox, `customer-chat/[customerId]`, `activity-log` and the trust dial in `notification-preferences` ship — see 07) |
| Growth & marketing | `website-builder`, `site/[slug]`, `sales-intelligence`, `analytics`, `map`, `import-customers`, `connections` |
| People ops | `payroll`, `pay-stubs`, `pay-stub/[id]`, `shift/[id]`, `timesheets-expenses`, `time-off`, `time-off-requests`, `team/*` |
| Money beyond the spine | `business-bills`, `cards`, `field-os-card` (Issuing waits for Treasury go-live), `cash-flow` (returns once on the ledger), `maintenance-plans` (recurring billing — phase 2), `missing-estimates` |
| Shell | `help-center`, `contact-support`, `developer` |

Also not in v1: proprietary underwriting, direct BaaS, QuickBooks sync, owner web app, multi-location, Spanish UI.

## Success metrics — design-partner phase

Cohort (assumption): 8–12 employer-segment shops, 90 days. Every target below is an assumption to calibrate with the cohort; only the Jobber comparison is verified.

| Metric | Target | Tied to |
|---|---|---|
| Share of invoices paid in-platform (GPV capture) | ≥ 60% of invoiced $ (vs. Jobber ~30%, internal Aug 2026) | Thesis: checks meet remote capture |
| Financing shown → applied on estimates ≥ $2,500 | ≥ 15% apply; ≥ 8% fund | Wedge (high-ticket) is real |
| Owners who say they'd trust a Payrocket deposit account within 90 days | ≥ 30% | PRD v3 tripwire 1 |
| Reminders sent with zero human taps | ≥ 70% of reminders `auto`; < 5% dismissed | Agent trust model holds |
| Technician instant-payout adoption | ≥ 50% of techs cash out at least once/week | Payout is the tech's reason to use the app |
| Advance offer acceptance | ≥ 25% of eligible owners accept; 0 delinquencies > 30 days in cohort | PRD v3 tripwire 3 |
| Blended fintech revenue per shop / month | ≥ subscription price by month 6 (assumption) | PRD v3 tripwire 5 |

## Open questions

1. Financing-by-default threshold: $500 flat or trade-specific? Ships as config.
2. Does a Stripe Treasury account count as "their" deposit account for the ≥ 30% trust question, or must a bank be named?
