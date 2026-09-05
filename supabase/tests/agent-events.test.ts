/**
 * Outbox → DomainEvent → decide(): the worker's translation layer, contract-
 * tested on the real schema. Rows are produced by the REAL commands (not
 * hand-built payloads), mapped by toDomainEvent, and fed to the real policies
 * — proving the pipeline the Deno worker runs end to end, minus Deno.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { dispatch } from '../functions/_shared/commands/registry.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const NOW = '2026-09-02T12:00:00Z';

let db: PGlite;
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

async function outboxRows(type: string): Promise<OutboxRow[]> {
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = '${type}' order by created_at`,
  );
  return rows;
}
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

test('lead.created: real outbox row maps and the owner gets notified automatically', async () => {
  await run('lead.create', { source: 'text', name: 'Derek Nguyen', phone: '+15550200', trade: 'HVAC', message: 'AC died' });
  const [row] = await outboxRows('lead.created');
  const ev = await toDomainEvent(q, T, row);
  assert.ok(ev && ev.type === 'lead.created');
  assert.equal(ev.name, 'Derek Nguyen');
  assert.equal(ev.source, 'text');
  assert.ok(ev.at.startsWith('20'), 'at comes from the row, ISO');

  const ps = decide(ev, { now: NOW });
  assert.equal(ps.length, 1);
  assert.equal(ps[0].action.kind, 'notify_owner');
  assert.equal(ps[0].trust, 'auto');
});

test('estimate.approved: maps with the totals the scheduling policy prices', async () => {
  const cust = await run<{ id: string }>('customer.create', { name: 'Pat Harris', phone: '+15550300' });
  const est = await run<{ id: string }>('estimate.create', {
    customerId: cust.id, title: 'Water heater', trade: 'Plumbing',
    lineItems: [{ description: 'Heater', qty: 1, unitCents: 98000 }, { description: 'Labor', qty: 3, unitCents: 12500 }],
  });
  await run('estimate.send', { estimateId: est.id });
  const approved = await run<{ jobId: string }>('estimate.approve', { estimateId: est.id });

  const [row] = await outboxRows('estimate.approved');
  const ev = await toDomainEvent(q, T, row);
  assert.ok(ev && ev.type === 'estimate.approved');
  assert.equal(ev.jobId, approved.jobId);
  assert.equal(ev.totalCents, 135500);

  // No scheduler wired → the policy hands the slot choice to a person.
  const ps = decide(ev, { now: NOW });
  assert.equal(ps[0].action.kind, 'notify_owner');
  assert.equal(ps[0].trust, 'human');
});

test('job.completed: enriched at drain time — invoice drafted only while none exists', async () => {
  // Work the estimate-born job to completion (owner may advance + close).
  const { rows: jobs } = await db.query<{ id: string }>(`select id from job where tenant_id = '${T}' limit 1`);
  const jobId = jobs[0].id;
  await run('job.assignTechnician', { jobId, technicianId: MARCUS, slot: { date: '2026-09-02' } });
  await run('job.advance', { jobId }); // en_route
  await run('job.advance', { jobId }); // in_progress
  await run('job.advance', { jobId }); // completed → outbox job.completed

  const [row] = await outboxRows('job.completed');
  const ev1 = await toDomainEvent(q, T, row);
  assert.ok(ev1 && ev1.type === 'job.completed');
  assert.equal(ev1.hasInvoice, false);
  assert.equal(ev1.amount, 1355); // dollars, from the job's line items
  assert.equal(ev1.technicianId, MARCUS);
  assert.equal(ev1.estimateTotal, 1355); // the approved estimate, enriched at drain time

  const ps1 = decide(ev1, { now: NOW });
  // Finished at exactly the approved number → the invoice creates itself
  // (policy default AUTO, decided by Kapil Sep 5; the dial can tighten it).
  assert.ok(ps1.some((p) => p.action.kind === 'draft_invoice' && p.trust === 'auto'));
  const tightened = decide(ev1, { now: NOW, trustOverrides: { draft_invoice: 'draft' } });
  assert.ok(tightened.some((p) => p.action.kind === 'draft_invoice' && p.trust === 'draft'));

  // Same row mapped AFTER the invoice exists → hasInvoice true → policy silent.
  await run('invoice.createFromJob', { jobId });
  const ev2 = await toDomainEvent(q, T, row);
  assert.ok(ev2 && ev2.type === 'job.completed');
  assert.equal(ev2.hasInvoice, true);
  assert.equal(decide(ev2, { now: NOW }).filter((p) => p.action.kind === 'draft_invoice').length, 0);
});

test('invoice.overdue: detector payload passes through to the escalation policy', async () => {
  const row: OutboxRow = {
    id: newId(), tenant_id: T, type: 'invoice.overdue', created_at: NOW,
    payload: { invoiceId: 'inv-1', customerId: 'cust-1', amount: 315, daysOverdue: 3, remindersSent: 0, daysSinceLastReminder: null },
  };
  const ev = await toDomainEvent(q, T, row);
  assert.ok(ev && ev.type === 'invoice.overdue');
  const ps = decide(ev, { now: NOW });
  assert.equal(ps[0].action.kind, 'send_reminder');
  assert.equal(ps[0].trust, 'auto');
});

test('unknown and malformed rows map to null — the drain never wedges', async () => {
  assert.equal(await toDomainEvent(q, T, { id: 'x', tenant_id: T, type: 'comet.sighted', payload: {}, created_at: NOW }), null);
  assert.equal(await toDomainEvent(q, T, { id: 'y', tenant_id: T, type: 'lead.created', payload: {}, created_at: NOW }), null);
  assert.equal(await toDomainEvent(q, T, { id: 'z', tenant_id: T, type: 'job.completed', payload: { jobId: 'no-such-job' }, created_at: NOW }), null);
});
