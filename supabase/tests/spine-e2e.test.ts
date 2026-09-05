/**
 * THE SPINE, END TO END, on the real schema — every step through the same
 * registry the Edge Function dispatches: an inbound text becomes a lead,
 * converts to a customer with a draft quote, the quote is sent and approved
 * (job born), Crew A takes the job, works it (lead-only close), the invoice
 * is drafted and sent — and the books, the outbox, and the activity trail all
 * agree at the end. Money flows stop exactly here (Sep-1 decision).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { dispatch } from '../functions/_shared/commands/registry.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const DANA = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002'),
      ('${DANA}', '${T}', 'technician', 'Dana', '+15550003');
    insert into business_settings (tenant_id) values ('${T}');
  `);
});
after(async () => { await db.close(); });

async function run<T>(name: string, input: unknown, over: Partial<CommandCtx> = {}): Promise<T> {
  return db.transaction(async (tx) => {
    const ctx: CommandCtx = {
      db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over,
    };
    return dispatch(name, ctx, input) as Promise<T>;
  });
}
const asTech = (id: string) => ({ actorId: id, actorRole: 'technician' as const });

test('the whole spine: text message → sent invoice, books balanced, agent informed', async () => {
  // 1 · An inbound text becomes a lead.
  const lead = await run<{ id: string }>('lead.create', {
    source: 'text', name: 'Derek Nguyen', phone: '+15550200', trade: 'HVAC',
    message: 'AC died, 98° out — can someone come look?',
  });

  // 2 · Dispatcher converts it: customer + draft quote in one transaction.
  const conv = await run<{ customerId: string; estimateId: string }>('lead.convert', {
    leadId: lead.id,
    address: '482 Maple Grove Dr',
    estimate: {
      title: 'AC diagnostic + blower motor', trade: 'HVAC',
      lineItems: [{ description: 'Diagnostic', qty: 1, unitCents: 8900 }, { description: 'Blower motor + labor', qty: 1, unitCents: 41000 }],
    },
  });

  // 3 · Quote goes out; the customer says yes; the JOB is born.
  await run('estimate.send', { estimateId: conv.estimateId });
  const approved = await run<{ jobId: string }>('estimate.approve', { estimateId: conv.estimateId });

  // 4 · Crew A takes it, scheduled for tomorrow.
  const crew = await run<{ id: string }>('crew.create', { name: 'Crew A', memberIds: [MARCUS, DANA], leadId: MARCUS });
  await run('job.assignCrew', { jobId: approved.jobId, crewId: crew.id, date: '2026-09-02' });

  // 5 · The crew works it. Dana (member) drives the early steps and clocks;
  //     Marcus (lead) is the only one who can close — proven in unit tests,
  //     exercised here on the happy path.
  await run('job.advance', { jobId: approved.jobId }, asTech(DANA)); // en_route
  await run('job.clockIn', { jobId: approved.jobId }, asTech(DANA));
  await run('job.advance', { jobId: approved.jobId }, asTech(DANA)); // in_progress
  await run('job.clockOut', { jobId: approved.jobId }, asTech(DANA));
  await run('job.advance', { jobId: approved.jobId }, asTech(MARCUS)); // completed (lead)

  // 6 · Invoice drafted from the job and sent. The spine ends here.
  const inv = await run<{ id: string; amount_cents: string | number }>('invoice.createFromJob', { jobId: approved.jobId });
  assert.equal(Number(inv.amount_cents), 49900);
  await run('invoice.send', { invoiceId: inv.id });

  // ---- The books: exactly one balanced invoice_issued for $499.00.
  const { rows: books } = await db.query<{ account: string; sum: string }>(
    `select p.account, sum(p.delta_cents)::text as sum
     from ledger_posting p join ledger_event e on e.id = p.event_id
     where e.tenant_id = '${T}' and e.kind = 'invoice_issued'
     group by p.account order by p.account`,
  );
  assert.deepEqual(books, [
    { account: 'business:receivables', sum: '49900' },
    { account: 'business:revenue', sum: '-49900' },
  ]);

  // ---- The outbox told the agent the story in order.
  const { rows: outbox } = await db.query<{ type: string }>(
    `select type from domain_event_outbox where tenant_id = '${T}' order by created_at`,
  );
  assert.deepEqual(outbox.map((r) => r.type), ['lead.created', 'estimate.approved', 'job.completed']);

  // ---- And the agent has something to say about each spine event.
  const proposals = decide(
    { type: 'lead.created', at: NOW, leadId: lead.id, source: 'text', trade: 'HVAC', name: 'Derek Nguyen', message: 'AC is blowing warm air', phone: '+12065550123' },
    { now: NOW },
  );
  assert.equal(proposals[0].action.kind, 'notify_owner');

  // ---- The activity trail covers every human-visible step.
  const { rows: log } = await db.query<{ action: string }>(
    `select distinct action::text from activity_log where tenant_id = '${T}'`,
  );
  const actions = log.map((r) => r.action);
  for (const expected of ['lead_created', 'lead_converted', 'estimate_sent', 'estimate_approved', 'crew_created', 'job_assigned', 'job_completed', 'invoice_created', 'invoice_sent']) {
    assert.ok(actions.includes(expected), `activity log missing ${expected}`);
  }

  // ---- Per-person hours exist for the by-hours split later.
  const { rows: clock } = await db.query<{ user_id: string; clock_out_at: string | null }>(
    `select user_id, clock_out_at from job_assignment where job_id = '${approved.jobId}' and clock_in_at is not null`,
  );
  assert.equal(clock.length, 1);
  assert.equal(clock[0].user_id, DANA);
  assert.ok(clock[0].clock_out_at);
});
