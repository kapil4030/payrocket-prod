import type { LedgerAccount, LedgerEvent, LedgerEventKind, LedgerRefs, PaymentMethod, Posting } from './types.ts';
import { toCents } from './types.ts';

let counter = 0;
/** Deterministic-enough ids: time-ordered, unique within a session. */
export function ledgerId(prefix = 'le'): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
}

function assertBalanced(postings: Posting[], kind: LedgerEventKind) {
  const sum = postings.reduce((s, p) => s + p.deltaCents, 0);
  if (sum !== 0) throw new Error(`Unbalanced ${kind} event: postings sum to ${sum} cents`);
}

function build(
  kind: LedgerEventKind,
  at: string,
  amountDollars: number,
  memo: string,
  postings: Posting[],
  refs: LedgerRefs = {},
  method?: PaymentMethod,
): LedgerEvent {
  if (amountDollars < 0) throw new Error(`${kind}: amount must be >= 0`);
  assertBalanced(postings, kind);
  return { id: ledgerId(), kind, at, amountCents: toCents(amountDollars), memo, refs, method, postings };
}

const techCard = (id: string): LedgerAccount => `tech:${id}:card`;

/** The business starts the books with cash on hand. */
export function openingBalance(at: string, dollars: number): LedgerEvent {
  const c = toCents(dollars);
  return build('opening_balance', at, dollars, 'Opening balance', [
    { account: 'business:cash', deltaCents: c },
    { account: 'external:bank', deltaCents: -c },
  ]);
}

/** Sales-tax math (docs/19 #1) — THE one place it happens (rule 3). Items
 * are taxable unless flagged off (labor in labor-exempt states); the rate is
 * basis points (1025 = 10.25%); tax rounds half-up ON THE AGGREGATE taxable
 * base, never per line, so 3 × 33¢ at 7% taxes 99¢ once. */
export function salesTax(
  items: { qty: number; unitCents: number; taxable?: boolean }[],
  rateBps: number,
): { subtotalCents: number; taxCents: number; totalCents: number } {
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 2000) {
    throw new Error(`salesTax: rate must be integer basis points 0–2000 (got ${rateBps})`);
  }
  let subtotal = 0;
  let taxable = 0;
  for (const li of items) {
    if (!Number.isInteger(li.qty) || !Number.isInteger(li.unitCents)) {
      throw new Error('salesTax: qty and unitCents must be integers');
    }
    const line = li.qty * li.unitCents;
    subtotal += line;
    if (li.taxable !== false) taxable += line;
  }
  const taxCents = Math.round((taxable * rateBps) / 10_000);
  return { subtotalCents: subtotal, taxCents, totalCents: subtotal + taxCents };
}

/** Split a document's tax between its deposit invoice and the final bill
 * (docs/21 T1). The deposit carries its proportional slice —
 * round(deposit × tax / total) — and the final bill owes exactly the rest,
 * so each invoice's tax always fits inside its own amount and the two
 * together post the whole liability. Without this, a deposit above
 * total − tax left the final bill owing more tax than its amount, and
 * invoiceIssued rightly refused it. */
export function depositTaxSplit(
  depositCents: number, taxCents: number, totalCents: number,
): { depositTaxCents: number; remainderTaxCents: number } {
  if (!Number.isInteger(depositCents) || !Number.isInteger(taxCents) || !Number.isInteger(totalCents)) {
    throw new Error('depositTaxSplit: all inputs must be integer cents');
  }
  if (depositCents < 0 || taxCents < 0 || totalCents < 0) throw new Error('depositTaxSplit: negative input');
  if (depositCents > totalCents) throw new Error('depositTaxSplit: deposit exceeds the total');
  if (taxCents > totalCents) throw new Error('depositTaxSplit: tax exceeds the total');
  const depositTaxCents = totalCents === 0 ? 0 : Math.round((depositCents * taxCents) / totalCents);
  return { depositTaxCents, remainderTaxCents: taxCents - depositTaxCents };
}

/** An invoice goes out: revenue is earned pre-tax, a receivable is created
 * for the full amount, and collected sales tax is a LIABILITY owed onward —
 * never the business's revenue. `taxDollars` defaults to 0 (old shape). */
export function invoiceIssued(at: string, dollars: number, refs: LedgerRefs, memo = 'Invoice issued', taxDollars = 0): LedgerEvent {
  const c = toCents(dollars);
  const tax = toCents(taxDollars);
  if (tax < 0 || tax > c) throw new Error('invoiceIssued: tax must be between 0 and the total');
  const postings: Posting[] = [
    { account: 'business:receivables', deltaCents: c },
    { account: 'business:revenue', deltaCents: -(c - tax) },
  ];
  if (tax > 0) postings.push({ account: 'business:sales_tax_payable', deltaCents: -tax });
  return build('invoice_issued', at, dollars, memo, postings, refs);
}

/** A sent invoice is cancelled before collection. */
export function invoiceVoided(at: string, dollars: number, refs: LedgerRefs, memo = 'Invoice voided', taxDollars = 0): LedgerEvent {
  const c = toCents(dollars);
  const tax = toCents(taxDollars);
  if (tax < 0 || tax > c) throw new Error('invoiceVoided: tax must be between 0 and the total');
  const postings: Posting[] = [
    { account: 'business:receivables', deltaCents: -c },
    { account: 'business:revenue', deltaCents: c - tax },
  ];
  if (tax > 0) postings.push({ account: 'business:sales_tax_payable', deltaCents: tax });
  return build('invoice_voided', at, dollars, memo, postings, refs);
}

/**
 * A customer pays. Cash goes up, the receivable clears. `method` matters:
 * digital methods (card/ach/financing) are VERIFIED settlement data; check
 * and cash are recorded but weigh less in underwriting.
 */
export function paymentReceived(
  at: string,
  dollars: number,
  method: PaymentMethod,
  refs: LedgerRefs,
  memo = 'Customer payment',
): LedgerEvent {
  const c = toCents(dollars);
  return build('payment_received', at, dollars, memo, [
    { account: 'business:cash', deltaCents: c },
    { account: 'business:receivables', deltaCents: -c },
  ], refs, method);
}

/**
 * A collected payment goes back (0019). The original pair was
 * invoice_issued (receivables +, revenue -) then payment_received
 * (cash +, receivables -): net cash + / revenue -. A full refund reverses
 * that NET — cash out, revenue given back — so the books read as if the
 * sale ultimately didn't hold, while both original events stay on record.
 */
export function refundIssued(
  at: string,
  dollars: number,
  method: PaymentMethod,
  refs: LedgerRefs,
  memo = 'Refund issued',
  taxDollars = 0,
): LedgerEvent {
  const c = toCents(dollars);
  const tax = toCents(taxDollars);
  if (tax < 0 || tax > c) throw new Error('refundIssued: tax must be between 0 and the total');
  const postings: Posting[] = [
    { account: 'business:cash', deltaCents: -c },
    { account: 'business:revenue', deltaCents: c - tax },
  ];
  if (tax > 0) postings.push({ account: 'business:sales_tax_payable', deltaCents: tax });
  return build('refund_issued', at, dollars, memo, postings, refs, method);
}

/**
 * Part of an OPEN balance is written off by the owner (a discount after the
 * fact, goodwill, a customer who short-paid). Same shape as a void, scoped to
 * the amount: the receivable shrinks, and revenue and its share of sales tax
 * come back — the business never earned that part. Tax share comes from
 * taxSlice so repeated write-offs never drift from the document's tax.
 */
export function invoiceAdjusted(at: string, dollars: number, refs: LedgerRefs, memo = 'Balance adjusted', taxDollars = 0): LedgerEvent {
  const c = toCents(dollars);
  const tax = toCents(taxDollars);
  if (tax < 0 || tax > c) throw new Error('invoiceAdjusted: tax must be between 0 and the amount');
  const postings: Posting[] = [
    { account: 'business:receivables', deltaCents: -c },
    { account: 'business:revenue', deltaCents: c - tax },
  ];
  if (tax > 0) postings.push({ account: 'business:sales_tax_payable', deltaCents: tax });
  return build('invoice_adjusted', at, dollars, memo, postings, refs);
}

/**
 * A payment that was recorded but never really arrived — a bounced check,
 * cash entered twice, the wrong invoice. The exact inverse of
 * paymentReceived: cash back down, the receivable reopens. Revenue and tax are
 * untouched (the sale still happened; the customer still owes).
 */
export function paymentReversed(at: string, dollars: number, method: PaymentMethod, refs: LedgerRefs, memo = 'Payment reversed'): LedgerEvent {
  const c = toCents(dollars);
  return build('payment_reversed', at, dollars, memo, [
    { account: 'business:cash', deltaCents: -c },
    { account: 'business:receivables', deltaCents: c },
  ], refs, method);
}

/**
 * A technician cashes out earned pay. Instant-to-card credits their Payrocket
 * card (an internal move); standard/instant-to-bank sends it outside. An
 * instant-to-bank fee is deducted from the tech's gross by default.
 */
export function payout(
  at: string,
  technicianId: string,
  netDollars: number,
  destination: 'card' | 'bank',
  feeDollars = 0,
  refs: LedgerRefs = {},
  memo = 'Technician payout',
  /** who eats an instant-transfer fee: the tech (deducted from their pay, the
   * platform collects it) or the business (an expense). */
  feePaidBy: 'technician' | 'business' = 'technician',
): LedgerEvent {
  const net = toCents(netDollars);
  const fee = toCents(feeDollars);
  const postings: Posting[] = [
    { account: 'business:cash', deltaCents: -(net + fee) },
    { account: destination === 'card' ? techCard(technicianId) : 'external:bank', deltaCents: net },
  ];
  if (fee > 0) postings.push({ account: feePaidBy === 'business' ? 'business:expenses' : 'external:bank', deltaCents: fee });
  return build('payout', at, netDollars, memo, postings, { ...refs, technicianId });
}

/** One technician's line of a payroll run: gross wages, withholding, net paid. */
export function payrollRun(
  at: string,
  technicianId: string,
  grossDollars: number,
  taxWithheldDollars: number,
  refs: LedgerRefs = {},
  memo = 'Payroll',
): LedgerEvent {
  const gross = toCents(grossDollars);
  const tax = toCents(taxWithheldDollars);
  const net = gross - tax;
  // gross = net (leaves as cash) + tax (held as a liability until remitted);
  // tax_withheld carries a negative balance while the business owes it.
  const postings: Posting[] = [
    { account: 'business:payroll_expense', deltaCents: gross },
    { account: 'business:cash', deltaCents: -net },
  ];
  if (tax > 0) postings.push({ account: 'business:tax_withheld', deltaCents: -tax });
  return build('payroll_run', at, grossDollars, memo, postings, { ...refs, technicianId });
}

/** The business pays one of its own bills. */
export function billPaid(at: string, dollars: number, refs: LedgerRefs, memo = 'Bill paid'): LedgerEvent {
  const c = toCents(dollars);
  return build('bill_paid', at, dollars, memo, [
    { account: 'business:cash', deltaCents: -c },
    { account: 'business:expenses', deltaCents: c },
  ], refs);
}

/** A technician logs a purchase on their Payrocket card. */
export function expenseLogged(at: string, technicianId: string, dollars: number, refs: LedgerRefs = {}, memo = 'Expense'): LedgerEvent {
  const c = toCents(dollars);
  return build('expense_logged', at, dollars, memo, [
    { account: techCard(technicianId), deltaCents: -c },
    { account: 'business:expenses', deltaCents: c },
  ], { ...refs, technicianId });
}

/** A working-capital advance lands in the business account. */
export function financingDraw(at: string, dollars: number, refs: LedgerRefs, memo = 'Working-capital advance', feeDollars = 0): LedgerEvent {
  const c = toCents(dollars);
  const fee = toCents(feeDollars);
  // The flat fee is owed from day one: it sits in the liability alongside the
  // principal and is expensed now, so "outstanding" is the real payoff figure.
  const postings: Posting[] = [
    { account: 'business:cash', deltaCents: c },
    { account: 'business:financing_liability', deltaCents: -(c + fee) },
  ];
  if (fee > 0) postings.push({ account: 'business:expenses', deltaCents: fee });
  return build('financing_draw', at, dollars, memo, postings, refs);
}

/** A remittance against an outstanding advance (principal + fee together). */
export function financingRemittance(
  at: string,
  principalDollars: number,
  feeDollars: number,
  refs: LedgerRefs,
  memo = 'Advance remittance',
): LedgerEvent {
  const p = toCents(principalDollars);
  const f = toCents(feeDollars);
  const postings: Posting[] = [
    { account: 'business:cash', deltaCents: -(p + f) },
    { account: 'business:financing_liability', deltaCents: p },
  ];
  if (f > 0) postings.push({ account: 'business:expenses', deltaCents: f });
  return build('financing_remittance', at, principalDollars + feeDollars, memo, postings, refs);
}
