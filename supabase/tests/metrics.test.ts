/**
 * The Business Pulse over the real schema: a seeded shop with known
 * customers, jobs, invoices and ledger events produces exactly the numbers
 * an owner would count by hand. Windows (30d/90d/next-7d) are honored and
 * another tenant's rows never leak in.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { Q } from '../functions/_shared/commands/context.ts';
import { computeBusinessPulse } from '../functions/_shared/metrics.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const T2 = newId();
const OWNER = newId();
const NOW = '2026-09-05T12:00:00Z';
const days = (n: number) => new Date(new Date(NOW).getTime() + n * 86400_000).toISOString();
const dateOnly = (n: number) => days(n).slice(0, 10);

let db: PGlite;
const q = (): Q => db as unknown as Q;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);

  const items = `[{"description":"Labor","qty":2,"unit_cents":10000}]`; // 200.00/job
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${T2}', 'Other Co', 'other');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');

    -- customers: c1 old + repeat, c2 new (10d) + one job, c3 old, no jobs
    insert into customer (id, tenant_id, name, phone, created_at) values
      ('c1', '${T}', 'Repeat Rita',  '+15550101', '${days(-200)}'),
      ('c2', '${T}', 'New Ned',      '+15550102', '${days(-10)}'),
      ('c3', '${T}', 'Quiet Quinn',  '+15550103', '${days(-400)}'),
      ('cx', '${T2}','Stranger Sam', '+15550104', '${days(-1)}');

    -- jobs: j1 completed+uninvoiced (200.00), j2 completed (old), j3 scheduled in 3d, jx other tenant
    insert into job (id, tenant_id, customer_id, title, trade, status, date, line_items, created_at) values
      ('j1', '${T}', 'c1', 'AC repair',    'HVAC', 'completed', '${dateOnly(-2)}',  '${items}', '${days(-5)}'),
      ('j2', '${T}', 'c1', 'Old tune-up',  'HVAC', 'invoiced',  '${dateOnly(-120)}','${items}', '${days(-120)}'),
      ('j3', '${T}', 'c2', 'Drain clean',  'Plumbing', 'scheduled', '${dateOnly(3)}', '${items}', '${days(-1)}'),
      ('jx', '${T2}','cx', 'Not yours',    'HVAC', 'completed', '${dateOnly(-1)}', '${items}', '${days(-1)}');

    -- precise event counts come from the activity trail
    insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, created_at) values
      ('${newId()}', '${T}', '${OWNER}', 'owner', 'job_created',   'job', 'j1', 'x', '${days(-5)}'),
      ('${newId()}', '${T}', '${OWNER}', 'owner', 'job_created',   'job', 'j3', 'x', '${days(-1)}'),
      ('${newId()}', '${T}', '${OWNER}', 'owner', 'job_completed', 'job', 'j1', 'x', '${days(-2)}'),
      ('${newId()}', '${T}', '${OWNER}', 'owner', 'job_completed', 'job', 'j2', 'x', '${days(-119)}'),
      ('${newId()}', '${T}', '${OWNER}', 'system', 'agent_acted',   'message', 'm1', 'agent sent the on-my-way text', '${days(-2)}');

    -- invoices: one overdue (150.00, due 4d ago), one paid
    insert into invoice (id, tenant_id, customer_id, job_id, title, line_items, amount_cents, status, issued_on, due_on) values
      ('i1', '${T}', 'c1', null, 'Overdue one', '[]', 15000, 'overdue', '${dateOnly(-20)}', '${dateOnly(-4)}'),
      ('i2', '${T}', 'c1', 'j2', 'Paid one',    '[]', 20000, 'paid',    '${dateOnly(-119)}','${dateOnly(-105)}');

    -- ledger: 320.00 collected 12d ago, plus an old receivable still open (150.00)
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values
      ('le1', '${T}', 'payment_received', '${days(-12)}', 32000, 'x', '{}', 'k1'),
      ('le2', '${T}', 'invoice_issued',   '${days(-20)}', 15000, 'x', '{}', 'k2');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T}', 'le1', 'business:cash',         32000, 0),
      ('${newId()}', '${T}', 'le1', 'business:receivables', -32000, 1),
      ('${newId()}', '${T}', 'le2', 'business:receivables',  15000, 0),
      ('${newId()}', '${T}', 'le2', 'business:revenue',     -15000, 1);

    -- one failed card attempt this month
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified, created_at) values
      ('${newId()}', '${T}', 'i1', 'c1', 'card', 15000, 'failed', 'stripe', 'pi_x', true, '${days(-3)}');
  `);
});
after(async () => { await db.close(); });

test('the pulse counts what an owner would count by hand', async () => {
  const p = await computeBusinessPulse(q(), T, NOW);

  assert.deepEqual(p.customers, { total: 3, new30d: 1, active90d: 2, repeatPct: 50 }); // c1 repeat of {c1,c2} with jobs

  assert.equal(p.jobs.booked30d, 2);
  assert.equal(p.jobs.completed30d, 1); // j2's completion is 119d old
  assert.equal(p.jobs.scheduledNext7d, 1); // j3
  assert.equal(p.jobs.uninvoicedCount, 1); // j1
  assert.equal(p.jobs.uninvoicedCents, 20000);
  assert.equal(p.jobs.bookedNext28dCents, 20000); // j3 on the calendar in 3 days

  // 4 actions in the window (3 owner + 1 system) — the agent did 25% of the work.
  assert.equal(p.automation.actions30d, 4);
  assert.equal(p.automation.agentSharePct30d, 25);

  assert.equal(p.payments.collected30dCents, 32000);
  assert.equal(p.payments.outstandingCents, -32000 + 15000); // the ledger's receivables balance
  assert.equal(p.payments.overdueCount, 1);
  assert.equal(p.payments.overdueCents, 15000);
  assert.equal(p.payments.failed30d, 1);
});

test('windows and tenancy hold: nothing from the other tenant, nothing outside the window', async () => {
  const p = await computeBusinessPulse(q(), T2, NOW);
  assert.equal(p.customers.total, 1);
  assert.equal(p.jobs.uninvoicedCount, 1); // jx is T2's own completed job
  assert.equal(p.payments.collected30dCents, 0);
  assert.equal(p.payments.failed30d, 0);
  assert.equal(p.jobs.bookedNext28dCents, 0); // jx is completed, not forward-booked
  assert.equal(p.automation.agentSharePct30d, null); // no trail, no share — not 0%
});

test('security r4: "collected" is net of refunds — a refunded sale is not money you kept', async () => {
  await db.exec(`
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values
      ('le-rf', '${T}', 'refund_issued', '${days(-2)}', 5000, 'x', '{}', 'k-rf');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T}', 'le-rf', 'business:cash',    -5000, 0),
      ('${newId()}', '${T}', 'le-rf', 'business:revenue',  5000, 1);
  `);
  const p = await computeBusinessPulse(q(), T, NOW);
  assert.equal(p.payments.collected30dCents, 32000 - 5000);
  await db.exec(`delete from ledger_posting where event_id = 'le-rf'; delete from ledger_event where id = 'le-rf';`).catch(() => undefined);
});
