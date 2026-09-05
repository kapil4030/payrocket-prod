/** Plan-week on the real schema: unscheduled work gets placed, scattered
 * near-jobs cluster, pinned/in-flight work never moves, and Apply runs each
 * move through the real reschedule command with honest skip reporting. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { dispatch } from '../functions/_shared/commands/registry.ts';
import type { PlanWeekResult } from '../functions/_shared/commands/schedule.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MON = '2026-09-07';
const NOW = `${MON}T07:00:00Z`;

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('c1', '${T}', 'Jane', '+15550100');
    insert into job (id, tenant_id, customer_id, title, trade, status, date, start_at, address) values
      -- same street, scattered across the week:
      ('near1', '${T}', 'c1', 'Near 1', 'HVAC', 'scheduled', '2026-09-07', null, '100 Maple Grove Dr'),
      ('near2', '${T}', 'c1', 'Near 2', 'HVAC', 'scheduled', '2026-09-09', null, '100 Maple Grove Dr'),
      ('near3', '${T}', 'c1', 'Near 3', 'HVAC', 'scheduled', '2026-09-11', null, '100 Maple Grove Dr'),
      -- in-flight: never moved:
      ('inflight', '${T}', 'c1', 'In flight', 'HVAC', 'in_progress', '2026-09-08', null, '9 Pecan Hollow'),
      -- promised time: pinned:
      ('promised', '${T}', 'c1', 'Promised 10am', 'HVAC', 'scheduled', '2026-09-10', '2026-09-10T10:00:00Z', '58 Riverside Dr'),
      -- no date at all: must get placed:
      ('floating', '${T}', 'c1', 'Unscheduled tune-up', 'HVAC', 'unscheduled', null, null, '100 Maple Grove Dr');
  `);
});
after(async () => { await db.close(); });

async function run<R>(name: string, input: unknown): Promise<R> {
  return db.transaction(async (tx) => {
    const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW };
    return dispatch(name, ctx, input) as Promise<R>;
  });
}

let plan: PlanWeekResult;

test('planWeek: clusters the street, places the floater, pins the promised and in-flight', async () => {
  plan = await run<PlanWeekResult>('schedule.planWeek', { startDate: MON, days: 5 });
  assert.equal(plan.dates.length, 5);
  assert.ok(plan.plannedDrive <= plan.currentDrive);

  const moved = new Set(plan.moves.map((m) => m.jobId));
  assert.ok(!moved.has('inflight'), 'in-flight work is never moved');
  assert.ok(!moved.has('promised'), 'a promised time is never moved');
  assert.ok(moved.has('floating'), 'unscheduled work gets a day');
  const floatMove = plan.moves.find((m) => m.jobId === 'floating');
  assert.equal(floatMove?.fromDate, null, 'a placement is reported as from nowhere');

  // The Maple Grove jobs end up on one day.
  const near = plan.moves.filter((m) => ['near1', 'near2', 'near3'].includes(m.jobId));
  const targetDays = new Set([...near.map((m) => m.toDate)]);
  assert.ok(targetDays.size <= 1, 'near jobs share a destination day');
});

test('applyPlan: moves land through the real command; junk is skipped, not fatal', async () => {
  const moves = plan.moves.map((m) => ({ jobId: m.jobId, toDate: m.toDate }));
  moves.push({ jobId: 'inflight', toDate: '2026-09-11' }); // should refuse (not movable)
  moves.push({ jobId: 'ghost', toDate: '2026-09-11' }); // should 404 → skipped

  const out = await run<{ applied: number; skipped: { jobId: string }[] }>('schedule.applyPlan', { moves });
  assert.equal(out.applied, moves.length - 2);
  assert.deepEqual(out.skipped.map((s) => s.jobId).sort(), ['ghost', 'inflight']);

  const { rows } = await db.query<{ id: string; status: string; date: string | Date | null }>(
    `select id, status, date from job where tenant_id = '${T}' and id in ('floating', 'near1', 'near2', 'near3')`,
  );
  for (const r of rows) {
    assert.equal(r.status, 'scheduled');
    assert.ok(r.date, `${r.id} has a day`);
  }
  const { rows: log } = await db.query<{ description: string }>(
    `select description from activity_log where tenant_id = '${T}' and description like 'Week planned%'`,
  );
  assert.equal(log.length, 1);
  assert.match(log[0].description, /skipped/);
});

test('role gate and input validation hold', async () => {
  await assert.rejects(
    db.transaction(async (tx) => {
      const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'technician', now: () => NOW };
      return dispatch('schedule.planWeek', ctx, {});
    }),
    (e: unknown) => e instanceof CommandError && e.code === 'forbidden',
  );
  await assert.rejects(run('schedule.applyPlan', { moves: [] }), (e: unknown) => e instanceof CommandError && e.code === 'empty_plan');
  await assert.rejects(run('schedule.planWeek', { startDate: 'someday' }), (e: unknown) => e instanceof CommandError && e.code === 'invalid_plan');
});
