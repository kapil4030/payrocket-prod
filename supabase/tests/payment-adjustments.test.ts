/**
 * Manual money corrections (0031; Kapil, Sep 28) on the real migrations.
 * Partial refunds of paid invoices, balance write-offs on open ones, and
 * reversing a payment recorded in error. The money rules: every move is its
 * own balanced ledger event; tax comes back in exact proportional slices;
 * every account nets to zero per invoice when it's all undone; the database
 * refuses over-refunds and over-credit on its own; nothing edits a money row.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice, recordPayment, refundInvoice, voidInvoice } from '../functions/_shared/commands/invoices.ts';
import { adjustInvoice, reversePayment } from '../functions/_shared/commands/adjustments.ts';
import { updateSettings } from '../functions/_shared/commands/settings.ts';
import { createShareLink, loadShare } from '../functions/_shared/share.ts';
import { startSharePayment } from '../functions/_shared/pay.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const CUST = newId();
const NOW = '2026-09-28T12:00:00Z';
const SECRET = 'test-secret';
const ACCOUNTS = ['business:cash', 'business:receivables', 'business:revenue', 'business:sales_tax_payable'];

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'), ('${TECH}', '${T}', 'technician', 'Marcus', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function inTx<R>(fn: (q: Q) => Promise<R>): Promise<R> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over });
async function rejectsCommand(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `expected CommandError, got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    return true;
  });
}
/** A sent invoice; `taxed` bills one taxable $100 line at 10% ($110). */
async function sent(cents: number, taxed = false): Promise<string> {
  if (taxed) await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1000 }));
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'AC repair', lineItems: [{ description: 'Repair', qty: 1, unitCents: cents, taxable: taxed } as never],
  }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  if (taxed) await inTx((q) => updateSettings(ctx(q), { taxRateBps: 0 }));
  return inv.id;
}
async function book(invoiceId: string, account: string): Promise<number> {
  const { rows } = await db.query<{ s: string | null }>(
    `select sum(p.delta_cents)::text as s from ledger_posting p join ledger_event e on e.tenant_id = p.tenant_id and e.id = p.event_id
     where e.tenant_id = '${T}' and e.refs ->> 'invoice_id' = '${invoiceId}' and p.account = '${account}'`);
  return Number(rows[0]?.s ?? 0);
}
const inv = async (id: string) =>
  (await db.query<{ status: string; amount_cents: string; tax_cents: string }>(`select status::text as status, amount_cents, tax_cents from invoice where id = '${id}'`)).rows[0];
const pays = async (id: string) =>
  (await db.query<{ id: string; status: string }>(`select id, status::text as status from payment where invoice_id = '${id}' order by settled_at, id`)).rows;
async function allZero(id: string) {
  for (const a of ACCOUNTS) assert.equal(await book(id, a), 0, `${a} should net to zero`);
}

// ------------------------------------------------------------------ partial refunds

test('part refund of a paid taxed invoice: that much back with its tax share; invoice stays paid; the rest later closes everything', async () => {
  const id = await sent(10_000, true);
  const { tax_cents } = await inv(id);
  assert.equal(Number(tax_cents), 1_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check' }));

  const r1 = await inTx((q) => refundInvoice(ctx(q), id, { amountCents: 2_750, reason: 'one unit returned' }));
  assert.equal(r1.refundedCents, 2_750);
  assert.equal(r1.status, 'paid');
  assert.equal(await book(id, 'business:cash'), 11_000 - 2_750);
  assert.equal(await book(id, 'business:sales_tax_payable'), -1_000 + 250); // 2750 × 1000/11000
  assert.deepEqual((await pays(id)).map((p) => p.status), ['succeeded']);

  await rejectsCommand(inTx((q) => refundInvoice(ctx(q), id, { amountCents: 8_251 })), 'over_refund');
  const r2 = await inTx((q) => refundInvoice(ctx(q), id, { amountCents: 8_250 }));
  assert.equal(r2.status, 'refunded');
  assert.deepEqual((await pays(id)).map((p) => p.status), ['refunded']);
  await allZero(id);
});

test('part refund comes off the newest payment first; then a full refund returns exactly the rest', async () => {
  const id = await sent(10_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 6_000 }));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash' })); // 4000, newest
  await inTx((q) => refundInvoice(ctx(q), id, { amountCents: 5_000 }));
  const { rows } = await db.query<{ pid: string; s: string }>(
    `select refs ->> 'payment_id' as pid, sum(amount_cents)::text as s from ledger_event
     where tenant_id = '${T}' and kind = 'refund_issued' and refs ->> 'invoice_id' = '${id}' group by 1`);
  const [older, newest] = await pays(id);
  const byPay = Object.fromEntries(rows.map((r) => [r.pid, Number(r.s)]));
  assert.equal(byPay[newest.id], 4_000);
  assert.equal(byPay[older.id], 1_000);
  assert.equal(newest.status, 'refunded');
  assert.equal(older.status, 'succeeded');

  const full = await inTx((q) => refundInvoice(ctx(q), id));
  assert.equal(full.refundedCents, 5_000);
  assert.equal(full.status, 'refunded');
  await allZero(id);
});

test('a part refund is for PAID invoices only; the database caps refunds at the payment', async () => {
  const id = await sent(5_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 2_000 }));
  await rejectsCommand(inTx((q) => refundInvoice(ctx(q), id, { amountCents: 500 })), 'not_refundable');
  const [p] = await pays(id);
  const ev = newId();
  await assert.rejects(db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('${ev}', '${T}', 'refund_issued', now(), 2001, 'x', '{"invoice_id":"${id}","payment_id":"${p.id}"}', 'raw:${ev}');
    commit;`), /exceeds payment/);
  await db.exec('rollback').catch(() => {});
});

// ------------------------------------------------------------------ write-offs

test('adjust: a short-pay write-off closes the invoice as paid; revenue and tax come down together; reason required', async () => {
  const id = await sent(10_000, true); // $110
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 10_500 }));
  await rejectsCommand(inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 500, reason: '  ' })), 'invalid_reason');
  await rejectsCommand(inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 501, reason: 'short pay' })), 'overpay');
  await rejectsCommand(inTx((q) => adjustInvoice(ctx(q, { actorId: TECH, actorRole: 'technician' }), { invoiceId: id, amountCents: 100, reason: 'x' })), 'forbidden');

  const out = await inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 500, reason: 'customer short-paid; not worth chasing' }));
  assert.equal(out.invoice.status, 'paid');
  assert.equal(out.balanceCents, 0);
  assert.equal(Number(out.adjustment.tax_cents), 45); // 500 × 1000/11000, rounded
  assert.equal(await book(id, 'business:receivables'), 0);
  assert.equal(await book(id, 'business:revenue'), -(10_000 - 455));
  assert.equal(await book(id, 'business:sales_tax_payable'), -(1_000 - 45));
  await rejectsCommand(inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 1, reason: 'x' })), 'not_adjustable');
  // the write-off can't be edited or deleted — corrections are new rows
  await assert.rejects(db.exec(`update invoice_adjustment set amount_cents = 1 where invoice_id = '${id}'`), /append-only|not allowed|refused/i);

  // refunding it later gives back only what was paid; the books still close
  const r = await inTx((q) => refundInvoice(ctx(q), id));
  assert.equal(r.refundedCents, 10_500);
  await allZero(id);
});

test('adjust: a discount before any payment lowers what the customer (and their link) owes; forgiving it all means void', async () => {
  const id = await sent(10_000);
  await rejectsCommand(inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 10_000, reason: 'x' })), 'use_void');
  await inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 1_500, reason: 'loyalty discount' }));
  const { code } = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'invoice', id, Date.parse(NOW)));
  const v = await inTx((q) => loadShare(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v.balanceCents, 8_500);
  await rejectsCommand(inTx((q) => voidInvoice(ctx(q), id)), 'not_voidable');
  await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW) })); // pays the 8,500 left
  assert.equal((await inv(id)).status, 'paid');
  assert.equal(await book(id, 'business:cash'), 8_500);
  assert.equal(await book(id, 'business:receivables'), 0);
  const rows = await inTx(async (q) => {
    await q.query(`select set_config('app.tenant_id', $1, true)`, [T]);
    return (await q.query<{ paid_cents: string; adjusted_cents: string; balance_cents: string }>(
      `select paid_cents, adjusted_cents, balance_cents from invoice_balance where invoice_id = $1`, [id])).rows;
  });
  assert.deepEqual([rows[0].paid_cents, rows[0].adjusted_cents, rows[0].balance_cents].map(Number), [8_500, 1_500, 0]);
});

test('the database refuses write-offs that push credit past the invoice', async () => {
  const id = await sent(3_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 2_000 }));
  const ev = newId();
  await assert.rejects(db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('${ev}', '${T}', 'invoice_adjusted', now(), 1001, 'x', '{}', 'raw:${ev}');
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
      ('${newId()}', '${T}', '${ev}', 0, 'business:receivables', -1001), ('${newId()}', '${T}', '${ev}', 1, 'business:revenue', 1001);
    insert into invoice_adjustment (id, tenant_id, invoice_id, amount_cents, tax_cents, reason, actor_id, ledger_event_id)
      values ('${newId()}', '${T}', '${id}', 1001, 0, 'x', '${OWNER}', '${ev}');
    commit;`), /exceeds invoice/);
  await db.exec('rollback').catch(() => {});
});

// ------------------------------------------------------------------ reversals

test('reverse a bounced check: payment reversed, cash back out, invoice reopens and is owed again', async () => {
  const id = await sent(7_500);
  const { payment } = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check' }));
  assert.equal((await inv(id)).status, 'paid');
  await rejectsCommand(inTx((q) => reversePayment(ctx(q), { paymentId: payment.id, reason: '' })), 'invalid_reason');

  const out = await inTx((q) => reversePayment(ctx(q), { paymentId: payment.id, reason: 'check bounced (NSF)' }));
  assert.equal(out.invoice.status, 'sent');
  assert.equal(out.payment.status, 'reversed');
  assert.equal(out.balanceCents, 7_500);
  assert.equal(await book(id, 'business:cash'), 0);
  assert.equal(await book(id, 'business:receivables'), 7_500);
  await rejectsCommand(inTx((q) => reversePayment(ctx(q), { paymentId: payment.id, reason: 'again' })), 'not_reversible');

  // the right payment is simply recorded again
  const again = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash' }));
  assert.equal(again.invoice.status, 'paid');
  assert.equal(await book(id, 'business:cash'), 7_500);
});

test('reversal reopens as overdue past the due date; refused after a refund or for real card money; paid never reopens on its own', async () => {
  const id = await sent(4_000);
  const { payment } = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash' }));
  await assert.rejects(db.exec(`update invoice set status = 'sent' where id = '${id}'`), /only a reversed payment can reopen/);
  await db.exec(`alter table invoice disable trigger invoice_status_guard; update invoice set due_on = '2026-09-01' where id = '${id}'; alter table invoice enable trigger invoice_status_guard;`);
  const out = await inTx((q) => reversePayment(ctx(q), { paymentId: payment.id, reason: 'entered on the wrong invoice' }));
  assert.equal(out.invoice.status, 'overdue');

  const id2 = await sent(4_000);
  const p2 = await inTx((q) => recordPayment(ctx(q), { invoiceId: id2, method: 'check' }));
  await inTx((q) => refundInvoice(ctx(q), id2, { amountCents: 100 }));
  await rejectsCommand(inTx((q) => reversePayment(ctx(q), { paymentId: p2.payment.id, reason: 'x' })), 'not_reversible');

  const id3 = await sent(4_000);
  const ev = newId(); const pid = newId();
  await db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('${ev}', '${T}', 'payment_received', now(), 4000, 'card', '{"invoice_id":"${id3}"}', 'raw:${ev}');
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
      ('${newId()}', '${T}', '${ev}', 0, 'business:cash', 4000), ('${newId()}', '${T}', '${ev}', 1, 'business:receivables', -4000);
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
      values ('${pid}', '${T}', '${id3}', '${CUST}', 'card', 4000, 'succeeded', 'stripe', 'pi_real_${pid}', '${ev}', true, now());
    commit;`);
  await rejectsCommand(inTx((q) => reversePayment(ctx(q), { paymentId: pid, reason: 'x' })), 'use_refund');
});

test('reverse one piece of a part-paid invoice, write off a bit, refund the rest: every account still closes to zero', async () => {
  const id = await sent(20_000, true); // $220 incl. $20 tax
  const a = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 5_000 }));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 7_000 }));
  await inTx((q) => reversePayment(ctx(q), { paymentId: a.payment.id, reason: 'bounced' }));
  await inTx((q) => adjustInvoice(ctx(q), { invoiceId: id, amountCents: 333, reason: 'late arrival discount' }));
  const r = await inTx((q) => refundInvoice(ctx(q), id)); // gives back the 7,000 cash, writes off the rest
  assert.equal(r.refundedCents, 7_000);
  assert.equal(r.status, 'refunded');
  await allZero(id);
});
