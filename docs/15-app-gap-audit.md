# 15 — App gap audit: prototype → production

> **Sep 23:** the adversarial live walkthrough of everything shipped since this audit (deposits, portal,
> visit summary, reports, Messages, Time off, plans) is **docs/17-launch-walkthrough.md** — start there.

*Sep 22, 2026 · Opus. What the LIVE production app (`apps/mobile`, app.payrocket.ai /
payrocket-app.vercel.app) is missing versus the `field-os` prototype (the design source of
truth), ranked by how much a real shop needs it in week one. This is Sonnet's port backlog.*

**Method:** walked the live app end-to-end on a phone as a brand-new shop (signup → customer →
quote → send → approve → job → Pulse), and diffed the route trees:
`field-os/src/app` ≈ 75 screens vs `field-os-prod/apps/mobile/src/app` ≈ 18.

## Already live — do NOT re-port
- Signup → onboarding checklist + "load a worked example" empty state.
- Customers (list + inline new) and customer detail with quotes/invoices.
- Quote composer (manual lines **and** natural-language "Draft the lines") → draft → send
  (signed-JWT share link) → approve → **auto-converts to a job**.
- Job detail: scope, added-work-with-customer-OK, expenses, live "what this job made" profit,
  checklist, notes, dispatch (assign/reschedule/move date).
- Money = Business Pulse (customers, repeat %, jobs done, collected, overdue, not-invoiced,
  booked-ahead, "ran itself %") — all state-derived, no fabricated numbers.
- More = AI assistant inbox (approve/dismiss, auto/draft/human trust dial), crew rules, Team,
  Price book, Activity trail.
- Leads (capture phone lead → convert).

The spine (lead→quote→job→invoice, the agent, the Pulse) is live. The gaps are the surfaces
around it.

## Status update — Sep 22 (later), verified live by Opus
Since this audit was written, Fable/Sonnet shipped several P0s (re-tested live end to end):
- **P0 #1 Get paid** — SHIPPED. Card pay from the invoice share page (mock rail settles; Stripe
  test mode is a config flip). Pulse "Collected" updates.
- **P0 #2 Schedule/dispatch** — SHIPPED. "Who's free" grid on the job, with a confirm step.
- **P0 #3 Team** — PARTIAL. A teammate can be added and scheduled; sign-in **invites aren't live
  yet** ("linked when invites ship"), so tech-as-login can't be tested.
- **Blocker (share page)** — FIXED. Customer pages now render from `payrocket-app.vercel.app/s/<jwt>`.
- **Placeholder leak** — FIXED (now "Ellison HVAC & Plumbing").
Still open here: **P0 #4 messaging**, and the P1/P2 items below. New small bugs from the re-test
are in HANDOFF (double-draft 500, `s/[code]` title leak, stale "More → AI Assistant" copy).

## Status update — Sep 22 (Sonnet, working the backlog below)
Re-checked every item against current source before touching anything (this doc predates several
of the above — don't trust the "Port backlog" section below at face value, it's now mostly stale):
- **P0 #3 Team invite** — the code (`invite()`/`joinTeam()`/`acceptInvite()`, the "join" mode on
  sign-in, `supabase/functions/_shared/invites.ts`) reads as complete and correct end to end.
  **Could not confirm it's actually live** — no network path from this session to
  app.payrocket.ai to run a real e2e against the deployed build. If it's still failing for Opus,
  it's a deploy-currency issue (the source is ahead of what's deployed) or something environment-
  specific, not a missing feature — worth a live re-test rather than more source-reading.
- **P0 #4 messaging, P1 #6 visit summary, P1 #7 my-availability** — confirmed genuinely absent
  (no table/kind for any of them). Specs logged in HANDOFF's Open requests.
- **P1 #5 invoice depth** — send/void/mark-paid all live; "remind" is agentic (Agent tab's
  send_reminder proposals), not a manual button — a better answer than the prototype's, so not
  porting `invoice/[id]/remind` as a separate control. Added "+ New invoice" (customer/[id]) for
  the one real gap: a charge not tied to a job.
- **P1 #7 time & expenses, P1 #8 reports** — partially closed with pure client-side reads (no new
  backend): `timesheets.tsx` totals existing clock data; `reports.tsx` covers 4 of 6 (revenue,
  win-rate, lead-funnel, receivables-aging). Tech-performance/crew-utilization need server-side
  cost aggregation — logged, not built.
- **P0 #2 schedule/dispatch** — the "SHIPPED" note above is about the PER-JOB who's-free grid.
  The separate day-board gap (a shop with several jobs a day seeing its whole day, not one job's
  dispatch section) was still real until tonight — Jobs now has a List/Board toggle for it.

## Port backlog — ranked by week-one need

### P0 — a real shop hits these in week one
1. **Get paid — customer payment page + collect flow.** Prototype has `pay/[invoiceId]` and
   `invoice/[id]/payment`; live has only `invoice/[id]` (no pay path). A trade shop's first
   question is "can I get paid through this?" Gated on the Stripe test-mode decision
   (LAUNCH-READINESS step 4). If it stays deferred, say so IN-PRODUCT so a sent invoice doesn't
   dead-end silently.
2. **Schedule / dispatch board.** Prototype: `schedule`, `smart-schedule`, `today`, `map`.
   Live has only the jobs list + per-job assign/reschedule — no day/calendar board. A shop with
   more than one job a day can't see its day. ("✨ Plan my week" exists on Jobs as the agentic
   entry, but there's no board for it to land on.)
3. **Team / teammate invite end-to-end.** Signup's own checklist item #1 is "Add your first
   teammate," and scheduling a job needs a tech — I couldn't complete the flow with zero techs.
   Confirm invite + join-code + role actually works (join-code UI exists on sign-in).
4. **Customer & tech messaging.** Prototype: `messages`, `chat/[technicianId]`,
   `customer-chat/[customerId]`. The mid-job "found a broken part → customer approves by text"
   and "on-my-way" moments need a thread; the live job screen talks about texting the customer
   but there's nowhere to read the reply.

### P1 — first few weeks
5. **Invoice depth.** Confirm live `invoice/[id]` covers send / remind / mark-paid; prototype
   also has `invoice/new`.
6. **Customer after-visit summary** (`visit/[jobId]`) — receipts-link-to-visit; absent in live.
7. **Time & expenses** (`time`, `timesheets-expenses`, `my-availability`, `shift/[id]`) — the
   profit math already assumes labor hours, but there's no way to clock them.
8. **Reports** (`revenue`, `win-rate`, `receivables-aging`, `lead-funnel`, `tech-performance`,
   `crew-utilization`) — the effort-audit targets are logged but not visible.

### P2 — later / parked by decision
9. Payroll & pay-stubs; banking / cards / payout / business-bills (money flows parked).
10. Website & `site/[slug]` builder; import-customers / setup-import; plans/billing;
    notification-preferences; refer; help/contact-support; developer; search; alerts;
    estimate-settings; analytics/activity-log detail.

## Fix in the LIVE app now — regressions, not ports
- **[BLOCKER] Customer share/approval page is broken in production** — served
  `content-type: text/plain`, so homeowners see raw HTML source instead of the quote; and its
  CSP `sandbox` would block the approve form even after that's fixed. Full detail + fix in
  HANDOFF.md (2026-09-22 review). This breaks the single most important customer moment.
- **Real-name leak:** the signup Business-name placeholder is "Bansal HVAC & Plumbing."
  Genericize (same class as the Sep 7 hero-screenshot fix).
