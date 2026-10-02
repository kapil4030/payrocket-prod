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
2. **Phone tab bar → the 7-item nav** — S. ✅ **shipped** (mirrors sidebar PRIMARY_STAFF/PRIMARY_TECH
   exactly; `docs/18-app-nav-parity.md` is superseded).
3. **Job photos (before/after)** — F/S. ✅ **shipped, full vertical** (Storage bucket, signed-upload
   command, camera/upload on the job screen, customer-safe gallery on the visit summary).
4. **Push notifications** — F: Expo push tokens table + a push channel in notify.ts (same 0015 prefs);
   S: permission prompt + token registration. ✅ **shipped, full vertical** (Sonnet — migration 0026,
   `push.ts` Expo delivery alongside SMS, best-effort, honors 0015 prefs; O14 adversarial review welcome).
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

12. **Quote follow-up policy** — F. ✅ **shipped as O13** (migration 0027: estimate sent + 3 days silent
    → ONE drafted nudge, trust dial "Following up on quiet quotes").
13. **Evening digest** — F. ✅ **shipped** (detector + notify: "Today: N jobs done, $X collected, …").
14. **Review asks after the paid job** — F/S. ✅ **shipped** (invoice.paid → thank-you text with the
    tenant's review link; More > settings field to set it, trust dial governs it).
15. **Agent shows its work on Home** — S. ✅ **shipped**.

## Tier 4 — field usability

16. **Offline-tolerant tech flow** — S. ✅ **shipped, v1 scope** (job status + checklist + clock in/out
    queue offline and replay on signal, same idempotency key; photos/dispatch/money stay online-only).
17. **Job templates from the price book** — F/S. ✅ **shipped** (one-tap "Furnace tune-up" quote).
18. **Global search UI** — S. ✅ **shipped** (Opus — ⌘K/Ctrl+K, sidebar, phone header).
19. **Good/better/best quotes** — F schema + share page, S editor. Proven conversion lever on big tickets.
20. **Property notes surfaced on the tech's job card** — S. ✅ **shipped** ("Getting there" access-notes
    callout on the job screen).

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

## Prototype parity sweep (Opus, Oct 2): every remaining gap, assigned
Kapil: "see if there are any gaps from the prototype that are not built yet; assign all between Sonnet and Opus."
Screen-by-screen read of `field-os/src/app` (prototype) against `apps/mobile` + the command registry. Already-shipped
parity (site, portal, partial pay, corrections, photos, tax, push, search, dark mode) is not repeated.

Not gaps (deliberate cuts or blocked on vendors): banking, cards, bills, working capital, BNPL, live card/ACH,
Tap to Pay, autopay, payroll/pay stubs, subscription billing, map, marketplace/QuickBooks sync, developer API,
referrals, help center, in-app customer role, the 7-item nav, and Spanish on tech screens only.

Ranked by what an HVAC owner notices first. Opus ships the command/migration (Fable applies migrations), then
Sonnet builds the screen. A Sonnet item that depends on an Opus item says so.

| Opus (backend) | Sonnet (app UI) | Gap |
|---|---|---|
| **O30** `job.create` (+ priority, arrival window, parent job for callbacks/warranty) | **S28** "+ Job" on Jobs, Schedule, customer and job screens (after O30) | Booking a job without an approved quote (service call, diagnostic, emergency, site visit). Today the only path is a $0 quote. |
| **O31** "On my way" / "running late" texts on `en_route`, plus the at-risk detector that emits `job.at_risk` | (none) | Customers get no arrival texts |
| **O32** Appointment reminders (day before / 2h before): setting + detector | **S29** reminder toggle in More | No reminders |
| **O33** Job cancel (`cancelled` status + command) | **S30** Cancel on the job screen | Jobs can't be cancelled |
| **O34** Deactivate teammate / change role (`app_user.active`, enforced in auth + RLS, sign-out). **Security M3: do first.** | **S31** Team row actions | A departed tech keeps their login |
| **O35** Audited timesheet corrections + owner approval | **S32** Edit sheet (tech) + approve view (owner) | Forgotten clock-outs can't be fixed; pay derives from them |
| (none) | **S33** Week/month schedule, crew/person lanes, unassigned queue with suggested tech | Day view only |
| **O36** Tips at payment → tech payable (ledger event) | **S34** Tip chips on `/s` and record-payment | No tips |
| **O37** E-sign: signature + timestamp + IP on approval (PRD step 2c), quote validity setting, job sign-off | **S35** Sign box on `/s`, threshold setting, "Signed by" | Approvals carry no signature |
| **O38** Equipment on file (migration + commands) | **S36** Customer equipment section + tech job card | No equipment records |
| (none: commands exist) | **S37** Edit/deactivate crew; assign a whole crew to a job | `crew.update`/`deactivate`/`job.assignCrew` unused |
| (none: command exists) | **S38** Customer CSV import screen | `customer.import` has no screen |
| **O39** Approve-with-edits (logged) for agent drafts | **S39** Edit-before-send, approve-all, one-tap sweeps (with S27) | Agent drafts can't be edited |
| **O40** `customer.update` sets flags (VIP / don't auto-contact); agent-worker passes flag, next appointment, balance | **S40** Flag picker | Frustrated-customer guard and "what do I owe" auto-replies never fire |
| **O41** Multiple properties per customer (`customer_property`, `job.property_id`) | **S41** Property list + picker | Commercial accounts |
| **O42** Cash-flow forecast derivation (ledger) + `cashflow.negative` | **S42** Forecast widget on Money | No forecast |
| **O43** Tech working hours | **S43** Availability screen | Who's-free ignores hours |
| **O44** Time-off request/approve states | **S44** Approve/deny view + "Call out today" | No approvals |
| (none: `plan.list` exists) | **S49** Membership roster | Plans visible only per customer |
| **O45** Plain-English quick-add intent parse | **S45** Quick-add bar + dictation | Only quote-line drafting exists |
| **O46** Non-job expenses (optional job, category) | **S46** Expense entry without a job | Fuel/tools can't be logged |
| **O47** Report command (period, by trade, top customers/services, drill-down; moves client-side sums into the ledger, rule 3) | **S47** Period picker + drill-downs | Fixed windows, totals only |
| **O48** Ops: suspend/reactivate tenant (`tenant.status` enforced), notes, entitlement view | (none) | Console tenant page is demo data |
| **O49** Ops on real data: money-ops queue, agent oversight, audit log; read-only view-as after a security review | (none) | Demo-only screens |
| **O50** Ops broadcasts (migration + api) | **S48** In-app banner | No incident/release banner |

Order:

- **Opus:** O34 (security) → O30 → O31 → O33 → O37 → O40 → O35 → O32 → O36 → O38 → O39 → O42 → O47 → O44 → O46 → O43 → O41 → O45 → O48–O50. The open security items in docs/29 interleave, P-H3 first.
- **Sonnet:** S38 → S37 → S49 (no backend needed), then each S item as its Opus half lands (S28 → S30 → S31 …), S33 any time.
