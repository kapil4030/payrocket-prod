/**
 * Payrocket ledger — the single source of truth for money.
 *
 * Every dollar that moves is an immutable LedgerEvent made of balanced
 * postings (the deltas across accounts sum to zero). Balances, GPV, aging and
 * the financing offer are all DERIVED from the event list — nothing in the app
 * is allowed to hold a mutable "cash balance" number any more.
 *
 * Amounts are integer cents. The rest of the app speaks dollars; convert at
 * the edge with `toCents` / `fromCents` — never do float math on money here.
 *
 * Pure TypeScript: no React, no app imports. Unit-tested in tests/ledger.test.ts.
 * Postgres mirror: supabase/migrations/0001_init.sql (ledger_event, ledger_posting).
 */

/** Named accounts. Technician-scoped accounts are templated on the tech id. */
export type LedgerAccount =
  | 'business:cash' // the business's operating balance (a Payrocket deposit account, eventually)
  | 'business:receivables' // invoices issued, not yet collected
  | 'business:revenue' // earned revenue (credit side of an issued invoice)
  | 'business:expenses' // bills, technician expenses, fees
  | 'business:payroll_expense' // gross wages
  | 'business:tax_withheld' // W-2 withholding held for remittance
  | 'business:sales_tax_payable' // sales tax collected from customers, owed to the state (docs/19 #1)
  | 'business:financing_liability' // a working-capital advance outstanding
  | 'external:customer' // counterparty: money arriving from customers
  | 'external:bank' // counterparty: an outside bank account (payout destination)
  | 'external:vendor' // counterparty: bills paid to vendors
  | 'external:lender' // counterparty: the financing partner
  | 'external:tax_authority'
  | `tech:${string}:card` // a technician's Payrocket card balance
  | `tech:${string}:payable`; // wages earned by a technician, not yet paid out

export type PaymentMethod = 'card' | 'ach' | 'check' | 'cash' | 'financing';

export type LedgerEventKind =
  | 'opening_balance'
  | 'invoice_issued'
  | 'invoice_voided'
  | 'payment_received'
  | 'refund_issued'
  | 'invoice_adjusted' // part of an open balance written off (discount, goodwill, short-pay)
  | 'payment_reversed' // a recorded payment undone (bounced check, entered in error)
  | 'payout' // technician cash-out (instant to card, or standard to bank)
  | 'payroll_run'
  | 'bill_paid'
  | 'expense_logged'
  | 'financing_draw'
  | 'financing_remittance';

export interface Posting {
  account: LedgerAccount;
  /** Positive = balance goes up, negative = balance goes down. Cents. */
  deltaCents: number;
}

/** Ids of the domain rows an event is about. Mirrors `ledger_event.refs` jsonb in Postgres. */
export interface LedgerRefs {
  invoiceId?: string;
  /** the estimate an invoice was converted from, when there was one */
  estimateId?: string;
  jobId?: string;
  customerId?: string;
  technicianId?: string;
  /** the rail attempt (`payment` row) that produced a payment_received */
  paymentId?: string;
  /** the `payout` row that produced a payout event */
  payoutId?: string;
  billId?: string;
  payStubId?: string;
  advanceId?: string;
}

export interface LedgerEvent {
  id: string;
  kind: LedgerEventKind;
  /** ISO timestamp (via nowIso() in the app; anything parseable in tests). */
  at: string;
  /** Headline amount of the event, cents, always >= 0. */
  amountCents: number;
  memo: string;
  method?: PaymentMethod;
  refs: LedgerRefs;
  postings: Posting[];
}

export const toCents = (dollars: number): number => Math.round(dollars * 100);
export const fromCents = (cents: number): number => cents / 100;
