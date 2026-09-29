/**
 * O24 — failure-mode suite. Every vendor the product leans on goes down here
 * (Twilio, Stripe, storage), and every degradation must be the HONEST path the
 * docs promise: a plain-language 4xx refusal (never a 500), nothing half-done
 * in the books, and money-landing work never blocked by a notification that
 * couldn't be delivered.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice, recordPayment, refundInvoice } from '../functions/_shared/commands/invoices.ts';
import { sendMessage } from '../functions/_shared/commands/messages.ts';
import { requestPhotoUpload } from '../functions/_shared/commands/photos.ts';
import { createShareLink } from '../functions/_shared/share.ts';
import { startSharePayment } from '../functions/_shared/pay.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';
import type { Messaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId(); const OWNER = newId(); const CUST = newId(); const JOB = newId();
const NOW = '2026-09-29T12:00:00Z';
const SECRET = 'fm-secret';
let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane', '+12125550100');
    insert into job (id, tenant_id, customer_id, title, trade) values ('${JOB}', '${T}', '${CUST}', 'Job', 'HVAC');
  `);
});
after(async () => { await db.close(); });

const down = (what: string) => async () => { throw new Error(`${what}: 503 Service Unavailable`); };
/** Twilio down: every SMS and email send throws. */
const twilioDown = (): Messaging => ({ ...mockMessaging({ shareSecret: SECRET }), sendSms: down('twilio'), sendEmail: down('twilio') });
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over });
async function refusedHonestly(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `a vendor outage must surface as a CommandError (4xx), got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    assert.doesNotMatch(e.message, /503|Service Unavailable|twilio|stripe:|storage:/i, 'no vendor internals in the customer-facing message');
    return true;
  });
}
async function sentInvoice(cents = 10_000) {
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: CUST, title: 'Repair', lineItems: [{ description: 'x', qty: 1, unitCents: cents }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  return inv.id;
}
const count = async (sql: string) => Number((await db.query<{ n: number }>(sql)).rows[0].n);

test('Twilio down: recording a payment still lands the money (the owner ping is best-effort)', async () => {
  const id = await sentInvoice();
  const out = await inTx((q) => recordPayment(ctx(q, { rails: twilioDown() }), { invoiceId: id, method: 'check' }));
  assert.equal(out.invoice.status, 'paid');
});

test('Twilio down: sending a customer text refuses honestly and leaves no "sent" message behind', async () => {
  const before = await count(`select count(*)::int as n from message where tenant_id = '${T}'`);
  await refusedHonestly(inTx((q) => sendMessage(ctx(q, { rails: twilioDown() }), { customerId: CUST, body: 'On our way!' })), 'sms_unavailable');
  assert.equal(await count(`select count(*)::int as n from message where tenant_id = '${T}'`), before);
});

test('Storage down: a photo upload refuses honestly (configured but not answering, and not configured at all)', async () => {
  const storage = { signUpload: down('storage'), signReadUrls: async () => ({}) } as unknown as CommandCtx['storage'];
  await refusedHonestly(inTx((q) => requestPhotoUpload(ctx(q, { storage }), { jobId: JOB, contentType: 'image/jpeg' } as never)), 'storage_unavailable');
  await refusedHonestly(inTx((q) => requestPhotoUpload(ctx(q), { jobId: JOB, contentType: 'image/jpeg' } as never)), 'storage_unavailable');
});

test('Stripe down: a customer tapping Pay gets an honest refusal; no pending payment row, no books', async () => {
  const id = await sentInvoice(7_500);
  const { code } = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'invoice', id, Date.parse(NOW)));
  await refusedHonestly(inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'sandbox', createIntent: down('stripe'), nowMs: Date.parse(NOW) })), 'rails_unavailable');
  assert.equal(await count(`select count(*)::int as n from payment where invoice_id = '${id}'`), 0);
});

test('Stripe down during a real card refund: the whole refund rolls back — invoice still paid, books untouched', async () => {
  const id = await sentInvoice(4_000);
  const ev = newId(); const pid = newId();
  await db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values ('${ev}', '${T}', 'payment_received', now(), 4000, 'card', '{"invoice_id":"${id}","payment_id":"${pid}"}', 'fm:${ev}');
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values ('${newId()}', '${T}', '${ev}', 0, 'business:cash', 4000), ('${newId()}', '${T}', '${ev}', 1, 'business:receivables', -4000);
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
      values ('${pid}', '${T}', '${id}', '${CUST}', 'card', 4000, 'succeeded', 'stripe', 'pi_real_${pid}', '${ev}', true, now());
    update invoice set status = 'paid', paid_via = 'card', paid_at = now() where id = '${id}';
    commit;`);
  const refundsBefore = await count(`select count(*)::int as n from ledger_event where tenant_id = '${T}' and kind = 'refund_issued'`);
  await refusedHonestly(inTx((q) => refundInvoice(ctx(q, { vendor: { stripeRefund: down('stripe') } as CommandCtx['vendor'] }), id)), 'rails_unavailable');
  assert.equal((await db.query<{ s: string }>(`select status::text as s from invoice where id = '${id}'`)).rows[0].s, 'paid');
  assert.equal(await count(`select count(*)::int as n from ledger_event where tenant_id = '${T}' and kind = 'refund_issued'`), refundsBefore);
  assert.equal((await db.query<{ s: string }>(`select status::text as s from payment where id = '${pid}'`)).rows[0].s, 'succeeded');
});
