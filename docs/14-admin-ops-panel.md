# 14 — Payrocket admin panel (internal back-office)

*Feature map, Sep 21, 2026 (Kapil's ask: manage tenants, subscriptions, templates, analytics,
payment queues, communication, role configuration — plus website builder templates, quote/invoice
templates by trade, and the customization model). Opus's compliance/ops review folded in same day.
This is ops.payrocket.ai: a separate app on the prod spine, staffed by us, never visible inside
the tenant product. Nothing here is scheduled yet; build order and buy-vs-build at the bottom.*

## The customization model (decide this first — every template feature hangs off it)

Three layers, each overriding the one below, so we can ship improvements without clobbering a
tenant's edits:

1. **System default** — Payrocket-authored, versioned, updated from the admin panel.
2. **Trade pack** — per-industry defaults layered on top (HVAC vs. landscaping vs. pool/spa):
   quote layouts, after-visit summary sections (the prototype's `TRADE_FORMAT` made real),
   price-book seeds, checklists, warranty language, website theme.
3. **Tenant override** — what the owner customizes in-app. Structured, not freeform HTML:
   brand tokens (logo, color, business info — pulled once, applied everywhere), editable text
   blocks (intro, terms, warranty, payment instructions), field toggles (show/hide PO number,
   tech name, photos), numbering schemes, default due terms / deposit % / tax rate, per-document
   live preview with sample data.

Admin-panel rules: compliance text (financing disclosures by state, e-sign language) is **locked**
— tenants can't edit or hide it; a system-default update flows to every tenant EXCEPT fields they
overrode (and the panel shows the drift: "142 tenants on v3, 9 pinned to v2 by overrides").
Every rendered document records which template version produced it — a quote from March must
re-render as it looked in March.

## Feature areas

### 1 · Tenant management
- Directory: search, status (trial / active / past-due / churned / suspended), plan, GPV, seats,
  sign-up date, health score.
- Tenant detail: users & roles, rails status, feature flags, usage summary, support-touch history.
- Lifecycle: create, suspend, close, merge duplicates; **impersonate/view-as** (read-only, fully
  logged, tenant-visible banner).
- Onboarding pipeline: KYB status, missing docs, Stripe Connect onboarding state, stuck-at-step queue.

### 2 · Subscriptions & billing (our revenue)
- Plan catalog: price points, flat-fee tiers, trials, promo codes.
- Per-tenant subscription: upgrade/downgrade, comps, dunning state, failed-payment retries,
  refunds/credits.
- Revenue: MRR, churn, expansion, payments take-rate.

### 3 · Money operations (the fintech back office)
- Payments queue: in-flight, held, failed, stuck payouts across tenants; retry/release with reason codes.
- Risk & review queues: KYB escalations, transaction-monitoring flags, unusual-volume alerts,
  first-payout holds.
- Disputes/chargebacks: evidence-deadline queue, per-tenant dispute rate.
- BNPL/financing ops: application funnel by provider, approvals, stuck applications.
- Reconciliation: ledger-vs-Stripe drift dashboard (the 12 invariants as a live surface, not just tests).
- **AML/BSA program**: OFAC/sanctions screening, SAR/CTR workflow, structured transaction
  monitoring — a program, not ad-hoc flags (much of it bought/embedded from the rails; see below).
- **Per-tenant fee/pricing config**: the surface that *sets* take-rate/markup — the revenue
  view only reads it.
- Tax reporting: **1099-K** generation by GPV thresholds.
- Capital (later): offer runs, outstanding advances, repayment health.

### 4 · Agent oversight
- Fleet metrics: actions/day by kind, auto vs. asked, dismissal rates (high dismissal = broken policy).
- Kill switch per action kind — global or per tenant; anomaly alerts (reminder-blast patterns).
- Sampled action review queue: real proposals + rationales, graded for quality.
- **AI cost & margin governance**: per-tenant model-spend limits and cost-per-tenant monitoring —
  agentic volume is a COGS line, not free.

### 5 · Document template studio (quotes, invoices, receipts, after-visit summaries, contracts)
- Library of system templates per document type, **versioned**, with per-trade variants
  (good/better/best quote layouts, deposit-required quote, flat-rate invoice, recurring-plan receipt).
- Editor with sample-data preview per trade; publish → rollout respecting the three-layer model.
- Per-tenant view: which template + version each tenant renders, what they've overridden.
- Trade packs bundled here: price-book seeds, checklists, warranty language, summary sections.
- Legal blocks: ToS versions, e-sign disclosures, state financing disclosures (TX provider
  registration due Dec 31, 2026 — docs/05).

### 6 · Website builder templates
- Theme gallery by trade: layout, hero copy, service blocks, review wall, booking widget placement —
  the tenant's site (prototype `website.tsx`) is an instance of a theme + their data, same
  three-layer model.
- Theme versioning & publish pipeline; per-tenant pinning when they've customized.
- Domain management: `<biz>.payrocket.ai` subdomains, custom-domain connect, SSL status.
- SEO defaults per trade (titles, schema.org LocalBusiness markup) and per-theme conversion
  analytics (visits → booking requests) so we know which templates actually book jobs.

### 7 · Communication ops
- Outbound queue health: SMS/email delivery, bounces, carrier filtering, per-tenant volume.
- Message template library (reminders, on-my-way, review asks) — same versioning model.
- Broadcasts to tenants: release notes, incident banners, targeted nudges by segment.
- Compliance: opt-out handling, 10DLC registration status per tenant.
- **Number/sender provisioning**: Twilio number lifecycle, sender identities, SPF/DKIM per tenant.

### 8 · Support
- Escalation view linked to tenant detail; per-tenant error surface (webhook failures, sync errors)
  so support sees causes without engineering.
- **SLA/response tracking** on every queue (first-response, resolution, aging).

### 9 · Product analytics
- Activation funnel (signup → first job → first invoice → first payment), feature adoption,
  DAU by role, agent-attach rate, cohort retention; per-tenant drill-down.

### 10 · Platform configuration & internal access
- Internal RBAC: support / money-ops / risk / engineering / read-only; money actions dual-controlled
  (maker/checker) — and maker/checker extends to **high-risk config**: plan changes, global flag
  flips, template publishes.
- Feature flags & cohort rollouts; environment banners.
- **Immutable audit log** of every admin action — who, which tenant, when, free-text reason required
  on sensitive ops.
- **Data privacy & PCI**: DSAR export/delete for tenant *and* end-customer data; PCI-scope tracking.

### 11 · Ops & health
- Webhook delivery dashboard, outbox/queue depth, job failures, rails status (Stripe/Wisetack)
  with per-tenant blast radius.
- **Internal alerting/on-call**: paging on queue depth, reconciliation drift, rails incidents.

### 12 · Developer & partner
- Per-tenant API keys & webhooks: delivery log, retry, signing secrets.
- Sandbox/test-mode per tenant.
- Partner/marketplace console: live integrations, revenue share.

## Buy vs. build

Buy/embed what the rails and vendors already run at scale: disputes, payouts, KYB,
deliverability, 10DLC, transaction monitoring (Stripe / BaaS / Twilio dashboards and APIs
surfaced *through* our panel, not rebuilt). Build what is the moat: tenant lifecycle +
entitlements, impersonate + audit, subscription control, the two template studios, and the
agent-oversight console — no vendor has those.

## Build order

**v1 — private beta (before design partners touch money):**
1. Internal RBAC + immutable audit log (foundation — first regardless of how thin v1 is).
2. Tenant directory + detail + impersonation (support is day-one).
3. Document template studio with the three-layer model (quotes/invoices are the product's face;
   the customization model must exist before design partners start editing).

**v2 — paying tenants:**
4. Payments + risk queues (needed the day real money moves); per-tenant fee config.
5. Subscriptions & dunning.
6. Agent oversight (incl. cost governance) + product analytics.

**v3 — scale & compliance:**
7. Website theme gallery + domains; communication broadcasts + sender provisioning.
8. AML/BSA program, 1099-K, DSAR/PCI, SLA tracking, alerting/on-call, developer & partner surface.
