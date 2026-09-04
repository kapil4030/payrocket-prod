# CLAUDE.md — Payrocket engineering playbook

Purpose: the rules of the production repo. Read this before touching anything. (Adapted from
`docs/08-engineering-playbook.md`; where the two differ, this file is right for this repo.)

## Repo layout

| Path | What lives there | Constraints |
|---|---|---|
| `packages/ledger` | Event-sourced ledger: events, balanced postings, derivations (balance, GPV, payables), underwriting, demo seed | Pure TS. No React, no I/O, no `Date.now()` without injection. |
| `packages/agent` | Policy table, trust levels, `decide()` / `triage()` → auto / draft / human (the prototype's in-process bus is replaced by the Postgres outbox) | Pure TS. Every proposal carries a `rationale` string. |
| `packages/types` | Domain model (one interface per table in cents, ULID ids), `newId()` | Shared by all; imports only from `ledger` and `agent`; nothing imports from apps. |
| `supabase/migrations` | Postgres schema, RLS policies, ledger triggers, `balances` view — `docs/03` made real | Migrations ship in their own PR and must be reversible. Ask before creating or editing one. |
| `supabase/tests` | Invariant tests: the migration is applied to an in-process Postgres (PGlite) and each of the 12 invariants is asserted | Every table gets an RLS test. Contract tests for webhooks go here with recorded fixtures. |
| `supabase/functions` | Edge Functions for commands and webhooks; `README.md` holds the contracts for the first three | Only place that talks to Stripe, Wisetack, Postgres. Imports `packages/*`; no business logic written in Supabase-specific terms (ADR-2). |
| `apps/mobile` | Not yet — `README.md` says what it will be | Thin. Reads derived state, posts commands. No money math, no policy logic. |
| `docs/` | Copies of the prototype's 01–05, 08, 09; `docs/README.md` lists errata | Edit here; the prototype's copies are frozen. |

`packages/*` and `supabase/tests` build and test with plain `node --test` and `tsc`, no bundler.
Workspace packages export `./src/index.ts` directly; Node's type stripping runs them as-is.

## The rules

1. `npm run check` (typecheck + unit tests) passes before every commit. No exceptions, no `--no-verify`.
2. `packages/ledger` and `packages/agent` are pure TypeScript with unit tests. A PR that adds behaviour there without a test is rejected.
3. No money math outside `packages/ledger`. If a screen or handler computes a dollar figure, it is a bug; add a derivation to the ledger and call it.
4. Every agent action is logged with its rationale, trust level, inputs, and outcome before it executes. Unlogged action is a bug even if correct.
5. No new screen off the spine without a PRD row (`docs/01-prd-v4.md`; the IA cut is `docs/07-ia-cut.md` in the prototype). Labs screens are not maintained and get no tests.
6. Never run unattended builds or scheduled agents that commit. A human is present for every build that produces an artifact.
7. Owner trust dial only tightens. Code that lets a policy run with more autonomy than its default is rejected. (The database refuses it too — invariant 11.)

## Running locally

```
npm ci
npm run check            # tsc -p . in every workspace, then node --experimental-strip-types --test tests/*.test.ts in each
npm run test -w packages/ledger        # one workspace
npm run test -w supabase               # applies supabase/migrations/0001_init.sql to PGlite and runs the invariant tests
```

For a real Postgres: `supabase start` (local Postgres + Edge Functions), `supabase db reset` to apply
`supabase/migrations`. Stripe and Wisetack are mocked by default (`FIELD_OS_RAILS=mock`); set `=sandbox`
to hit test mode. Copy `.env.example` to `.env.local`.

## Definition of done for a PR

A PR is done when it changes one thing, `npm run check` is green in CI, new ledger/agent behaviour has a
unit test that fails without the change, any new agent action appears in the activity log with a
rationale, any webhook change has a recorded fixture, the spine e2e still passes (once it exists), and
the description says which spine step or policy row it serves. Migrations ship in their own PR.

## Test strategy

| Layer | Scope | Tool | Where |
|---|---|---|---|
| Unit | Ledger postings balance, derivations, underwriting; agent policies, trust gating, rationale present; ULIDs | `node --test` with `--experimental-strip-types` | `packages/*/tests` |
| Schema | The 12 invariants of `docs/03` and one RLS test per table, against the real migration on PGlite | `node --test` + `@electric-sql/pglite` | `supabase/tests/invariants.test.ts` |
| Contract | Stripe Connect / Treasury / Capital and Wisetack webhooks replayed from recorded fixtures; idempotency; signature checks | `node --test` + fixture JSON | `supabase/tests` (to write) |
| E2E | The spine, once, as owner and technician: new job → estimate with BNPL → invoice → pay → balance → payout | Playwright now; Maestro on device before TestFlight | `apps/mobile/e2e` (once the app exists) |

Fixtures are recorded from sandbox with secrets scrubbed and committed. Never test against live rails.

## CI gates

`.github/workflows/check.yml`: on every PR and on `main`, Node 22, `npm ci`, `npm run check`. A red main
blocks releases; nobody merges over red. The migration runs in CI against a fresh Postgres on every run
(that is what the PGlite test is).

## Environments

| Env | Data | Rails | Who |
|---|---|---|---|
| dev | `supabase start` local Postgres, seeded from `packages/ledger/src/seed.ts` | mock | every laptop |
| sandbox | Supabase project, reset weekly | Stripe test mode, Wisetack sandbox | design partners' dry runs, demos |
| prod | Supabase project, PITR on | Stripe live, Wisetack live | real money |

Stripe test mode is the default everywhere except prod. A `FIELD_OS_RAILS` mismatch with the Stripe key
prefix (`sk_test_` vs `sk_live_`) aborts boot.

## Secrets

Secrets live in Supabase's secret manager and in `.env.local` (git-ignored) on laptops — never in code,
fixtures, logs, or Claude prompts. `.env.example` lists the names. Webhook secrets rotate per environment.
A leaked key is rotated first, discussed second.

## How Claude Code works in this repo

Read this file, then `docs/02-architecture.md` and `docs/03-data-model-and-events.md`. Work in small
commits, one intent each, with `npm run check` green before each. For anything under `packages/ledger`,
`supabase/migrations`, or a handler that moves money, write the failing test first and show it failing,
then make it pass. Ask before creating or editing a migration, changing a policy's trust level, or adding
a screen. Never add a dependency to `packages/*` without asking. Never fabricate a vendor number or fee;
mark assumptions as such. When unsure whether something is money math, it is: put it in the ledger.

## Open questions

1. Maestro vs Detox for on-device e2e once the TestFlight build exists.
2. Edge Function limits for long agent runs (ADR-2 revisit trigger): confirm before the reminder worker ships.
