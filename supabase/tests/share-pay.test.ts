/**
 * Contract tests for customer self-pay from the share link (pay.ts).
 * Mock rail settles the whole loop with the webhook's money shape; sandbox
 * rail records a pending intent and touches no books until the webhook.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { createShareLink } from '../functions/_shared/share.ts';
import { startSharePayment } from '../functions/_shared/pay.ts';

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

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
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
async function sentInvoiceCode(totalCents: number): Promise<{ invoiceId: string; code: string }> {
  const inv = await inTx((q) => createInvoice(ctx(q), {
    customerId: CUST, title: 'Blower motor', lineItems: [{ description: 'Motor', qty: 1, unitCents: totalCents }],
  }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  const link = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'invoice', inv.id, Date.parse(NOW)));
  return { invoiceId: inv.id, code: link.code };
}
async function balance(account: string): Promise<number> {
  const { rows } = await db.query<{ sum: string | null }>(
    `select sum(delta_cents)::text as sum from ledger_posting where tenant_id = '${T}' and account = '${account}'`,
  );
  return Number(rows[0]?.sum ?? 0);
}

test('mock rail: pay settles everything — payment succeeded, invoice paid, books balanced, outbox emitted', async () => {
  const cashBefore = await balance('business:cash');
  const { invoiceId, code } = await sentInvoiceCode(52_500);

  const out = await inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW) }));
  assert.equal(out.mode, 'mock_settled');

  const { rows: pay } = await db.query<{ status: string; rail: string; ledger_event_id: string | null }>(
    `select status::text as status, rail::text as rail, ledger_event_id from payment where invoice_id = '${invoiceId}'`,
  );
  assert.equal(pay[0].status, 'succeeded');
  assert.ok(pay[0].ledger_event_id);
  const { rows: inv } = await db.query<{ status: string }>(`select status::text from invoice where id = '${invoiceId}'`);
  assert.equal(inv[0].status, 'paid');
  assert.equal((await balance('business:cash')) - cashBefore, 52_500);
  const { rows: ob } = await db.query(`select 1 from domain_event_outbox where tenant_id = '${T}' and type = 'invoice.paid'`);
  assert.ok(ob.length >= 1);
  // paying twice from the link is refused
  await rejectsCommand(inTx((q) => startSharePayment(q, SECRET, code, { railsMode: 'mock', nowMs: Date.parse(NOW) })), 'already_paid');
});

test('sandbox rail: records the pending intent, returns the client secret, moves NO money', async () => {
  const cashBefore = await balance('business:cash');
  const { invoiceId, code } = await sentInvoiceCode(10_000);

  const out = await inTx((q) => startSharePayment(q, SECRET, code, {
    railsMode: 'sandbox',
    nowMs: Date.parse(NOW),
    publishableKey: 'pk_test_x',
    createIntent: async (amountCents, meta) => {
      assert.equal(amountCents, 10_000);
      assert.equal(meta.invoice_id, invoiceId);
      return { id: 'pi_test_123', clientSecret: 'pi_test_123_secret_abc' };
    },
  }));
  assert.equal(out.mode, 'stripe');
  assert.equal(out.clientSecret, 'pi_test_123_secret_abc');
  assert.equal(out.publishableKey, 'pk_test_x');

  const { rows: pay } = await db.query<{ status: string; rail_ref: string }>(
    `select status::text as status, rail_ref from payment where invoice_id = '${invoiceId}'`,
  );
  assert.equal(pay[0].status, 'pending');
  assert.equal(pay[0].rail_ref, 'pi_test_123');
  const { rows: inv } = await db.query<{ status: string }>(`select status::text from invoice where id = '${invoiceId}'`);
  assert.equal(inv[0].status, 'sent'); // unchanged until the webhook
  assert.equal(await balance('business:cash'), cashBefore);
});

test('an estimate code cannot pay; a garbage code cannot pay', async () => {
  const link = await inTx(async (q) => {
    const { rows } = await q.query<{ id: string }>(
      `insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents)
       values ('${newId()}', '${T}', '${CUST}', 'Quote', 'HVAC', '[]', 100) returning id`,
    );
    return createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'estimate', rows[0].id, Date.parse(NOW));
  });
  await rejectsCommand(inTx((q) => startSharePayment(q, SECRET, link.code, { railsMode: 'mock', nowMs: Date.parse(NOW) })), 'not_payable');
  await rejectsCommand(inTx((q) => startSharePayment(q, SECRET, 'garbage.code.here', { railsMode: 'mock', nowMs: Date.parse(NOW) })), 'invalid_link');
});
