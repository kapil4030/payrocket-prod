/**
 * Quote deposits (0013): the yes moment creates and texts the deposit
 * invoice; the final bill credits a PAID deposit and voids an unpaid one —
 * nothing is ever billed twice, and the ledger carries every move.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { approveEstimate, createEstimate, sendEstimate, updateEstimate } from '../functions/_shared/commands/estimates.ts';
import { createInvoiceFromJob, recordPayment } from '../functions/_shared/commands/invoices.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: 'dep-secret', shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-dana', '${T}', 'Dana Fox', '+12125550001');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });

const LINES = [{ description: 'Furnace swap', qty: 1, unitCents: 100_000 }];

test('a deposit larger than the quote refuses; edits re-validate', async () => {
  await assert.rejects(inTx((q) => createEstimate(ctx(q), { customerId: 'cust-dana', title: 'Too big', trade: 'HVAC', lineItems: LINES, depositCents: 100_001 })),
    (e: Error) => (e as CommandError).code === 'invalid_deposit');
  const est = await inTx((q) => createEstimate(ctx(q), { customerId: 'cust-dana', title: 'Edit me', trade: 'HVAC', lineItems: LINES, depositCents: 30_000 }));
  await assert.rejects(inTx((q) => updateEstimate(ctx(q), est.id, { lineItems: [{ description: 'Smaller', qty: 1, unitCents: 20_000 }] })),
    (e: Error) => (e as CommandError).code === 'invalid_deposit');
});

test('approval births the deposit invoice, texts the pay link; a paid deposit is credited on the final bill', async () => {
  const est = await inTx((q) => createEstimate(ctx(q), { customerId: 'cust-dana', title: 'Furnace swap', trade: 'HVAC', lineItems: LINES, depositCents: 30_000 }));
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const out = await inTx((q) => approveEstimate(ctx(q), est.id));
  assert.ok(out.depositInvoiceId, 'deposit invoice created at yes');

  const { rows: dep } = await db.query<{ status: string; amount_cents: string | number; is_deposit: boolean }>(
    `select status, amount_cents, is_deposit from invoice where id = '${out.depositInvoiceId}'`);
  assert.equal(dep[0].status, 'sent');
  assert.equal(Number(dep[0].amount_cents), 30_000);
  assert.equal(dep[0].is_deposit, true);
  const sms = rails.sent.find((m) => /deposit/i.test(m.body) && /\/s\//.test(m.body));
  assert.ok(sms, 'pay link texted');

  // Customer pays the deposit; the job runs; the final bill credits it.
  await inTx((q) => recordPayment(ctx(q), { invoiceId: out.depositInvoiceId!, method: 'card' }));
  await db.query(`update job set status = 'completed' where id = '${out.jobId}'`);
  const final = await inTx((q) => createInvoiceFromJob(ctx(q), out.jobId));
  assert.equal(Number(final.amount_cents), 70_000, 'total minus the paid deposit');
  const { rows: fr } = await db.query<{ line_items: { description: string; unit_cents: number }[] }>(
    `select line_items from invoice where id = '${final.id}'`);
  assert.ok(fr[0].line_items.some((li) => /deposit received/i.test(li.description) && li.unit_cents === -30_000),
    'the credit is a visible line');
});

test('an UNPAID deposit is voided when the final bill is drafted — never billed twice', async () => {
  const est = await inTx((q) => createEstimate(ctx(q), { customerId: 'cust-dana', title: 'AC install', trade: 'HVAC', lineItems: LINES, depositCents: 25_000 }));
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const out = await inTx((q) => approveEstimate(ctx(q), est.id));
  await db.query(`update job set status = 'completed' where id = '${out.jobId}'`);
  const final = await inTx((q) => createInvoiceFromJob(ctx(q), out.jobId));
  assert.equal(Number(final.amount_cents), 100_000, 'full price — no deposit was collected');

  const { rows: dep } = await db.query<{ status: string }>(`select status from invoice where id = '${out.depositInvoiceId}'`);
  assert.equal(dep[0].status, 'void');
  // Its receivable reversed on the books.
  const { rows: voided } = await db.query<{ n: number }>(
    `select count(*)::int as n from ledger_event where tenant_id = '${T}' and kind = 'invoice_voided' and refs ->> 'invoice_id' = '${out.depositInvoiceId}'`);
  assert.equal(voided[0].n, 1);
});

test('the /s approve path (no rails on the door) still mints the deposit pay code — and never claims a text', async () => {
  const { createShareLink, decideShare, loadShare } = await import('../functions/_shared/share.ts');
  const est = await inTx((q) => createEstimate(ctx(q), { customerId: 'cust-dana', title: 'Heat pump', trade: 'HVAC', lineItems: LINES, depositCents: 25_000 }));
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const link = await inTx((q) => createShareLink(q, 'dep-secret', { tenantId: T, actorRole: 'owner' }, 'estimate', est.id, Date.parse(NOW)));

  // Exactly the share function's call: no rails in sight.
  const out = await inTx((q) => decideShare(q, 'dep-secret', link.code, 'approve', '', () => NOW));
  assert.equal(out.approved, true);
  assert.ok(out.depositInvoiceId, 'deposit invoice born');
  assert.ok(out.depositShareCode, 'the pay code IS minted on the /s path (Opus, Sep 23: promise without a button)');
  assert.equal(out.depositTexted, false, 'no rails, no phone hit — never claim a text');

  // The minted code really opens the deposit invoice, ready to pay.
  const view = await inTx((q) => loadShare(q, 'dep-secret', out.depositShareCode!, Date.parse(NOW)));
  assert.equal(view.kind, 'invoice');
  assert.equal(view.id, out.depositInvoiceId);
  assert.equal(view.totalCents, 25_000);
  assert.equal(view.status, 'sent');
});
