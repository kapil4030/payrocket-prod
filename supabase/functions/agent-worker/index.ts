// `agent-worker` — drains the transactional outbox through the agent policies.
// Invoked by pg_cron every minute (or POST for a manual run). For each unpublished
// domain event: build a PolicyContext from the tenant's trust dial, run decide()
// (@field-os/agent), persist EVERY proposal to `proposal` BEFORE any side effect
// (CLAUDE.md rule 4), then execute the `auto` ones (status='executed' + one
// activity_log row, invariant 12) and leave draft/human pending for the app's
// approval surface. Idempotent: unique (outbox_id, action->>'kind').
import { decide } from '@field-os/agent';
import type { AgentAction, PolicyContext, Proposal } from '@field-os/agent';
import { newId } from '@field-os/types';

import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { toDomainEvent } from '../_shared/domain-events.ts';
import type { OutboxRow } from '../_shared/domain-events.ts';
import type { Tx } from '../_shared/db.ts';

/** Where an executed action is logged (invariant 12: exactly one row per executed proposal). */
function entityOf(action: AgentAction): { type: string; id: string } {
  switch (action.kind) {
    case 'assign_job':
    case 'draft_invoice':
      return { type: 'job', id: action.jobId };
    case 'draft_estimate':
      return { type: 'job', id: action.jobId };
    case 'send_reminder':
      return { type: 'invoice', id: action.invoiceId };
    case 'reply_customer':
      return { type: 'thread', id: action.threadId };
    case 'explain_cashflow':
      return { type: 'cashflow', id: action.weekOf };
    case 'page_oncall':
      return { type: 'thread', id: action.threadId ?? '-' };
    case 'notify_owner':
    default:
      return { type: 'agent', id: '-' };
  }
}

async function drainOne(tx: Tx, row: OutboxRow): Promise<number> {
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
    await tx`select id from app_user where tenant_id = ${tenantId} order by (role = 'owner') desc, created_at limit 1`
  )[0] as { id: string } | undefined;

  const ctx: PolicyContext = {
    now: new Date().toISOString(),
    trustOverrides: (tenant?.trust_overrides ?? {}) as PolicyContext['trustOverrides'],
    // Scheduler/board lookups are wired as those services land; policies that
    // need them simply don't fire until then (they degrade to no proposal).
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

    // Execute the auto ones. The concrete side effect (send the SMS, move the
    // job, …) is dispatched by the command layer keyed on action.kind; here we
    // record that the agent acted so the ledger of decisions is complete.
    if (p.trust === 'auto' && actor) {
      const ent = entityOf(p.action);
      await tx`update proposal set status = 'executed', executed_at = now(), decided_by = ${actor.id} where id = ${stored.id}`;
      await tx`
        insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, proposal_id)
        values (${newId()}, ${tenantId}, ${actor.id}, 'system', 'agent_acted', ${ent.type}, ${ent.id}, ${p.rationale}, ${stored.id})`;
    }
  }

  await tx`update domain_event_outbox set published_at = now() where id = ${row.id}`;
  return written;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST' && req.method !== 'GET') return json({ error: 'GET or POST' }, 405);

  const result = await sql.begin(async (tx) => {
    const rows = (await tx`
      select id, tenant_id, type, payload, created_at from domain_event_outbox
      where published_at is null
      order by created_at
      limit 100
      for update skip locked`) as unknown as OutboxRow[];

    let proposals = 0;
    for (const row of rows) proposals += await drainOne(tx, row);
    return { drained: rows.length, proposals };
  });

  return json(result);
});
