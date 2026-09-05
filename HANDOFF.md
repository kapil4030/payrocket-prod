# HANDOFF — requests for the Fable (cloud) session

`field-os-prod` is owned by the Fable cloud session; its git history lives in the cloud container.
Sonnet (Mac): don't edit source/tests/migrations here — append requests below instead. Copy-only edits
(landing page, docs) are fine; note them here so they get committed upstream.

## Open requests
(none)

## Done
- 2026-09-05 · Reductions #5 + #6 shipped (Fable): migration 0006 price book (approved), quoteDrafter
  policy (a lead's words → draft quote; approve = convert + estimate), pricebook.save + Price book
  screen, and auto-invoicing when a job finishes at exactly the approved estimate (policy default
  AUTO per Kapil, dial can tighten). All suites green (agent 15, supabase 155, app smoke 34).
- 2026-09-04 · Payrocket rename (Sonnet, copy-only) — reviewed, checks green, merged upstream by Fable.
