import type { LedgerAccount, LedgerEvent, PaymentMethod } from './types.ts';
import { fromCents } from './types.ts';

/** Balance of one account, in dollars, as of the whole event list. */
export function balance(events: LedgerEvent[], account: LedgerAccount): number {
  let cents = 0;
  for (const e of events) for (const p of e.postings) if (p.account === account) cents += p.deltaCents;
  return fromCents(cents);
}

/** Every account's balance in dollars. */
export function balances(events: LedgerEvent[]): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const e of events) for (const p of e.postings) acc[p.account] = (acc[p.account] ?? 0) + p.deltaCents;
  const out: Record<string, number> = {};
  for (const k of Object.keys(acc)) out[k] = fromCents(acc[k]);
  return out;
}

/** The business's operating cash — the number every screen used to fake. */
export const cashBalance = (events: LedgerEvent[]) => balance(events, 'business:cash');
export const receivables = (events: LedgerEvent[]) => balance(events, 'business:receivables');
export const outstandingFinancing = (events: LedgerEvent[]) => -balance(events, 'business:financing_liability');
export const techCardBalance = (events: LedgerEvent[], technicianId: string) =>
  balance(events, `tech:${technicianId}:card`);

const dayMs = 86_400_000;
const ms = (iso: string) => new Date(iso).getTime();

export interface Window {
  /** inclusive, ISO date or timestamp */
  from: string;
  /** exclusive */
  to: string;
}

export function windowEndingAt(toIso: string, days: number): Window {
  const to = ms(toIso);
  return { from: new Date(to - days * dayMs).toISOString(), to: new Date(to).toISOString() };
}

export function inWindow(e: LedgerEvent, w: Window): boolean {
  const t = ms(e.at);
  return t >= ms(w.from) && t < ms(w.to);
}

export interface GpvBreakdown {
  total: number;
  byMethod: Record<PaymentMethod, number>;
  /** share of total that settled through rails Payrocket can verify (card/ach/financing) */
  digitalShare: number;
  paymentCount: number;
  distinctCustomers: number;
  /** largest single customer's share of total — concentration risk */
  topCustomerShare: number;
}

/** Gross payment volume actually collected in a window, by rail. */
export function gpv(events: LedgerEvent[], w: Window): GpvBreakdown {
  const byMethod: Record<PaymentMethod, number> = { card: 0, ach: 0, check: 0, cash: 0, financing: 0 };
  const byCustomer: Record<string, number> = {};
  let total = 0;
  let count = 0;
  for (const e of events) {
    if (e.kind !== 'payment_received' || !inWindow(e, w)) continue;
    const d = fromCents(e.amountCents);
    total += d;
    count += 1;
    byMethod[e.method ?? 'cash'] += d;
    const c = e.refs.customerId ?? 'unknown';
    byCustomer[c] = (byCustomer[c] ?? 0) + d;
  }
  const digital = byMethod.card + byMethod.ach + byMethod.financing;
  const top = Object.values(byCustomer).reduce((m, v) => Math.max(m, v), 0);
  return {
    total: round2(total),
    byMethod,
    digitalShare: total > 0 ? digital / total : 0,
    paymentCount: count,
    distinctCustomers: Object.keys(byCustomer).length,
    topCustomerShare: total > 0 ? top / total : 0,
  };
}

/** Days between the earliest payment on record and `asOf` — how much history underwriting has to work with. */
export function historyDays(events: LedgerEvent[], asOf: string): number {
  let earliest = Infinity;
  for (const e of events) if (e.kind === 'payment_received') earliest = Math.min(earliest, ms(e.at));
  if (!isFinite(earliest)) return 0;
  return Math.max(0, Math.floor((ms(asOf) - earliest) / dayMs));
}

/** Net cash movement in a window (what came in minus what went out). */
export function netCashFlow(events: LedgerEvent[], w: Window): number {
  let cents = 0;
  for (const e of events) {
    if (!inWindow(e, w)) continue;
    for (const p of e.postings) if (p.account === 'business:cash') cents += p.deltaCents;
  }
  return fromCents(cents);
}

/** Cash-affecting events, newest first — the statement view. */
export function statement(events: LedgerEvent[], account: LedgerAccount = 'business:cash') {
  return events
    .filter((e) => e.postings.some((p) => p.account === account))
    .map((e) => ({
      event: e,
      delta: fromCents(e.postings.filter((p) => p.account === account).reduce((s, p) => s + p.deltaCents, 0)),
    }))
    .sort((a, b) => ms(b.event.at) - ms(a.event.at));
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
