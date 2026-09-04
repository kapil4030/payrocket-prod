# 12 · Effort audit — what it takes to run the business

*Written Sep 4, 2026, against the production app as built (191 checks green). The thesis this
measures: **lowest effort to run**. Effort = human taps × wall-clock × who has to be present.
Every number below is the app as it behaves today, not aspiration; targets are marked as such.*

## 1 · Getting a request in the door (new or existing customer)

| Channel | Shop effort today | Wall-clock to a lead card | Automated? | The gap |
|---|---|---|---|---|
| **Text / SMS** | 0 taps — webhook files or extends the lead, agent notifies the owner | < 5 s | ✅ live (`inbound-sms`) | multi-number routing waits on migration 0005 |
| **Website form** | 0 taps — form POSTs to `lead-intake`, same dedupe as SMS, channels converge on one card | < 5 s | ✅ live as of today (was a demo form that sent nothing) | site must set `PAYROCKET_INTAKE_URL` at deploy |
| **Phone (answered)** | Human takes the call (3–8 min), then ~8 taps to type the lead | minutes, only if someone answers | ❌ human | the call itself is the product moment — keep, but capture automatically |
| **Phone (missed)** | Lead is **lost** | never | ❌ | worst leak in the funnel |
| **Email** | Human reads, re-types ~8 taps | hours (whenever inbox is checked) | ❌ | no inbound parser |

## 2 · The spine, step by step

Roles: O = owner/dispatcher, T = technician, C = customer, A = agent. "Today" is measured in the
built app; where the agent acts, the trust level is in parentheses.

| Step | Who | Effort today | Wall-clock today | What eliminates it |
|---|---|---|---|---|
| Review lead → customer | O | 2–3 taps (existing-customer match is surfaced) | < 30 s | agent pre-matches and pre-fills (draft) |
| Build the quote | O | 10+ taps, amounts typed by hand — **no price book yet** | 2–4 min | price book + agent drafts the quote from the lead's own words (draft) → 1 approve tap |
| Send the quote | O | 1 tap mints the signed link, then **copy/paste into a texting app by hand** | ~30 s | outbound SMS on `share.link` — the single biggest cut available |
| Customer decides | C | taps the link; approve/decline is recorded with timestamp | 0 shop effort | done |
| Schedule the visit | O/A | agent suggests the tech (crew-first, least-loaded): 1 accept tap; whole-week plan = 3 taps (Plan → review → Apply) | seconds | reversible calendar moves already run at **auto** |
| Do the job | T | 3 status taps + checklist + clock in/out | the work itself | irreducible (physical) |
| Invoice | O/A | agent drafts on `job.completed` (draft): **1 approve tap** — then the same manual link delivery | < 1 min | auto-create when total = approved estimate (owner flips the dial); auto-send link |
| Get paid | C/O | rails parked by decision — mark-paid is manual; overdue chase is **auto** (email first, SMS +3 days, frustrated → human) | n/a until rails | Stripe/Wisetack (deferred, deliberately) |
| Rebook / review ask | — | not built | — | agent follow-up policy (draft) — cheap once outbound SMS exists |

**Net, today:** an SMS-originated job for an existing customer costs the shop ≈ **3–5 minutes of
human effort from text to sent quote**, ≈ **1 minute from job-close to sent invoice**, and the two
worst residues are both the same defect: **a human copy/pasting links into their own texting app**.
A phone-originated new customer adds ~8 minutes of typing; a missed call costs the lead entirely.

## 3 · Human dependencies, and which ones we keep

Eliminate: link delivery (outbound SMS), quote assembly (price book + agent draft), phone capture
(missed-call text-back that converges into the SMS flow; a voice agent later), email capture (parse
into `lead-intake`'s handler), invoice approval for match-the-estimate cases (owner-flipped auto).

Keep, by design: trust-gated approvals (the dial is the owner's control surface and only tightens),
the physical work, payment-rail go-live decisions, and migrations/account setup ([K] items in doc 11).

## 4 · Measure it — with zero new schema

Every command already writes an `activity` row (actor, timestamp) and every agent action logs
rationale + trust before executing. So per tenant, from data we already store:

- **Cycle times:** first-contact → quote-sent → approved → scheduled → completed → invoice-sent
  → paid, each pair straight off activity timestamps (overdue is day-granular — the detector runs daily).
- **Effort share:** % of activity rows written by the agent vs. humans; human taps per completed job.
- **Leak rate:** leads with no quote in 48 h; quotes with no decision in 7 d (expiry detector exists).

Targets to calibrate with design partners (assumptions, per doc 01 practice): quote sent < 5 min
after first contact; invoice sent < 1 min after close; ≥ 70 % of routine actions agent-executed;
0 leads lost to an unanswered channel. Surface: a weekly digest + an owner Home tile ("your shop ran
itself N % this week") once numbers are real.

## 5 · Build order for the reductions

1. ~~Website form → lead~~ — **shipped with this doc** (`lead-intake` function, 7 contract tests).
2. Outbound SMS on share links + reminders — kills the copy/paste twice; needs Twilio ([K]).
3. Price book + agent-drafted quotes (draft trust).
4. Missed-call text-back webhook — turns the phone leak into the SMS flow; same Twilio account.
5. Inbound email → the same intake handler.
6. Match-the-estimate auto-invoicing behind the trust dial.
7. Voice agent for answered calls — after 0005 and real-world call volume data.
