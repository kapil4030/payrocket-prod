// O16 — partial payments. The money rules for paying an invoice in pieces
// and for refunding one that was paid in pieces live here, pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePayment, allocateRefund, balanceDue, depositTaxSplit } from '../src/index.ts';

test('resolvePayment: no amount → the whole remaining balance, which settles the invoice', () => {
  assert.deepEqual(resolvePayment(10_000, 0), { amountCents: 10_000, remainingAfterCents: 0, settles: true });
  assert.deepEqual(resolvePayment(10_000, 2_500), { amountCents: 7_500, remainingAfterCents: 0, settles: true });
});

test('resolvePayment: a partial amount leaves a balance and does not settle', () => {
  assert.deepEqual(resolvePayment(10_000, 0, 4_000), { amountCents: 4_000, remainingAfterCents: 6_000, settles: false });
  assert.deepEqual(resolvePayment(10_000, 4_000, 6_000), { amountCents: 6_000, remainingAfterCents: 0, settles: true });
});

test('resolvePayment: refuses overpay, zero, negative, fractional, and a closed balance', () => {
  assert.throws(() => resolvePayment(10_000, 0, 10_001), /overpay/);
  assert.throws(() => resolvePayment(10_000, 9_000, 1_001), /overpay/);
  assert.throws(() => resolvePayment(10_000, 0, 0), /invalid_amount/);
  assert.throws(() => resolvePayment(10_000, 0, -5), /invalid_amount/);
  assert.throws(() => resolvePayment(10_000, 0, 12.5), /invalid_amount/);
  assert.throws(() => resolvePayment(10_000, 10_000), /nothing_owed/);
  assert.throws(() => resolvePayment(10_000, 10_001), /paid exceeds/);
});

test('allocateRefund: a fully paid single-payment invoice refunds everything, voids nothing (old shape)', () => {
  const r = allocateRefund(11_000, 1_000, [{ id: 'p1', amountCents: 11_000 }]);
  assert.deepEqual(r.refunds, [{ id: 'p1', amountCents: 11_000, taxCents: 1_000 }]);
  assert.deepEqual(r.voided, { amountCents: 0, taxCents: 0 });
});

test('allocateRefund: a partly paid invoice refunds what was paid and voids the unpaid rest; tax sums exactly', () => {
  const r = allocateRefund(11_000, 1_000, [{ id: 'p1', amountCents: 3_333 }, { id: 'p2', amountCents: 1_111 }]);
  const refundTax = r.refunds.reduce((s, x) => s + x.taxCents, 0);
  assert.equal(r.refunds.reduce((s, x) => s + x.amountCents, 0) + r.voided.amountCents, 11_000);
  assert.equal(refundTax + r.voided.taxCents, 1_000);
  // the paid slice carries its proportional tax — the same rounding the deposit split uses
  assert.equal(refundTax, depositTaxSplit(4_444, 1_000, 11_000).depositTaxCents);
  for (const x of [...r.refunds, r.voided]) assert.ok(x.taxCents >= 0 && x.taxCents <= x.amountCents);
});

test('allocateRefund: property — any split of payments keeps every slice legal and the totals exact', () => {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  for (let i = 0; i < 500; i++) {
    const total = 1 + rnd(500_000);
    const tax = rnd(total + 1);
    const pays: { id: string; amountCents: number }[] = [];
    let left = total;
    const n = 1 + rnd(5);
    for (let k = 0; k < n && left > 0; k++) {
      const a = k === n - 1 && rnd(2) === 0 ? left : 1 + rnd(left);
      pays.push({ id: `p${k}`, amountCents: a });
      left -= a;
    }
    const r = allocateRefund(total, tax, pays);
    assert.equal(r.refunds.reduce((s, x) => s + x.amountCents, 0) + r.voided.amountCents, total);
    assert.equal(r.refunds.reduce((s, x) => s + x.taxCents, 0) + r.voided.taxCents, tax);
    for (const x of [...r.refunds, r.voided]) assert.ok(x.taxCents >= 0 && x.taxCents <= x.amountCents, JSON.stringify({ total, tax, pays, x }));
  }
});

test('allocateRefund: refuses payments that exceed the invoice, or no payments at all', () => {
  assert.throws(() => allocateRefund(1_000, 0, [{ id: 'a', amountCents: 600 }, { id: 'b', amountCents: 500 }]), /exceed/);
  assert.throws(() => allocateRefund(1_000, 0, []), /nothing to refund/);
  assert.throws(() => allocateRefund(1_000, 1_001, [{ id: 'a', amountCents: 1_000 }]), /tax/);
});

test('balanceDue: total minus settled, never negative, refuses nonsense', () => {
  assert.equal(balanceDue(10_000, 0), 10_000);
  assert.equal(balanceDue(10_000, 2_500), 7_500);
  assert.equal(balanceDue(10_000, 10_000), 0);
  assert.throws(() => balanceDue(10_000, 10_001), /paid exceeds/);
  assert.throws(() => balanceDue(10.5, 0), /integer cents/);
});

test('documentSubtotal: total minus document tax; refuses tax above the total', async () => {
  const { documentSubtotal } = await import('../src/index.ts');
  assert.equal(documentSubtotal(11_000, 1_000), 10_000);
  assert.equal(documentSubtotal(5_000, 0), 5_000);
  assert.throws(() => documentSubtotal(100, 101), /exceeds/);
});
