# 07 — Banking core: the deep comparison

_Companion to `06-tech-partner-map.md`, digging into the one fork everything hangs on: who holds the
operating account and moves the money. Last reviewed: Aug 31, 2026._

Payrocket holds a **Payrocket Balance** for each contractor business, issues a **debit card** to technicians,
runs **instant payouts**, moves money over **ACH/wire/RTP/FedNow**, and originates **consumer financing** and
**working-capital advances**. The money core is the vendor that makes all of that real. This doc compares the
four candidates — **Stripe Treasury, Column, Increase, Unit** — places the adjacent options, and lands a
recommendation with a concrete migration path.

## The headline (read this first)

**As of July 2026 the landscape bifurcated, and it changes the answer.** Two of the four are now chartered
banks, not middleware:

- **Column** — an OCC-chartered national bank (since 2021) with an API built on top. No middleware layer; the
  bank and the tech company are one.
- **Increase** — as of **July 30, 2026**, its founder acquired a small FDIC-insured bank (Twin City Bancorp,
  WA) and relaunched it as **Increase Bank**. Increase is now bank + tech in one entity, while keeping partner
  banks as an option. The "migrate at scale" target is now a **two-bank race (Column vs Increase)**, not a
  bank-vs-middleware choice.
- **Stripe Treasury** — **not a bank.** A BaaS product on sponsor banks (Goldman, Citi, and — since 2024 —
  Fifth Third, after Stripe dropped Evolve post-Synapse).
- **Unit** — **not a bank.** Classic three-layer BaaS middleware on sponsor banks (Thread, Piermont, Lewis &
  Clark) — the same shape that broke at Synapse.

## The one question that sorts them

Post-Synapse, the question a regulator, a design partner, and our own risk team all ask is the same:
**who actually holds the money, and is there a middleware ledger that can diverge from the bank's ledger?**
That single question separates the four into two chartered banks (Column, Increase) and two non-bank layers
(Stripe Treasury, Unit) — and it's why our own **event-sourced ledger being the source of truth** is the
asset that makes this decision safe either way (see the recommendation).

## At a glance

| | **Stripe Treasury** | **Column** | **Increase** | **Unit** |
|---|---|---|---|---|
| **Is it a bank?** | No — BaaS on sponsors | **Yes** — OCC national bank | **Yes** (since Jul 2026) + partner banks | No — BaaS middleware |
| **Money held at** | Goldman, Citi, Fifth Third | Column N.A. (itself) | Increase Bank / partner banks | Thread, Piermont, Lewis & Clark |
| **Middleware ledger risk** | Low (Stripe, well-capitalized) | **None** (bank == tech) | **None** on-charter | **Highest** (the Synapse shape) |
| **Rails** | ACH, wire, instant payout; RTP/FedNow thinner | ACH, wire, Swift, **RTP + FedNow direct** | ACH, wire, **RTP + FedNow**, Check21 | via sponsor (varies) |
| **Card issuing** | **Stripe Issuing** (we're already on it) | Own BIN, on balance sheet | Own Visa issuing | via sponsor + processor |
| **Lending / capital** | Stripe Capital (turnkey) | **Originate + warehouse + loan-purchase** | Native money movement; lending less documented | via sponsor programs |
| **API / DX** | Excellent, opinionated | Strong, primitives | **Best-in-class, primitives** | Good, adds a ledger seam |
| **Pricing** | Rev-share, quote-only | ~$0.50/ACH, ~$5/wire + minimums (partial public) | Quote-only | Platform + per-acct + interchange, quote-only |
| **2026 posture** | Pruned Evolve, added Fifth Third — fine | Net winner; profitable, founder-owned | Strengthening (new charter, small bank) | Most stressed (−15% staff 2024; sponsor consent orders) |
| **Best for** | Fastest launch on our existing Stripe stack | Scale, direct rails, integrated lending | Engineering-led teams wanting the cleanest API | Turnkey multi-sponsor wrapper (less attractive post-Synapse) |

## The four, in depth

### Stripe Treasury — the launch answer

Not a bank: Stripe's BaaS product, money held at Goldman, Citi, and **Fifth Third** (added July 2024 to power
embedded finance; Stripe dropped Evolve after the Synapse fallout). So there is an intermediary — but a
well-capitalized one whose ledger is not the fragile hand-rolled kind that failed at Synapse. Its decisive
advantage for us: **we are already on Stripe Connect**, so Treasury + Issuing is the smallest possible
integration delta and the fewest new compliance relationships. **Stripe Issuing** gives us the technician
debit card in the same stack, and **Stripe Capital** gives us a working-capital-advance product on day one
without building origination. Rails and instant payouts to debit cards are mature; RTP/FedNow is thinner than
the chartered banks' direct-rail story — verify for our payout SLAs. Pricing is a negotiated revenue-share
(quote-only).

### Column — the scale answer (primary target)

A vertically integrated bank + tech company: the actual bank is **Column N.A.**, OCC-chartered since 2021
(founder William Hockey, ex-Plaid, bought and rebuilt a small national bank). **No middleware layer** — the
cleanest possible answer to the post-Synapse question. Came through the 2023–2025 crackdown a net winner
(never had the sponsor/middleware split regulators were punishing), and it's **profitable and 100%
founder/employee-owned** (~$153M revenue in 2025). Originates directly on its own charter: ACH, Fedwire, Swift,
**RTP (since May 2025) and FedNow**, with direct hardware connections to the Fed and The Clearing House. It's
the **issuing bank on its own balance sheet** (debit/credit/charge/prepaid). The deciding factor for us:
Column's **lending stack** — originate a national lending program on its charter, take **warehouse debt
financing** to scale it, and **programmatic loan purchase** — directly serves our consumer-financing and
working-capital-advance ambitions rather than reselling someone else's program. Pricing is partly public
(~$0.50/ACH, ~$5/wire) with quote-only monthly minimums that can be steep early — model the floor.

### Increase — the co-finalist

Already the least "middleware-y" of the middleware (built its own software, direct Fed connection, ran
programs on partner banks), and **as of July 30, 2026 also a chartered bank** — founder Darragh Buckley
acquired Twin City Bancorp (~$115M assets, WA) with Fed change-of-control approval and relaunched it as
**Increase Bank** (FDIC member), while keeping partner banks (Grasshopper, First Internet, Core) as options.
Its explicit pitch is the anti-Synapse one: the bank and the technology are the same entity, so there's no
middleware ledger to diverge. It arguably has the **best pure developer experience** of the four — clean,
well-documented banking primitives (clients include Ramp, Gusto) — plus its own Visa issuing, ACH/wire/RTP/
FedNow, in one API. The caution: Increase Bank is **brand-new and small** ($115M assets), so its capacity to
hold large aggregate Payrocket Balances and its commercial terms are unproven, and lending-program depth is
less publicly documented than Column's. Choose Increase over Column if API/DX and the partner-bank hedge
matter more than Column's deeper, proven lending stack and longer chartered track record.

### Unit — not recommended as primary

Classic three-layer BaaS middleware between us and multiple sponsor banks (Thread, Piermont, Lewis & Clark;
it offboarded Blue Ridge) — precisely the architecture that broke at Synapse, where independent ledgers can
diverge. Unit's controls are far better than Synapse's, but it's the **structurally riskiest** of the four on
the one question that matters, and the **most stressed**: it cut ~15% of staff in June 2024, and its sponsor
**Thread Bank drew an FDIC consent order in May 2024**. Good API, but adopting it would layer Unit's ledger
between our event-sourced ledger and the bank's — exactly the reconciliation seam we should be removing. Its
current financial health beyond the 2024 layoff is an **open diligence item, not a settled fact**.

## Adjacent options — placed, not chosen

- **Modern Treasury — a different question entirely.** Not a bank and not BaaS: it's a payment-operations +
  double-entry **Ledgers** layer that sits on top of your bank relationships (it launched a managed PSP in
  spring 2026). **This is the layer we've largely already built** with our event-sourced ledger, so it's a
  "buy vs. what we already own" question, not a "who holds the money" question — and we don't need it.
- **Lead Bank** — an actual chartered bank (Jackie Reses, ex-Square Capital) taking fintech programs directly.
  If we ever decide we want a direct bank partner outside the Column/Increase pair, Lead is the leading
  third candidate.
- **Treasury Prime** — a bank-network connector that **laid off ~half its staff in Feb 2024 and pivoted to
  selling to banks**; the restructuring is a stability flag. Only relevant if we wanted to shop across many
  sponsor banks, which the chartered-bank route makes moot.
- **"Do we even need a BaaS yet?"** Given we run Stripe Connect and own our ledger: for launch, **Stripe
  Treasury + Issuing is the minimum-new-vendor path and we may not need a separate BaaS at all.** A dedicated
  bank partner is the *scale* answer, not the *launch* answer.

## Recommendation

**Launch on Stripe Treasury + Stripe Issuing. Migrate the money core to a chartered bank — Column (primary),
Increase (co-finalist) — at scale.** Do not adopt Modern Treasury (we already own the ledger) or Unit (wrong
structure post-Synapse).

**Why Stripe for launch.** We're already on Stripe Connect, so Treasury + Issuing is the smallest integration
delta and the fewest new compliance relationships; Stripe Capital hands us a working-capital-advance product
on day one; and because **our event-sourced ledger is the source of truth, we use very little of Stripe's
ledger** — we treat Treasury as a rails+account+card execution layer and reconcile it against our own ledger.
That posture is exactly what makes a later swap feasible: we never marry a vendor's ledger model.

**Why a chartered bank at scale.** Economics — Stripe's revenue-share compresses interchange and float, while
Column's ~$0.50/ACH + $5/wire + keeping our own interchange and deposit interest is structurally cheaper at
volume, and float/interest on Payrocket Balances becomes a real revenue line only close to the bank. Risk —
removing the intermediary entirely (bank == tech) is the strongest post-Synapse posture when we hold operating
balances for thousands of businesses. Lending — **Column's originate + warehouse + loan-purchase stack is the
tiebreaker**, serving our financing ambitions on a charter rather than reselling a program. Increase is the
strong co-finalist (nicest API, now a single-entity bank with a partner-bank hedge); weigh its
brand-new-small-bank execution risk against Column's deeper, proven lending stack.

## Migration path — a swap, if we keep the abstraction honest

Because rails live behind a single interface (`_shared/rails.ts`) and **our ledger is authoritative**, moving
banks is closer to writing a new adapter than a rewrite — provided we avoid the traps.

**What makes it a swap.** Stripe, Column, and Increase all expose the same conceptual primitives — accounts,
transfers, cards, entities, webhooks, idempotency keys. Each vendor is an adapter behind our interface
(`createAccount`, `initiateACH`, `initiateWire`, `issueCard`, `instantPayout`, `ingestWebhook → ledger
event`). Switching = a new adapter + remapping webhook payloads to our internal events. Our ledger,
reconciliation, and product surface are untouched. **Build the adapter interface now**, implement Stripe
first, and keep it honest so the second adapter is additive.

**What makes it a rewrite (the traps to plan around):**

1. **Never let the vendor's ledger become authoritative.** Keep our event-sourced ledger the source of truth;
   treat vendor balances as reconciliation targets. If Stripe/Unit objects become authoritative anywhere, we
   rewrite that later.
2. **Card BINs don't port.** Migrating issuing means **re-issuing every technician card on the new bank's
   BIN** — PANs, Apple/Google Pay tokens, and cards-on-file all change. This is the heaviest single cost for a
   debit-card product; plan a dual-run reissue in waves, not a cutover.
3. **Account + routing numbers change.** Payrocket Balances get new numbers on the new bank; anything with the
   old numbers (contractor direct deposits, ACH debits) must migrate — favor RTP/instant to avoid stranded
   ACH mandates.
4. **KYC/KYB re-verification.** The new bank runs its own onboarding; plan a re-KYC or a portfolio transfer
   with regulatory sign-off.
5. **Loans don't transfer cleanly.** Originations under Stripe's program run off (or are sold); new
   originations go on the new charter.

Sequencing: adapter interface now → Stripe adapter → Column/Increase adapter → migrate new accounts first →
reissue cards in waves → port ACH mandates to instant rails, running **dual-vendor** through the transition.
Our event-sourced ledger is what lets us run both banks at once and reconcile.

## Diligence questions before signing

**All four.** Exact economics in writing (interchange split, per-transfer, monthly minimums, float/interest
share). FDIC pass-through insurance mechanics per beneficiary — *the* Synapse failure mode: who keeps the
FBO ledger of record, and can we pull the bank's ledger via API for daily three-way reconciliation? Wind-down:
if the vendor fails, how do contractor funds get released and on whose ledger — who can lock out our users.

**Stripe Treasury.** Which sponsor backs our accounts (Goldman/Citi/Fifth Third) and can we choose?
Treasury roadmap commitment. RTP/FedNow coverage and instant-payout SLAs. Consumer-vs-business account limits
under Connect. Stripe Capital: who bears credit risk, approval rates for trades SMBs, revenue share.

**Column.** Monthly minimums and how they scale (can be steep early). Deposit-concentration limits for holding
large aggregate balances. Lending specifics: consumer-financing mechanics, warehouse terms, loan-purchase
pricing. Support depth/SLAs (Column runs lean for its volume).

**Increase.** Capital plan and deposit capacity for a $115M-asset bank scaling to hold thousands of balances —
can a bank that size hold our aggregate float? Which programs run on Increase Bank vs partner banks, and do we
get the charter? Lending depth for financing/advances (less documented). Conditions on the Fed/FDIC approval.

**Unit.** Current financial health and runway (post-2024 cut). Which sponsor backs us and its enforcement
status (Thread's May-2024 consent order). The middleware-ledger question head-on: how and how often does
Unit's ledger reconcile to the sponsor's, and how are discrepancies resolved — no signature without a
satisfying answer.

## Flagged — not verified, get in writing

- No published pricing for Stripe Treasury, Increase, or Unit — all quote-only; only Column has partial public
  rates. No numbers here are fabricated.
- Unit's current (2026) headcount, runway, and financial health beyond the confirmed June-2024 layoff.
- Increase Bank's scaling capacity and commercial terms — the charter is weeks old; whether all programs move
  onto Increase Bank vs partner banks is unconfirmed.
- Column's and Increase's exact consumer-financing / working-capital-advance mechanics (eligibility, credit
  risk, warehouse terms) — described at a high level publicly; confirm directly.
- Current status of individual sponsor-bank consent orders (Piermont, Thread); Blue Ridge's OCC order was
  terminated late 2025.
- RTP/FedNow specifics for Stripe Treasury and Unit depend on the assigned sponsor bank.
