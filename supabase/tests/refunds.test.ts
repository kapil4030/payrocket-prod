/**
 * invoice.refund (0019): a PAID invoice can be refunded in full — cash comes
 * back out of the books through a balanced refund_issued event, the payment
 * row flips to 'refunded', the invoice to 'refunded', and it can't happen
 * twice. Card money that really moved through Stripe refuses until the
 * vendor refund exists; check/cash (and mock-settled card) book directly.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, recordPayment, refundInvoice, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails, ...over });

async function cash(): Promise<number> {
  const { rows } = await db.query<{ v: string }>(
    `select coalesce(sum(delta_cents), 0)::text as v from ledger_posting where tenant_id = '${T}' and account = 'business:cash'`);
  return Number(rows[0].v);
}

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: 's', shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
  `);
});
after(async () => { await db.close(); });

test('full refund of a check payment: cash reverses, statuses flip, twice refuses', async () => {
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: 'cust-1', title: 'Furnace fix', lineItems: [{ description: 'Fix', qty: 1, unitCents: 50_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check' }));
  const paid = await cash();
  assert.equal(paid, 50_000, 'payment landed in cash');

  const out = await inTx((q) => refundInvoice(ctx(q), inv.id));
  assert.equal(out.status, 'refunded');
  assert.equal(await cash(), 0, 'refund took the cash back out');

  const pay = await db.query<{ status: string }>(`select status::text as status from payment where tenant_id = '${T}' and invoice_id = '${inv.id}'`);
  assert.equal(pay.rows[0].status, 'refunded');
  const ev = await db.query<{ kind: string; amount_cents: string }>(
    `select kind::text as kind, amount_cents::text from ledger_event where tenant_id = '${T}' and kind = 'refund_issued'`);
  assert.equal(ev.rows.length, 1, 'one balanced refund event');

  // Never twice — the invoice is no longer paid.
  await assert.rejects(inTx((q) => refundInvoice(ctx(q), inv.id)),
    (e: Error) => (e as CommandError).code === 'not_refundable');
});

test('guards: only owners; unpaid refuses; real Stripe money refuses until the vendor path exists', async () => {
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: 'cust-1', title: 'AC job', lineItems: [{ description: 'AC', qty: 1, unitCents: 30_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));

  await assert.rejects(inTx((q) => refundInvoice(ctx(q), inv.id)),
    (e: Error) => (e as CommandError).code === 'not_refundable', 'unpaid invoice cannot be refunded');
  await assert.rejects(inTx((q) => refundInvoice(ctx(q, { actorId: TECH, actorRole: 'technician' }), inv.id)),
    (e: Error) => (e as CommandError).code === 'forbidden');

  // Simulate a REAL Stripe settlement (rail_ref = a real intent id, not
  // pi_mock_) the way the webhook writes it — payment rows are immutable
  // beyond status/ledger/settled_at, so build the state directly.
  const ev = newId(); const p0 = newId(); const p1 = newId(); const payId = newId();
  await db.exec(`
    insert into ledger_event (id, tenant_id, idempotency_key, kind, at, amount_cents, method, memo, refs)
      values ('${'$'}{ev}', '${T}', 'test:stripe-settle', 'payment_received', now(), 30000, 'card', 'test', '{}'::jsonb);
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
      ('${'$'}{p0}', '${T}', '${'$'}{ev}', 0, 'business:cash', 30000),
      ('${'$'}{p1}', '${T}', '${'$'}{ev}', 1, 'business:receivables', -30000);
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
      values ('${'$'}{payId}', '${T}', '${inv.id}', 'cust-1', 'card', 30000, 0, 'succeeded', 'stripe', 'pi_3RealIntent', '${'$'}{ev}', true, now());
    update invoice set status = 'paid', paid_via = 'card', paid_at = now() where tenant_id = '${T}' and id = '${inv.id}';
  `);
  await assert.rejects(inTx((q) => refundInvoice(ctx(q), inv.id)),
    (e: Error) => (e as CommandError).code === 'rails_unavailable', 'real card money needs the Stripe refund API');
});

test('with the vendor call injected, real Stripe money refunds — and a vendor failure rolls everything back', async () => {
  // Books from the previous test: inv (AC job) is 'paid' with a real intent.
  const { rows: paidInv } = await db.query<{ id: string }>(
    `select id from invoice where tenant_id = '${T}' and title = 'AC job'`);
  const invId = (paidInv[0] as { id: string }).id;

  // Vendor refuses → the WHOLE refund rolls back: invoice still paid.
  const failing = { stripeRefund: async () => { throw new Error('stripe: card network says no'); } };
  await assert.rejects(
    inTx((q) => refundInvoice({ ...ctx(q), vendor: failing }, invId)),
    // O24: surfaced as an honest refusal (4xx), not the vendor's raw error.
    (e: Error & { code?: string }) => e.code === 'rails_unavailable' && !/card network/.test(e.message),
  );
  const still = await db.query<{ status: string }>(`select status::text as status from invoice where tenant_id = '${T}' and id = '${invId}'`);
  assert.equal((still.rows[0] as { status: string }).status, 'paid', 'vendor failure keeps the books untouched');

  // Vendor succeeds → refund completes, and it was called LAST with the intent.
  const calls: [string, number][] = [];
  const working = { stripeRefund: async (pi: string, amt: number) => { calls.push([pi, amt]); return { id: 're_1' }; } };
  const out = await inTx((q) => refundInvoice({ ...ctx(q), vendor: working }, invId));
  assert.equal(out.status, 'refunded');
  assert.deepEqual(calls, [['pi_3RealIntent', 30000]]);
});
