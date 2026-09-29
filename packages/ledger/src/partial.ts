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
  code: 'invalid_amount' | 'overpay' | 'nothing_owed' | 'over_refund';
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
 * The sales-tax share of one reversal (refund, write-off, void of the rest)
 * of a document with `taxCents` on `totalCents`, given how much of the
 * document was already reversed. Cumulative — round(after × tax / total) −
 * round(before × tax / total) — so any sequence of reversals sums to exactly
 * the document's tax and no slice exceeds its own amount.
 */
export function taxSlice(totalCents: number, taxCents: number, reversedBeforeCents: number, amountCents: number): number {
  if (![totalCents, taxCents, reversedBeforeCents, amountCents].every(isCents) || totalCents < 0 || taxCents < 0 || reversedBeforeCents < 0) {
    throw new Error('taxSlice: inputs must be non-negative integer cents');
  }
  if (amountCents <= 0) throw new Error('taxSlice: amount must be positive');
  if (taxCents > totalCents) throw new Error('taxSlice: tax exceeds the invoice total');
  if (reversedBeforeCents + amountCents > totalCents) throw new Error('taxSlice: reversal would run past the invoice total');
  const at = (n: number) => depositTaxSplit(n, taxCents, totalCents).depositTaxCents;
  return at(reversedBeforeCents + amountCents) - at(reversedBeforeCents);
}

/**
 * Full refund. Every piece still refundable goes back in full, each with its
 * share of the document's tax; whatever was never paid is voided (receivable
 * written off, its tax share reversed) so the invoice's books close to zero.
 * `reversedBeforeCents` = what earlier partial refunds and write-offs already
 * reversed, so this picks up exactly where they left off.
 */
export function allocateRefund(
  totalCents: number,
  taxCents: number,
  payments: { id: string; amountCents: number }[],
  reversedBeforeCents = 0,
): { refunds: { id: string; amountCents: number; taxCents: number }[]; voided: { amountCents: number; taxCents: number } } {
  if (!isCents(totalCents) || !isCents(taxCents) || totalCents < 0 || taxCents < 0) {
    throw new Error('allocateRefund: totals must be non-negative integer cents');
  }
  if (!isCents(reversedBeforeCents) || reversedBeforeCents < 0 || reversedBeforeCents > totalCents) {
    throw new Error('allocateRefund: prior reversals must be integer cents within the total');
  }
  if (taxCents > totalCents) throw new Error('allocateRefund: tax exceeds the invoice total');
  if (payments.length === 0) throw new Error('allocateRefund: nothing to refund');
  let cum = reversedBeforeCents;
  const refunds = payments.map((p) => {
    if (!isCents(p.amountCents) || p.amountCents <= 0) throw new Error('allocateRefund: payment amounts must be positive integer cents');
    if (cum + p.amountCents > totalCents) throw new Error('allocateRefund: payments exceed the invoice total');
    const slice = taxSlice(totalCents, taxCents, cum, p.amountCents);
    cum += p.amountCents;
    return { id: p.id, amountCents: p.amountCents, taxCents: slice };
  });
  const voidCents = totalCents - cum;
  return { refunds, voided: { amountCents: voidCents, taxCents: voidCents > 0 ? taxSlice(totalCents, taxCents, cum, voidCents) : 0 } };
}

/**
 * Partial refund of a paid invoice: `amountCents` back to the customer,
 * taken from the NEWEST payment first, each piece capped at what's still
 * refundable on that payment, each with its cumulative tax slice. Refuses a
 * refund larger than everything still refundable (over_refund).
 */
export function allocatePartialRefund(
  totalCents: number,
  taxCents: number,
  reversedBeforeCents: number,
  refundableNewestFirst: { id: string; refundableCents: number }[],
  amountCents: number,
): { id: string; amountCents: number; taxCents: number }[] {
  if (!isCents(amountCents) || amountCents <= 0) {
    throw new LedgerAmountError('invalid_amount', 'a refund must be a whole number of cents above zero');
  }
  const available = refundableNewestFirst.reduce((s, p) => s + p.refundableCents, 0);
  if (amountCents > available) {
    throw new LedgerAmountError('over_refund', `only ${available} cents can still be refunded`);
  }
  let left = amountCents;
  let cum = reversedBeforeCents;
  const out: { id: string; amountCents: number; taxCents: number }[] = [];
  for (const p of refundableNewestFirst) {
    if (left === 0) break;
    const take = Math.min(left, p.refundableCents);
    if (take <= 0) continue;
    out.push({ id: p.id, amountCents: take, taxCents: taxSlice(totalCents, taxCents, cum, take) });
    cum += take;
    left -= take;
  }
  return out;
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

/** A document's pre-tax subtotal from its stored total and tax (display on /s
 * and receipts) — so no screen subtracts money itself. */
export function documentSubtotal(totalCents: number, taxCents: number): number {
  if (!isCents(totalCents) || !isCents(taxCents) || taxCents < 0) throw new Error('documentSubtotal: integer cents, tax ≥ 0');
  if (taxCents > Math.max(totalCents, 0)) throw new Error('documentSubtotal: tax exceeds the total');
  return totalCents - taxCents;
}
