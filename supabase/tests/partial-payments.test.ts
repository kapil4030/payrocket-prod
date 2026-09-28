/**
 * O16 — partial payments, end to end on the real migrations (PGlite).
 * Money rules (CLAUDE.md): every piece is its own balanced payment_received
 * event; the invoice flips to paid only when the balance hits zero and
 * `invoice.paid` fires exactly once; overpay is refused by the command AND by
 * the database (invariant 4, generalised in 0029); refunds of a piecewise or
 * part-paid invoice give back exactly what was paid with its tax share and
 * write off the rest, so the invoice's books close to zero; tax stays
 * document-level; deposits are whole-only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice, recordPayment, refundInvoice, voidInvoice } from '../functions/_shared/commands/invoices.ts';
import { updateSettings } from '../functions/_shared/commands/settings.ts';
import { createShareLink, loadShare } from '../functions/_shared/share.ts';
import { startSharePayment } from '../functions/_shared/pay.ts';
import { settleStripePayment } from '../functions/_shared/rail-events.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import { detectOverdueInvoices } from '../functions/_shared/detectors.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';
const SECRET = 'test-secret';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function inTx<R>(fn: (q: Q) => Promise<R>): Promise<R> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW });
async function rejectsCommand(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `expected CommandError, got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    return true;
  });
}
/** A sent invoice; `taxable` lines at 10% when taxBps is set on the tenant. */
async function sent(totalCents: number): Promise<string> {
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'Furnace repair', lineItems: [{ description: 'Repair', qty: 1, unitCents: totalCents }],
  }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  return inv.id;
}
/** Sum of one account's postings on events that reference this invoice. */
async function invoiceBook(invoiceId: string, account: string): Promise<number> {
  const { rows } = await db.query<{ s: string | null }>(
    `select sum(p.delta_cents)::text as s from ledger_posting p join ledger_event e on e.tenant_id = p.tenant_id and e.id = p.event_id
     where e.tenant_id = '${T}' and e.refs ->> 'invoice_id' = '${invoiceId}' and p.account = '${account}'`,
  );
  return Number(rows[0]?.s ?? 0);
}
async function outbox(invoiceId: string): Promise<{ type: string; payload: Record<string, unknown> }[]> {
  const { rows } = await db.query<{ type: string; payload: Record<string, unknown> }>(
    `select type::text as type, payload from domain_event_outbox where tenant_id = '${T}'
     and (payload ->> 'invoice_id' = '${invoiceId}' or payload ->> 'invoiceId' = '${invoiceId}') order by created_at, id`,
  );
  return rows;
}
const status = async (id: string) =>
  (await db.query<{ s: string }>(`select status::text as s from invoice where id = '${id}'`)).rows[0].s;

test('two pieces: the first leaves a balance and a part receipt; the second settles and fires invoice.paid once', async () => {
  const id = await sent(10_000);
  const first = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 4_000 }));
  assert.equal(first.invoice.status, 'sent');
  assert.equal(first.balanceCents, 6_000);
  assert.equal(Number(first.payment.amount_cents), 4_000);
  assert.equal(await invoiceBook(id, 'business:receivables'), 6_000);

  const second = await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash' })); // omitted = the rest
  assert.equal(Number(second.payment.amount_cents), 6_000);
  assert.equal(second.invoice.status, 'paid');
  assert.equal(second.balanceCents, 0);
  assert.equal(await invoiceBook(id, 'business:receivables'), 0);
  assert.equal(await invoiceBook(id, 'business:cash'), 10_000);

  const ev = await outbox(id);
  assert.deepEqual(ev.map((e) => e.type), ['invoice.partially_paid', 'invoice.paid']);
  assert.equal(ev[0].payload.remaining_cents, 6_000);
  assert.equal(ev[1].payload.amount_cents, 6_000);

  // each piece is its own ledger event (keyed per payment, not per invoice)
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from ledger_event where tenant_id = '${T}' and kind = 'payment_received' and refs ->> 'invoice_id' = '${id}'`);
  assert.equal(rows[0].n, 2);
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 1 })), 'already_paid');
});

test('overpay, zero and fractional amounts are refused with the books untouched', async () => {
  const id = await sent(5_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 3_000 }));
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 2_001 })), 'overpay');
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 0 })), 'invalid_amount');
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 10.5 })), 'invalid_amount');
  assert.equal(await invoiceBook(id, 'business:cash'), 3_000);
  assert.equal(await status(id), 'sent');
});

test('invariant 4 (0029): the database refuses settled pieces that sum past the invoice', async () => {
  const id = await sent(2_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 1_500 }));
  const ev = newId();
  await assert.rejects(db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('${ev}', '${T}', 'payment_received', now(), 600, 'x', '{}', 'raw:${ev}');
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
      ('${newId()}', '${T}', '${ev}', 0, 'business:cash', 600), ('${newId()}', '${T}', '${ev}', 1, 'business:receivables', -600);
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${id}', '${CUST}', 'cash', 600, 'succeeded', 'manual', 'raw:${ev}', '${ev}', false);
    commit;`), /exceeds invoice/);
  await db.exec('rollback').catch(() => {});
});

test('a part-paid invoice cannot be voided — refund it; a deposit is whole-only', async () => {
  const id = await sent(8_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 1_000 }));
  await rejectsCommand(inTx((q) => voidInvoice(ctx(q), id)), 'not_voidable');

  const dep = await sent(3_000);
  await db.exec(`update invoice set is_deposit = true where id = '${dep}'`);
  await rejectsCommand(inTx((q) => recordPayment(ctx(q), { invoiceId: dep, method: 'cash', amountCents: 1_000 })), 'partial_not_allowed');
  const whole = await inTx((q) => recordPayment(ctx(q), { invoiceId: dep, method: 'cash' }));
  assert.equal(whole.invoice.status, 'paid');
});

test('refund of a PART-paid taxed invoice: gives back what was paid with its tax share, writes off the rest — every account nets to zero', async () => {
  await inTx((q) => updateSettings(ctx(q), { taxRateBps: 1000 }));
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'Taxed job', lineItems: [{ description: 'Parts', qty: 1, unitCents: 10_000, taxable: true } as never],
  }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  const { rows: [doc] } = await db.query<{ amount_cents: string; tax_cents: string }>(`select amount_cents, tax_cents from invoice where id = '${inv.id}'`);
  assert.ok(Number(doc.tax_cents) > 0, 'fixture must carry tax');

  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check', amountCents: 3_333 }));
  const out = await inTx((q) => refundInvoice(ctx(q), inv.id));
  assert.equal(out.status, 'refunded');
  for (const acct of ['business:cash', 'business:receivables', 'business:revenue', 'business:sales_tax_payable']) {
    assert.equal(await invoiceBook(inv.id, acct), 0, `${acct} should net to zero`);
  }
  const { rows: kinds } = await db.query<{ kind: string }>(
    `select kind::text from ledger_event where tenant_id = '${T}' and refs ->> 'invoice_id' = '${inv.id}' order by at, id`);
  assert.deepEqual(kinds.map((k) => k.kind).sort(), ['invoice_issued', 'invoice_voided', 'payment_received', 'refund_issued']);
  await inTx((q) => updateSettings(ctx(q), { taxRateBps: 0 }));
});

test('refund of an invoice paid in two pieces refunds both (one event each), payments flip to refunded', async () => {
  const id = await sent(9_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 2_000 }));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash' }));
  await inTx((q) => refundInvoice(ctx(q), id));
  const { rows } = await db.query<{ n: number; s: string }>(
    `select count(*)::int as n, sum(amount_cents)::text as s from ledger_event where tenant_id = '${T}' and kind = 'refund_issued' and refs ->> 'invoice_id' = '${id}'`);
  assert.equal(rows[0].n, 2);
  assert.equal(Number(rows[0].s), 9_000);
  const { rows: pays } = await db.query<{ status: string }>(`select status::text as status from payment where invoice_id = '${id}'`);
  assert.deepEqual(pays.map((p) => p.status), ['refunded', 'refunded']);
  assert.equal(await invoiceBook(id, 'business:cash'), 0);
  // an open invoice with nothing paid is not refundable
  const open = await sent(1_000);
  await rejectsCommand(inTx((q) => refundInvoice(ctx(q), open)), 'not_refundable');
});

test('/s link: part payment only where the shop allows it; the view shows paid and balance', async () => {
  const id = await sent(12_000);
  const { code } = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'invoice', id, Date.parse(NOW)));
  const v0 = await inTx((q) => loadShare(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v0.balanceCents, 12_000);
  assert.equal(v0.partialAllowed, false);
  await rejectsCommand(inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW), amountCents: 5_000 })), 'partial_not_allowed');

  await inTx((q) => updateSettings(ctx(q), { allowPartialPayments: true }));
  const out = await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW), amountCents: 5_000 }));
  assert.equal(out.mode, 'mock_settled');
  const v1 = await inTx((q) => loadShare(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v1.paidCents, 5_000);
  assert.equal(v1.balanceCents, 7_000);
  assert.equal(v1.partialAllowed, true);
  await rejectsCommand(inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW), amountCents: 7_001 })), 'overpay');
  await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW) }));
  const v2 = await inTx((q) => loadShare(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v2.status, 'paid');
  assert.equal(v2.balanceCents, 0);
  await inTx((q) => updateSettings(ctx(q), { allowPartialPayments: false }));
});

test('Stripe: one intent per piece; a piece settles as partial; a stray intent that would overpay is failed, never booked', async () => {
  await inTx((q) => updateSettings(ctx(q), { allowPartialPayments: true }));
  const id = await sent(10_000);
  const { code } = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'invoice', id, Date.parse(NOW)));
  const keys: string[] = [];
  let n = 0;
  const createIntent = async (_amt: number, _m: Record<string, string>, key: string) => { keys.push(key); n++; return { id: `pi_test_${id}_${n}`, clientSecret: 'cs' }; };
  await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'sandbox', createIntent, nowMs: Date.parse(NOW), amountCents: 6_000 }));
  await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'sandbox', createIntent, nowMs: Date.parse(NOW) })); // full balance, second tab
  assert.equal(keys[0], `pi-inv-${id}-0-6000`);
  assert.equal(keys[1], `pi-inv-${id}-0-10000`);

  const s1 = await inTx((q) => settleStripePayment(q, `pi_test_${id}_1`, 6_000, 204, `evt_${id}_1`, () => NOW));
  assert.ok(s1);
  assert.equal(await status(id), 'sent');
  // the full-balance intent from the other tab no longer fits: failed, not booked
  const s2 = await inTx((q) => settleStripePayment(q, `pi_test_${id}_2`, 10_000, 320, `evt_${id}_2`, () => NOW));
  assert.equal(s2, null);
  const { rows } = await db.query<{ status: string }>(`select status::text as status from payment where rail_ref = 'pi_test_${id}_2'`);
  assert.equal(rows[0].status, 'failed');
  assert.equal(await invoiceBook(id, 'business:receivables'), 4_000);
  assert.deepEqual((await outbox(id)).map((e) => e.type), ['invoice.partially_paid']);
  await inTx((q) => updateSettings(ctx(q), { allowPartialPayments: false }));
});

test('the part receipt maps to a domain event with the balance; the overdue reminder asks for the balance', async () => {
  const id = await sent(20_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'cash', amountCents: 5_000 }));
  const { rows: [row] } = await db.query<{ id: string; tenant_id: string; type: string; payload: Record<string, unknown>; created_at: string }>(
    `select id, tenant_id, type::text as type, payload, created_at from domain_event_outbox where payload ->> 'invoice_id' = '${id}'`);
  const e = await inTx((q) => toDomainEvent(q, T, row));
  assert.equal(e?.type, 'invoice.partially_paid');
  assert.equal((e as { remaining: number }).remaining, 150);
  assert.equal((e as { amount: number }).amount, 50);

  await db.exec(`update invoice set due_on = '2026-08-01' where id = '${id}'`);
  await inTx((q) => detectOverdueInvoices(q, '2026-09-02'));
  const { rows: [ovd] } = await db.query<{ payload: { amount: number | string } }>(
    `select payload from domain_event_outbox where type = 'invoice.overdue' and payload ->> 'invoiceId' = '${id}'`);
  assert.equal(Number(ovd.payload.amount), 150);
});

test('invoice_balance view (for the app, RLS-scoped) matches the ledger receivable per invoice', async () => {
  const id = await sent(7_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: id, method: 'check', amountCents: 2_500 }));
  const rows = await inTx(async (q) => {
    await q.query(`select set_config('app.tenant_id', $1, true)`, [T]);
    return (await q.query<{ paid_cents: string; balance_cents: string }>(`select paid_cents, balance_cents from invoice_balance where invoice_id = $1`, [id])).rows;
  });
  assert.equal(Number(rows[0].paid_cents), 2_500);
  assert.equal(Number(rows[0].balance_cents), 4_500);
  assert.equal(Number(rows[0].balance_cents), await invoiceBook(id, 'business:receivables'));
});
