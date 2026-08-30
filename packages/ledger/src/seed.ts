/**
 * Builds the opening ledger for the demo business from the same seed data
 * the rest of the app uses (invoices, pay stubs, bills), plus a deterministic
 * run of earlier settlement history so underwriting has ≥ 90 days to look at.
 *
 * The extra history is ledger-only on purpose: the Jobs/Invoices screens are
 * windowed to recent weeks anyway, and the point of the ledger is that the
 * platform remembers every dollar even when a list view doesn't show it.
 */
import type { LedgerEvent, PaymentMethod } from './types.ts';
import { billPaid, invoiceIssued, openingBalance, paymentReceived, payrollRun } from './post.ts';
import { cashBalance } from './derive.ts';

export interface SeedInvoice {
  id: string;
  jobId: string | null;
  customerId: string;
  amount: number;
  status: string;
  issuedDate: string; // YYYY-MM-DD
  dueDate: string;
  paidVia?: string;
}
export interface SeedPayStub {
  id: string;
  technicianId: string;
  gross: number;
  taxWithheld: number;
  createdAt: string;
}
export interface SeedBill {
  id: string;
  vendor: string;
  amount: number;
  status: string;
  paidDate?: string;
}

const dayIso = (yyyyMmDd: string, hh = 12) => `${yyyyMmDd}T${String(hh).padStart(2, '0')}:00:00`;
const addDays = (yyyyMmDd: string, n: number) => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * 86_400_000);
  return t.toISOString().slice(0, 10);
};

const toMethod = (v?: string): PaymentMethod =>
  v === 'card' || v === 'ach' || v === 'check' || v === 'cash' || v === 'financing' ? v : 'cash';

/**
 * Earlier-months history: a deterministic daily stream of collected payments
 * for the ~13 weeks before the job history begins. Mirrors the beachhead
 * reality the strategy docs describe — a check-heavy mix — so the financing
 * offer visibly rewards moving volume onto verified rails.
 */
function priorHistory(today: string, fromDaysAgo: number, toDaysAgo: number, customerIds: string[]): LedgerEvent[] {
  const events: LedgerEvent[] = [];
  const MIX: PaymentMethod[] = ['card', 'check', 'ach', 'check', 'cash', 'card', 'check', 'ach', 'check', 'card'];
  const TICKETS = [145, 220, 340, 180, 165, 130, 210, 175, 155, 1850, 190, 135, 220, 2400, 160];
  let i = 0;
  for (let d = fromDaysAgo; d > toDaysAgo; d--) {
    const date = addDays(today, -d);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const perDay = 2 + (i % 2); // 2–3 collections a day, ≈ the current run-rate
    for (let k = 0; k < perDay; k++) {
      const amount = TICKETS[(i * 7 + k * 3) % TICKETS.length];
      const method = MIX[(i + k) % MIX.length];
      const customerId = customerIds[(i * 5 + k * 11) % customerIds.length];
      const invoiceId = `hist-${d}-${k}`;
      events.push(invoiceIssued(dayIso(addDays(date, -7), 9), amount, { invoiceId, customerId }, 'Invoice (history)'));
      events.push(paymentReceived(dayIso(date, 10 + k), amount, method, { invoiceId, customerId }, 'Customer payment (history)'));
      i += 1;
    }
  }
  return events;
}

export function seedLedger(input: {
  today: string;
  targetCash: number;
  invoices: SeedInvoice[];
  payStubs: SeedPayStub[];
  bills: SeedBill[];
  customerIds: string[];
  /** techs who were on payroll during the earlier history (weekly runs) */
  technicianIds?: string[];
}): LedgerEvent[] {
  const { today, invoices, payStubs, bills, customerIds } = input;
  const events: LedgerEvent[] = [];

  // 1) Earlier settlement history: days 125 → 29 before today, plus the
  //    weekly payroll that paid for it (so cash history is money in AND out).
  events.push(...priorHistory(today, 125, 28, customerIds));
  const techIds = input.technicianIds ?? Array.from(new Set(payStubs.map((p) => p.technicianId)));
  for (let d = 125; d > 28; d--) {
    const date = addDays(today, -d);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 5) continue; // Fridays
    techIds.forEach((tid, i) => {
      const gross = 1040 + (i % 3) * 160;
      events.push(payrollRun(dayIso(date, 17), tid, gross, Math.round(gross * 0.22), { payStubId: `hist-ps-${d}-${i}` }, 'Payroll (history)'));
    });
  }

  // 2) The app's own seed invoices, as issued/paid events.
  invoices.forEach((inv, i) => {
    if (inv.status === 'void' || inv.status === 'draft') return;
    events.push(invoiceIssued(dayIso(inv.issuedDate, 9), inv.amount, { invoiceId: inv.id, jobId: inv.jobId ?? undefined, customerId: inv.customerId }));
    if (inv.status === 'paid') {
      // paid somewhere between issue and due, never in the future
      let paidOn = addDays(inv.issuedDate, 2 + (i % 9));
      if (paidOn > inv.dueDate) paidOn = inv.dueDate;
      if (paidOn > today) paidOn = addDays(today, -(i % 4));
      events.push(paymentReceived(dayIso(paidOn, 14), inv.amount, toMethod(inv.paidVia), { invoiceId: inv.id, jobId: inv.jobId ?? undefined, customerId: inv.customerId }));
    }
  });

  // 3) Payroll already run, and bills already paid.
  for (const ps of payStubs) events.push(payrollRun(ps.createdAt, ps.technicianId, ps.gross, ps.taxWithheld, { payStubId: ps.id }));
  for (const b of bills) if (b.status === 'paid' && b.paidDate) events.push(billPaid(dayIso(b.paidDate, 11), b.amount, { billId: b.id }, `Paid ${b.vendor}`));

  // 4) Opening balance dated before everything, sized so today's derived cash
  //    lands on the figure the rest of the demo was tuned around.
  const drift = cashBalance(events);
  const opening = Math.round((input.targetCash - drift) * 100) / 100;
  events.unshift(openingBalance(dayIso(addDays(today, -140), 8), Math.max(0, opening)));

  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return events;
}
