# UI simplification — ground-up direction (Kapil, Aug 29)

Kapil: "not very happy with the UI — simpler, easier, better organized, especially the homepage. For the tech, timesheets/expenses are not easy to find. Reminders to progress workflows Customer → Quote → Job → Invoice → Payment."

## Principles
1. **Home is "Today", not a dashboard.** One column, lifecycle order, one action per card. Metrics live in Money (owner) or nowhere.
2. **Tabs follow the role.** Owner: Today · Schedule · Money · Customers · More. Dispatcher: Today · Schedule · Customers · Invoices · More. Technician: Today · Schedule · Time · Pay · More. Customer: Home · Billing · Messages.
3. **The lifecycle is the navigation metaphor.** `Lifecycle` stepper on every record + a `NextStep` button computed from state. The agent nudges stalled stages onto Today.
4. **Three card types only:** ActionCard (title, one line, one button), RecordCard (tap to open, status pill), StatStrip (≤3 numbers). One header: the native stack header carries the title; screens render no duplicate H1 (keep a subtitle line only when it adds information).
5. Less is more: if a screen isn't on the spine or reachable from Today in ≤2 taps, it's Labs.

## Today, per role (top → bottom)
**Owner / Dispatcher**
- Needs you (agent human items) · Drafts to approve (agent) — merged into one "Decide" list, max 5 shown, "See all" → /agent.
- Stalled work: quotes sent ≥3 days with no reply (draft follow-up) · completed jobs with no invoice (draft ready) · invoices overdue (reminder state) · unassigned jobs (one-tap assign with suggestion) · jobs running late (draft ETA text).
- Today's board: compact list of jobs with tech + status; "+ Job" and the quick-add bar.
- Owner only: Money strip — balance · collected today (from the ledger) · offer available → /banking.
**Technician**
- Clock card (in/out/break) — unchanged.
- My day: jobs in time order; each card shows the single next action (On my way / Start / Complete / Invoice / Collect) and nothing else; tapping opens the job.
- Time & pay strip: hours this week · expenses logged · cash-out available → the Time and Pay tabs.
**Customer**
- Needs your review (quote) · next visit with reschedule · balance due with Pay → unchanged shape, tighter.

## Technician "Time" tab (new screen `time.tsx`)
Segments: Timesheet (shifts, breaks, edit request) · Expenses (log with receipt) · Time off (request, status). Replaces `timesheets-expenses` (owner view stays for owner) and `time-off`. "Pay" tab = `payout` + pay stubs.

## Workflow nudges (agent)
New domain events: `estimate.stalled` (sent, no decision ≥3d), `job.uninvoiced` (already covered by job.completed scan), `invoice.overdue` (exists), `job.unassigned` (created ≥1h ago, still unassigned — covered by job.created), `payment.unpaid` (invoice sent ≥ due). Policies: draft follow-up text for stalled quote (draft), reminder escalation (exists), one-tap assign (exists). Each Today card = a proposal; approving it executes through the existing actions.

## NextStep (per record)
- Estimate: draft → Send · sent → (customer) Approve/Decline, (staff) Follow up · approved → Schedule job.
- Job: unscheduled → Assign · scheduled → On my way · en_route → Start · in_progress → Complete · completed → Create invoice · invoiced → Collect payment.
- Invoice: sent → Send pay link / Collect · overdue → Remind · paid → Done (receipt).

## Data model note
Add `estimateId` on Job (FK forward) so the chain is Customer → Estimate → Job → Invoice → Payment by foreign keys, not reverse lookups. Update docs/03 accordingly.

## Do not
- Add screens. Rebuild Home/tabs/Time by composing existing pieces.
- Keep KPI tiles, crew utilization, sales intelligence or cash-flow charts on Home.

## Addendum (Kapil, Aug 29 evening)
**"A lot of functionality is hidden under More. That is not intuitive."**
- More is for account/settings only. Everything a role uses weekly must be reachable from a tab or from a Today card. Owner: Money and Customers are tabs; Agent inbox lives on Today; Team, Payroll, Activity live inside Money/Customers as sections or header actions, not as More rows. Technician: Time and Pay are tabs; Chat with owner and Customer messages are a header icon on Today. Dispatcher: Invoices and Customers are tabs; messages via header icon.
- Rule: if a user would look for it more than once a week, it is not in More.

**"Mobile first doesn't mean we can't use the real estate on web."**
- Responsive layout, one codebase: below 768px = current mobile layout (tabs at the bottom). At ≥768px = a left sidebar with the same role nav (icons + labels), content centered at max ~960px; at ≥1200px = two columns where it helps: Today = Decide list (left) + Today's board (right); Schedule = board with all techs visible side by side; job/estimate/invoice detail = record (left) + lifecycle/actions/messages (right); Money = balance/offer (left) + ledger (right).
- Implementation: a `useLayout()` hook (`compact | regular | wide`) from `useWindowDimensions`; `(tabs)/_layout.tsx` renders bottom tabs when compact, a sidebar otherwise (same routes); a `TwoColumn` component that stacks on compact. The prototype bar stays at the top on all sizes. Nothing else forks — no separate web screens.
- Verify at 390×844, 1024×768 and 1440×900 with screenshots.
