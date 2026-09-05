/**
 * tenant.seedExamples — a fresh shop gets example customers, a starter price
 * book, a lead (with its outbox event, so the agent drafts a quote) and one
 * scheduled job; a shop with real customers is refused; owners only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { seedExamples } from '../functions/_shared/commands/seed.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-05T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Fresh Start Plumbing', 'fresh');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marcus', '+15550002');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({
  db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over,
});

test('a fresh shop gets the full example set, and the lead wakes the agent', async () => {
  const out = await inTx((tx) => seedExamples(ctx(tx)));
  assert.deepEqual(out, { customers: 3, priceBookItems: 6, leads: 1, jobs: 1 });

  const count = async (sql: string) => Number((await db.query<{ n: number }>(sql)).rows[0].n);
  assert.equal(await count(`select count(*)::int as n from customer where tenant_id = '${T}'`), 3);
  assert.equal(await count(`select count(*)::int as n from price_book_item where tenant_id = '${T}' and active`), 6);
  assert.equal(await count(`select count(*)::int as n from lead where tenant_id = '${T}'`), 1);
  assert.equal(await count(`select count(*)::int as n from job where tenant_id = '${T}' and status = 'scheduled'`), 1);
  // The lead's outbox event is the point — the drain turns it into a drafted quote.
  assert.equal(await count(`select count(*)::int as n from domain_event_outbox where tenant_id = '${T}' and type = 'lead.created'`), 1);
  // The job lands tomorrow, priced from the example price book.
  const { rows: jobs } = await db.query<{ date: string | Date }>(`select date from job where tenant_id = '${T}'`);
  const d = jobs[0].date instanceof Date ? jobs[0].date.toISOString().slice(0, 10) : String(jobs[0].date);
  assert.equal(d, '2026-09-06');
});

test('a shop with customers is refused — example data never pollutes a live book', async () => {
  await assert.rejects(inTx((tx) => seedExamples(ctx(tx))),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'not_empty');
});

test('owners only', async () => {
  await assert.rejects(inTx((tx) => seedExamples(ctx(tx, { actorId: TECH, actorRole: 'technician' }))),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'forbidden');
});
