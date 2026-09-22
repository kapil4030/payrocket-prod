/**
 * Server-side tech-performance and crew-utilization (docs/15 P1.8, the two
 * reports the client could not honestly compute). Numbers must equal what a
 * bookkeeper would count by hand from the same rows; the ledger does every
 * dollar (jobProfit / rollupProfits); pending change-order lines never bill.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { crewUtilization, techPerformance } from '../functions/_shared/commands/reports.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCO = newId();
const ANA = newId();
const CREW = newId();
const NOW = '2026-09-30T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone, hourly_rate_cents) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001', 0),
      ('${MARCO}', '${T}', 'technician', 'Marco Reyes', '+15550002', 4500),
      ('${ANA}',   '${T}', 'technician', 'Ana Silva', '+15550003', 0);
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana Fox', '+12125550001');
    insert into crew (id, tenant_id, name, lead_user_id) values ('${CREW}', '${T}', 'North crew', '${MARCO}');
    insert into crew_member (tenant_id, crew_id, user_id) values ('${T}', '${CREW}', '${MARCO}'), ('${T}', '${CREW}', '${ANA}');

    -- Marco led one done job: price 45000, his 120min at 4500/h = 9000 labor.
    insert into job (id, tenant_id, customer_id, technician_id, crew_id, title, trade, status, date, line_items)
      values ('job-m', '${T}', 'cust-1', '${MARCO}', '${CREW}', 'Furnace swap', 'HVAC', 'completed', '2026-09-10',
              '[{"description":"Swap","qty":1,"unit_cents":40000},{"description":"Filter","qty":2,"unit_cents":2500},{"description":"Pending extra","qty":1,"unit_cents":99999,"approval":"pending"}]'::jsonb);
    insert into job_assignment (tenant_id, job_id, user_id, role, clock_in_at, clock_out_at)
      values ('${T}', 'job-m', '${MARCO}', 'lead', '2026-09-10T15:00:00Z', '2026-09-10T17:00:00Z');

    -- A job still open in the range must not count anywhere.
    insert into job (id, tenant_id, customer_id, technician_id, title, trade, status, date, line_items)
      values ('job-open', '${T}', 'cust-1', '${MARCO}', 'Open job', 'HVAC', 'scheduled', '2026-09-12',
              '[{"description":"x","qty":1,"unit_cents":10000}]'::jsonb);

    -- An expense on Marco's job: 8500.
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('ev-exp-1', '${T}', 'expense_logged', '2026-09-10T16:00:00Z', 8500, 'Coil', '{"job_id":"job-m"}'::jsonb, 'exp-test-1');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T}', 'ev-exp-1', 'tech:${MARCO}:card', -8500, 0),
      ('${newId()}', '${T}', 'ev-exp-1', 'business:expenses',   8500, 1);
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, role: CommandCtx['actorRole'] = 'owner', actorId = OWNER): CommandCtx =>
  ({ db: q, tenantId: T, actorId, actorRole: role, now: () => NOW });

test('techPerformance: ledger-exact profit per lead; open jobs and pending lines excluded', async () => {
  const out = await inTx((q) => techPerformance(ctx(q), { from: '2026-09-01', to: '2026-09-30' }));
  const marco = out.rows.find((r) => r.name === 'Marco Reyes');
  assert.ok(marco);
  assert.equal(marco.jobsDone, 1, 'the open job does not count');
  assert.equal(marco.priceCents, 45_000, 'pending change-order line never bills');
  assert.equal(marco.laborCostCents, 9_000); // 120min × $45/h
  assert.equal(marco.expenseCents, 8_500);
  assert.equal(marco.profitCents, 45_000 - 9_000 - 8_500);
  assert.equal(marco.minutesClocked, 120);
  assert.equal(marco.unrated, false);
  // Sep 2026: 22 weekdays × 8h = 10560 min capacity → 120/10560 ≈ 1%.
  assert.equal(marco.utilizationPct, 1);
  assert.ok(!out.rows.some((r) => r.name === 'Ana Silva'), 'no jobs, no minutes — no row');

  await assert.rejects(inTx((q) => techPerformance(ctx(q, 'technician', MARCO), {})),
    (e: Error) => (e as CommandError).code === 'forbidden');
  await assert.rejects(inTx((q) => techPerformance(ctx(q), { from: '2026-09-30', to: '2026-09-01' })),
    (e: Error) => (e as CommandError).code === 'invalid_dates');
});

test('crewUtilization: the crew rolls up its jobs; capacity counts every member', async () => {
  const out = await inTx((q) => crewUtilization(ctx(q), { from: '2026-09-01', to: '2026-09-30' }));
  assert.equal(out.rows.length, 1);
  const crew = out.rows[0];
  assert.equal(crew.name, 'North crew');
  assert.equal(crew.members, 2);
  assert.equal(crew.jobsDone, 1);
  assert.equal(crew.profitCents, 45_000 - 9_000 - 8_500);
  assert.equal(crew.minutesClocked, 120);
  // 2 members × 22 weekdays × 480min = 21120 → 120/21120 ≈ 1%.
  assert.equal(crew.utilizationPct, 1);
});
