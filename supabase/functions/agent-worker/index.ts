// `agent-worker` — drains the transactional outbox through the agent policies.
// Invoked by pg_cron every minute (or POST for a manual run). For each unpublished
// domain event: build a PolicyContext from the tenant's trust dial, run decide()
// (@field-os/agent), persist EVERY proposal to `proposal` BEFORE any side effect
// (CLAUDE.md rule 4), then execute the `auto` ones (status='executed' + one
// activity_log row, invariant 12) and leave draft/human pending for the app's
// approval surface. Idempotent: unique (outbox_id, action->>'kind').
import { secretMatches } from '../_shared/secret-auth.ts';
import { decide } from '@field-os/agent';
import type { PolicyContext, Proposal } from '@field-os/agent';
import { newId } from '@field-os/types';

import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { toDomainEvent } from '../_shared/domain-events.ts';
import { entityOf, executeAction, recordProposalFailure } from '../_shared/commands/proposals.ts';
import { suggestTechnicianFor } from '../_shared/scheduler-ctx.ts';
import type { CommandCtx } from '../_shared/commands/context.ts';
import type { OutboxRow } from '../_shared/domain-events.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import type { Messaging } from '../_shared/messaging.ts';
import type { Tx } from '../_shared/db.ts';
import { afterResponse, captureException, logFailure, obsFromEnv, track } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));
// agent_action analytics collected during a drain, sent after the transaction commits.
const agentEvents: { tenantId: string; policy: string; trust: string; outcome: string }[] = [];

async function drainOne(tx: Tx, row: OutboxRow, rails: Messaging): Promise<number> {
  const tenantId = row.tenant_id;

  // Column + payload → one DomainEvent (enriched where the policy needs it).
  // Unmappable rows are published with zero proposals — never wedge the drain.
  const event = await toDomainEvent(asQ(tx), tenantId, row);
  if (!event) {
    await tx`update domain_event_outbox set published_at = now() where id = ${row.id}`;
    return 0;
  }
  const tenant = (await tx`select trust_overrides from tenant where id = ${tenantId}`)[0] as
    | { trust_overrides: Record<string, unknown> }
    | undefined;

  // The tenant's system actor: who the agent's executed actions are attributed
  // to (a dedicated system app_user is the production choice; fall back to the
  // owner so the FK holds). Without an attributable actor we don't auto-execute.
  const actor = (
    await tx`select id, role from app_user where tenant_id = ${tenantId} order by (role = 'owner') desc, created_at limit 1`
  )[0] as { id: string; role: 'owner' | 'dispatcher' | 'technician' } | undefined;

  // Policies want a SYNC suggestTechnician; the lookup is async — so when the
  // event names a job, resolve the suggestion up front and hand it in closed
  // over. Events without a job just don't get one (policies handle null).
  const jobId = 'jobId' in event && typeof event.jobId === 'string' ? event.jobId : null;
  const suggestion = jobId ? await suggestTechnicianFor(asQ(tx), tenantId, jobId) : null;

  // Same pre-resolve trick for the price book: policies want a sync lookup,
  // so for lead events fetch the tenant's active items (trade-matched or
  // any-trade) up front and hand them in closed over.
  const book = event.type === 'lead.created'
    ? ((await tx`
        select id, name, unit, unit_price_cents, trade from price_book_item
        where tenant_id = ${tenantId} and active and (trade = '' or lower(trade) = lower(${event.trade}))
        order by name`) as unknown as { id: string; name: string; unit: string; unit_price_cents: string | number; trade: string }[])
        .map((r) => ({ id: r.id, name: r.name, unit: r.unit, unitCents: Number(r.unit_price_cents), trade: r.trade }))
    : null;

  const ctx: PolicyContext = {
    now: new Date().toISOString(),
    trustOverrides: (tenant?.trust_overrides ?? {}) as PolicyContext['trustOverrides'],
    suggestTechnician: suggestion ? () => suggestion : undefined,
    priceBook: book && book.length > 0 ? () => book : undefined,
    // Board/message lookups wire in as those services land; policies that
    // need them degrade to no proposal.
  };

  const proposals: Proposal[] = decide(event, ctx);
  let written = 0;

  for (const p of proposals) {
    // Persist first (rule 4). Idempotent on (outbox_id, action kind).
    await tx`
      insert into proposal (id, tenant_id, event, action, trust, rationale, status, outbox_id)
      values (${newId()}, ${tenantId}, ${tx.json(p.event)}, ${tx.json(p.action)}, ${p.trust}, ${p.rationale}, 'pending', ${row.id})
      on conflict (outbox_id, (action ->> 'kind')) where outbox_id is not null do nothing`;
    written++;

    const stored = (
      await tx`select id, status from proposal where outbox_id = ${row.id} and action ->> 'kind' = ${p.action.kind} limit 1`
    )[0] as { id: string; status: string } | undefined;
    if (!stored || stored.status !== 'pending') continue;
    if (p.trust !== 'auto' || !actor) agentEvents.push({ tenantId, policy: p.action.kind, trust: p.trust, outcome: 'drafted' });

    // Execute the auto ones through the SAME executor the approve command
    // uses (commands/proposals.ts). Each execution runs in a savepoint so one
    // refusal marks that proposal `failed` without poisoning the batch.
    if (p.trust === 'auto' && actor) {
      try {
        await tx.savepoint(async (sp) => {
          const cctx: CommandCtx = {
            db: asQ(sp), tenantId, actorId: actor.id, actorRole: actor.role, now: () => new Date().toISOString(), rails,
          };
          const { summary } = await executeAction(cctx, p.action);
          const ent = entityOf(p.action);
          agentEvents.push({ tenantId, policy: p.action.kind, trust: p.trust, outcome: 'executed' });
          await sp`update proposal set status = 'executed', executed_at = now(), decided_by = ${actor.id} where id = ${stored.id}`;
          await sp`
            insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, proposal_id)
            values (${newId()}, ${tenantId}, ${actor.id}, 'system', 'agent_acted', ${ent.type}, ${ent.id}, ${summary + ' — ' + p.rationale}, ${stored.id})`;
        });
      } catch (err) {
        // Loud failure: stamp failed + queue a pending heads-up for a person
        // (commands/proposals.ts). Rail and partner errors never pass silently.
        const msg = err instanceof Error ? err.message : String(err);
        agentEvents.push({ tenantId, policy: p.action.kind, trust: p.trust, outcome: 'failed' });
        afterResponse(captureException(obs, err, { fn: 'agent-worker', action: p.action.kind }));
        await recordProposalFailure(asQ(tx), tenantId, { id: stored.id, event: p.event, action: p.action }, msg);
      }
    }
  }

  await tx`update domain_event_outbox set published_at = now() where id = ${row.id}`;
  return written;
}

// Only the pg_cron tick (or an operator with the secret) may trigger a run:
// this surface drafts invoices and sends messages, not a public button.
const CRON_SECRET = Deno.env.get('FIELD_OS_CRON_SECRET') ?? '';
function cronAuthorized(req: Request): boolean {
  // fail closed: an unset secret is open only on a laptop (FIELD_OS_ENV=local) — security review r5 M2
  return secretMatches(req.headers.get('x-cron-secret') ?? '', CRON_SECRET, (k) => Deno.env.get(k));
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!cronAuthorized(req)) return new Response('forbidden', { status: 403 });
  if (req.method !== 'POST' && req.method !== 'GET') return json({ error: 'GET or POST' }, 405);

  const rails = messagingFromEnv((k) => Deno.env.get(k));
  agentEvents.length = 0;
  let result: { drained: number; proposals: number };
  try {
  result = await sql.begin(async (tx) => {
    const rows = (await tx`
      select id, tenant_id, type, payload, created_at from domain_event_outbox
      where published_at is null
      order by created_at
      limit 100
      for update skip locked`) as unknown as OutboxRow[];

    let proposals = 0;
    for (const row of rows) proposals += await drainOne(tx, row, rails);
    return { drained: rows.length, proposals };
  });
  } catch (e) {
    logFailure('agent-worker failed:', e);
    afterResponse(captureException(obs, e, { fn: 'agent-worker' }));
    return json({ error: 'internal error' }, 500);
  }
  // A failed-then-rolled-back drain sends nothing; these are committed outcomes. The tenant is the
  // distinct id: the agent acts for the business, not for a person.
  for (const ev of agentEvents.splice(0)) {
    afterResponse(track(obs, 'agent_action', ev.tenantId, ev.tenantId, { policy: ev.policy, trust_level: ev.trust, outcome: ev.outcome }));
  }
  return json(result);
});
