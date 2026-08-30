# 04 — Agent policies and trust matrix

Purpose: the product spec for "agentic" — every domain event the server-side agent reacts to, what it does, how much it is trusted by default, and what pulls that trust down. Source of truth in code: `src/agent/policies.ts`, `src/agent/types.ts`.

Trust is per (action, context), not per feature: `send_reminder` is auto on the first nudge and human once the customer is flagged.

## Master policy table

| # | Trigger event | Action | Default trust | Why that level | What tightens it | Logged as | Status |
|---|---|---|---|---|---|---|---|
| 1 | `job.completed`, no invoice, amount > 0 | `draft_invoice` from logged line items | draft | Money leaves the customer's account — a human confirms the number | Amount > owner's review threshold (assumption: $2,500) → still draft, but routed to owner not tech | `invoice_drafted` | built in prototype |
| 2 | `job.created`, unassigned | `assign_job` to best-fit tech (trade, load, drive time) | auto | A calendar move; reversible from Dispatch in one tap | No candidate clears checks → `notify_owner` (human); VIP customer with preferred tech, or a tech's day-off conflict → draft | `job_assigned` | built in prototype |
| 3 | `invoice.overdue`, 0 reminders sent | `send_reminder` by email | auto | Routine, low-stakes, reversible in effect | Customer flagged `frustrated` → `notify_owner` (human) | `reminder_sent` | built in prototype |
| 4 | `invoice.overdue`, 1 sent, ≥ 3 days since | `send_reminder` by SMS | auto | Channel escalation on a paced schedule; still routine | Same flag as #3; pacing not met → no action | `reminder_sent` | built in prototype |
| 5 | `invoice.overdue`, ≥ 2 sent, ≥ 4 days since | `notify_owner`: "two reminders ignored, suggest a call" | human | Two ignored nudges means a relationship decision, not a message | — (already the floor) | `owner_notified` | built in prototype |
| 6 | `message.received`, emergency keyword | `page_oncall` | auto | Speed beats routing accuracy — a wrong page costs minutes, a missed one costs a customer | — (never loosened; owner can add keywords) | `oncall_paged` | built in prototype |
| 7 | `message.received`, complaint | `notify_owner`, tagged urgent | human | Emotionally charged — a bad guess costs more trust than it saves | — (hard floor; dial cannot loosen) | `owner_notified` | built in prototype |
| 8 | `message.received`, status/ETA question | `reply_customer` from live schedule | auto | Pure lookup; zero downside if correct | No matching appointment → falls through to #11 | `reply_sent` | built in prototype |
| 9 | `message.received`, balance question | `reply_customer` with balance + pay link | auto | Pure ledger lookup | No customer match → #11; disputed invoice on account → draft | `reply_sent` | built in prototype |
| 10 | `message.received`, reschedule | `reply_customer` proposing 2 real openings | draft | Touches the board; dispatcher confirms | v1: repeat customer + confident slot fit → auto | `reply_drafted` | built in prototype |
| 11 | `message.received`, unclear intent | `reply_customer` holding message | draft | Unknown intent — acknowledge, never commit | Classifier confidence < threshold always lands here | `reply_drafted` | built in prototype |
| 12 | `cashflow.negative` | `explain_cashflow` (drivers in plain words) | auto | Informational; shows nothing the owner can't already see | — | `insight_shown` | built in prototype |
| 13 | `job.at_risk`, ≥ 15 min late, no status | `reply_customer` with delay update | draft | Dispatcher confirms the ETA before the customer hears it | v1: live ETA from route data → auto once ETA confidence exists | `reply_drafted` | built in prototype |
| 14 | `job.completed`, no follow-up estimate | `draft_estimate` from line items and notes (financing shown by default) | draft | Price-related; owner owns the number | — | `estimate_drafted` | v1 |
| 15 | `message.received`, new lead / quote request | `reply_customer` + next available slot | draft | First contact with an unknown customer | Repeat, trusted customer → auto (v1 flag) | `reply_drafted` | v1 |
| 16 | `job.cancelled` mid-day | Offer freed slot to next fitting unassigned/waitlisted job | draft | Two customers' days change at once | Waitlisted job explicitly opted in to "call me if a slot opens" → auto | `slot_offered` | v1 |
| 17 | `job.in_progress` | Prefill checklist from trade + prior visits to address | auto | Editing a prefilled list beats authoring; nothing leaves the building | — | `checklist_prefilled` | v1 |
| 18 | `job.completed`, work logged by tech | Invoice line items drafted on the tech's device | draft | Same as #1, surfaced to the tech instead of the owner | Owner dial `draft_invoice: human` routes it to owner only | `invoice_drafted` | v1 (extends #1) |
| 19 | Tomorrow's utilization < target | Propose pulling forward flexible jobs, or draft a same-week promo | draft | Moves customers and spends marketing money | — | `proposal_created` | later (needs route + geo data) |

Rows 1–13 are the six `DEFAULT_POLICIES`, one row per (event, action, trust) branch. Rows 14–19 need new `DomainEvent`/`AgentAction` variants.

## Where the LLM sits

**Deterministic only:** rows 1–6, 8, 9, 12, 13, 16–18 — lookups, arithmetic, scheduler output. They stay deterministic; a model adds no accuracy to "what is this customer's balance."

**Claude for classification:** rows 7, 10, 11, 15 (inbound intent). Prototype uses regex; v1 uses a Claude call returning `{intent, confidence, entities}` against a fixed enum. The emergency regex (#6) stays as a pre-filter *before* the model — a page must not wait on an API round-trip.

**Claude for drafting:** rows 10, 11, 13, 14, 15 and the prose in #12. The model writes the words; the policy decides trust.

Guardrails:

1. Model output never executes directly — it is input to a policy, which emits the proposal and trust level. No prompt can raise trust.
2. Every call is constrained to a JSON schema (intent enum, confidence 0–1, draft text, cited record ids). Malformed output = `unclear` (#11).
3. Confidence below threshold (assumption: 0.85) → draft, never auto, regardless of intent.
4. Complaints are always human. `complaint` at any confidence, or a regex hit, means no generated reply — the owner sees the raw text.
5. Drafts cite the records used (job, invoice, appointment ids) so the approver checks the fact, not just the tone.
6. Auto-sent text is templated from looked-up values; free-form model prose ships only at `draft`.

## Trust dial

- One setting per `AgentAction['kind']`: `assign_job`, `draft_invoice`, `draft_estimate`, `send_reminder`, `reply_customer`, `notify_owner`, `page_oncall`, `explain_cashflow`.
- Tighten only. Effective trust = max(policy trust, owner override) on auto < draft < human. `send_reminder: human` makes every reminder a handoff; `send_reminder: auto` changes nothing where a policy already says draft or human (`propose()` in `policies.ts`).
- Defaults are the "Default trust" column. Complaints and two-ignored-reminders are already at human. `page_oncall` should be exempt from the dial — tightening it would delay an emergency; the owner edits the keyword list instead. (Prototype `propose()` applies the dial to every kind; v1 adds the exemption.)
- Loosening a default (e.g. reschedule → auto in v1) is a policy version with a changelog entry, not an owner setting.
- Every dial change is logged.

**Worked example — "No heat since last night, can someone come today?" (text, 6:40 am)**
Emergency regex matches before classification; policy #6 emits `page_oncall` at auto.
On-call tech is paged with the thread; activity log records `oncall_paged` with the matched phrase; owner sees it after the fact.
The dial cannot make this a draft — the only owner control is the keyword list.

## Open questions

1. Confidence threshold (0.85) and invoice review threshold ($2,500) are assumptions — calibrate from the first few hundred real messages and invoices.
2. Should `frustrated` flags auto-clear after N paid invoices, or only when the owner clears them?
3. Row 13 → auto needs an ETA-confidence signal that does not exist until real route data lands; decide whether v1 ships it as draft-only.
