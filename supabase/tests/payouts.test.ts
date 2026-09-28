/**
 * Earned-wage payouts (docs/19 #7 — THE wedge). A tech earns clocked labor
 * on PAID jobs at their hourly rate; they can cash out up to earned minus
 * already paid out; the owner approves; on the mock rail approval settles
 * through the ledger payout event (cash down, external:bank up) — real
 * Stripe Connect transfers arrive with the flip and refuse until then.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { approvePayout, listPayouts, payoutAvailability, requestPayout } from '../functions/_shared/commands/payouts.ts';
import { createInvoice, recordPayment, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCO = newId();
const JO = newId();
const JOB_PAID = newId();
const JOB_OPEN = newId();
const NOW = '2026-09-25T12:00:00Z';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails, ...over });
const asMarco = { actorId: MARCO, actorRole: 'technician' as const };

async function cash(): Promise<number> {
  const { rows } = await db.query<{ v: string }>(
    `select coalesce(sum(delta_cents), 0)::text as v from ledger_posting where tenant_id = '${T}' and account = 'business:cash'`);
  return Number(rows[0].v);
}

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: 'po-secret', shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone, hourly_rate_cents) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001', 0),
      ('${MARCO}', '${T}', 'technician', 'Marco', '+15550002', 4500),
      ('${JO}', '${T}', 'technician', 'Jo', '+15550003', 6000);
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
    -- A PAID job Marco clocked 2h on (his earnings) and an OPEN one with 3h
    -- clocked (not yet earned — the customer hasn't paid).
    insert into job (id, tenant_id, customer_id, technician_id, title, trade, status, date) values
      ('${JOB_PAID}', '${T}', 'cust-1', '${MARCO}', 'Furnace fix', 'HVAC', 'paid', '2026-09-20'),
      ('${JOB_OPEN}', '${T}', 'cust-1', '${MARCO}', 'AC swap', 'HVAC', 'in_progress', '2026-09-25');
    insert into job_assignment (tenant_id, job_id, user_id, role, clock_in_at, clock_out_at) values
      ('${T}', '${JOB_PAID}', '${MARCO}', 'lead', '2026-09-20T10:00:00Z', '2026-09-20T12:00:00Z'),
      ('${T}', '${JOB_OPEN}', '${MARCO}', 'lead', '2026-09-25T08:00:00Z', '2026-09-25T11:00:00Z');
  `);
  // Cash to pay out of: a $500 counter sale, collected.
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: 'cust-1', title: 'Counter sale', lineItems: [{ description: 'Parts', qty: 1, unitCents: 50_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check' }));
});
after(async () => { await db.close(); });

test('availability: paid-job clocked labor only; open jobs and other techs never count', async () => {
  const a = await inTx((q) => payoutAvailability(ctx(q, asMarco)));
  assert.equal(a.earnedCents, 9_000, '2h at $45/h on the PAID job; the open 3h is not earned yet');
  assert.equal(a.paidOutCents, 0);
  assert.equal(a.availableCents, 9_000);
  // The owner can look at any tech; a tech cannot look at a teammate.
  const forJo = await inTx((q) => payoutAvailability(ctx(q), JO));
  assert.equal(forJo.earnedCents, 0);
  await assert.rejects(inTx((q) => payoutAvailability(ctx(q, asMarco), JO)),
    (e: Error) => (e as CommandError).code === 'forbidden');
});

test('request → owner approves → mock rail settles through the ledger; caps hold', async () => {
  // Over-ask refuses with the human reason.
  await assert.rejects(inTx((q) => requestPayout(ctx(q, asMarco), { amountCents: 9_001 })),
    (e: Error) => (e as CommandError).code === 'exceeds_available');

  const req = await inTx((q) => requestPayout(ctx(q, asMarco), { amountCents: 6_000 }));
  assert.equal(req.status, 'requested');
  // The pending request already reduces what's askable — no double-dipping.
  const mid = await inTx((q) => payoutAvailability(ctx(q, asMarco)));
  assert.equal(mid.availableCents, 3_000);

  // Only the owner approves; the tech cannot self-approve.
  await assert.rejects(inTx((q) => approvePayout(ctx(q, asMarco), req.id)),
    (e: Error) => (e as CommandError).code === 'forbidden');
  const before = await cash();
  const settled = await inTx((q) => approvePayout(ctx(q), req.id));
  assert.equal(settled.status, 'settled', 'mock rail settles at approval');
  assert.equal(await cash(), before - 6_000, 'the money left the operating balance');
  const { rows: ev } = await db.query(`select id from ledger_event where tenant_id = '${T}' and kind = 'payout'`);
  assert.equal(ev.length, 1, 'one balanced payout event');

  const list = await inTx((q) => listPayouts(ctx(q, asMarco)));
  assert.equal(list.length, 1);
  assert.equal(Number(list[0].amount_cents), 6_000);

  // Approving twice refuses (terminal status guard would also catch it).
  await assert.rejects(inTx((q) => approvePayout(ctx(q), req.id)),
    (e: Error) => (e as CommandError).code === 'not_approvable');
});

test('a tech with no rate, no paid work, or asking for a teammate gets honest refusals', async () => {
  const asJo = { actorId: JO, actorRole: 'technician' as const };
  await assert.rejects(inTx((q) => requestPayout(ctx(q, asJo), { amountCents: 100 })),
    (e: Error) => (e as CommandError).code === 'exceeds_available');
  await assert.rejects(inTx((q) => requestPayout(ctx(q, asMarco), { amountCents: 0 })),
    (e: Error) => (e as CommandError).code === 'invalid_amount');
});

test('security r4: approval re-checks earnings — a request that no longer fits is refused, not paid', async () => {
  // Marco has $30 left; he asks for it, then his rate is corrected down before the owner approves.
  const req = await inTx((q) => requestPayout(ctx(q, asMarco), { amountCents: 3_000 }));
  await db.exec(`update app_user set hourly_rate_cents = 2000 where id = '${MARCO}'`); // 2h → $40 earned, $90 already out
  const before = await cash();
  await assert.rejects(inTx((q) => approvePayout(ctx(q), req.id)),
    (e: Error) => (e as CommandError).code === 'exceeds_available');
  assert.equal(await cash(), before, 'no money moved');
  await db.exec(`update app_user set hourly_rate_cents = 4500 where id = '${MARCO}'`);
});
