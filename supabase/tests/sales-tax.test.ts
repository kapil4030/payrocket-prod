/**
 * Sales tax (0020, docs/19 #1) end to end: the tenant sets a rate; quotes and
 * invoices compute + STORE it (a later rate change never mutates a sent
 * document); collected tax posts to business:sales_tax_payable — never
 * revenue — and comes back out on void and refund. A deposit carries its
 * proportional tax slice (docs/21 T1) and its credit never shrinks the tax
 * base; the final bill owes exactly the remaining tax.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { approveEstimate, createEstimate, sendEstimate } from '../functions/_shared/commands/estimates.ts';
import { createInvoice, createInvoiceFromJob, recordPayment, refundInvoice, sendInvoice, voidInvoice } from '../functions/_shared/commands/invoices.ts';
import { updateSettings } from '../functions/_shared/commands/settings.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const NOW = '2026-09-25T12:00:00Z';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });

async function acct(account: string): Promise<number> {
  const { rows } = await db.query<{ v: string }>(
    `select coalesce(sum(delta_cents), 0)::text as v from ledger_posting where tenant_id = '${T}' and account = '${account}'`);
  return Number(rows[0].v);
}

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: 'tax-secret', shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
  `);
});
after(async () => { await db.close(); });

test('settings: the rate is bps-validated and stored', async () => {
  await assert.rejects(inTx((q) => updateSettings(ctx(q), { taxRateBps: 2001 })), (e: Error) => (e as CommandError).code === 'invalid_settings');
  await assert.rejects(inTx((q) => updateSettings(ctx(q), { taxRateBps: 10.25 as never })), (e: Error) => (e as CommandError).code === 'invalid_settings');
  const s = await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1025 })); // WA-ish 10.25%
  assert.equal(Number(s.tax_rate_bps), 1025);
});

test('quote → approve → final bill: tax stored at the QUOTE rate; deposit credit never shrinks the tax base', async () => {
  // $1,000 parts (taxable) + $500 labor (exempt), $300 deposit ask.
  const est = await inTx((q) => createEstimate(ctx(q), {
    customerId: 'cust-1', title: 'Furnace swap', trade: 'HVAC',
    lineItems: [
      { description: 'Furnace unit', qty: 1, unitCents: 100_000 },
      { description: 'Labor', qty: 1, unitCents: 50_000, taxable: false },
    ],
    depositCents: 30_000,
  }));
  assert.equal(Number(est.tax_cents), 10_250, '10.25% of the $1,000 taxable base');
  assert.equal(Number(est.total_cents), 160_250, 'total the customer approves includes tax');
  assert.equal(Number(est.tax_rate_bps), 1025);

  await inTx((q) => sendEstimate(ctx(q), est.id));
  const out = await inTx((q) => approveEstimate(ctx(q), est.id));
  assert.ok(out.depositInvoiceId);
  const dep = await db.query<{ tax_cents: string }>(`select tax_cents::text from invoice where tenant_id = '${T}' and id = '${out.depositInvoiceId}'`);
  // docs/21 T1: round(30000 × 10250 / 160250) — the deposit's proportional slice.
  assert.equal(Number((dep.rows[0] as { tax_cents: string }).tax_cents), 1_919, 'deposit carries its tax slice');
  await inTx((q) => recordPayment(ctx(q), { invoiceId: out.depositInvoiceId!, method: 'check' }));

  // The shop RAISES its rate — the in-flight job still bills at the quote's.
  await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1500 }));
  await db.exec(`update job set status = 'completed', updated_at = now() where tenant_id = '${T}' and id = '${out.jobId}'`);
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), out.jobId));
  assert.equal(Number(inv.tax_rate_bps), 1025, 'the rate the customer approved, not today\'s');
  assert.equal(Number(inv.tax_cents), 10_250 - 1_919, 'final bill owes the tax the deposit did not carry');
  assert.equal(Number(inv.amount_cents), 160_250 - 30_000, 'amount due = taxed total minus the paid deposit');

  // Send + pay: revenue is PRE-tax, the tax sits as a liability. The deposit
  // posted its 1,919 at approval; the final posts the rest — 10,250 in all.
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  assert.equal(await acct('business:sales_tax_payable'), -10_250, 'collected tax owed onward');
  const revenueAfterIssue = await acct('business:revenue');
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check' }));
  assert.equal(await acct('business:revenue'), revenueAfterIssue, 'payment moves cash, not revenue');

  // Full refund of the FINAL bill: its slice of the liability comes back
  // out; the deposit's slice stays (that payment was not refunded).
  await inTx((q) => refundInvoice(ctx(q), inv.id));
  assert.equal(await acct('business:sales_tax_payable'), -1_919, 'refund returns the final bill\'s tax; the deposit\'s stays');
});

test('standalone invoice uses the shop default; void reverses the liability', async () => {
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: 'cust-1', title: 'Filter sale',
    lineItems: [{ description: 'Filter', qty: 2, unitCents: 3_000 }],
  }));
  assert.equal(Number(inv.tax_rate_bps), 1500, 'the raised default applies to new work');
  assert.equal(Number(inv.tax_cents), 900); // 15% of $60
  assert.equal(Number(inv.amount_cents), 6_900);
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  const owed = await acct('business:sales_tax_payable');
  await inTx((q) => voidInvoice(ctx(q), inv.id));
  assert.equal(await acct('business:sales_tax_payable'), owed + 900, 'void returns the tax liability');
});

test('T1 (docs/21): a deposit bigger than total − tax still bills — tax splits proportionally', async () => {
  await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1000 }));
  // $1,000 + 10% = $1,100 total, with a $1,050 deposit (more than total − tax).
  const est = await inTx((q) => createEstimate(ctx(q), {
    customerId: 'cust-1', title: 'Big-deposit job', trade: 'HVAC',
    lineItems: [{ description: 'Install', qty: 1, unitCents: 100_000 }],
    depositCents: 105_000,
  }));
  assert.equal(Number(est.total_cents), 110_000);
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const out = await inTx((q) => approveEstimate(ctx(q), est.id));
  const dep = await db.query<{ tax_cents: string; amount_cents: string }>(
    `select tax_cents::text, amount_cents::text from invoice where tenant_id = '${T}' and id = '${out.depositInvoiceId}'`);
  assert.equal(Number(dep.rows[0].tax_cents), 9_545, 'deposit carries round(105000×10000/110000) of the tax');
  assert.equal(Number(dep.rows[0].amount_cents), 105_000, 'the deposit ASK is unchanged');
  await inTx((q) => recordPayment(ctx(q), { invoiceId: out.depositInvoiceId!, method: 'check' }));

  await db.exec(`update job set status = 'completed', updated_at = now() where tenant_id = '${T}' and id = '${out.jobId}'`);
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), out.jobId));
  assert.equal(Number(inv.amount_cents), 5_000, 'final due = 110000 − 105000');
  assert.equal(Number(inv.tax_cents), 455, 'final bill owes only the remaining tax');
  const payableBefore = await acct('business:sales_tax_payable');
  await inTx((q) => sendInvoice(ctx(q), inv.id)); // the T1 bug 500'd here
  assert.equal(await acct('business:sales_tax_payable'), payableBefore - 455, 'the two invoices post the whole 10,000 between them');
});
