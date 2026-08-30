# docs

Copied verbatim from the prototype repo (`field-os/docs`, commit 7cc5f30) so this repo is self-contained.
Numbering is the prototype's; 00, 06 and 07 were not copied (index, pricing, IA cut — see the prototype).
Edit them here from now on; the prototype's copies are frozen.

| Doc | What |
|---|---|
| 01-prd-v4 | The wedge spine, step by step, with acceptance criteria |
| 02-architecture | System shape and the four ADRs (Supabase, ledger-only money, server-side agent) |
| 03-data-model-and-events | The schema `supabase/migrations/0001_init.sql` implements, and its 12 invariants |
| 04-agent-policies | Policy/trust matrix implemented by `packages/agent` |
| 05-money-flows-and-compliance | Every dollar movement and what must be in writing first |
| 08-engineering-playbook | Source of the repo's `CLAUDE.md` |
| 09-ui-simplification | UI direction for the (not yet ported) app |

Errata found while implementing 03 (the doc is left as written; the migration is right):

- `payment_received` postings: the doc lists `cash +(c−f) · receivables −c · expenses +f · external:processor −f`, which sums to −f. The balanced shape is three legs: `cash +(c−f) · receivables −c · expenses +f`. `external:processor` stays in the account list for fee reconciliation but no wedge event posts to it.
- `payment` is listed as append-only, but its `status`, `ledger_event_id` and `settled_at` must move (pending → succeeded). The migration forbids DELETE and any change to the other columns.
- The login table is `app_user`, not `user` (reserved word).
- `proposal` gained `outbox_id` so the (event, policy) idempotency key from ADR-4 is a real unique index.
