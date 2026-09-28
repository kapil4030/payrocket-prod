// Manual adjustments (Kapil, Sep 28): partial refunds, balance write-offs and
// reversing a payment recorded in error. Pure money rules, test-first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateRefund, allocatePartialRefund, invoiceAdjusted, invoiceIssued, paymentReceived, paymentReversed,
  refundIssued, taxSlice,
} from '../src/index.ts';
import type { LedgerEvent } from '../src/index.ts';

const AT = '2026-09-28T12:00:00.000Z';
const net = (evs: LedgerEvent[], account: string) =>
  evs.flatMap((e) => e.postings).filter((p) => p.account === account).reduce((s, p) => s + p.deltaCents, 0);

test('taxSlice: cumulative proportional slices sum to exactly the document tax, each within its amount', () => {
  // $110 invoice with $10 tax, reversed in three uneven pieces
  const a = taxSlice(11_000, 1_000, 0, 3_333);
  const b = taxSlice(11_000, 1_000, 3_333, 1_111);
  const c = taxSlice(11_000, 1_000, 4_444, 6_556);
  assert.equal(a + b + c, 1_000);
  assert.ok(a <= 3_333 && b <= 1_111 && c <= 6_556);
  assert.throws(() => taxSlice(11_000, 1_000, 10_000, 1_001), /past the invoice/);
  assert.throws(() => taxSlice(11_000, 1_000, 0, 0), /positive/);
});

test('allocatePartialRefund: newest payment first, each piece capped at what is left on it; refuses over-refund', () => {
  const pieces = allocatePartialRefund(10_000, 0, 0, [
    { id: 'newest', refundableCents: 3_000 }, { id: 'older', refundableCents: 7_000 },
  ], 4_500);
  assert.deepEqual(pieces.map((p) => [p.id, p.amountCents]), [['newest', 3_000], ['older', 1_500]]);
  assert.throws(() => allocatePartialRefund(10_000, 0, 0, [{ id: 'x', refundableCents: 2_000 }], 2_001), /over_refund/);
  assert.throws(() => allocatePartialRefund(10_000, 0, 0, [{ id: 'x', refundableCents: 2_000 }], 0), /invalid_amount/);
});

test('a partial refund, then the full refund of the rest: tax payable and revenue come back exactly', () => {
  const T = 11_000; const X = 1_000;
  const evs: LedgerEvent[] = [
    invoiceIssued(AT, T / 100, { invoiceId: 'i' }, 'issued', X / 100),
    paymentReceived(AT, T / 100, 'check', { invoiceId: 'i', paymentId: 'p' }),
  ];
  const part = allocatePartialRefund(T, X, 0, [{ id: 'p', refundableCents: T }], 2_500);
  for (const r of part) evs.push(refundIssued(AT, r.amountCents / 100, 'check', { invoiceId: 'i' }, 'part', r.taxCents / 100));
  const rest = allocateRefund(T, X, [{ id: 'p', amountCents: T - 2_500 }], 2_500);
  for (const r of rest.refunds) evs.push(refundIssued(AT, r.amountCents / 100, 'check', { invoiceId: 'i' }, 'rest', r.taxCents / 100));
  assert.equal(rest.voided.amountCents, 0);
  for (const acct of ['business:cash', 'business:receivables', 'business:revenue', 'business:sales_tax_payable']) {
    assert.equal(net(evs, acct), 0, acct);
  }
});

test('invoiceAdjusted: a write-off reduces receivable, revenue and tax together (balanced); paymentReversed reopens the receivable', () => {
  const adj = invoiceAdjusted(AT, 5, { invoiceId: 'i' }, 'Goodwill', 0.45);
  assert.deepEqual(adj.postings.map((p) => [p.account, p.deltaCents]).sort(), [
    ['business:receivables', -500], ['business:revenue', 455], ['business:sales_tax_payable', 45],
  ].sort());
  assert.equal(adj.kind, 'invoice_adjusted');
  assert.throws(() => invoiceAdjusted(AT, 5, {}, 'x', 6), /tax/);

  const rev = paymentReversed(AT, 40, 'check', { invoiceId: 'i', paymentId: 'p' }, 'Check bounced');
  assert.equal(rev.kind, 'payment_reversed');
  assert.deepEqual(rev.postings.map((p) => [p.account, p.deltaCents]), [['business:cash', -4_000], ['business:receivables', 4_000]]);
  // received then reversed nets to nothing on both accounts
  const pr = paymentReceived(AT, 40, 'check', {});
  assert.equal(net([pr, rev], 'business:cash'), 0);
  assert.equal(net([pr, rev], 'business:receivables'), 0);
});

test('allocateRefund with prior reversals: the full refund picks up exactly where partial refunds and write-offs left off', () => {
  // $100 + $10 tax; $5 written off, $105 paid in one piece, $20 already refunded → refund the remaining $85
  const T = 11_000; const X = 1_000;
  const before = 500 + 2_000;
  const r = allocateRefund(T, X, [{ id: 'p', amountCents: 8_500 }], before);
  const priorTax = taxSlice(T, X, 0, 500) + taxSlice(T, X, 500, 2_000);
  assert.equal(r.refunds[0].taxCents + priorTax, X);
  assert.deepEqual(r.voided, { amountCents: 0, taxCents: 0 });
});
