# 06 — Tech partner map

_Build-vs-buy across the whole stack. Last reviewed: Aug 31, 2026._

Payrocket is a fintech-native, mobile-first operating system for the trades. Most of the stack is a
commodity we should **buy** so we can spend our engineering on the two things that are actually the
product: the **event-sourced money ledger** and the **agentic layer**. This doc names a recommended
partner for every layer, the credible alternatives, a rough cost model, and what would make us revisit.

Prices are US, 2026, and directional — anything money-critical is a term-sheet conversation, and the
figures flagged _(verify)_ came from third-party trackers, not the vendor's own rate card. Choices we've
already made are marked **DECIDED**.

## The one decision everything else hangs on

There is exactly one fork that reshapes the rest of the map: **who holds the operating account and moves
the money** — the Payrocket Balance, the technician card, payouts, advances.

- **Path A — All-Stripe.** Connect + Treasury + Issuing + Capital + Stripe Tax. Fastest to launch, one
  integration, one reconciliation surface, one bill. You cede margin and product control, and Treasury is
  middleware on a sponsor bank rather than a bank.
- **Path B — Column-core.** A chartered bank that is also the API (Column) as the money core, with Lithic
  issuing, Parafin capital, Avalara tax. Structurally cleaner (no sponsor-bank chain of the kind that blew
  up across 2023–2025), better unit economics, more control — at a higher build cost and a real bank
  relationship to manage.

**Recommendation: launch design partners on Path A, architect so the ledger doesn't care.** Our ledger is
already the source of truth (postings, not vendor balances), and the rails live behind `_shared/rails.ts`.
That abstraction is what lets us start on Stripe for speed and migrate the money core to Column when volume
makes the margin and control worth the build — without the app or the ledger noticing. Keep every rail
mockable (`FIELD_OS_RAILS=mock`) so neither path is load-bearing in dev.

## Recommended stack at a glance

| Layer | Pick | Status | Alternatives | Rough cost | Revisit when |
|---|---|---|---|---|---|
| Card processing / platform payments | **Stripe Connect** | DECIDED | Finix, Adyen | ~2.9% + $0.30 + Connect fees | >$50M volume → Finix payfac bake-off |
| Operating account + banking core | **Stripe Treasury → Column** | fork | Increase, Unit | usage / per-transfer | scale, margin, control |
| Card issuing (tech/business card) | **Stripe Issuing** (A) / **Lithic** (B) | tied to fork | Marqeta | ~$0.10/auth + interchange share | follows banking core |
| Instant payout to techs | **Stripe Instant Payouts** + RTP/FedNow | — | Visa Direct | ~1.5% (min ~$0.50); A2A ~cents | when A2A bank coverage is enough |
| Consumer financing (pay over time) | **Wisetack** | DECIDED | Sunbit (2nd-look), Hearth | 3.9% MDR, $500–$25k | big-ticket → LendingClub cap lift |
| Working capital (owner advances) | **Stripe Capital → Parafin** | fork | Pipe | fixed factor + % holdback | own the economics → Parafin |
| Bank linking / aggregation | **Plaid** | — | MX, Finicity | per-item + per-product | add 2nd source at underwriting scale |
| Sales tax on invoices | **Stripe Tax → Avalara** | — | (not Anrok — SaaS-only) | ~0.5%/txn → sub + filing | multi-state filing gets heavy |
| Embedded payroll | **Check (checkhq)** | — | Gusto Embedded | quote (platform + PEPM) | — |
| SMS to customers | **Twilio** | DECIDED | Telnyx | ~$0.008/seg + carrier fees | SMS spend material → Telnyx |
| Voice / masked calling | **Twilio Voice** (build on Voice, not Proxy) | — | Telnyx | per-min both legs + number rental | — |
| Push to team | **Expo Push** | DECIDED | OneSignal | free | rich segmentation/campaigns |
| Transactional email | **Resend** | — | Postmark, SES | ~$20/50k | deliverability-critical → Postmark |
| Lifecycle / orchestration | **Customer.io** _or_ **Knock** | later | Loops, Braze | ~$100/mo+ | when we run journeys |
| Mobile framework | **Expo / React Native** | DECIDED | — | — | — |
| Build / submit / OTA | **EAS** | DECIDED | Fastlane self-host | $199/mo Production tier | build-credit/MAU burn |
| Maps / geocoding / routing | **Google Maps Platform** | — | Mapbox | ~$5/1k geocode (verify) | cost → Mapbox |
| Backend (DB/auth/functions/storage) | **Supabase** | DECIDED | Neon+Clerk, RDS+Cognito | $599/mo Team + overages | HIPAA/enterprise SLA → Enterprise |
| Object storage (photos/docs) | **Cloudflare R2** | — | Supabase Storage, S3 | $0.015/GB, $0 egress | — |
| Web hosting (marketing + web app) | **Vercel** (app) / **Cloudflare Pages** (marketing) | — | Netlify | $20/user + usage | overage surprises |
| CDN / DNS / WAF | **Cloudflare** | — | Fastly | free → ~$200/mo Business (verify) | bank partner wants Enterprise SLA |
| Product analytics | **PostHog** | — | Amplitude, Mixpanel | usage, ~1M events free | RN replay maturity |
| Error / crash / APM | **Sentry** | — | Grafana Cloud, Axiom, Datadog | free → ~$80/mo Business | backend log volume → Grafana/Axiom |
| KYC (owners) + KYB (businesses) | **Persona + Middesk** | — | Alloy (orchestration), Stripe Identity | ~$0.50–$5/check (verify) | partner mandates a vendor |
| SOC 2 automation | **Vanta** | — | Drata, Secureframe | ~$7.5k–$57k/yr + auditor | before first enterprise/bank ask |
| Secrets | **Doppler** | — | AWS Secrets Mgr, 1Password | ~$21/user/mo | SOC 2 → SSO/audit tier |
| Internal admin | **Retool** now → custom later | — | Appsmith, Supabase-native | ~$10–65/user | ops scale / seat cost |
| Agentic core (LLM) | **Anthropic Claude** | DECIDED | OpenAI (fallback) | per-token | — |

---

## A. Financial rails — the part that is the product

**Card processing / platform payments — Stripe Connect (DECIDED).** Connect is purpose-built for a platform
paying out to many sub-merchant contractor businesses: onboarding, KYC, 1099s, and native pairing with
Treasury/Issuing/Capital. Staying here avoids a premature re-platform. **Finix** is the "graduate off Stripe
and own the payfac" option worth a real bake-off once volume (>$50M) makes interchange margin matter;
**Adyen** is enterprise/global scale and overkill for a US-only trades platform today.

**Operating account + banking core — Stripe Treasury now, Column at scale (THE FORK).** Treasury is the
fastest path and bundles into the Stripe stack; it is middleware on a sponsor bank, not a bank. **Column** is
a chartered bank that is also the API — direct Fed access, ACH/wire/FedNow origination, real ledger
primitives, and the structurally cleanest answer to the sponsor-bank turmoil of 2023–2025. **Increase** is
the same "close to the metal" philosophy with excellent API quality. **Do not make Unit the primary in 2026**
— it cut ~15% of staff and the classic fintech→BaaS-middleware→sponsor-bank model is under heavy regulatory
pressure (Synapse fallout still shapes diligence).

**Card issuing (Payrocket Card) — follows the banking choice.** Path A → **Stripe Issuing** (spend straight
from the Treasury balance, one stack). Path B → **Lithic** (developer-first, clean fit with Column/Increase,
transparent pricing). **Marqeta** is the most configurable but enterprise-weight and over-scaled for us now.
Keep issuing aligned with the bank core or reconciliation gets painful. Interchange revenue-share turns this
line net-positive at volume.

**Instant payout to techs — Stripe Instant Payouts + RTP/FedNow.** Instant pay is a headline retention
feature. Card-rail instant (Stripe, ~1.5% min ~$0.50) works everywhere today; layer **RTP/FedNow** for
account-to-account instant at ~cents as bank coverage keeps climbing (RTP limit is now $10M), with card-rail
as the fallback where the receiving bank isn't reachable. Column/Increase originate FedNow/RTP directly —
another point for Path B.

**Consumer financing / pay-over-time — Wisetack (DECIDED), add Sunbit as second-look.** Wisetack is
purpose-built for in-home services: soft-pull, ~74% approval, merchant-friendly economics, flat **3.9% MDR**
(rising to ~5.5% for 24-mo 0% promos), **$500–$25,000** per job, borrower APR 0–35.9%, payout 1–3 days. Its
real limit is the **$25k cap** — the **Nov-2025 LendingClub partnership** is set to lift the ceiling toward
~$25k–$100k in 2026 _(verify it has actually shipped before promising >$25k to merchants)_. Add **Sunbit** as
a near-prime second-look to lift blended approval; **Hearth/GreenSky** for big-ticket. Note **GreenSky** is
now Sixth Street-owned (divested by Goldman), still securitizing but no longer bank-backed.

**Working capital / owner advances — Stripe Capital now, Parafin at scale (FORK).** The "draw against your
collections" feature. **Stripe Capital** auto-generates offers from Stripe volume — near-zero build, but you
cede the economics and product to Stripe. **Parafin** is the purpose-built embedded-capital-for-platforms
play ($2B+ funded across DoorDash/Amazon/Gusto/Walmart by 2026): you own branding and economics, underwrite
off the collections flowing through our rails, at a bigger integration cost. **Pipe** is a credible
alternative — diligence its _current_ embedded product, not its 2021 revenue-trading brand. Factor rates and
platform rev-share are deal-specific — _get term sheets._

**Bank linking / aggregation — Plaid.** Widest US coverage, best DX, and the Assets/Cash-Flow products we'd
use to underwrite owner advances. **MX** for cleaner enriched cash-flow signals; **Finicity (Mastercard)** for
underwriting-grade attributes. Watch the CFPB 1033 open-banking pricing fight and lock data-cost terms
contractually. Likely don't need a second aggregator until underwriting volume justifies it.

**Sales tax on invoices — Stripe Tax now, Avalara when filing gets heavy.** The real gotcha is that
**labor vs. materials taxability varies wildly by state** for home services. **Stripe Tax** (~0.5%/txn) is the
pragmatic start given our stack; graduate to **Avalara** for depth on physical/labor/materials + multi-state
returns filing. **Not Anrok** — excellent, but SaaS/digital-goods-specialized and the wrong vertical for
physical trades invoices.

**Embedded payroll — Check (checkhq).** We total approved hours and hand off; Check is the purest embedded
payroll infra — we own the UI, Check holds the money-transmitter licenses, tax calc, multi-state filing, and
direct deposit, and it raised a **$75M Series C led by Stripe (2025)**. **Gusto Embedded** has more brand and
pre-built UI but is less white-label-pure. Cost is quote-only (platform fee + per-employee-per-month). No
pre-built UI means a real build for run-payroll and tax-setup flows.

## B. Communications

**SMS to customers — Twilio (DECIDED).** Deepest tooling and the best 10DLC UX. **Start A2P 10DLC brand +
campaign registration now** — it's mandatory and takes 3–7 business days (longer with vetting); unregistered
traffic gets filtered. One-time brand ~$4 + campaign vetting ~$15, monthly campaign ~$1.50–$10; ~$0.008/segment
plus carrier pass-through _(AT&T raised carrier fees ~Apr 2026, Verizon ~May 2026 — re-check)_. **Telnyx** is
the cost swap when SMS spend becomes material.

**Voice / masked calling — Twilio Voice.** Build masked customer↔tech pairing on **Voice + a managed number
pool**, _not_ on Twilio Proxy (Proxy has felt like maintenance mode and Twilio has EOL'd adjacent higher-level
APIs — confirm its lifecycle before depending on it). Per-minute both legs + ~$1–2/number/mo.

**Push to team — Expo Push (DECIDED).** Free, wraps APNs/FCM, native to our Expo stack. `expo-notifications`
is service-agnostic, so moving to **OneSignal** later (rich segmentation, scheduled/A-B campaigns, delivery
analytics, web push) isn't a rewrite. Handle push receipts to prune expired tokens.

**Transactional email — Resend.** Best DX for our JS/RN stack, React-email templating, 3k/mo free then ~$20/50k.
**Postmark** if receipts/resets become deliverability-critical (~$1.50/1k); **SES** for rock-bottom cost
(~$0.10/1k) if we'll operate deliverability ourselves. Keep transactional on a **separate subdomain** from
marketing; set SPF/DKIM/DMARC.

**Lifecycle / orchestration — later.** When we run journeys, split cleanly: **Customer.io** for
marketer-run behavioral campaigns across email+SMS+push, _or_ **Knock/Courier** if the real need is a
developer notification-routing layer over our existing Twilio/Resend/Expo. Don't buy both.

## C. Apps & client

**Mobile — Expo / React Native (DECIDED)**, thin (reads derived state, posts commands; no money math).

**Build / submit / OTA — EAS (DECIDED).** Managed builds + Submit + Update (OTA). Production tier ~$199/mo
(50k Update MAU included, then ~$0.005/MAU). **OTA can't ship native changes or behavior that dodges store
review** — finance apps are scrutinized harder, so keep OTA to JS bug-fixes. Fastlane self-host saves money
but you own signing/provisioning pain.

**Distribution — App Store Connect / TestFlight + Google Play Console.** Apple $99/yr, Google $25 one-time.
Publish under an **Organization account (D-U-N-S required)** — a fintech app generally can't ship under an
individual account, and both stores have **financial-services declarations** (Play's personal-loans/APR
disclosure; Apple's licensed-entity proof for banking/lending). Expect longer, stricter review and demo-account
requests — build a review buffer into launch. Store IAP commission generally **does not** apply to real-world
money movement, but confirm the revenue model against IAP rules.

**Maps / geocoding / routing — Google Maps Platform.** Best geocoding accuracy + live traffic for dispatch
ETAs. **Mapbox** is cheaper and more customizable if accuracy tolerance is looser. Google restructured pricing
in 2025 toward per-SKU monthly free allotments — _verify current SKU allotments against our call mix_, cache
geocodes, and don't re-geocode static addresses (mobile map loads bill differently and add up).

## D. Platform & hosting

**Backend — Supabase (DECIDED).** Postgres + Auth + Edge Functions + Storage in one platform; fastest for a
small team, and Postgres keeps us portable (vs. a proprietary store). SOC 2 Type II: yes. **HIPAA is
Enterprise-only with a signed BAA.** The fintech rule that matters: **keep regulated data — PANs, full bank
creds, raw KYC PII — out of Supabase**; hold it with the processor/BaaS/KYC vendor and store only tokens and
status. That also keeps our SOC 2 scope small. Team tier $599/mo + overages; Enterprise is where SSO
enforcement, audit logging, HIPAA and the SLAs a bank partner asks for live.

**Object storage — Cloudflare R2.** Job photos are read-heavy and served repeatedly — **R2's $0 egress** is
where S3 (~$0.09/GB egress) quietly balloons. $0.015/GB-mo, S3-API-compatible. Use Supabase Storage only for
small auth-gated docs where RLS integration saves work.

**Web hosting — Vercel (app) + Cloudflare Pages (marketing).** Vercel for the React/Next customer web app
(best DX, preview deploys; watch usage overages — set spend limits). Cloudflare Pages for the mostly-static
marketing site (generous free tier, unlimited bandwidth). Keep them separate projects so marketing spikes
don't bill against app compute.

**CDN / DNS / WAF — Cloudflare.** DNS + CDN + WAF + bot/DDoS in one pane, consolidated with R2/Pages. Business
(~$200/mo, _verify_) adds custom WAF rules; a fintech app eventually needs **Enterprise** for the SLA and audit
logging a bank/lending partner asks for.

**Secrets — Doppler.** Syncs cleanly across Supabase Edge Functions, EAS, Vercel, and CI from one source of
truth — better multi-platform DX than wiring each cloud's native store. For SOC 2 you'll want the tier with
audit logging + SSO/SCIM. Never keep prod secrets in EAS/Vercel plaintext env or the repo.

## E. Data & analytics

**Product analytics — PostHog.** Collapses analytics + session replay + feature flags + experiments into one
bill with a generous free tier (~1M events/mo) and a self-host option — flags to gate features, replay to debug
field-tech UX. Meter across events/replays/flag-evals, so set billing limits; verify RN replay maturity for our
Expo version. **Amplitude/Mixpanel** are the deeper-analytics alternatives.

**Error / crash / APM — Sentry.** Purpose-built for RN/Expo (source maps, native crash symbolication, release
health). Free → ~$80/mo Business; set spike protection (an error loop burns quota) and keep source-map upload
in CI. Add **Grafana Cloud** or **Axiom** for cheap backend logs/metrics later; reserve **Datadog** for real
infra scale and budget.

## F. Identity, risk & compliance

**KYC + KYB — Persona (owners) + Middesk (businesses).** Onboarding businesses to banking/lending needs **KYB**
(entity confirmation, EIN/SOS registration, beneficial-owner resolution, watchlists) — **Middesk** is the
specialist — plus **KYC** on the owners via **Persona**'s configurable flows. **Alloy** sits _above_ these as a
decisioning/orchestration layer — add it when we juggle multiple data sources, not day one. **Stripe Identity**
is cheap KYC-only, weak on KYB. This layer is effectively **mandated by the sponsor-bank/BaaS partner** — align
the vendor with what they'll accept before signing. Keep raw PII with the vendor, tokens with us.

**SOC 2 automation — Vanta.** Widest integration/auditor network; automates evidence collection + continuous
monitoring across Supabase/AWS/GitHub. **Type I in ~4–8 weeks; Type II needs a 3–12 month observation window**
(commonly 6) — realistically **6–9 months to a first Type II report**, so start early: bank/lending partners
and enterprise customers will ask. ~$7.5k–$57k/yr + a separate auditor (~$10k–$40k). **Drata/Secureframe** are
close comparables.

**Internal admin — Retool now, custom later.** Gets an ops/underwriting/support console live in days against
Postgres. A fintech admin touches sensitive data, so you need RBAC + audit logs + SSO (Business/Enterprise
tiers) — and enforce Supabase RLS + least-privilege regardless of tool. Migrate high-traffic internal flows to
a Supabase-backed custom admin once workflows stabilize and per-seat cost bites.

## G. The agentic core

**LLM — Anthropic Claude (DECIDED).** The agent layer (triage → auto/draft/human proposals, each with a
rationale) is core product, not a commodity. Keep the provider behind an interface with **OpenAI** as a
fallback. RAG, when needed, rides **pgvector in Supabase** rather than a new vector vendor.

---

## Phasing — what to wire now vs later

**Now (design-partner phase):** Stripe Connect + Treasury + Issuing + Capital, Wisetack, Plaid, Stripe Tax,
Twilio SMS, Expo Push, Resend, Supabase, EAS, Sentry, PostHog. Enough to run real money for a handful of
partners with the least build.

**Before real scale / a bank ask:** start SOC 2 (Vanta) and the A2P 10DLC registration immediately — both have
long lead times. Add Persona + Middesk when the banking/lending features onboard real businesses. Stand up
Cloudflare + R2 as media and traffic grow.

**At scale (margin & control):** run the Path A→B migration on the money core (Column + Lithic + Parafin +
Avalara), evaluate Finix for the payfac, and Telnyx if SMS spend is material. The `_shared/rails.ts`
abstraction is what makes this a swap, not a rewrite.

## Flagged — confirm before budgeting or promising

- Embedded-finance economics (Issuing interchange share; Capital/Parafin factor + rev-share; KYC/KYB per-check
  rates; aggregator per-product pricing) are all **deal-specific** — get written term sheets.
- **Wisetack↔LendingClub** higher-cap rollout timing and final cap — announced Nov 2025; confirm it shipped
  before promising >$25k jobs.
- **A2P 10DLC** current carrier surcharges (raised spring 2026) and the exact Twilio per-segment rate.
- **Google Maps** per-SKU free allotments after the 2025 restructure.
- **Cloudflare Business** and **Retool** current seat/tier pricing.
