/**
 * THE FULL LOOP on the real schema: not just the spine (commands in a row)
 * but the NERVOUS SYSTEM around it — outbox → event mapper → policies →
 * proposal persisted → a human approves → the executor acts through the same
 * commands; then TIME passes, the detector speaks, and the escalation policy
 * answers. One test, so a regression anywhere in the chain fails loudly.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';
import type { Proposal } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { dispatch } from '../functions/_shared/commands/registry.ts';
import { executeAction } from '../functions/_shared/commands/proposals.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';
import { detectOverdueInvoices } from '../functions/_shared/detectors.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const NOW = '2026-09-02T12:00:00Z';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002');
    insert into business_settings (tenant_id) values ('${T}');
  `);
});
after(async () => { await db.close(); });

async function run<R>(name: string, input: unknown, over: Partial<CommandCtx> = {}): Promise<R> {
  return db.transaction(async (tx) => {
    const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over };
    return dispatch(name, ctx, input) as Promise<R>;
  });
}

/** What the worker does with a proposal: persist first (rule 4), then decide/execute. */
async function persistProposal(p: Proposal, outboxId: string): Promise<string> {
  const id = newId();
  await db.query(
    `insert into proposal (id, tenant_id, event, action, trust, rationale, status, outbox_id)
     values ($1, $2, $3, $4, $5, $6, 'pending', $7)`,
    [id, T, JSON.stringify(p.event), JSON.stringify(p.action), p.trust, p.rationale, outboxId],
  );
  return id;
}

async function latestOutbox(type: string): Promise<OutboxRow> {
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox
     where tenant_id = '${T}' and type = '${type}' order by created_at desc limit 1`,
  );
  return rows[0];
}

test('lead → quote → approval loop → worked job → invoice → time passes → reminder proposed', async () => {
  // ---- 1 · The spine up to the approved quote.
  const lead = await run<{ id: string }>('lead.create', { source: 'text', name: 'Derek Nguyen', phone: '+15550200', trade: 'HVAC', message: 'AC died.' });
  const conv = await run<{ customerId: string }>('lead.convert', {
    leadId: lead.id,
    estimate: { title: 'Blower motor', trade: 'HVAC', lineItems: [{ description: 'Motor + labor', qty: 1, unitCents: 49900 }] },
  });
  const { rows: ests } = await db.query<{ id: string }>(`select id from estimate where tenant_id = '${T}'`);
  await run('estimate.send', { estimateId: ests[0].id });
  const approved = await run<{ jobId: string }>('estimate.approve', { estimateId: ests[0].id });

  // ---- 2 · The agent hears estimate.approved and drafts the assignment;
  //          a person approves it; the EXECUTOR assigns through the real command.
  const ev1 = await toDomainEvent(q, T, await latestOutbox('estimate.approved'));
  assert.ok(ev1 && ev1.type === 'estimate.approved');
  const [assignProposal] = decide(ev1, {
    now: NOW,
    suggestTechnician: () => ({ technicianId: MARCUS, technicianName: 'Marcus', reason: 'only HVAC tech, free today' }),
  });
  assert.equal(assignProposal.action.kind, 'assign_job');
  assert.equal(assignProposal.trust, 'draft', 'assignment from an approval is a draft, never auto');
  const pid = await persistProposal(assignProposal, (await latestOutbox('estimate.approved')).id);

  const decided = await run<{ status: string }>('proposal.approve', { proposalId: pid });
  assert.equal(decided.status, 'approved');
  const { rows: jobRows } = await db.query<{ technician_id: string }>(`select technician_id from job where id = '${approved.jobId}'`);
  assert.equal(jobRows[0].technician_id, MARCUS, 'the approved proposal really assigned the tech');

  // ---- 3 · Dispatch slots it for today; Marcus works it and closes (he is the visit lead).
  await run('job.reschedule', { jobId: approved.jobId, slot: { date: '2026-09-02' } });
  const asTech = { actorId: MARCUS, actorRole: 'technician' as const };
  await run('job.advance', { jobId: approved.jobId }, asTech); // en_route
  await run('job.clockIn', { jobId: approved.jobId }, asTech);
  await run('job.advance', { jobId: approved.jobId }, asTech); // in_progress
  await run('job.clockOut', { jobId: approved.jobId }, asTech);
  await run('job.advance', { jobId: approved.jobId }, asTech); // completed (lead-only: he IS the lead)

  // ---- 4 · Invoice drafted and SENT — on the books, due in 14 days.
  const inv = await run<{ id: string }>('invoice.createFromJob', { jobId: approved.jobId });
  await run('invoice.send', { invoiceId: inv.id });

  // ---- 5 · Twenty days pass. The detector states the fact once.
  const later = '2026-09-22';
  const sweep = await detectOverdueInvoices(q, later);
  assert.equal(sweep.flipped, 1);
  assert.equal(sweep.emitted, 1);

  // ---- 6 · Worker path: map the detector's row, run the policies.
  const ev2 = await toDomainEvent(q, T, await latestOutbox('invoice.overdue'));
  assert.ok(ev2 && ev2.type === 'invoice.overdue');
  assert.equal(ev2.amount, 499);
  assert.equal(ev2.daysOverdue, 6);
  const [reminder] = decide(ev2, { now: `${later}T08:00:00Z` });
  assert.equal(reminder.action.kind, 'send_reminder');
  assert.equal(reminder.trust, 'auto', 'first reminder is routine');
  assert.match((reminder.action as { text: string }).text, /\$499\.00/);

  // ---- 7 · No SMS rail yet: executing refuses HONESTLY (worker marks failed).
  const rpid = await persistProposal(reminder, (await latestOutbox('invoice.overdue')).id);
  await assert.rejects(
    db.transaction(async (tx) => {
      const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW };
      return executeAction(ctx, reminder.action);
    }),
    (e: unknown) => e instanceof CommandError && e.code === 'unsupported_action',
  );
  await db.query(`update proposal set status = 'failed' where id = $1`, [rpid]);

  // ---- The books and the trail agree with everything above.
  const { rows: books } = await db.query<{ sum: string }>(
    `select coalesce(sum(delta_cents), 0)::text as sum from ledger_posting p
     join ledger_event e on e.id = p.event_id where e.tenant_id = '${T}'`,
  );
  assert.equal(books[0].sum, '0', 'ledger balanced across the whole loop');
  const { rows: log } = await db.query<{ action: string }>(`select distinct action::text from activity_log where tenant_id = '${T}'`);
  assert.ok(log.map((r) => r.action).includes('agent_approved'), 'the human decision is on the trail');
  void conv;
});
