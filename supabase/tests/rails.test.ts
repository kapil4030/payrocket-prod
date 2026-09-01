/**
 * Unit tests for the pure rail → ledger mapping (supabase/functions/_shared/rails.ts).
 * Runs in Node via `node --experimental-strip-types --test`; no database.
 * These assert the money shape a settled rail payment takes before it reaches
 * Postgres — the same "postings sum to zero" invariant the DB re-checks at commit.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyStripeEvent, paymentReceivedPlan } from '../functions/_shared/rails.ts';

test('paymentReceivedPlan: cash nets the fee, receivables clears in full, plan balances', () => {
  const plan = paymentReceivedPlan(10_000, 300, 'card');
  assert.equal(plan.kind, 'payment_received');
  assert.equal(plan.amountCents, 10_000);
  assert.equal(plan.method, 'card');
  const by = Object.fromEntries(plan.postings.map((p) => [p.account, p.deltaCents]));
  assert.equal(by['business:cash'], 9_700);
  assert.equal(by['business:receivables'], -10_000);
  assert.equal(by['business:expenses'], 300);
  assert.equal(plan.postings.reduce((s, p) => s + p.deltaCents, 0), 0);
});

test('paymentReceivedPlan: zero fee omits the expense posting (two postings, balanced)', () => {
  const plan = paymentReceivedPlan(5_000, 0, 'ach');
  assert.equal(plan.postings.length, 2);
  assert.equal(plan.postings.reduce((s, p) => s + p.deltaCents, 0), 0);
});

test('paymentReceivedPlan: rejects non-integer, negative, and fee-over-amount', () => {
  assert.throws(() => paymentReceivedPlan(100.5, 0, 'card'), /integer cents/);
  assert.throws(() => paymentReceivedPlan(-1, 0, 'card'), />= 0/);
  assert.throws(() => paymentReceivedPlan(100, 200, 'card'), /exceed/);
});

test('classifyStripeEvent: maps the handled events and ignores the rest', () => {
  assert.deepEqual(
    classifyStripeEvent({ type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', amount_received: 4200 } } }),
    { kind: 'payment_succeeded', railRef: 'pi_1', amountCents: 4200, feeCents: 0 },
  );
  assert.equal(classifyStripeEvent({ type: 'payment_intent.payment_failed', data: { object: { id: 'pi_2' } } }).kind, 'payment_failed');
  assert.equal(classifyStripeEvent({ type: 'transfer.paid', data: { object: { id: 'tr_1' } } }).kind, 'transfer_paid');
  assert.equal(classifyStripeEvent({ type: 'invoice.finalized', data: { object: {} } }).kind, 'ignored');
});

test('classifyStripeEvent: reads the processor fee from an expanded balance transaction', () => {
  const intent = classifyStripeEvent({
    type: 'payment_intent.succeeded',
    data: { object: { id: 'pi_3', amount: 20_000, charges: { data: [{ balance_transaction: { fee: 610 } }] } } },
  });
  assert.equal(intent.kind === 'payment_succeeded' && intent.feeCents, 610);
});
