# CLAUDE.md — Payrocket engineering playbook

Purpose: the rules of the production repo. Read this before touching anything.

## Repo layout

| Path | What lives there | Constraints |
|---|---|---|
| `apps/mobile` | Expo + expo-router app (carried over from the prototype's `src/app`) | Thin. Reads derived state, posts commands. No money math, no policy logic. |
| `supabase/` (ADR-2) | Postgres migrations, RLS policies, Edge Functions for commands and webhooks, `pg_cron`/queue that hosts the agent worker | Only place that talks to Stripe, Wisetack, Postgres. Imports `packages/*`; no business logic written in Supabase-specific terms. |
| `packages/ledger` | Event-sourced ledger: events, balanced postings, derivations (balance, GPV, payables), underwriting | Pure TS. No React, no I/O, no `Date.now()` without injection. |
| `packages/agent` | Policy table, trust levels, `decide()` / `triage()` → auto / draft / human (the prototype's in-process bus is replaced by the Postgres queue) | Pure TS. Every proposal carries a `rationale` string. |
| `packages/types` | Domain model (from the prototype's `src/types/index.ts`), event and command types | Shared by all; nothing imports from apps. |

`packages/*` must build and test with plain `node --test` and `tsc`, no bundler.

## The rules

1. `npm run check` (typecheck + unit tests) passes before every commit. No exceptions, no `--no-verify`.
2. `packages/ledger` and `packages/agent` are pure TypeScript with unit tests. A PR that adds behaviour there without a test is rejected.
3. No money math outside `packages/ledger`. If a screen or handler computes a dollar figure, it is a bug; add a derivation to the ledger and call it.
4. Every agent action is logged with its rationale, trust level, inputs, and outcome before it executes. Unlogged action is a bug even if correct.
5. No new screen off the spine without a PRD row (`docs/07-ia-cut.md`). Labs screens are not maintained and get no tests.
6. Never run unattended builds or scheduled agents that commit. A human is present for every build that produces an artifact.
7. Owner trust dial only tightens. Code that lets a policy run with more autonomy than its default is rejected.

## Running locally

```
npm install
npm run check          # tsc --noEmit && node --test tests/**/*.test.ts
npm run ios | android | web   # expo start
npm run build:single && npm run smoke   # single-file web export, Playwright smoke (scripts/build-single.js, scripts/smoke.js)
```

`npm run smoke` expects the exported bundle on `localhost:8843`; it fails on any console error. Root scripts fan out with workspaces.

For the backend: `supabase start` (local Postgres + Edge Functions), `supabase db reset` to apply migrations and seed. Stripe and Wisetack are mocked by default (`FIELD_OS_RAILS=mock`); set `=sandbox` to hit test mode.

## Definition of done for a PR

A PR is done when it changes one thing, `npm run check` is green in CI, new ledger/agent behaviour has a unit test that fails without the change, any new agent action appears in the activity log with a rationale, any webhook change has a recorded fixture, the spine e2e still passes, and the description says which spine step or policy row it serves. Migrations ship in their own PR.

## Test strategy

| Layer | Scope | Tool | Where |
|---|---|---|---|
| Unit | Ledger postings balance, derivations, underwriting; agent policies, trust gating, rationale present | `node --test` with `--experimental-strip-types` | `packages/*/tests` |
| Contract | Stripe Connect / Treasury / Capital and Wisetack webhooks replayed from recorded fixtures; idempotency; signature checks; an RLS policy test per table | `node --test` + fixture JSON | `supabase/tests` |
| E2E | The spine, once, as owner and technician: new job → estimate with BNPL → invoice → pay → balance → payout | Playwright (web export) now; Maestro on device before TestFlight | `apps/mobile/e2e` |

Fixtures are recorded from sandbox with secrets scrubbed and committed. Never test against live rails.

## CI gates

On every PR: typecheck, unit, contract, lint. On `main`: the above plus `build:single`, `smoke`, and the spine e2e. A red main blocks releases; nobody merges over red. Migrations run in CI against a fresh Postgres and must be reversible.

## Environments

| Env | Data | Rails | Who |
|---|---|---|---|
| dev | `supabase start` local Postgres, seeded from `packages/ledger/seed` | mock | every laptop |
| sandbox | Supabase project, reset weekly | Stripe test mode, Wisetack sandbox | design partners' dry runs, demos |
| prod | Supabase project, PITR on | Stripe live, Wisetack live | real money |

Stripe test mode is the default everywhere except prod. A `FIELD_OS_ENV` mismatch with the Stripe key prefix (`sk_test_` vs `sk_live_`) aborts boot.

## Secrets

Secrets live in Supabase's secret manager and in `.env.local` (git-ignored) on laptops — never in code, fixtures, logs, or Claude prompts. Webhook secrets rotate per environment. A leaked key is rotated first, discussed second.

## How Claude Code works in this repo

Read this file, then `docs/02-architecture.md` and `docs/07-ia-cut.md`. Work in small commits, one intent each, with `npm run check` green before each. For anything under `packages/ledger` or a handler that moves money, write the failing test first and show it failing, then make it pass. Ask before creating or editing a migration, changing a policy's trust level, or adding a screen. Never add a dependency to `packages/*` without asking. Never fabricate a vendor number or fee; mark assumptions as such. When unsure whether something is money math, it is: put it in the ledger.

## Open questions

1. Maestro vs Detox for on-device e2e once the TestFlight build exists.
2. Edge Function limits for long agent runs (ADR-2 revisit trigger): confirm before the reminder worker ships.
