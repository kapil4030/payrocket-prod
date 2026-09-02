> **Sep 1 — operations spine.** Money flows are deferred (owner decision); the newest
> function is `commands/`, the ONE door for staff writes. The three money-adjacent
> functions below remain implemented but `stripe-webhook` is parked until payments return.

# `commands` — every staff write on the operations spine

Contract: `POST /commands/<name>` with the caller's Supabase JWT (`Authorization:
Bearer …`) and the command's JSON input. Response: `200 { ok, result }`, or
`{ error, code }` with 401 (bad/missing token), 403 (role or lead-only refusal),
404 (unknown command/entity), 422 (validation), 500 (bug).

Flow: `verifyJwt` (_shared/jwt.ts, HS256 WebCrypto, no deps) → `resolveActor`
(_shared/auth.ts: auth uid → app_user; customers are refused) → one
`sql.begin` transaction → `dispatch` (_shared/commands/registry.ts). Every
command writes its domain rows, its activity_log line, and any outbox event in
that one transaction; the command modules are contract-tested on PGlite
(supabase/tests/commands-*.test.ts, spine-e2e.test.ts) and run byte-identical
here via _shared/q-adapter.ts.

Registered commands (registry.ts is the source of truth; the TYPED map of
every input/result shape is `_shared/commands/contracts.ts`, which
`@field-os/client` imports type-only — a platform test holds the two equal):
customer.create/update · lead.create/convert/archive ·
estimate.create/update/send/approve/decline · crew.create/update/deactivate ·
settings.update · job.assignCrew/assignTechnician/advance/reschedule/clockIn/clockOut ·
proposal.approve/dismiss · invoice.createFromJob/create/send/void

Reads never come here: the app selects through RLS and the 0003 views
(`job_with_assignees`, `lead_inbox`, plus 0001's `balances`).

## `detectors` — time makes events happen

Contract: `POST /detectors` (pg_cron, daily; GET for a manual run). Pure logic
in `_shared/detectors.ts`, tested in `../tests/detectors.test.ts`:
`detectOverdueInvoices` flips sent→overdue past `due_on` and emits ONE
`invoice.overdue` outbox event per invoice per day (deterministic id
`ovd:<invoice>:<day>`), enriched with `remindersSent` / `daysSinceLastReminder`
from the proposal table so the escalation policy can pace email → sms → human.
`detectExpiredEstimates` flips stale sent quotes to `expired` after 30 days
(no outbox event until a policy speaks it — needs an enum migration).

> **Status (implemented).** All three functions below are now written:
> `ledger-post/`, `agent-worker/`, `stripe-webhook/`, sharing `_shared/` (db client,
> the pure `rails.ts` rail→ledger mapping — unit-tested in `../tests/rails.test.ts`,
> and `ledger-write.ts`, the single ledger insert used by both writers). `import_map.json`
> maps the `@field-os/*` packages to source. Webhook signature verification is now a pure,
> unit-tested helper (`_shared/stripe-sig.ts` + `../tests/stripe-sig.test.ts`); `npm run check`
> covers the pure money-mapping, the signature trust boundary, and the 12 DB invariants.
> Remaining before prod: standing the functions up against a live `supabase start` (Docker
> Postgres + the pg_cron schedule that ticks `agent-worker`) and recording sandbox fixtures.

# Edge Functions — the three to write first

No function code ships in this scaffold; a thin Hono outline would only have been glue. Each function
imports `@field-os/ledger`, `@field-os/agent`, `@field-os/types` (pure TS, no Supabase imports — ADR-2)
and talks to Postgres with the service role, which bypasses RLS. Nothing else writes money (ADR-3).

Run locally with `supabase functions serve` after `supabase start` and `supabase db reset`
(applies `../migrations/0001_init.sql`). `FIELD_OS_RAILS=mock` (default) must never call a vendor.

## 1. `ledger-post` — the only writer of ledger rows

Contract: `POST /ledger-post` (service role only; called by the other two functions and by command
handlers, never by the app directly).

```
Request  { tenantId, idempotencyKey, event: LedgerEvent }     // built with @field-os/ledger post.ts
Response 201 { eventId } | 200 { eventId, replayed: true } | 422 { error }
```

Behaviour: one transaction — insert `ledger_event` (refs as snake_case jsonb), insert every posting,
commit. The deferred constraint trigger enforces sum = 0 and the payout overdraft rule at commit;
`(tenant_id, idempotency_key)` makes retries safe — a duplicate returns the existing id, never a 500.
Convert `amountCents`/`deltaCents` as-is; never accept dollars. Rejects any `kind` whose builder does
not exist in `post.ts`.

## 2. `agent-worker` — drains the outbox through the policies

Contract: invoked by `pg_cron` every minute (or `POST /agent-worker` for a manual run). No request body.

```
loop: select from domain_event_outbox where published_at is null order by created_at limit 100 for update skip locked
  ctx = PolicyContext built from tenant.trust_overrides + lookups (next appointment, balance due via `balances`)
  proposals = decide(payload, ctx)                      // @field-os/agent
  for each proposal: insert proposal(outbox_id, event, action, trust, rationale, status='pending')
    -- unique (outbox_id, action->>'kind') makes replays idempotent (ADR-4)
  triage(proposals): execute `auto` (side effect, then status='executed' + activity_log row),
                     leave `draft`/`human` pending for the app's approval surface
  set published_at = now()
Response 200 { drained: n, proposals: m }
```

Rule 4 of CLAUDE.md: the proposal row is written *before* the side effect. Claude is called only
inside policies for classification/drafting (docs/04); it never sets trust. Every executed proposal
gets exactly one `activity_log` row (invariant 12) with `actor_id` = the tenant's system user.

## 3. `stripe-webhook` — rail events into `payment` and the ledger

Contract: `POST /stripe-webhook`, raw body, `Stripe-Signature` header verified with `STRIPE_WEBHOOK_SECRET`
before anything is parsed. 400 on bad signature; 200 on every handled or ignored event (Stripe retries non-2xx).

Verification is a pure Web-Crypto helper (`_shared/stripe-sig.ts`, HMAC-SHA256 over `${t}.${rawBody}`, 300s
tolerance), not the Stripe SDK — so the trust boundary in front of the money handler is unit-tested in Node
without Deno or the SDK (`supabase/tests/stripe-sig.test.ts`: genuine accept, tampered body, wrong secret,
stale timestamp, key rotation, malformed/missing header). The event body is `JSON.parse`d only after the raw
bytes verify.

| Stripe event | Effect |
|---|---|
| `payment_intent.succeeded` | find `payment` by `(rail='stripe', rail_ref=pi.id)`; call `ledger-post` with `paymentReceived` (`cash +(c−f)`, `receivables −c`, `expenses +f`); set `payment.status='succeeded'`, `ledger_event_id`, `settled_at`; set `invoice.status='paid'`, `paid_via`, `paid_at`; write `invoice.paid` to the outbox — all in one transaction |
| `payment_intent.payment_failed` | `payment.status='failed'` (terminal); no ledger event |
| `transfer.paid` / `transfer.failed` (payouts) | `payout.status='settled'|'failed'`; the `payout` ledger event was posted at `sent` |
| anything else | log and 200 |

Idempotency comes from `unique (rail, rail_ref)` and the ledger idempotency key `stripe:{event.id}`; a
replayed webhook is a no-op. Record every fixture from test mode into `supabase/tests/fixtures/` with
secrets scrubbed (CLAUDE.md "Test strategy"). Wisetack gets its own function later with the same shape
(`method='financing'`, `verified=true`).
