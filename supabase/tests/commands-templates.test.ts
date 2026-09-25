/**
 * Job templates (0021, docs/19 #17): owner/dispatcher save a reusable set of
 * line items; the "one tap" quote itself is just estimate.create fed those
 * same line items (no new estimate-side logic — this only covers authoring).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { saveJobTemplate } from '../functions/_shared/commands/templates.ts';
import { createEstimate } from '../functions/_shared/commands/estimates.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const CUST = newId();
const NOW = '2026-09-25T12:00:00Z';

let db: PGlite;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over });

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Dana', '+12125550001');
  `);
});
after(async () => { await db.close(); });

test('save creates, then edits in place by id (upsert, same shape as pricebook.save)', async () => {
  const t = await inTx((q) => saveJobTemplate(ctx(q), {
    name: 'Furnace tune-up', trade: 'hvac',
    lineItems: [{ description: 'Furnace inspection & tune-up', qty: 1, unitCents: 12_900 }],
  }));
  assert.equal(t.name, 'Furnace tune-up');
  assert.equal(t.active, true);
  assert.deepEqual(t.line_items, [{ description: 'Furnace inspection & tune-up', qty: 1, unit_cents: 12900 }]);

  const edited = await inTx((q) => saveJobTemplate(ctx(q), {
    id: t.id, name: 'Furnace tune-up (2 units)', trade: 'hvac',
    lineItems: [{ description: 'Furnace inspection & tune-up', qty: 2, unitCents: 12_900 }],
  }));
  assert.equal(edited.id, t.id, 'same id — an edit, not a second row');
  assert.equal(edited.name, 'Furnace tune-up (2 units)');
  assert.equal(edited.line_items[0].qty, 2);

  const { rows } = await db.query(`select count(*)::int as n from job_template where tenant_id = '${T}'`);
  assert.equal((rows[0] as { n: number }).n, 1);
});

test('guards: owner/dispatcher only, needs a name and at least one line item', async () => {
  await assert.rejects(
    inTx((q) => saveJobTemplate(ctx(q, { actorId: TECH, actorRole: 'technician' }), { name: 'X', lineItems: [{ description: 'a', qty: 1, unitCents: 100 }] })),
    (e: Error) => (e as CommandError).code === 'forbidden',
  );
  await assert.rejects(
    inTx((q) => saveJobTemplate(ctx(q), { name: '  ', lineItems: [{ description: 'a', qty: 1, unitCents: 100 }] })),
    (e: Error) => (e as CommandError).code === 'invalid_template',
  );
  await assert.rejects(
    inTx((q) => saveJobTemplate(ctx(q), { name: 'Empty', lineItems: [] })),
    (e: Error) => (e as CommandError).code === 'invalid_template',
  );
});

test('deactivate keeps the row (soft delete, same convention as price_book_item)', async () => {
  const t = await inTx((q) => saveJobTemplate(ctx(q), { name: 'AC recharge', lineItems: [{ description: 'Recharge', qty: 1, unitCents: 8_000 }] }));
  const off = await inTx((q) => saveJobTemplate(ctx(q), { id: t.id, name: t.name, lineItems: [{ description: 'Recharge', qty: 1, unitCents: 8_000 }], active: false }));
  assert.equal(off.active, false);
  const { rows } = await db.query(`select active from job_template where tenant_id = '${T}' and id = '${t.id}'`);
  assert.equal((rows[0] as { active: boolean }).active, false);
});

test('one tap: a template\'s line_items feed straight into estimate.create unchanged', async () => {
  const t = await inTx((q) => saveJobTemplate(ctx(q), {
    name: 'Drain cleaning', trade: 'plumbing',
    lineItems: [{ description: 'Drain cleaning — main line', qty: 1, unitCents: 22_500 }],
  }));
  const est = await inTx((q) => createEstimate(ctx(q), {
    customerId: CUST, title: t.name, trade: t.trade,
    lineItems: t.line_items.map((li) => ({ description: li.description, qty: li.qty, unitCents: li.unit_cents })),
  }));
  assert.equal(Number(est.total_cents), 22_500);
  assert.equal(est.title, 'Drain cleaning');
});
