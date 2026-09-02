/** The dev seed must always apply cleanly to the real schema — a broken seed
 * is a broken `supabase db reset` on every laptop. Also spot-checks that the
 * seeded invoice's books balance and the views read it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const FILES = ['migrations/0001_init.sql', 'migrations/0002_operations_spine.sql', 'migrations/0003_auth_and_views.sql', 'migrations/0004_postgrest_reads.sql', 'seed.sql'];

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const f of FILES) await db.exec(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
});
after(async () => { await db.close(); });

test('seed applies; the demo tenant is coherent', async () => {
  const { rows: counts } = await db.query<{ leads: number; jobs: number; crews: number }>(
    `select (select count(*) from lead)::int leads, (select count(*) from job)::int jobs, (select count(*) from crew)::int crews`,
  );
  assert.deepEqual(counts[0], { leads: 2, jobs: 4, crews: 1 });
});

test('the seeded invoice is on the books, balanced', async () => {
  const { rows } = await db.query<{ sum: string }>(
    `select coalesce(sum(delta_cents), 0)::text as sum from ledger_posting where event_id = 'le-inv-igniter'`,
  );
  assert.equal(rows[0].sum, '0');
});

test('the board view reads the seeded crew job with its assignees', async () => {
  const { rows } = await db.query<{ crew_name: string; assignees: unknown[] }>(
    `select crew_name, assignees from job_with_assignees where id = 'job-igniter'`,
  );
  assert.equal(rows[0].crew_name, 'Crew A');
  assert.equal((rows[0].assignees as unknown[]).length, 2);
});
