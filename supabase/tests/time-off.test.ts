/**
 * Time off (0012) where it matters: a tech marks their own days, dispatch
 * refuses to book into them, suggestions skip them, and the week planner
 * drops days the whole bench is out. Roles hold throughout.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { addTimeOff, listTimeOff, removeTimeOff } from '../functions/_shared/commands/timeoff.ts';
import { assignTechnician } from '../functions/_shared/commands/jobs.ts';
import { planWeekCommand } from '../functions/_shared/commands/schedule.ts';
import { suggestTechnicianFor } from '../functions/_shared/scheduler-ctx.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH_A = newId();
const TECH_B = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}',  '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH_A}', '${T}', 'technician', 'Marco Reyes', '+15550002'),
      ('${TECH_B}', '${T}', 'technician', 'Ana Silva', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana Fox', '+12125550001');
    insert into job (id, tenant_id, customer_id, title, trade, status, date, line_items)
      values ('job-1', '${T}', 'cust-1', 'Furnace tune-up', 'HVAC', 'scheduled', '2026-09-03',
              '[{"description":"Tune-up","qty":1,"unit_cents":18000}]'::jsonb);
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const as = (q: Q, actorId: string, actorRole: CommandCtx['actorRole']): CommandCtx =>
  ({ db: q, tenantId: T, actorId, actorRole, now: () => NOW });

test('a tech marks their own days; roles hold; the list scopes per seat', async () => {
  const mine = await inTx((q) => addTimeOff(as(q, TECH_A, 'technician'), { startDate: '2026-09-03', endDate: '2026-09-04', reason: 'PTO' }));
  assert.equal(mine.user_name, 'Marco Reyes');

  // A tech cannot book someone else off; the office can.
  await assert.rejects(inTx((q) => addTimeOff(as(q, TECH_A, 'technician'), { userId: TECH_B, startDate: '2026-09-03' })),
    (e: Error) => (e as CommandError).code === 'forbidden');
  const anas = await inTx((q) => addTimeOff(as(q, OWNER, 'owner'), { userId: TECH_B, startDate: '2026-09-10' }));

  // Backwards ranges refuse.
  await assert.rejects(inTx((q) => addTimeOff(as(q, OWNER, 'owner'), { startDate: '2026-09-05', endDate: '2026-09-04' })),
    (e: Error) => (e as CommandError).code === 'invalid_dates');

  const staffView = await inTx((q) => listTimeOff(as(q, OWNER, 'owner'), {}));
  assert.equal(staffView.length, 2, 'office sees everyone');
  const techView = await inTx((q) => listTimeOff(as(q, TECH_A, 'technician'), {}));
  assert.deepEqual(techView.map((r) => r.user_name), ['Marco Reyes'], 'a tech sees only their own');

  // A tech cannot remove someone else's block; the office can.
  await assert.rejects(inTx((q) => removeTimeOff(as(q, TECH_A, 'technician'), anas.id)),
    (e: Error) => (e as CommandError).code === 'forbidden');
  await inTx((q) => removeTimeOff(as(q, OWNER, 'owner'), anas.id));
});

test('dispatch refuses to book into time off, with the human reason', async () => {
  await assert.rejects(inTx((q) => assignTechnician(as(q, OWNER, 'owner'), 'job-1', TECH_A)),
    (e: Error) => (e as CommandError).code === 'time_off' && /2026-09-03/.test(e.message) && /PTO/.test(e.message));
  // Same tech on a day they work is fine.
  const moved = await inTx((q) => assignTechnician(as(q, OWNER, 'owner'), 'job-1', TECH_A, { date: '2026-09-07' }));
  assert.equal(moved.technician_id, TECH_A);
});

test('suggestions skip whoever is out that day', async () => {
  await db.query(`update job set date = '2026-09-03', technician_id = null where id = 'job-1'`);
  await db.query(`delete from job_assignment where job_id = 'job-1'`);
  const s = await suggestTechnicianFor({ query: (t, p) => db.query(t, p) as never }, T, 'job-1');
  assert.ok(s, 'someone was suggested');
  assert.equal(s!.technicianId, TECH_B, 'Marco is off Sep 3 — Ana gets it');
});

test('the week planner drops days the whole bench is out', async () => {
  // Ana out Sep 3 too → the bench is dark that day.
  await inTx((q) => addTimeOff(as(q, OWNER, 'owner'), { userId: TECH_B, startDate: '2026-09-03' }));
  const plan = await inTx((q) => planWeekCommand(as(q, OWNER, 'owner'), { startDate: '2026-09-01', days: 5 }));
  assert.ok(!plan.dates.includes('2026-09-03'), `dark day dropped (got ${plan.dates.join(',')})`);
  assert.equal(plan.dates.length, 4);
});
