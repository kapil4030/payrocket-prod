/**
 * Maintenance plans (0014): create/cancel/list; the daily detector turns a
 * due plan into a real scheduled JOB exactly once, rolls the next visit one
 * cadence forward, and the job.created outbox row makes the agent staff it
 * (autoAssign, through the same worker pipeline as everything else).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { cancelPlan, createPlan, listPlans } from '../functions/_shared/commands/plans.ts';
import { generatePlanVisits } from '../functions/_shared/detectors.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
const q: Q = { query: (t, p) => db.query(t, p) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550002');
    insert into customer (id, tenant_id, name, phone, address) values ('cust-dana', '${T}', 'Dana Fox', '+12125550001', '482 Maple Grove Dr');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q2: Q): CommandCtx => ({ db: q2, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW });

test('create/list/cancel with the guardrails', async () => {
  const plan = await inTx((q2) => createPlan(ctx(q2), {
    customerId: 'cust-dana', name: 'Twice-a-year tune-up', trade: 'HVAC', cadenceMonths: 6,
    lineItems: [{ description: 'Seasonal tune-up', qty: 1, unitCents: 12_900 }],
    firstVisitOn: '2026-09-05',
  }));
  assert.equal(plan.customer_name, 'Dana Fox');
  assert.equal(plan.next_visit_on.slice(0, 10), '2026-09-05');

  await assert.rejects(inTx((q2) => createPlan(ctx(q2), { customerId: 'cust-dana', name: 'x', cadenceMonths: 0, lineItems: [{ description: 'y', qty: 1, unitCents: 1 }] })),
    (e: Error) => (e as CommandError).code === 'invalid_plan');
  await assert.rejects(inTx((q2) => createPlan(ctx(q2), { customerId: 'cust-dana', name: 'x', cadenceMonths: 6, lineItems: [] })),
    (e: Error) => (e as CommandError).code === 'invalid_plan');

  const listed = await inTx((q2) => listPlans(ctx(q2), { customerId: 'cust-dana' }));
  assert.equal(listed.length, 1);
});

test('the sweep births the visit job once, rolls the date, and the agent staffs it', async () => {
  const first = await generatePlanVisits(q, '2026-09-01'); // 09-05 is inside the 7-day window
  assert.equal(first.emitted, 1);
  const again = await generatePlanVisits(q, '2026-09-01');
  assert.equal(again.emitted, 0, 'idempotent — no double visit');

  const { rows: jobs } = await db.query<{ id: string; title: string; status: string; date: string }>(
    `select id, title, status::text as status, date::text as date from job where tenant_id = '${T}'`);
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].title, /Twice-a-year tune-up — maintenance visit/);
  assert.equal(jobs[0].status, 'scheduled');
  assert.equal(jobs[0].date.slice(0, 10), '2026-09-05');

  const { rows: plans } = await db.query<{ next_visit_on: string }>(
    `select next_visit_on::text as next_visit_on from service_plan where tenant_id = '${T}'`);
  assert.equal(plans[0].next_visit_on.slice(0, 10), '2027-03-05', 'rolled one cadence (6mo) forward');

  // The outbox row enriches into job.created and autoAssign proposes Marco.
  const { rows: obx } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'job.created'`);
  assert.equal(obx.length, 1);
  const ev = await toDomainEvent(q, T, obx[0]);
  assert.ok(ev && ev.type === 'job.created');
  const props = decide(ev, {
    now: NOW,
    suggestTechnician: () => ({ technicianId: TECH, technicianName: 'Marco', reason: 'free that day' }),
  });
  const assign = props.find((p) => p.action.kind === 'assign_job');
  assert.ok(assign, 'agent proposes the assignment');
  assert.equal(assign!.trust, 'auto');
});

test('a cancelled plan generates nothing more', async () => {
  const listed = await inTx((q2) => listPlans(ctx(q2), {}));
  await inTx((q2) => cancelPlan(ctx(q2), listed[0].id));
  const after_ = await generatePlanVisits(q, '2027-03-01');
  assert.equal(after_.emitted, 0);
});
