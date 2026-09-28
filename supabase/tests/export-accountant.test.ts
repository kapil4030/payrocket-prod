/**
 * O2 — the accountant CSV (QuickBooks Online journal import). Every account the ledger can
 * post to has an accountant-readable name (no raw 'business:sales_tax_payable' or tech ULIDs
 * reach QuickBooks), every journal balances, and the date range filters.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { createInvoice, recordPayment, refundInvoice, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { approvePayout, requestPayout } from '../functions/_shared/commands/payouts.ts';
import { accountName, exportJournal } from '../functions/_shared/commands/export.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const M = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const T = newId(); const OWNER = newId(); const TECH = newId(); const JOB = newId();
let db: PGlite;
const rails = mockMessaging({ shareSecret: 's', shareBaseUrl: 'https://app.test/s/' });
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
let now = '2026-09-10T12:00:00Z';
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => now, rails, ...over });

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone, hourly_rate_cents) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001', 0), ('${TECH}', '${T}', 'technician', 'Marco Diaz', '+15550002', 4500);
    insert into business_settings (tenant_id, tax_rate_bps) values ('${T}', 1000);
    insert into customer (id, tenant_id, name, phone) values ('c1', '${T}', 'Dana', '+12125550001');
    insert into job (id, tenant_id, customer_id, technician_id, title, trade, status, date) values ('${JOB}', '${T}', 'c1', '${TECH}', 'Fix', 'HVAC', 'paid', '2026-09-09');
    insert into job_assignment (tenant_id, job_id, user_id, role, clock_in_at, clock_out_at) values ('${T}', '${JOB}', '${TECH}', 'lead', '2026-09-09T10:00:00Z', '2026-09-09T12:00:00Z');
  `);
  const a = await inTx((q) => createInvoice(ctx(q), { customerId: 'c1', title: 'Taxed sale', lineItems: [{ description: 'Part', qty: 1, unitCents: 50_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), a.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: a.id, method: 'check' }));
  now = '2026-09-20T12:00:00Z';
  const b = await inTx((q) => createInvoice(ctx(q), { customerId: 'c1', title: 'Refunded sale', lineItems: [{ description: 'Part', qty: 1, unitCents: 10_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), b.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: b.id, method: 'cash' }));
  await inTx((q) => refundInvoice(ctx(q), b.id));
  const p = await inTx((q) => requestPayout(ctx(q, { actorId: TECH, actorRole: 'technician' }), { amountCents: 5_000 }));
  await inTx((q) => approvePayout(ctx(q), p.id));
});
after(async () => { await db.close(); });

const parse = (csv: string) => csv.trim().split('\n').slice(1).map((l) => {
  const cells = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replaceAll('""', '"'));
  return { no: cells[0], date: cells[1], memo: cells[2], account: cells[3], debit: Number(cells[4] || 0), credit: Number(cells[5] || 0) };
});

test('every account is named for an accountant — no raw ledger keys, no ULIDs', async () => {
  const out = await inTx((q) => exportJournal(ctx(q)));
  const rows = parse(out.csv);
  const accounts = [...new Set(rows.map((r) => r.account))];
  for (const a of accounts) {
    assert.ok(!/^(business|external|tech):/.test(a), `raw account leaked: ${a}`);
    assert.ok(!/[0-9A-HJKMNP-TV-Z]{26}/.test(a), `ULID in account name: ${a}`);
  }
  assert.ok(accounts.includes('Sales Tax Payable'), accounts.join(' | '));
  // Tech sub-accounts (tech card spend) carry the person's name, and unknown keys never leak raw.
  assert.equal(accountName(`tech:${TECH}:card`, new Map([[TECH, 'Marco Diaz']])), 'Tech Card — Marco Diaz');
  assert.equal(accountName('business:something_new', new Map()), 'Other — something new');
});

test('every journal entry balances to the cent', async () => {
  const rows = parse((await inTx((q) => exportJournal(ctx(q)))).csv);
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.no, (by.get(r.no) ?? 0) + Math.round((r.debit - r.credit) * 100));
  for (const [no, cents] of by) assert.equal(cents, 0, `journal ${no} off by ${cents}c`);
});

test('date range filters by entry date', async () => {
  const sept10 = parse((await inTx((q) => exportJournal(ctx(q), { from: '2026-09-01', to: '2026-09-15' }))).csv);
  assert.ok(sept10.length > 0 && sept10.every((r) => r.date <= '2026-09-15'));
  assert.ok(!sept10.some((r) => /Refund/i.test(r.memo)));
});
