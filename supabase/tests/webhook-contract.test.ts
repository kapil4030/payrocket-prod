/**
 * Contract test for the stripe-webhook money path, end to end against the REAL
 * schema (supabase/migrations/0001_init.sql on PGlite) — one level above the raw
 * constraint checks in invariants.test.ts.
 *
 * It wires the pure rail→ledger mapping (`paymentReceivedPlan`, _shared/rails.ts)
 * through the exact transaction the webhook runs on `payment_intent.succeeded`,
 * and asserts:
 *   1. a settled card payment books balanced postings, clears the receivable,
 *      nets the fee into cash, and flips the invoice to paid;
 *   2. a REPLAY of the same Stripe event (same `stripe:{event.id}` idempotency
 *      key, same `pi` rail_ref) is a genuine no-op — balances unchanged, no
 *      second ledger event, no double-paid invoice.
 *
 * This is the "idempotency / contract" row of CLAUDE.md's test strategy for the
 * first webhook, proven on the database rather than mocked.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import { paymentReceivedPlan } from '../functions/_shared/rails.ts';

// Every migration: the settle path reads 0029/0031 state (partial payments, write-offs).
const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const T = newId();
const OWNER = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function cash(): Promise<number> {
  const r = await db.query<{ balance_cents: string | number }>(
    `select balance_cents from balances where tenant_id = $1 and account = 'business:cash'`, [T]);
  return Number(r.rows[0]?.balance_cents ?? 0);
}
async function receivables(): Promise<number> {
  const r = await db.query<{ balance_cents: string | number }>(
    `select balance_cents from balances where tenant_id = $1 and account = 'business:receivables'`, [T]);
  return Number(r.rows[0]?.balance_cents ?? 0);
}
async function count(table: string, where: string): Promise<number> {
  const r = await db.query<{ n: string | number }>(`select count(*)::int as n from ${table} where ${where}`);
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * The exact transaction stripe-webhook runs for `payment_intent.succeeded`,
 * translated to PGlite SQL. Returns true if it booked, false if it short-circuited
 * (idempotent replay), mirroring the handler's `if (status === 'succeeded') return`.
 */
async function applyPaymentSucceeded(args: {
  eventId: string; railRef: string; amountCents: number; feeCents: number;
}): Promise<boolean> {
  let booked = false;
  await db.exec('begin');
  try {
    const rows = (await db.query<{ id: string; invoice_id: string; method: string; status: string }>(
      `select id, invoice_id, method, status from payment where rail = 'stripe' and rail_ref = $1 limit 1`,
      [args.railRef],
    )).rows;
    if (rows.length && rows[0].status !== 'succeeded') {
      const p = rows[0];
      const plan = paymentReceivedPlan(args.amountCents, args.feeCents, p.method as 'card');
      const eventRowId = newId();
      await db.query(
        `insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, method, refs, idempotency_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [eventRowId, T, plan.kind, NOW, plan.amountCents, plan.memo, plan.method,
         JSON.stringify({ invoiceId: p.invoice_id, paymentId: p.id }), `stripe:${args.eventId}`],
      );
      let seq = 0;
      for (const post of plan.postings) {
        await db.query(
          `insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values ($1,$2,$3,$4,$5,$6)`,
          [newId(), T, eventRowId, post.account, post.deltaCents, seq++],
        );
      }
      await db.query(`update payment set status = 'succeeded', ledger_event_id = $1, settled_at = $2 where id = $3`,
        [eventRowId, NOW, p.id]);
      await db.query(`update invoice set status = 'paid', paid_via = $1, paid_at = $2 where tenant_id = $3 and id = $4`,
        [p.method, NOW, T, p.invoice_id]);
      booked = true;
    }
    await db.exec('commit');
  } catch (e) {
    await db.exec('rollback').catch(() => {});
    throw e;
  }
  return booked;
}

test('webhook contract: a settled card payment books balanced, clears the receivable, pays the invoice', async () => {
  const inv = newId();
  const pay = newId();
  const pi = 'pi_contract_01';
  // Open receivable: an issued invoice for $145.00 and its ledger event.
  await db.exec(`
    insert into invoice (id, tenant_id, customer_id, title, amount_cents, status, issued_on, due_on)
      values ('${inv}', '${T}', '${CUST}', 'AC tune-up', 14500, 'sent', '2026-08-20', '2026-08-30');`);
  const issueEv = newId();
  await db.exec(`
    begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
      values ('${issueEv}', '${T}', 'invoice_issued', '${NOW}', 14500, 'AC tune-up', '{"invoiceId":"${inv}"}', 'inv:${inv}');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T}', '${issueEv}', 'business:receivables', 14500, 0),
      ('${newId()}', '${T}', '${issueEv}', 'business:revenue', -14500, 1);
    commit;`);
  // A pending Stripe payment intent recorded when the customer paid in the app.
  await db.exec(`
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, verified)
      values ('${pay}', '${T}', '${inv}', '${CUST}', 'card', 14500, 450, 'pending', 'stripe', '${pi}', true);`);

  const beforeCash = await cash();
  assert.equal(await receivables(), 14500, 'receivable open before payment');

  const booked = await applyPaymentSucceeded({ eventId: 'evt_contract_01', railRef: pi, amountCents: 14500, feeCents: 450 });
  assert.equal(booked, true, 'first delivery books');

  assert.equal(await cash(), beforeCash + 14500 - 450, 'cash rose by net of fee');
  assert.equal(await receivables(), 0, 'receivable cleared in full');
  assert.equal(await count('invoice', `id = '${inv}' and status = 'paid'`), 1, 'invoice marked paid');
  assert.equal(await count('payment', `id = '${pay}' and status = 'succeeded'`), 1, 'payment succeeded');
  assert.equal(await count('ledger_event', `idempotency_key = 'stripe:evt_contract_01'`), 1, 'one payment_received event');
});

test('webhook contract: replaying the same event is a balance-preserving no-op', async () => {
  const cashAfterFirst = await cash();
  const rcvAfterFirst = await receivables();

  const bookedAgain = await applyPaymentSucceeded({ eventId: 'evt_contract_01', railRef: 'pi_contract_01', amountCents: 14500, feeCents: 450 });
  assert.equal(bookedAgain, false, 'replay short-circuits on status=succeeded');

  assert.equal(await cash(), cashAfterFirst, 'cash unchanged by replay');
  assert.equal(await receivables(), rcvAfterFirst, 'receivable unchanged by replay');
  assert.equal(await count('ledger_event', `idempotency_key = 'stripe:evt_contract_01'`), 1, 'still exactly one ledger event');
});

test('webhook contract: even if the guard were bypassed, the DB refuses a duplicate idempotency key', async () => {
  // Belt and suspenders: the unique (tenant_id, idempotency_key) index (invariant 8)
  // makes a second insert of the same event impossible regardless of app logic.
  await assert.rejects(
    db.query(
      `insert into ledger_event (id, tenant_id, kind, at, amount_cents, idempotency_key)
       values ($1, $2, 'payment_received', $3, 14050, 'stripe:evt_contract_01')`,
      [newId(), T, NOW],
    ),
    /idempotency_key/,
  );
  await db.exec('rollback').catch(() => {});
});

test('webhook contract (docs/17 P0-2): a stray settle on an already-PAID invoice is stamped failed, never booked', async () => {
  const { settleStripePayment } = await import('../functions/_shared/rail-events.ts');
  // Fresh invoice, paid by CHECK at the counter first.
  const inv2 = newId(); const pay2 = newId();
  await db.exec(`
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, paid_via, paid_at)
      values ('${inv2}', '${T}', '${CUST}', 'Paid twice?', '[]'::jsonb, 12000, 'paid', 'check', now());
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, verified)
      values ('${pay2}', '${T}', '${inv2}', '${CUST}', 'card', 12000, 0, 'pending', 'stripe', 'pi_stray_1', true);
  `);
  const before = await count('ledger_event', `1=1`);
  const out = await db.transaction(async (tx) =>
    settleStripePayment({ query: (t: string, p?: unknown[]) => (tx as unknown as { query: (t: string, p?: unknown[]) => Promise<{ rows: never[] }> }).query(t, p) }, 'pi_stray_1', 12000, 350, 'evt_stray_1'));
  assert.equal(out, null, 'stray settle refuses');
  assert.equal(await count('ledger_event', `1=1`), before, 'no money booked');
  assert.equal(await count('payment', `id = '${pay2}' and status = 'failed'`), 1, 'stray payment stamped failed');
  assert.equal(await count('invoice', `id = '${inv2}' and paid_via = 'check'`), 1, 'the check payment stands');
});

test('webhook contract: a real settle flips the JOB to paid too, and the fee lands in expenses', async () => {
  const { settleStripePayment } = await import('../functions/_shared/rail-events.ts');
  const job3 = newId(); const inv3 = newId(); const pay3 = newId();
  await db.exec(`
    insert into job (id, tenant_id, customer_id, title, trade, status, date)
      values ('${job3}', '${T}', '${CUST}', 'Fee job', 'HVAC', 'invoiced', '2026-09-01');
    insert into invoice (id, tenant_id, customer_id, job_id, title, line_items, amount_cents, status)
      values ('${inv3}', '${T}', '${CUST}', '${job3}', 'Fee job', '[]'::jsonb, 20000, 'sent');
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, verified)
      values ('${pay3}', '${T}', '${inv3}', '${CUST}', 'card', 20000, 0, 'pending', 'stripe', 'pi_fee_1', true);
  `);
  const inTxQ = <R>(fn: (q: { query: (t: string, p?: unknown[]) => Promise<{ rows: never[] }> }) => Promise<R>) =>
    db.transaction(async (tx) => fn(tx as unknown as { query: (t: string, p?: unknown[]) => Promise<{ rows: never[] }> }));
  const out = await inTxQ((q) => settleStripePayment(q, 'pi_fee_1', 20000, 610, 'evt_fee_1'));
  assert.equal(out?.amountCents, 20000);
  assert.equal(await count('job', `id = '${job3}' and status = 'paid'`), 1, 'job flipped to paid (the webhook path used to skip this)');
  const { rows: fee } = await db.query<{ v: string }>(
    `select coalesce(sum(delta_cents), 0)::text as v from ledger_posting where account = 'business:expenses' and tenant_id = '${T}'
       and event_id in (select id from ledger_event where idempotency_key = 'stripe:evt_fee_1')`);
  assert.equal(Number(fee[0].v), 610, 'processor fee posted to expenses');
  // Replay: same event id again is a no-op.
  const again = await inTxQ((q) => settleStripePayment(q, 'pi_fee_1', 20000, 610, 'evt_fee_1'));
  assert.equal(again, null);
});
