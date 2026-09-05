# HANDOFF — requests for the Fable (cloud) session

`field-os-prod` is owned by the Fable cloud session; its git history lives in the cloud container.
Sonnet (Mac): don't edit source/tests/migrations here — append requests below instead. Copy-only edits
(landing page, docs) are fine; note them here so they get committed upstream.

## Open requests
(none)

## Done
- 2026-09-05 · Jobber gap closers (Fable): migration 0008 + customers can request quote changes
  from their link (note relayed verbatim, quote unlocks, re-send works), job costing (ledger-pure
  jobProfit; owner-set tech hourly costs on Team; "What this job made" card), QBO journal export
  on Money, review-ask-on-paid-invoice (review link in More; auto, dial-governed), and the 0005
  dial bug fixed (send_share_link tightening was DB-refused). Suites: supabase 172, ledger 15,
  agent 15, smoke 38.
- 2026-09-05 · Reliability pass (Fable): migration 0007 — exact-once commands (Idempotency-Key
  claim-first replay store; client auto-retries once with the same key), failed auto actions now
  queue a pending owner heads-up (no silent Twilio/Stripe/email failures), Stripe payment_failed
  emits payment.failed and the agent drafts the customer's no-charge retry text. 162 supabase
  tests green. Also: invoice ledger events now carry estimate_id (lineage fix, test-first).
- 2026-09-05 · Reductions #5 + #6 shipped (Fable): migration 0006 price book (approved), quoteDrafter
  policy (a lead's words → draft quote; approve = convert + estimate), pricebook.save + Price book
  screen, and auto-invoicing when a job finishes at exactly the approved estimate (policy default
  AUTO per Kapil, dial can tighten). All suites green (agent 15, supabase 155, app smoke 34).
- 2026-09-04 · Payrocket rename (Sonnet, copy-only) — reviewed, checks green, merged upstream by Fable.
