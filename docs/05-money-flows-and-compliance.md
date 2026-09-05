# 05 — Money flows & compliance

Purpose: every dollar movement on the wedge spine, who is legally on the hook, and what must be in writing before the first real dollar. Not legal advice.

## A. Flow table

The ledger records *what happened*; Stripe/Wisetack hold *the cash*; Payrocket's own operating account never touches customer or business money.

| # | Flow | Rail / vendor | Regulated party | Payrocket holds / never touches | KYC/KYB | Ledger event |
|---|---|---|---|---|---|---|
| 1 | Card payment | Stripe Connect (2.9% + 30¢, Aug 2026) | Stripe (MoR, PCI) | Never touches card data (Elements) | Business KYB via Connect | `payment_received` (`card`): +`business:cash` −`business:receivables`; fee → `business:expenses` |
| 2 | ACH payment | Stripe Connect ACH | Stripe (ODFI side); Payrocket likely NACHA Third-Party Sender — confirm with Stripe | Never touches bank creds | Business KYB; bank verified by Stripe | `payment_received` (`ach`); reversal window = pending on derived balance |
| 3 | BNPL | Wisetack (3.9% merchant fee; up to $65k, 3–120 mo, 0–35.9% APR, Jun 2026) | Wisetack's bank partners originate | Wisetack funds merchant net of 3.9%; Payrocket never touches proceeds or consumer credit data | Consumer: Wisetack soft pull. Business: separate Wisetack merchant onboarding | `payment_received` (`financing`), net amount; 3.9% → `business:expenses`. Referral rev-share is Payrocket revenue, off this ledger |
| 4 | Check (mobile capture) | Stripe Treasury check deposit (Fifth Third / Celtic) | Sponsor bank (Reg CC) | Image goes device → Stripe; no long-term image storage (assumption — confirm with Stripe) | Business KYB + Treasury account | `payment_received` (`check`); availability hold = pending |
| 5 | Settlement to balance | Connect → Treasury financial account (FDIC pass-through to $250k) | Sponsor bank holds; Stripe is program manager | Funds sit in the business's own Treasury account, not Payrocket's | Treasury KYB beyond Connect — confirm scope | None; `business:cash` is derived from #1–4 minus #6–11 |
| 6 | Tech instant payout to card | Issuing card funded from Treasury (instant 1% of volume) | Stripe / issuing bank | Never holds; `tech:{id}:card` is a sub-balance of the business's account | Cardholder KYC via Stripe | `payout`: −`business:cash` +`tech:{id}:card`; 1% fee → `business:expenses` or `external:bank` per `feePaidBy` |
| 7 | Standard payout to bank | Connect payouts (0.25% + 25¢) | Stripe | Never touches | External account verified by Stripe | `payout`: −`business:cash` +`external:bank` |
| 8 | Payroll net pay (post-wedge; enum reserved) | Treasury ACH push; tax filing off-spine (payroll provider later) | Sponsor bank | Withholding parked in `business:tax_withheld`; Payrocket is not remitter of record | W-4/I-9 collected in-app (assumption) | `payroll_run` then `payout` |
| 9 | Business bill (post-wedge; enum reserved) | Treasury ACH / check; Issuing for card vendors | Sponsor bank | Never touches | Vendor: none | `bill_paid`: −`business:cash` +`external:vendor` |
| 10 | Working-capital advance | Stripe Capital (flat fee, % of daily sales, ≤18 mo, ≥3 mo history) | Celtic lends; Payrocket refers | Never touches; Payrocket computes eligibility from GPV, Stripe underwrites | Stripe's own review | `financing_draw`: +`business:cash` −`business:financing_liability` (liability runs negative) |
| 11 | Remittance | Daily holdback, or account debit 1.5% if Payrocket initiates — confirm which | Stripe | Never touches | — | `financing_remittance`: −`business:cash` +`business:financing_liability`; fee → `business:expenses` |
| 12 | Tech card spend | Stripe Issuing (interchange share via sales) | Stripe / issuing bank | Never touches; Payrocket sets MCC and per-txn caps | Cardholder KYC (#6) | `expense_logged`: −`tech:{id}:card` +`business:expenses`, refs `jobId` |

Platform-side costs off the business ledger: $2/month per active connected account, 1099 e-file $2.99 (Stripe Connect, Aug 2026).

## B. Compliance map

| Domain | Vendor covers | Payrocket owns |
|---|---|---|
| Money transmission | Stripe is MoR and Treasury program manager; sponsor bank holds funds. In the standard sponsor-bank model Payrocket is the bank's technology agent and avoids state MTLs | Program design grants the exemption, not the vendor: never route funds through a Payrocket account, never move money the bank hasn't authorized. **Get Stripe's written position that this program is MTL-exempt in launch states**; counsel reviews it |
| KYB of the business | Connect + Treasury verify identity and beneficial owners to the bank's BSA/AML standard | Clean in-app collection, "needs info" states, no collecting before verified. Wisetack runs its own merchant KYB — two flows, one UX |
| Sanctions / OFAC | Stripe screens businesses, cardholders, payout destinations; Wisetack screens consumers | Vendors paid via bill pay, if Stripe doesn't (confirm); a procedure for Stripe holds. No standalone OFAC program at v1 |
| PCI | Elements keeps card data out; SAQ-A scope | Never log or proxy PANs; annual SAQ-A |
| NACHA | Stripe holds the ODFI relationship | Likely Third-Party Sender duties (registration, 2026 fraud-monitoring rule) — confirm with Stripe |
| 1099-NEC | Stripe e-files ($2.99) | W-9 collection; W-2 vs 1099 is the business's decision, Payrocket must not steer it |
| Payroll tax | Not covered; Treasury moves net pay only | Embed a payroll provider before enabling withholding, or ship contractor-only payroll at v1 |
| Commercial-financing disclosure (CA SB 1235, NY, VA, UT, CT, FL, GA, MO) | Stripe Capital produces the lender disclosure | Payrocket surfaces the offer and may be a "broker" under CA's regime — confirm with counsel. UDAAP on offer marketing is Payrocket's regardless |
| Consumer lending (BNPL) | Wisetack's bank partners hold licences, TILA/Reg Z, adverse action | Presentation only: no steering, no "guaranteed approval," consent to share job data |
| Data / privacy | Stripe holds card, bank, identity data | Job, customer, tech PII in Postgres; encryption; agent-runtime access logs |
| Deposit insurance | FDIC pass-through via Fifth Third / Celtic | Accurate "held at X Bank, Member FDIC" copy; never "Payrocket is a bank" |

## C. In writing before the first real dollar

Without items 1–2 in the contract, launch payments-only (PRD tripwire 2; ADR-1).

1. **Stripe** — contractual daily (or real-time) independently-audited reconciliation between Treasury balances and the sponsor bank's core; the report we receive and who signs it.
2. **Stripe** — named FBO sub-account structure per business, with FDIC pass-through confirmed in writing by Fifth Third or Celtic, not Stripe marketing.
3. **Stripe** — written position that Payrocket is not a money transmitter under this program in launch states; whether Stripe covers NACHA TPS registration for Connect ACH.
4. **Stripe** — contingency if a sponsor-bank relationship is disrupted: fund access, card access, migration timeline.
5. **Stripe** — Treasury and Issuing pricing at our volume (both "via sales"), and Issuing interchange share.
6. **Stripe** — Capital: when the 3-month clock starts, whether check and Wisetack volume count toward eligibility, and holdback vs 1.5% account debit on remittance.
7. **Stripe** — check-image retention and Reg CC hold rules for Treasury mobile deposit.
8. **Wisetack** — platform revenue-share on the 3.9% fee, exclusivity/minimum term, home-services approval rate vs blended.
9. **Wisetack** — whether Stripe KYB satisfies merchant onboarding; funding SLA to the merchant (the ledger needs a settlement date, not "approved").
10. **Counsel** — whether surfacing a Stripe Capital offer makes Payrocket a broker under CA SB 1235 / NY CFDL requiring its own disclosure.

## D. Balance presentation — one balance, four envelopes (spec, parked with money)

*Added Sep 5 2026 from Kapil's BILL-prototype review: the pattern to reuse when the Payrocket
balance ships. UI spec only — the LEDGER already supports it (envelopes are derived views over
accounts; nothing new is stored).*

The balance screen leads with ONE number and immediately shows the arithmetic that composes it,
so a scary total becomes a plan (BILL: "$29.7K + $18.3K + $14.2K + $22.1K = $84,250"):

| Envelope | Derivation (ledger accounts) | Sub-line (the consequence) |
|---|---|---|
| **Spendable now** | business:cash − the three reservations below | "Safe to spend or draw" |
| **Crew pay · reserved** | sum of tech:{id}:payable accruals | "N techs · next cash-out Friday" |
| **Taxes · set aside** | configurable % of payment_received (rule, not account, until Tax ships) | "X% of every job, automatically" |
| **On its way** | receivables where an invoice is `sent` + checks pending settlement | "N invoices · oldest M days" |

Rules: the envelope math is DISPLAYED as an equation summing to the headline balance, to the cent
(rule 3: every figure a ledger derivation — no client math). Each envelope row is tappable and
lands on the list that explains it (crew pay → payables by tech; on its way → open invoices).
Every automated movement between envelopes carries the ⚡ agent badge and an activity row, and a
"Why this sits here" expander gives the plain-words rationale (BILL's treasury panel pattern).
Related: the cash-flow surface adopts the "Next gap: <date> · $X before <cause>" callout —
date + amount + cause, ending in a verb (Draw or Chase), never a bare projection chart.

## Open questions

1. Is payroll on the v1 spine, or contractor-payout-only until a payroll provider is embedded?
2. Does Sunbit-via-Stripe as a second BNPL option change the Wisetack negotiation enough to run both from day one?
3. Launch-state list — the MTL and disclosure answers above depend on it.
