/** The dev seed must always apply cleanly to the real schema — a broken seed
 * is a broken `supabase db reset` on every laptop. Also spot-checks that the
 * seeded invoice's books balance and the views read it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { decide } from '@field-os/agent';

import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';
import type { Q } from '../functions/_shared/commands/context.ts';

const FILES = ['migrations/0001_init.sql', 'migrations/0002_operations_spine.sql', 'migrations/0003_auth_and_views.sql', 'migrations/0004_postgrest_reads.sql', 'migrations/0005_messaging_and_routing.sql', 'migrations/0006_price_book.sql', 'migrations/0007_reliability.sql', 'migrations/0008_customer_voice_and_costing.sql', 'seed.sql'];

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
  assert.deepEqual(counts[0], { leads: 3, jobs: 4, crews: 1 });
});

test('the seeded price book drafts a quote from the seeded lead (reduction #5 demos itself)', async () => {
  const { rows: book } = await db.query<{ n: number }>(`select count(*)::int n from price_book_item where active`);
  assert.equal(book[0].n, 18);

  const { rows: outbox } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where id = 'obx-lead-3'`,
  );
  const ev = await toDomainEvent(db as unknown as Q, 'tenant-demo', outbox[0]);
  assert.ok(ev && ev.type === 'lead.created');

  // The same trade-matched load the worker does (case-insensitive on purpose:
  // leads say 'Plumbing', the book says 'plumbing').
  const { rows: raw } = await db.query<{ id: string; name: string; unit: string; unit_price_cents: string | number; trade: string }>(
    `select id, name, unit, unit_price_cents, trade from price_book_item
     where tenant_id = 'tenant-demo' and active and (trade = '' or lower(trade) = lower($1)) order by name`,
    [ev.trade],
  );
  const hits = raw.map((r) => ({ id: r.id, name: r.name, unit: r.unit, unitCents: Number(r.unit_price_cents), trade: r.trade }));
  const drafted = decide(ev, { now: '2026-09-05T12:00:00Z', priceBook: () => hits }).find((p) => p.action.kind === 'draft_estimate');
  assert.ok(drafted, 'the water-heater lead should arrive pre-quoted');
  if (drafted.action.kind !== 'draft_estimate') throw new Error('unreachable');
  assert.equal(drafted.action.lineItems.reduce((s, li) => s + li.qty * li.unitCents, 0), 185000);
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
