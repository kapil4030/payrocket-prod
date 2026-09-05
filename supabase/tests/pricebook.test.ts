/**
 * Price book + agent-drafted quotes (docs/12 reduction #5) against the REAL
 * schema (0001–0006 on PGlite): the pricebook.save command, the drain-time
 * lead enrichment, the quoteDrafter policy over real rows, and the approve
 * rail — one tap converts the lead AND creates the draft estimate.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';
import type { PriceBookHit } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createLead } from '../functions/_shared/commands/leads.ts';
import { savePriceBookItem } from '../functions/_shared/commands/pricebook.ts';
import { executeAction } from '../functions/_shared/commands/proposals.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const NOW = '2026-09-05T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus Webb', '+15550002');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({
  db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over,
});
async function rejectsCommand(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `expected CommandError, got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    return true;
  });
}

/** The tenant's active book, the way the worker hands it to policies. */
async function loadBook(trade: string): Promise<PriceBookHit[]> {
  const { rows } = await db.query<{ id: string; name: string; unit: string; unit_price_cents: string | number; trade: string }>(
    `select id, name, unit, unit_price_cents, trade from price_book_item
     where tenant_id = '${T}' and active and (trade = '' or trade = '${trade}') order by name`,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, unit: r.unit, unitCents: Number(r.unit_price_cents), trade: r.trade }));
}

test('migration 0006: price_book_item exists with RLS enabled', async () => {
  const { rows } = await db.query<{ relrowsecurity: boolean }>(
    `select relrowsecurity from pg_class where relname = 'price_book_item' and relkind = 'r'`,
  );
  assert.equal(rows.length, 1, 'table missing');
  assert.equal(rows[0].relrowsecurity, true, 'RLS off');
});

test('pricebook.save: creates, edits by id, validates, and refuses technicians', async () => {
  const created = await inTx((q) => savePriceBookItem(ctx(q), { name: 'Water heater replacement (50 gal)', trade: 'plumbing', unitCents: 185000 }));
  assert.equal(created.active, true);
  assert.equal(Number(created.unit_price_cents), 185000);

  const edited = await inTx((q) => savePriceBookItem(ctx(q), { id: created.id, name: 'Water heater replacement (50 gal)', trade: 'plumbing', unitCents: 189000 }));
  assert.equal(edited.id, created.id);
  assert.equal(Number(edited.unit_price_cents), 189000);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from price_book_item where tenant_id = '${T}'`);
  assert.equal(rows[0].n, 1, 'upsert edited in place, no duplicate');

  await rejectsCommand(inTx((q) => savePriceBookItem(ctx(q), { name: '  ', unitCents: 100 })), 'invalid_item');
  await rejectsCommand(inTx((q) => savePriceBookItem(ctx(q), { name: 'Thing', unitCents: 10.5 })), 'invalid_item');
  await rejectsCommand(inTx((q) => savePriceBookItem(ctx(q, { actorId: MARCUS, actorRole: 'technician' }), { name: 'Thing', unitCents: 100 })), 'forbidden');

  const { rows: act } = await db.query<{ n: number }>(`select count(*)::int n from activity_log where tenant_id = '${T}' and action = 'pricebook_updated'`);
  assert.equal(act[0].n, 2, 'every save logs');
});

test('lead → drafted quote → one approve tap converts the lead and creates the estimate', async () => {
  await inTx((q) => savePriceBookItem(ctx(q), { name: 'Drain cleaning', trade: 'plumbing', unitCents: 24500 }));

  const lead = await inTx((q) => createLead(ctx(q), {
    source: 'text', name: 'Dana Fox', phone: '+15550300', trade: 'plumbing',
    message: 'water heater is leaking and needs replacement, and the kitchen drain could use a cleaning',
  }));

  // Drain-time mapping carries the lead's own words.
  const { rows: outbox } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'lead.created'`,
  );
  const q: Q = db as unknown as Q;
  const ev = await toDomainEvent(q, T, outbox[0]);
  assert.ok(ev && ev.type === 'lead.created');
  assert.match(ev.message, /water heater is leaking/);
  assert.equal(ev.phone, '+15550300');

  // The policy, over the real book: a draft estimate assembled from both items.
  const ps = decide(ev, { now: NOW, priceBook: () => [] });
  assert.ok(!ps.some((p) => p.action.kind === 'draft_estimate'), 'empty book stays silent');
  const book = await loadBook('plumbing');
  const drafted = decide(ev, { now: NOW, priceBook: () => book }).find((p) => p.action.kind === 'draft_estimate');
  assert.ok(drafted, 'expected a drafted quote');
  if (drafted.action.kind !== 'draft_estimate') throw new Error('unreachable');
  assert.equal(drafted.trust, 'draft');
  assert.equal(drafted.action.lineItems.reduce((s, li) => s + li.qty * li.unitCents, 0), 189000 + 24500);

  // Approving executes: lead converted + customer + draft estimate, one transaction.
  const { summary } = await inTx((tx) => executeAction(ctx(tx), drafted.action));
  assert.match(summary, /quote drafted/i);
  const { rows: leads } = await db.query<{ status: string; converted_estimate_id: string | null }>(
    `select status, converted_estimate_id from lead where tenant_id = '${T}' and id = '${lead.id}'`,
  );
  assert.equal(leads[0].status, 'converted');
  const { rows: est } = await db.query<{ status: string; total_cents: string | number }>(
    `select status, total_cents from estimate where tenant_id = '${T}' and id = '${leads[0].converted_estimate_id}'`,
  );
  assert.equal(est[0].status, 'draft', 'a person still reviews and sends');
  assert.equal(Number(est[0].total_cents), 213500);

  // Approving the same drafted quote twice refuses honestly.
  await rejectsCommand(inTx((tx) => executeAction(ctx(tx), drafted.action)), 'already_converted');
});

test('deactivated items leave the book the worker loads', async () => {
  const { rows } = await db.query<{ id: string; name: string }>(`select id, name from price_book_item where tenant_id = '${T}' and name = 'Drain cleaning'`);
  await inTx((q) => savePriceBookItem(ctx(q), { id: rows[0].id, name: 'Drain cleaning', trade: 'plumbing', unitCents: 24500, active: false }));
  const book = await loadBook('plumbing');
  assert.ok(!book.some((b) => b.name === 'Drain cleaning'));
});
