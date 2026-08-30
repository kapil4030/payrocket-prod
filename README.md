# Field OS

Production repo for the Field OS wedge: job → estimate (financing by default) → invoice → payment →
Field OS balance → technician payout → working-capital offer. Money lives in an append-only ledger in
Postgres; a server-side agent turns domain events into proposals a human can trust or tighten.
The prototype repo (`field-os`, Expo) stays the UI spec; this repo is the backend and the pure packages.

## Run the check

```
npm ci
npm run check     # typecheck every workspace, then run every test — including the migration on an in-process Postgres
```

Node 22+. No daemons: the schema tests use `@electric-sql/pglite`. CI runs the same command (`.github/workflows/check.yml`).

## Layout

| Path | What |
|---|---|
| `packages/ledger` | Balanced postings, derivations, underwriting, demo seed — ported unchanged from the prototype |
| `packages/agent` | Policies, trust dial, `decide()` / `triage()` — ported unchanged (minus the in-process bus) |
| `packages/types` | Domain rows in cents with ULID ids, one interface per table; `newId()` |
| `supabase/migrations/0001_init.sql` | Every table in `docs/03`, RLS per tenant, append-only ledger triggers, balanced-at-commit constraint trigger, `balances` view, outbox |
| `supabase/tests` | The 12 invariants asserted against the real migration |
| `supabase/functions/README.md` | Contracts for the first three Edge Functions |
| `apps/mobile` | Not yet (README explains) |
| `docs/` | PRD, architecture + ADRs, data model, agent policies, money flows, playbook, UI direction |

`CLAUDE.md` is the engineering playbook — read it first.

## What to build first (docs/02 Part C, docs/01 spine)

1. `supabase/functions/ledger-post` — the only writer of `ledger_event`/`ledger_posting`; the packages already build the events.
2. `supabase/functions/stripe-webhook` — `payment_intent.succeeded` → `payment` + `payment_received` + `invoice.paid` outbox row, in one transaction, against recorded fixtures.
3. `supabase/functions/agent-worker` — drain `domain_event_outbox` through `decide()`, persist every proposal before acting.
4. Command handlers for spine steps 1–4 (create job, send estimate, complete job, send invoice) that write the domain row and its outbox event together.
5. Then the app, thin, from the prototype's 12 spine screens.
