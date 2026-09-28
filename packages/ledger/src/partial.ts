// O16 — partial payments. An invoice can be paid in pieces; each piece is its
// own balanced payment_received event (cash +, receivables −), so the ledger
// needed no new event shape. What IS new is the arithmetic around the pieces —
// how much a payment may be, and how a refund of a piecewise-paid invoice
// splits back out — and by the playbook that arithmetic lives here, pure.
//
// Tax stays DOCUMENT-level: it was booked once when the invoice was issued and
// is never re-split per payment. Only a refund needs a slice of it (to give
// back the right share of sales tax payable), and that uses the same
// proportional rounding as the deposit split (depositTaxSplit).

import { depositTaxSplit } from './post.ts';

export class LedgerAmountError extends Error {
  code: 'invalid_amount' | 'overpay' | 'nothing_owed';
  constructor(code: LedgerAmountError['code'], message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

const isCents = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/**
 * How much this payment is. `requestedCents` omitted → the whole remaining
 * balance (the old one-shot behaviour). Refuses anything that isn't a
 * positive whole number of cents, and anything above what's still owed.
 */
export function resolvePayment(
  totalCents: number,
  paidCents: number,
  requestedCents?: number,
): { amountCents: number; remainingAfterCents: number; settles: boolean } {
  if (!isCents(totalCents) || !isCents(paidCents) || totalCents < 0 || paidCents < 0) {
    throw new Error('resolvePayment: totals must be non-negative integer cents');
  }
  if (paidCents > totalCents) throw new Error('resolvePayment: paid exceeds the invoice total');
  const remaining = totalCents - paidCents;
  if (remaining === 0) throw new LedgerAmountError('nothing_owed', 'this invoice has no balance left');
  const amount = requestedCents === undefined ? remaining : requestedCents;
  if (!isCents(amount) || amount <= 0) {
    throw new LedgerAmountError('invalid_amount', 'a payment must be a whole number of cents above zero');
  }
  if (amount > remaining) {
    throw new LedgerAmountError('overpay', `only ${remaining} cents are still owed`);
  }
  return { amountCents: amount, remainingAfterCents: remaining - amount, settles: amount === remaining };
}

/**
 * Refund of an invoice paid in one or more pieces. Every settled payment goes
 * back in full, each with its share of the document's tax; whatever was never
 * paid is voided (receivable written off, its tax share reversed) so the
 * invoice's books close to zero. Tax shares are allocated CUMULATIVELY
 * (round(cumPaid × tax / total) differences), so the pieces always sum to the
 * exact tax and no slice's tax can exceed its amount.
 */
export function allocateRefund(
  totalCents: number,
  taxCents: number,
  payments: { id: string; amountCents: number }[],
): { refunds: { id: string; amountCents: number; taxCents: number }[]; voided: { amountCents: number; taxCents: number } } {
  if (!isCents(totalCents) || !isCents(taxCents) || totalCents < 0 || taxCents < 0) {
    throw new Error('allocateRefund: totals must be non-negative integer cents');
  }
  if (taxCents > totalCents) throw new Error('allocateRefund: tax exceeds the invoice total');
  if (payments.length === 0) throw new Error('allocateRefund: nothing to refund');
  let cum = 0;
  let cumTax = 0;
  const refunds = payments.map((p) => {
    if (!isCents(p.amountCents) || p.amountCents <= 0) throw new Error('allocateRefund: payment amounts must be positive integer cents');
    cum += p.amountCents;
    if (cum > totalCents) throw new Error('allocateRefund: payments exceed the invoice total');
    const upTo = depositTaxSplit(cum, taxCents, totalCents).depositTaxCents;
    const slice = upTo - cumTax;
    cumTax = upTo;
    return { id: p.id, amountCents: p.amountCents, taxCents: slice };
  });
  return { refunds, voided: { amountCents: totalCents - cum, taxCents: taxCents - cumTax } };
}

/** What is still owed on an open invoice (display + reminders). Never
 * negative; refuses inconsistent inputs rather than hiding them. */
export function balanceDue(totalCents: number, paidCents: number): number {
  if (!isCents(totalCents) || !isCents(paidCents) || totalCents < 0 || paidCents < 0) {
    throw new Error('balanceDue: totals must be non-negative integer cents');
  }
  if (paidCents > totalCents) throw new Error('balanceDue: paid exceeds the invoice total');
  return totalCents - paidCents;
}
