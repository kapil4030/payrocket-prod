# 12 · Effort audit — what it takes to run the business

*Written Sep 4, 2026, against the production app as built; updated the same day after reductions #1–#4 shipped (201 checks green). The thesis this
measures: **lowest effort to run**. Effort = human taps × wall-clock × who has to be present.
Every number below is the app as it behaves today, not aspiration; targets are marked as such.*

## 1 · Getting a request in the door (new or existing customer)

| Channel | Shop effort today | Wall-clock to a lead card | Automated? | The gap |
|---|---|---|---|---|
| **Text / SMS** | 0 taps — webhook files or extends the lead, agent notifies the owner | < 5 s | ✅ live (`inbound-sms`) | none — per-tenant number routing shipped with 0005 |
| **Website form** | 0 taps — form POSTs to `lead-intake`, same dedupe as SMS, channels converge on one card | < 5 s | ✅ live as of today (was a demo form that sent nothing) | site must set `PAYROCKET_INTAKE_URL` at deploy |
| **Phone (answered)** | Human takes the call (3–8 min), then ~8 taps to type the lead | minutes, only if someone answers | ❌ human | the call itself is the product moment — keep, but capture automatically |
| **Phone (missed)** | 0 taps — `inbound-voice` files the lead and texts the caller back into the SMS flow | < 5 s | ✅ shipped | was the worst leak in the funnel |
| **Email** | 0 taps — `inbound-email` parses the provider webhook into the same intake handler | < 5 s | ✅ shipped | [K] pick provider + set the forwarding address |

## 2 · The spine, step by step

Roles: O = owner/dispatcher, T = technician, C = customer, A = agent. "Today" is measured in the
built app; where the agent acts, the trust level is in parentheses.

| Step | Who | Effort today | Wall-clock today | What eliminates it |
|---|---|---|---|---|
| Review lead → customer | O | 2–3 taps (existing-customer match is surfaced) | < 30 s | agent pre-matches and pre-fills (draft) |
| Build the quote | O/A | price-book match → agent drafts it: **1 approve tap** (converts the lead too); no match → typed by hand | < 30 s matched | grow the book; every added item widens the zero-typing path |
| Send the quote | O | 1 tap — minting the link now auto-texts it to the customer (agent, auto; dial can tighten) | < 5 s | done (was a manual copy/paste) |
| Customer decides | C | taps the link; approve/decline is recorded with timestamp | 0 shop effort | done |
| Schedule the visit | O/A | agent suggests the tech (crew-first, least-loaded): 1 accept tap; whole-week plan = 3 taps (Plan → review → Apply) | seconds | reversible calendar moves already run at **auto** |
| Do the job | T | 3 status taps + checklist + clock in/out | the work itself | irreducible (physical) |
| Invoice | O/A | exact estimate match → **0 taps** (auto, dial can tighten); otherwise draft: 1 approve tap; the link auto-texts either way | < 5 s matched | done (Kapil set the auto default Sep 5) |
| Get paid | C/O | rails parked by decision — mark-paid is manual; overdue chase is **auto** (email first, SMS +3 days, frustrated → human) | n/a until rails | Stripe/Wisetack (deferred, deliberately) |
| Rebook / review ask | — | not built | — | agent follow-up policy (draft) — cheap once outbound SMS exists |

**Net, after reductions #1–#6:** every intake channel except an ANSWERED phone call is zero-tap;
a price-book lead arrives pre-quoted (1 tap); a job finished on-estimate invoices itself (0 taps);
links deliver themselves. The residue is the answered call, off-book quotes, and payment rails
(parked by decision).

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

1. ~~Website form → lead~~ — **shipped** (`lead-intake` function, 7 contract tests).
2. ~~Outbound SMS on share links + reminders~~ — **shipped** (Sep 4): minting a quote/invoice link
   auto-texts it (`shareLinkTexter`, auto — it completes the human's explicit Send; the dial can
   tighten it), and reminder proposals now actually send with a fresh pay link. Mock rail until
   Twilio creds exist ([K]); the copy/paste step is gone.
3. ~~Missed-call text-back~~ — **shipped** (`inbound-voice`): an unanswered call files a lead and
   texts the caller into the automated SMS flow. The funnel's worst leak is closed.
4. ~~Inbound email → lead~~ — **shipped** (`inbound-email`, provider-agnostic parse, same handler).
5. ~~Price book + agent-drafted quotes~~ — **shipped** (Sep 5, migration 0006): a new lead whose
   own words name price-book work gets a draft quote proposed; one approve tap converts the lead
   AND creates the estimate. Owners manage the book from More → Price book.
6. ~~Match-the-estimate auto-invoicing~~ — **shipped** (Sep 5): Kapil set the policy default to
   AUTO when the finished job equals the approved estimate to the cent; any drift drafts. The
   dial can tighten it.
7. Voice agent for answered calls — wants real call-volume data first.

Migration 0005 (approved Sep 4) added the share.created event, honest `user_created`/`job_updated`
activity labels, and per-tenant `inbound_number` routing — multi-tenant SMS/voice no longer needs
the env pin.
