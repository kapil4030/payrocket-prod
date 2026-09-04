# Payrocket

Production repo for the Payrocket wedge: job → estimate (financing by default) → invoice → payment →
Payrocket balance → technician payout → working-capital offer. Money lives in an append-only ledger in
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

## Build order (revised Sep 1 — money flows deferred by owner decision)

The OPERATIONS spine ships first: leads → customers → estimates → jobs/crews →
invoices created and SENT. Payments, payouts, and financing return later.

1. ✅ Schema: 0001 (init) + 0002 (leads, crews, job_assignment, settings) + 0003 (auth link, read views).
2. ✅ Command layer: `supabase/functions/_shared/commands/*` — every spine write, contract-tested on PGlite (see `supabase/functions/README.md`).
3. ✅ `commands` Edge Function: JWT → actor → one transaction → registry dispatch.
4. ✅ Agent loop closed: `agent-worker` maps outbox rows to DomainEvents, runs the
   policies, and EXECUTES auto proposals through the same `executeAction` the new
   `proposal.approve`/`proposal.dismiss` commands use. `detectors` (daily) emits
   `invoice.overdue` and expires stale quotes.
5. ✅ Typed client + first bridge: `packages/client` (contract-typed FieldOSClient);
   the prototype's Leads screen can run live against this stack
   (`docs/10-backend-bridge.md`).
6. ✅ THE APP (`apps/mobile`, Expo — one codebase for web/iOS/Android): real
   Supabase auth + self-serve signup (tenant.signup), live Leads/Jobs/
   Customers/Money/Assistant screens over PostgREST + the commands door,
   team & crew management, activity trail; unit tests in `npm run check`
   and a Playwright browser smoke (`npm run smoke -w apps/mobile`).
7. Next: `supabase start` live (attended); hosted envs + store builds (Kapil's accounts).
8. Parked until money returns: `stripe-webhook` activation, payments, payouts, financing rails.
