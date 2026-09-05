# 13 · Field research → jobs to be done

*Sep 5, 2026 — from Kapil's conversation with a researcher who has spent time in this space.
Nine raw insights, framed as the jobs a shop hires software to do, mapped to what Payrocket
already does, and ranked into the build order. This doc feeds the website, the deck, and the
roadmap — one source.*

## The through-line

Every insight is the same clock: **the time between "customer has a problem" and "money is
committed" decides who wins the job.** Customers shop around; the shop that returns an accurate
quote first, takes a deposit, and gets a signature closes. Everything else — multimodal
estimating, mid-job change orders, receipt parsing, mileage — is either shortening that clock or
protecting the margin after it stops.

## The jobs, mapped

**J1 · "Win the customer while they're still shopping."** Fast accurate quote → deposit →
signature, before a competitor calls back.
*Today:* intake is zero-tap on every channel; price-book leads arrive pre-quoted; the quote
texts itself with an Approve button; e-sign above the owner's threshold; deposit request on
larger quotes exists in the demo. *Gap:* deposits move real money — parked with rails. The
FUNNEL is built; the money step is the rails decision. **This insight is the strongest argument
yet for unblocking Stripe test mode.**

**J2 · "Estimate from the driveway, not the kitchen table at 9pm."** Tech takes photos, video,
a voice memo on-site; the write-up-later step is where estimates die.
*Today:* photos attach to jobs; quotes draft from a lead's *typed* words. *Gap:* no
audio/video/photo parsing → this is the flagship AI feature to build next: capture on-site →
transcribed + parsed → draft quote with price-book line items → tech reviews on the phone →
sent before the truck leaves the driveway. Extends the existing quoteDrafter (same draft-trust
loop, richer input). **Biggest new build; biggest differentiation.**

**J3 · "Handle the mid-job surprise without stopping work."** Broken flange, missing part —
needs more money approved by the customer (or owner) *now*.
*Today:* 2-way chat exists; parts add to the invoice; `changes_requested` covers pre-approval
quote edits. *Gap:* a real **change order**: from the job, tech proposes added scope → customer
gets a text → taps Approve → job and invoice update, all linked. Mostly assembly of parts we
have. **Second build.**

**J4 · "Keep the money honest without paperwork."** Receipt photos → expenses (job-costed);
mileage from the phone/addresses → fraud-resistant reimbursement.
*Today:* job costing ships (labor × rates + expense events); expense capture UI doesn't exist
yet. *Gap:* receipt-photo parsing into an expense on the job (natural once expenses exist);
mileage from job addresses (we already compute travel distance for routing — logging it per
tech per day is derivation, not new data). Phone-GPS mileage waits for the native app.

**J5 · "Run it all from the truck."** Mobile-first isn't a feature, it's the posture.
*Today:* the entire app is mobile-first by design. Validation, not work.

## Build order (extends the Jobber-gap list)

1. **Change orders** (J3 — days): job → "Add work" → customer text-approve → invoice linked.
2. **Driveway estimating v1** (J2 — the flagship): voice-memo + photo upload on the estimate
   composer → transcribe/parse → price-book-matched draft. Needs a transcription/vision model
   behind the one-swap-point pattern; mock first, real key later ([K]).
3. **Expenses + receipt parse** (J4): expense entry on the job (feeds costing/ledger), then the
   photo parse on top.
4. **Mileage from addresses** (J4): per-tech daily mileage derived from routed jobs; GPS later.
5. **Deposits** — gated on the rails decision, elevated by J1.

## Where the words go

Website: a "moments that win jobs" section — quote-first-wins, driveway estimate, mid-job
surprise — live features stated as facts, J2 marked as arriving. Deck: the problem slide gets
the shopping-around clock; the product slide gets the driveway estimate as the flagship AI
moment. One-pager follows the deck (three-artifact rule).
