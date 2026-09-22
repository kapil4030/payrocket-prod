/**
 * Contract tests for payment.record — the first money COLLECTION on the spine.
 * A field business's most common settlement is a check or cash in hand: the
 * owner records it, the invoice flips to paid, the job closes to 'paid', and
 * the books move by exactly the balanced payment_received event (cash up,
 * receivables cleared; no fee on a manual rail). Recording is idempotent per
 * invoice and refuses double collection.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice, recordPayment } from '../functions/_shared/commands/invoices.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marcus', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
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
async function sentInvoice(totalCents = 38_500): Promise<{ id: string }> {
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'Seasonal tune-up', lineItems: [{ description: 'Tune-up', qty: 1, unitCents: totalCents }],
  }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  return inv;
}
async function balance(account: string): Promise<number> {
  const { rows } = await db.query<{ sum: string | null }>(
    `select sum(delta_cents)::text as sum from ledger_posting where tenant_id = '${T}' and account = '${account}'`,
  );
  return Number(rows[0]?.sum ?? 0);
}

test('a check payment settles the invoice: paid status, payment row, balanced books', async () => {
  const cashBefore = await balance('business:cash');
  const arBefore = await balance('business:receivables');
  const inv = await sentInvoice(38_500);

  const out = await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check' }));
  assert.equal(out.invoice.status, 'paid');
  assert.equal(out.payment.method, 'check');
  assert.equal(out.payment.rail, 'manual');
  assert.equal(out.payment.status, 'succeeded');
  assert.equal(Number(out.payment.amount_cents), 38_500);
  assert.equal(Number(out.payment.fee_cents), 0);

  // books: receivable went up 38500 on send, back down 38500 on payment; cash up 38500
  assert.equal((await balance('business:cash')) - cashBefore, 38_500);
  assert.equal((await balance('business:receivables')) - arBefore, 0);

  const { rows: invoice } = await db.query<{ status: string; paid_via: string }>(
    `select status, paid_via::text from invoice where id = '${inv.id}'`,
  );
  assert.equal(invoice[0].status, 'paid');
  assert.equal(invoice[0].paid_via, 'check');
});

test('recording twice is refused; the books move exactly once', async () => {
  const inv = await sentInvoice(10_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'cash' }));
  const cashAfterFirst = await balance('business:cash');
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'cash' })), 'already_paid');
  assert.equal(await balance('business:cash'), cashAfterFirst);
});

test('only a sent or overdue invoice can be collected; technicians cannot record money', async () => {
  const draft = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'Draft only', lineItems: [{ description: 'x', qty: 1, unitCents: 100 }],
  }));
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: draft.id, method: 'check' })), 'not_collectible');
  const inv = await sentInvoice(5_000);
  await rejectsCommand(
    inTx((q) => recordPayment(ctx(q, { actorId: TECH, actorRole: 'technician' }), { invoiceId: inv.id, method: 'cash' })),
    'forbidden',
  );
});

test('an invoiced job closes to paid when its invoice is collected', async () => {
  const jobId = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade, status, line_items)
    values ('${jobId}', '${T}', '${CUST}', 'Fan motor', 'HVAC', 'completed', '[{"description":"Motor","qty":1,"unit_cents":42000}]')`);
  const inv = await inTx((q) => q.query<{ id: string }>(
    `insert into invoice (id, tenant_id, customer_id, job_id, title, line_items, amount_cents, status)
     values ('${newId()}', '${T}', '${CUST}', '${jobId}', 'Fan motor', '[{"description":"Motor","qty":1,"unit_cents":42000}]', 42000, 'draft') returning id`,
  ).then((r) => r.rows[0]));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'card' }));
  const { rows } = await db.query<{ status: string }>(`select status::text from job where id = '${jobId}'`);
  assert.equal(rows[0].status, 'paid');
});
