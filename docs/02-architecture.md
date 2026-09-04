# 02 — Architecture & ADRs

Purpose: the production shape of Payrocket v1 (the wedge spine only) and the four decisions that constrain it.

## Part A — System

```mermaid
flowchart LR
  subgraph Edge
    APP[Expo mobile app<br/>owner · dispatcher · tech]
    PORTAL[Customer pay/estimate link]
  end
  subgraph Core["Payrocket core (TypeScript)"]
    API[API<br/>auth · RLS · commands]
    PG[(Postgres<br/>domain tables + append-only ledger)]
    Q[[Queue]]
    AGENT[Agent worker<br/>policies → auto/draft/human]
    SYNC[Integrations worker<br/>webhooks · reconciliation]
  end
  subgraph Vendors
    CLAUDE[Claude API]
    STRIPE[Stripe Connect · Treasury · Issuing · Capital]
    WISE[Wisetack BNPL]
    MSG[Twilio-class SMS/email]
    QB[QuickBooks Online · phase 2]
  end
  APP --> API
  PORTAL --> API
  API --> PG
  PG -- domain events --> Q --> AGENT
  AGENT --> CLAUDE
  AGENT -- proposals/actions --> API
  AGENT --> MSG
  API --> STRIPE
  API --> WISE
  STRIPE -- webhooks --> SYNC
  WISE -- webhooks --> SYNC
  MSG -- inbound --> SYNC
  SYNC -- ledger postings --> PG
  SYNC --> QB
```

Money flow: customer pays via Stripe/Wisetack → webhook → `SYNC` writes a balanced `payment_received` event → balance, GPV and the Capital offer are derived → `payout` debits `business:cash` and credits `tech:{id}:card` via Issuing.

| Component | Responsibility | Must never |
|---|---|---|
| Mobile app | Approval surfaces: create job, send estimate, tap-to-pay, approve drafts. Offline queue of commands. | Compute money. It renders derived balances; it never adds two dollar amounts. |
| API | Authn/authz (RLS per business), validate commands, write domain rows, emit events, call vendors. | Write a balance column. Money state enters only via ledger postings. |
| Postgres ledger | Append-only `ledger_events` + `postings` (integer cents, sum = 0, enforced by trigger). Balances are views. | Update or delete a posting. Corrections are new reversing events. |
| Queue + agent worker | Consume domain events, run deterministic policies, execute `auto`, stage `draft`, route `human`. Log every proposal with rationale. | Send anything to a flagged customer, or act on a complaint/emergency beyond paging a person. |
| Claude API | Classify inbound intent, draft text, explain cash-flow. | Decide trust level or touch the ledger. Output is an input to a policy, never an action. |
| Stripe (Connect/Treasury/Issuing/Capital) | Card/ACH acquiring, FBO balance, tech cards, advance origination and repayment. | Be source of truth. Stripe balance is reconciled against the ledger daily; a mismatch pages the founder. |
| Wisetack | Consumer BNPL at estimate time (up to $65k, 3.9% merchant fee, June 2026). | Change an estimate total. Financed amount is recorded as `payment_received(method: financing)`. |
| Messaging (Twilio-class) | Outbound SMS/email, inbound → `message.received` event. | Send without a proposal id. Every outbound message references the proposal that authorized it. |
| QuickBooks sync (phase 2; not in v1 per 01) | One-way export of ledger events as journal entries. | Import. QBO never writes back into Payrocket. |

## Part B — ADRs

### ADR-1 · Stripe rails now, BaaS later

**Context.** Wedge needs acquiring, a balance, tech cards and advances in weeks. PRD tripwire 2: no banking launch unless the partner contracts in writing to daily independently-audited reconciliation and named FBO sub-accounts (Synapse died of the opposite).

**Decision.** Stripe Connect + Treasury + Issuing + Capital, Wisetack for BNPL. Own ledger is source of truth; a nightly job reconciles every Stripe balance and transaction against ledger postings, and any drift blocks payouts.

**Consequences.** Treasury gives per-account financial accounts with FDIC pass-through to $250k (Fifth Third/Celtic) — that is the named-sub-account half of the tripwire. The independently-audited-reconciliation half is not public; it must be obtained in writing from Stripe sales before the first financial account opens. Until then: payments-only, balance shown as "pending payout". Cost: 2.9% + 30¢, $2/active account, 0.25% + 25¢ payouts (Stripe pricing, Aug 2026).

**Revisit when.** GPV justifies negotiating direct with Column/Increase Bank, or Stripe refuses the reconciliation clause.

### ADR-2 · Supabase over a bespoke Node/Hono service

**Context.** One to two engineers, shipping in weeks. The hard parts are the ledger and agent policies, not auth, connection pooling or deploys.

**Decision.** Supabase: managed Postgres, auth, RLS as the tenancy boundary, Edge Functions for webhooks and commands, `pg_cron`/queue for the agent worker. All business logic lives in plain TypeScript packages (`ledger`, `agent`, `types`) that Edge Functions import — nothing is written in Supabase-specific terms.

**Consequences.** Auth, storage, realtime and row-level tenancy are free on day one; the ledger trigger and balance views are plain SQL that moves anywhere. Risks: Edge Function time limits for long agent runs, and silent RLS bugs — every table gets a policy test. Escape hatch: the same packages run under Hono because they have no Supabase imports.

**Revisit when.** A worker needs long-running processes (voice, batch underwriting), or a second engineer's time is cheaper than Supabase's constraints.

### ADR-3 · Event-sourced ledger is the only writer of money state

**Context.** The prototype's v1 faked cash balances per screen; the underwriting thesis needs verified, reconstructible settlement history. `src/ledger` already models this: integer cents, `assertBalanced` postings, balances derived by folding events.

**Decision.** Port `src/ledger` to Postgres verbatim: `ledger_events(id, kind, at, amount_cents, method, refs jsonb)` and `postings(event_id, account, delta_cents)`, a trigger rejecting unbalanced events, no UPDATE/DELETE grants. `balances`, `gpv`, aging and the financing offer are SQL views over postings. Only the API and integrations worker hold the insert role.

**Consequences.** Every balance is auditable to the cent; reconciliation against Stripe is a set-difference. Mistakes are reversals, never edits, so support tooling must make reversals easy. Reporting queries fold events — add materialized views when `postings` passes ~10M rows (assumption).

**Revisit when.** Multi-currency, or a regulator demands a separate general ledger.

### ADR-4 · Agent runtime on the server, gated by deterministic policy

**Context.** `src/agent` is pure TypeScript: `DomainEvent → Policy → Proposal{action, trust, rationale}`; the owner's dial can only tighten trust; `engine.triage` splits auto/draft/human. The prototype ran it in-process on the phone.

**Decision.** Move it unchanged into a worker fed by a queue of domain events emitted from Postgres. Claude is called inside policies for classification and drafting only; the policy, not the model, sets trust. Regex triage stays as the floor (emergency and complaint keywords always win). Every proposal is persisted with event, action, trust, rationale and outcome before any side effect.

**Consequences.** The agent works when the app is closed — the point of reminders and inbound triage. Prompt changes cannot escalate privileges. Costs: idempotency keys per (event, policy), and a replay tool for the log.

**Revisit when.** A policy needs cross-business learning, which means a model trained on the platform's own outcomes.

## Part C — What ports, what is rewritten

| Ports unchanged | Rewritten |
|---|---|
| `src/ledger/*` — types, posting builders, derive, underwrite (seed.ts becomes migrations/fixtures) | `src/context/*` — AppContext and five domain contexts become API calls plus a local command queue |
| `src/agent/*` — types, policies, engine; bus.ts is replaced by the Postgres queue | `src/app/*` — 53 screens collapse to the wedge: 21 route files ship, 12 of them spine/approval surfaces (07) |
| `src/types/index.ts` — domain model, now also the schema source via Zod-to-SQL | `src/data/*` — mock data deleted; fixtures derive from the ledger seed |

## Open questions

1. Will Stripe put daily reconciliation attestation and named FBO sub-accounts in the Treasury contract for a pre-volume platform, or is that only available at Shopify scale?
2. Wisetack loan-status webhooks: does settlement land in the Stripe Connect account or via separate ACH, which changes how `SYNC` posts financing payments?
3. Supabase Edge Function limits vs. the agent worker: confirm `pg_cron` + queue is enough before choosing a separate worker host.
