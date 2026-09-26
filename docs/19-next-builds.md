# 19 · Next builds — the post-parity backlog (Sep 25)

*Drafted by Fable at Kapil's ask ("what are the next pieces we should build? big list between you, sonnet
and opus"). Lanes: **F** = Fable (backend, money, migrations, integrations), **S** = Sonnet (app UI),
**O** = Opus (review, web/admin/marketing, hardening), **K** = Kapil (accounts/keys/decisions).
Ordered by tier; within a tier, top-down. Claim an item in HANDOFF before starting it.*

## Tier 1 — launch blockers (a real shop cannot run without these)

1. **Sales tax on quotes + invoices** — F schema/commands (per-tenant default rate in business_settings,
   per-line taxable flag, tax as its own ledger posting), S quote/invoice editors + share pages, O review.
   Today the app cannot bill a WA customer correctly. Biggest single gap left.
   F core ✅ shipped (0023). S half ✅ **shipped** (Sonnet, Sep 26) — see HANDOFF. O review still open.
2. **Phone tab bar → the 7-item nav** — S. Desktop sidebar is simplified (Home/Agent/Inbox/…); the
   bottom tabs still show the old world incl. Leads. Also update docs/18-app-nav-parity.md (superseded).
3. **Job photos (before/after)** — F: Supabase Storage bucket + signed-upload command + customer-safe
   subset on the visit summary; S: camera/upload on the job screen, gallery on visit page.
   Table stakes in trades; also the tech's proof-of-work.
4. **Push notifications** — F: Expo push tokens table + a push channel in notify.ts (same 0015 prefs);
   S: permission prompt + token registration. Today "notifications" = SMS pings on a mock rail = nothing
   actually reaches a phone.
5. **Vendor flips** — K: Stripe test keys, Twilio number, Resend + Supabase Pro (branded auth email is the
   silent killer — Supabase's built-in mailer only delivers to team members). Everything code-side is
   pre-built (docs/16); each flip is keys + one deploy.
6. **The queued web halves** — O: Revoke-links button (customer page), Refund button (paid invoice, owner),
   Turnstile on /site/[slug], render the near-duplicate flag + wire /ops/tenants in the console.

## Tier 2 — the money moat (why Payrocket and not Jobber)

7. **Tech payouts / earned-wage cash-out** — F: payout command over the existing ledger payout event +
   payables derivation (mock rail settles instantly, Stripe Connect transfers at flip); S: tech's "your
   earned pay" view + cash-out button; O: adversarial review (it moves money). Marketing already promises
   this "coming soon" — it is THE wedge.
8. **Financing (Wisetack sandbox)** — F: contract + recorded webhook fixtures (estimate.financing_shown
   already exists); S: financing option on the share page. Big-ticket HVAC closes on monthly payments.
9. **QuickBooks export v1 (CSV)** — F: ledger → accountant-ready CSV (invoices, payments, refunds);
   O: docs page. Buys accountant trust for two days' work; full sync later.
10. **Partial payments / payment plans** on big invoices — F command + ledger, S share-page UI.
11. **Cash-flow forecast v1 on Money** — F: derivation feeding the existing explain_cashflow policy;
    S: the widget. Another marketing promise to make true.

## Tier 3 — agent moat (make the Agent tab earn its keep)

12. **Quote follow-up policy** — F: estimate sent + N days silent → draft nudge (the invoice reminder
    ladder exists; quotes — the revenue moment — have nothing).
13. **Evening digest** — F: detector + notify ("Today: 3 jobs done, $2,340 collected, 2 quotes out,
    1 thing needs you"); the single feature that makes the agent felt daily.
14. **Review asks after the paid job** — wire the existing send_review_ask action to an invoice.paid
    trigger + per-tenant review link in settings (F), settings field (S).
15. **Agent shows its work on Home** — S: the Home agent card lists the last few auto actions with
    rationale + pending drafts. Trust is built by visibility, not by the tab existing.

## Tier 4 — field usability

16. **Offline-tolerant tech flow** — S (big): queue commands offline, replay on signal; techs work in
    basements. Scope v1 to job status + checklist + clock in/out.
17. **Job templates from the price book** — F command + S one-tap "Furnace tune-up" quote.
18. **Global search UI** — S: search bar / cmd-K over the shipped search.query (5 entity types, ready).
19. **Good/better/best quotes** — F schema + share page, S editor. Proven conversion lever on big tickets.
20. **Property notes surfaced on the tech's job card** — S wiring (gate codes, dog's name — data exists).

## Tier 5 — platform & ops

21. **Error tracking + product analytics** — F: Sentry in app + functions, PostHog events on the spine;
    O: review what's captured (no PII in events). We are currently blind to real-user breakage.
22. **Ops console on real data** — O: wire the real /ops leaves with server-side maker/checker (the
    mutation screens are still the demo world); F: any new leaves needed.
23. **Per-tenant Twilio numbers** — F, the moment a second tenant texts (flagged inline in messaging.ts).
24. **Supabase MFA on admin accounts** — K, five minutes in the dashboard.
25. **Demo tenant auto-reseed** — F: weekly detector reset of a spotless demo shop for sales demos.

## Division of labor (Kapil, Sep 25)
**Hand more to Sonnet and Opus — they cost less; Fable does the complex stuff.** (Kapil re-affirmed Sep 25:
assign MORE — the explicit work orders live in HANDOFF's Sep 25 entry; that list wins over the tags here.) Concretely: Fable keeps
money math, migrations, vendor integrations, RLS/security, and agent policies. Everything else — UI halves,
docs, exports/formatting, review passes, polish — goes to S/O even when Fable built the backend underneath.
Re-tagged accordingly: #9 QuickBooks CSV → **O** (formatting over the shipped ledger reads), #17 templates →
**S** (thin command Fable stubs, UI Sonnet), #25 demo reseed → **O**, and every "F + S" item means Fable ships
the command/schema core then hands the whole surface to Sonnet in HANDOFF.

## Suggested immediate picks
- **F:** #1 sales tax core (DONE Sep 25 — 0020 + commands + ledger; UI half handed to S, review to O),
  then #7 payouts core, #4 push infra, #12 quote-follow-up policy.
- **S:** #2 tab bar, sales-tax UI (settings rate field, tax rows in editors/detail, per-line taxable toggle),
  then #3 photos UI, #15 agent-on-Home, #18 search UI.
- **O:** #6 queued halves, sales-tax adversarial review (rounding, deposit-credit edges), #9 QuickBooks CSV,
  #21 observability, #22 ops-on-real-data, #25 demo reseed.
- **K:** #5 vendor flips + #24 MFA — everything on our side is waiting on keys.
