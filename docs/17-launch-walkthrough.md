# 17 · Launch walkthrough — adversarial first-customer review of the LIVE app (Sep 23)

*docs/15 style. Opus drove production (app.payrocket.ai) on a phone and a desktop as a brand-new shop:
signup → quote **with a deposit** → customer approves on /s → deposit invoice → job → **after-visit
summary** → final invoice crediting the deposit → paid → Money, plus the **customer portal**,
**reports** (tech performance / crew utilization), **Messages**, **Time off** and maintenance plans.
Severity: **P0** blocks a design partner or loses money/trust · **P1** confusing · **P2** polish.
Lane per finding: **web UI** (apps/mobile — Opus) or **backend** (supabase/ — Fable).*


**Verdict:** Not ready for a design partner who will run real jobs and real money through it. The spine does work: signup → quote with deposit → approve → deposit invoice → job → final invoice that credits the deposit → paid → Money. The deposit arithmetic is right on both sides ($4,950.50 − $1,000.00 = $3,950.50). An unpaid deposit is voided cleanly when the final bill is drafted. Money, Reports receivables and revenue agree. The trust problems are what block it:
- Production **settles card payments and "texts" customers on the mock rail**. Tapping "Pay by card" marks an invoice paid with no card taken, and every "we texted Dana" message is a lie.
- The Home **"Cash" number adds unpaid invoices to cash**.
- The new **after-visit summary shows the crew's internal notes (gate code) and the owner's costs to the customer**, and no owner screen links to it.
- A **deposit-approved customer has no way to pay the deposit on the page they just approved on**.
- **Production changed builds twice during this review.** For about 15 minutes it served an older bundle that had no Messages, Time off, Today, Schedule or Work.

Test tenant "Harsh Critic HVAC 0536" (walk+…@example.com), customers Dana Deposit / Nora Unpaid / Pat Empty (512-555-0188/0142/0143), tech Tomas Wrench (0170). Screenshots: (screenshots kept in the Opus session).

---

## P0: blocks a design partner, loses money or trust

1. **"Pay by card" marks invoices PAID without taking a card (mock rail in prod)**
   - Where: /s/<invoice code>, customer, iPhone 13 and desktop.
   - What happened: I tapped "Pay $1,000.00 by card". No card form or Stripe frame appeared. Within 5 s the page read "Paid — thank you! A receipt is on its way." Activity then showed `Customer paid online (mock): Deposit — Furnace replacement`, and the same happened for the $3,950.50 final. Money reported Collected $4,950.50. (28-customer-deposit-invoice.png, 29-…pay-clicked.png, 51-customer-final-paid.png)
   - Why it matters: anyone holding the link can mark a bill paid, and the owner's books then claim money that never arrived. The owner invoice page even says "Online card payment arrives with Stripe," which contradicts the customer page.
   - Fix: set `FIELD_OS_RAILS=sandbox|live` and the Stripe keys in prod. Until then, when `railsMode === 'mock'` in a non-test tenant, refuse `decision:'pay'` in `supabase/functions/share/index.ts`, and hide the Pay button in `apps/mobile/src/app/s/[code].tsx` whenever `pay.mode` isn't `stripe`.
   - Lane: backend + web UI.

2. **No text messages actually go out, but the UI says they did**
   - Where: toasts on estimate and invoice, owner, phone; Activity; Agent.
   - What happened: the toast read "Sent — we texted Dana their link to approve from their phone." Activity recorded `Texted the quote link to (512) 555-0188 (mock)`, `Receipt texted … (mock)`, and `Texted the invoice link … (mock)`. The deposit text, the visit-summary text and the receipts all ride the same rail. (25-activity-after-approve.png)
   - Why it matters: every customer loop depends on SMS (deposit link, visit summary, receipt, Messages to customers), so in prod none of them reach the customer.
   - Fix: connect the real SMS rail (`_shared/messaging.ts` `messagingFromEnv`). When the rail is mock, change the toast to "Not texted — copy the link below." Never write "(mock)" into the activity copy customers' owners read.
   - Lane: backend + web UI.

3. **Home "Cash" is collected plus unpaid**
   - Where: /home, owner, phone and desktop.
   - What happened: `Cash $6,750.50 — $4,950.50 in · $1,800.00 out`. The $1,800 is Nora's UNPAID invoice. Money shows Collected $4,950.50 and Owed to you $1,800.00. The live bundle computes `value: collected30dCents + outstandingCents` and labels outstanding as "out". (92-home-final.png)
   - Why it matters: this is the first number the owner sees, and it overstates cash by 36%.
   - Fix: in `apps/mobile/src/app/(tabs)/home.tsx` (not in tarball), show Cash = collected30d. Rename the sub-line to "$X collected · $Y owed to you", or show "Owed to you" as its own tile.
   - Lane: web UI.

4. **The visit summary shows internal notes and the owner's costs to the customer**
   - Where: /s/<visit code>, customer, phone.
   - What happened: "Notes from the crew: Old tank had sediment… Gate code 4411…", which is the job's internal notes field (its placeholder is "gate codes, parking, what the customer said"). Below it, "Materials & receipts: City permit fee $45.00" is the owner's logged expense. "What was done (1/3)" lists two steps that were never done, "· Haul old tank" and "· Test T&P valve". (74-visitB-full.png)
   - Why it matters: this leaks private notes and margins to the customer, and it tells the customer in writing that the safety test was skipped.
   - Fix: in `loadVisit` (`supabase/functions/_shared/share.ts`), return only customer-safe fields. Add a separate `job.customer_summary` note, or an explicit "share with customer" toggle. Drop expenses unless marked billable, and list only `done` checklist items. In `apps/mobile/src/app/s/[code].tsx`, fix the copy under "What was done".
   - Lane: backend + web UI.

5. **The visit summary can't be reached from any screen**
   - Where: job, customer, Activity and portal, owner and customer.
   - What happened: after the job closed, no job, customer, Activity or Agent screen shows or copies a visit link, and `/p` doesn't list visits either. The only path is the SMS from `advanceJobStatus`, which is mock (P0-2). I could only review it by minting one through `share.link` with `kind:'visit'` via the API. The live bundle has no `kind:'visit'` call.
   - Fix: add a "Visit summary: copy/send" action on `/job/[id]` when status is completed, invoiced or paid. Add visit rows to `loadPortal`. Log a `visit_summary_sent` activity row in `jobs.ts`.
   - Lane: web UI + backend.

6. **A customer who approves a deposit quote has no way to pay the deposit**
   - Where: /s/<quote>, customer, phone.
   - What happened: after Approve, the page said "…your deposit invoice is on its way by text; paying it locks in your spot." There's no pay button, and after a reload the page never mentions the deposit again (21b-customer-approved-reload.png). The only route is the portal, which the customer must already have. The SMS doesn't go out (P0-2).
   - Why it matters: this is the "yes moment" the deposit feature exists for, and it leads nowhere.
   - Fix: `decideShare` already returns `depositInvoiceId`. In `share/index.ts`, sign an invoice code and return `depositCode`. In `s/[code].tsx`, render "Pay your $1,000.00 deposit now" leading to `/s/<depositCode>`. On an approved quote's GET, also return the deposit's status and code.
   - Lane: backend + web UI.

7. **Technicians can see all of the business's money**
   - Where: /money, technician, phone.
   - What happened: the business-pulse call is blocked (`403 metrics.pulse`), but the page still renders "OWED TO YOU $1,800.00 · BILLED ALL-TIME $6,750.50" and every invoice with its amount. (83-tech-money.png)
   - Why it matters: an owner with employees won't accept techs seeing revenue.
   - Fix: gate `/money` by role in `apps/mobile/src/app/(tabs)/money.tsx`. More importantly, restrict the invoice and ledger read views/RLS (0003/0004) to owner and dispatcher. The nightly soft check (`/collected\s*\$|business pulse/`) misses this; add `owed to you|billed all-time`.
   - Lane: backend + web UI.

8. **On iPhone the quote line-item price field is off-screen**
   - Where: customer → New quote, and estimate → Edit the quote, owner, iPhone 13 (390 px).
   - What happened: the qty box stretches, and the "$ each" input sits at x=454 on a 390 px viewport. Focusing it scrolls the whole card sideways, so the price can't be seen while typing it. (13-quote-editor-filled.png, 15-estimate-edit.png)
   - Why it matters: this is a phone-first product that can't be quoted from a phone.
   - Fix: in the line-item row (the shared line editor in the customer and estimate screens, not in tarball), give qty `width: 64` and price `width: 110`, set description `flex:1, minWidth:0`, or wrap to 2 rows below 420 px.
   - Lane: web UI.

9. **Production served a stale build mid-review**
   - Where: all routes, all roles.
   - What happened: at 05:38 bundle A had /today, /messages and /time-off. From about 05:45 to 06:00, `entry-a8e19ed3…js` was served. It had no today, schedule, work, messages, thread or time-off routes, so they showed "Unmatched Route" (62-recheck-today.png). It also dropped the Home cash cards and put a raw **`s/[code]` / `p/[code]` title bar on every customer page** (46-visit-summary-empty.png, 49-portal-three-docs.png). At about 06:00 `entry-c78fe79c…js` restored them.
   - Why it matters: customers and techs hit 404s and raw route names with no deploy notice.
   - Fix: allow production promotion only from main, with a required nightly e2e gate. Pin the Vercel production alias, and add a check that fails when `/messages` or `/time-off` return "Unmatched Route". Set `headerShown:false` or a real `title` for `s/[code]` and `p/[code]` in the root `_layout.tsx`.
   - Lane: web UI (deploy).

## P1: embarrassing or confusing

1. **"Draft the invoice" throws a raw "internal error"**
   - Where: /job/[id] after close, owner, phone.
   - What happened: the agent had already drafted the invoice ("the invoice created itself"), but the job still offers "Draft the invoice". Tapping it gives `500 invoice.createFromJob → {"error":"internal error"}` and a pink "internal error / Retry" card. Reproduced on both jobs. (43-after-draft-invoice.png)
   - Fix: in `invoices.ts createInvoiceFromJob`, check for an existing non-void invoice and throw `CommandError('already_invoiced')`, or return it. On the job page, show "Open the invoice" when one exists.
   - Lane: backend + web UI.

2. **The share link base is hard-coded to vercel.app**
   - Where: invoice, and quote in build B, "Get the customer's link", owner.
   - What happened: `https://payrocket-app.vercel.app/s/eyJ…`, because the live bundle has `SHARE_BASE_URL="https://payrocket-app.vercel.app/s/"`. The build-A estimate link used app.payrocket.ai.
   - Fix: set `SHARE_BASE_URL` in `apps/mobile/src/lib/config.ts` to `https://app.payrocket.ai/s/`, or derive it from `window.location.origin`. Check the backend `rails.shareBaseUrl` env as well.
   - Lane: web UI + backend env.

3. **/reports shows false empty states after a refresh or deep link**
   - Where: /reports, owner, phone and desktop.
   - What happened: tech performance and crew utilization fire before the session loads, sending `authorization: "Bearer "` and getting `401 {"error":"malformed token"}`. The card then says "Shows up once completed jobs have a lead and clocked time." while real data exists; in-app navigation shows it (56-… vs 56b-…).
   - Fix: in `apps/mobile/src/app/reports.tsx`, wait for `session.status==='ready'` before calling `report.*`, and render an error state on non-2xx instead of the empty copy.
   - Lane: web UI.

4. **Report labels mislead**
   - "Revenue by month: Sep 26" reads as Sept 26th. It also shows *collected* $4,950.50 while Money's "Billed all-time" is $6,750.50.
   - "1 job · 0h clocked · 0% booked … 100% margin" appears for a tech with no hourly cost and no clock-ins. The `unrated` flag only fires when minutes > 0.
   - Fix: format as "Sep 2026" and title it "Collected by month". Set `unrated` when `hourly_rate_cents=0` regardless of minutes, and show "labor not tracked" instead of "100% margin". Replace "booked" with "of available hours".
   - Files: `reports.tsx` and `_shared/commands/reports.ts`.
   - Lane: web UI + backend.

5. **The owner can't see the deposit after approval**
   - Where: /estimate/[id] and /job/[id], owner.
   - What happened: the approved quote still says "Deposit on approval: $1,000.00 — invoiced and texted the moment they say yes." in future tense, with no status and no link. The job page's "What this job made" never mentions the $1,000 received.
   - Fix: show "Deposit $1,000.00 · paid Sep 23" linking to the deposit invoice on both screens.
   - Lane: web UI.

6. **Deposit field problems**
   - Where: quote editor, owner.
   - What happened: the deposit field exists only in "Edit the quote", not in the create form. "6000" returns the raw lowercase server string "a deposit cannot exceed the quote total" with a Retry button that resubmits the same bad value. "25%" silently does nothing, and the stale error stays on screen (16-…, 16b-…).
   - Fix: add the field to the create form. Validate on the client ("Deposit can't be more than the $4,950.50 total"). Accept a `%` value, and remove Retry for validation errors.
   - Lane: web UI.

7. **Negative money prints as "$-1,000.00"**
   - Where: the final invoice, owner and customer.
   - Fix: `fmtCents` in `apps/mobile/src/lib/money.ts`, and `money()` in `_shared/share.ts` and `estimates.ts`, should print "−$1,000.00".
   - Lane: web UI + backend.

8. **A voided deposit is unexplained to the customer and invisible to the owner**
   - What happened: the customer's portal History and their old deposit link show "Deposit — Water heater swap $300.00 **void**", plus "Due 2026-10-07", with no explanation (72-…, 73-…). The owner's Money list omits it entirely.
   - Fix: map `void` on deposits to "Included in your final invoice", and don't show a due date on void or paid invoices (`s/[code].tsx`, `p/[code].tsx`). On the owner side, list voided invoices under a collapsed "Voided" section.
   - Lane: web UI.

9. **Stale agent cards stay open, and approving one gives a raw error**
   - Where: /agent, owner.
   - What happened: "Assign Tomas Wrench to a job" (the job isn't named) and "Approved quote needs scheduling" stayed open after both jobs were scheduled and paid. Approve returned `422 "this job is already closed out"` with Retry (77-agent-approve-stale.png).
   - Fix: auto-dismiss proposals whose job left `unscheduled` (in `agent-worker` / `proposals.ts`), name the job in the title, and treat `closed` as "Already handled — removed".
   - Lane: backend + web UI.

10. **The job-close toast points to a menu that no longer exists**
    - What happened: "…it will wait for approval under More → AI Assistant." More itself says "moved to their own Agent tab".
    - Fix: change the toast to "…in the Agent tab", and delete the changelog sentence from More.
    - Lane: web UI.

11. **A checklist step was silently lost**
    - Where: /job/[id], owner, phone.
    - What happened: I added 3 steps right after booking, and only 2 persisted. `job.updateDetails` replaces the whole array from client state.
    - Fix: add server-side `checklist.add/toggle` ops in `jobs.ts`, or re-read before the patch.
    - Lane: backend.

12. **Deep links on phone have no back button and no tab bar**
    - Where: /reports, /time-off, /invoice/[id], /estimate/[id] (15-estimate-edit.png).
    - Why it matters: the owner is stranded when opening from a text or after a refresh.
    - Fix: in the stack `_layout.tsx`, set `headerLeft` to fall back to `router.replace('/home')` when `!canGoBack()`.
    - Lane: web UI.

13. **"Maintenance plan" isn't a feature**
    - What happened: it's only placeholder text in "+ New invoice" ("Title (e.g. Spring maintenance plan)", "For a charge that isn't tied to a job (a maintenance plan…)"). It has no recurrence, visits or renewal.
    - Fix: drop the wording, or build the plan: a schedule plus auto-invoice.
    - Lane: web UI.

14. **"Quote" and "Estimate" are used interchangeably**
    - "Estimates" appears in Work tabs and the sidebar ("Estimates · Jobs · Invoices"). Activity writes "Estimate drafted/sent/approved", and Agent writes "Text the estimate link". Everything customer-facing says Quote.
    - Fix: use "Quote" everywhere, including `logActivity` strings in `estimates.ts`.
    - Lane: web UI + backend.

15. **Internal words and policy text in the owner UI**
    - Examples:
      - Money: "Straight from the ledger — every figure double-entry, nothing computed on this phone." and "Ran itself 20% of 45 actions".
      - Activity rationale: "A receipt states a fact the ledger already recorded — zero judgment involved, always sent."
      - Activity: "Customer approved via their share link", with the actor shown as **owner** for customer actions, and duplicate "estimate approved" rows.
      - Agent: a raw `send_receipt` title and auto/draft/human badges.
      - Trust settings: "The dial only tightens… the database itself enforces that."
      - Home: "Crew rules: hours split · lead-only close".
    - Fix: rewrite in plain trade language; attribute share actions to "Dana (customer)".
    - Lane: web UI + backend.

16. **The new-customer form has no email field**
    - Where: /customers, owner.
    - What happened: only Name, Phone and Address (10-new-customer-form.png).
    - Why it matters: with SMS on mock there's no second channel for links or receipts.
    - Lane: web UI.

## P2: polish

1. **ISO dates everywhere.** "due 2026-10-07", "Visit summary · 2026-09-23", portal rows, Time-off date inputs "2026-09-24", and the job header "· 2026-09-23". Use "Oct 7" / "Tue, Sep 23".
2. **Raw lowercase status badges on customer pages.** `sent`, `approved`, `void`, `draft` appear in `s/[code].tsx` and `p/[code].tsx` via `Badge label={view.status}`. Map them to "Waiting for you", "Approved", "Due Oct 7" and similar.
3. **Customer page titles.** The `<title>` is "Payrocket" on /s and /p. Use "Furnace replacement — Harsh Critic HVAC".
4. **Paid invoices still say "Due 2026-10-07".** This happens on /s and in Money's Paid rows. Show "Paid Sep 23 · card" instead. There's no receipt view or resend: the customer only gets "A receipt is on its way" and the owner only gets an activity line.
5. **Owner /today tells the owner to wait for dispatch.** "Nothing on your board today. Dispatch will assign you from the office." Casey is the office. The work tab empty state says "Approve a quote and the job appears here", but it's the customer who approves.
6. **The job page's dispatch grid ignores its own booking.** After booking, it still says "Tomas — free all day" and "7:30 AM open" for the booked tech, and the grid stays on completed and paid jobs. Hide it once status ≥ completed.
7. **"Revenue pipeline $0.00" with $4,950.50 approved.** The approved-but-unscheduled job doesn't count. Include unscheduled approved work.
8. **Reports' zero-data copy.** Receivables: "Nothing outstanding — every sent invoice is collected." shows with zero invoices ever sent. Use "No invoices sent yet."
9. **Visit summary with no checklist or notes.** The card shows only "Your crew: Tomas Wrench" (46-…). Fall back to the job's scope lines as "Work performed". The green "done" badge also shows for any status. There's a stray divider at the top of the invoice card (74-…).
10. **Tab label truncated.** The phone tab bar shows "Custo…". Seven tabs is too many; move Agent into Home or More.
11. **Team phone numbers aren't formatted.** They show as "5125550170" while customer numbers are formatted.
12. **Job closes with nobody clocked in.** The job closed while the tech was "not clocked in", so labor is 0 h and the job shows "Profit · 100%". Nudge a clock-in, or at least label it "labor not tracked".
13. **Signup hint is premature and legal links are missing.** "Add a business name to continue." shows before any input, and there are no Terms or Privacy links.

---

## Verified working
- Signup, then Home with a getting-started checklist that ticks off. The "Add example data" offer is shown. Every staff route has a sensible empty state on phone and desktop (02-*, 03-*).
- Deposit ask above the total is rejected server-side. The quote shows "Approving sends you a $1,000.00 deposit invoice…" before approval. On approval, the job and a sent deposit invoice are created in one transaction.
- Final invoice credits the paid deposit exactly: $4,800.00 + $150.50 − $1,000.00 = $3,950.50, on both owner and customer sides.
- An unpaid deposit is voided when the final bill is drafted, and its ledger entry reverses: Owed to you went $300 → $0 and Billed all-time excluded it.
- Money stays consistent with itself and with Reports: Collected $4,950.50, Owed $1,800.00, Billed $6,750.50, aging $1,800 not yet due, win rate 2/2, lead funnel New 1.
- Tech performance splits correctly when opened in-app: Tomas $4,950.50, Casey $1,800 − $45 expense = $1,755.00.
- Portal: the empty state reads well ("Nothing here yet…"). "Waiting on you" and History split correctly with 1 and with 3 docs, and each row opens its /s page. The visit summary pay button hands off to the invoice.
- Team: invite join link pre-fills. Tech ↔ office messages go both ways, with an unread badge and polling reply. Customer search in Messages starts a conversation.
- Time off: a tech marks "Tomorrow – Dentist", and the owner sees it with the reason. The owner can mark anyone out.
