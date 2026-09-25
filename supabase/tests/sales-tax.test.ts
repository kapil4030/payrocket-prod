/**
 * Sales tax (0020, docs/19 #1) end to end: the tenant sets a rate; quotes and
 * invoices compute + STORE it (a later rate change never mutates a sent
 * document); collected tax posts to business:sales_tax_payable — never
 * revenue — and comes back out on void and refund. Deposits stay untaxed
 * prepayments whose credit never shrinks the tax base.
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
  assert.equal(Number((dep.rows[0] as { tax_cents: string }).tax_cents), 0, 'a deposit is an untaxed prepayment');
  await inTx((q) => recordPayment(ctx(q), { invoiceId: out.depositInvoiceId!, method: 'check' }));

  // The shop RAISES its rate — the in-flight job still bills at the quote's.
  await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1500 }));
  await db.exec(`update job set status = 'completed', updated_at = now() where tenant_id = '${T}' and id = '${out.jobId}'`);
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), out.jobId));
  assert.equal(Number(inv.tax_rate_bps), 1025, 'the rate the customer approved, not today\'s');
  assert.equal(Number(inv.tax_cents), 10_250, 'tax on the full work — the deposit credit is exempt');
  assert.equal(Number(inv.amount_cents), 160_250 - 30_000, 'amount due = taxed total minus the paid deposit');

  // Send + pay: revenue is PRE-tax, the tax sits as a liability.
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  assert.equal(await acct('business:sales_tax_payable'), -10_250, 'collected tax owed onward');
  const revenueAfterIssue = await acct('business:revenue');
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check' }));
  assert.equal(await acct('business:revenue'), revenueAfterIssue, 'payment moves cash, not revenue');

  // Full refund: the liability comes back out too.
  await inTx((q) => refundInvoice(ctx(q), inv.id));
  assert.equal(await acct('business:sales_tax_payable'), 0, 'refund returns the collected tax');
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
