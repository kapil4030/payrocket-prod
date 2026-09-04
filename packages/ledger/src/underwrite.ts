/**
 * Revenue-based financing offer, computed from the business's OWN verified
 * settlement history in the ledger. This is the thing the PRD says nobody
 * below enterprise can do — and the thing v1 mocked with a hardcoded
 * "pre-approved" alert.
 *
 * It is deliberately simple and fully explained: every input that moved the
 * number is returned as a human-readable reason, because the owner-facing
 * promise is "the forecast explains itself", and because a design partner
 * needs to be able to argue with it.
 *
 * NOT a real credit model. The shape (trailing verified GPV × advance rate ×
 * quality multipliers, repaid as a share of daily settlements) mirrors how
 * Stripe Capital / Parafin / Jobber Capital actually structure offers.
 */
import type { LedgerEvent } from './types.ts';
import { gpv, historyDays, outstandingFinancing, round2, windowEndingAt } from './derive.ts';

export interface FinancingOffer {
  eligible: boolean;
  /** dollars the business can draw right now (0 if ineligible) */
  amount: number;
  /** total repayment = amount × factorRate */
  factorRate: number;
  /** fixed fee in dollars (amount × (factorRate − 1)) */
  fee: number;
  /** share of each day's collected payments swept toward repayment */
  remittanceRate: number;
  /** expected days to repay at the trailing collection pace */
  estimatedDaysToRepay: number;
  /** what the model saw */
  inputs: {
    trailing90Gpv: number;
    trailing30Gpv: number;
    priorPeriodGpv: number;
    digitalShare: number;
    distinctCustomers: number;
    topCustomerShare: number;
    historyDays: number;
    outstanding: number;
  };
  /** plain-English reasons, best first */
  reasons: string[];
}

export const UNDERWRITING = {
  minHistoryDays: 60,
  minTrailing90Gpv: 10_000,
  /** base advance = this × trailing-90 GPV (≈ 1 month of collections) */
  baseAdvanceRate: 0.33,
  maxAmount: 150_000,
  baseFactorRate: 1.12,
  bestFactorRate: 1.07,
  remittanceRate: 0.12,
} as const;

export function financingOffer(events: LedgerEvent[], asOf: string): FinancingOffer {
  const t90 = gpv(events, windowEndingAt(asOf, 90));
  const t30 = gpv(events, windowEndingAt(asOf, 30));
  const w60to30 = { from: windowEndingAt(asOf, 90).from, to: windowEndingAt(asOf, 30).from };
  const prior = gpv(events, w60to30);
  const days = historyDays(events, asOf);
  const outstanding = outstandingFinancing(events);

  const inputs = {
    trailing90Gpv: t90.total,
    trailing30Gpv: t30.total,
    priorPeriodGpv: prior.total,
    digitalShare: round2(t90.digitalShare),
    distinctCustomers: t90.distinctCustomers,
    topCustomerShare: round2(t90.topCustomerShare),
    historyDays: days,
    outstanding,
  };
  const reasons: string[] = [];

  const ineligible = (why: string): FinancingOffer => ({
    eligible: false,
    amount: 0,
    factorRate: UNDERWRITING.baseFactorRate,
    fee: 0,
    remittanceRate: UNDERWRITING.remittanceRate,
    estimatedDaysToRepay: 0,
    inputs,
    reasons: [why, ...reasons],
  });

  if (days < UNDERWRITING.minHistoryDays) {
    return ineligible(`Only ${days} days of payment history on Payrocket — offers start at ${UNDERWRITING.minHistoryDays} days.`);
  }
  if (t90.total < UNDERWRITING.minTrailing90Gpv) {
    return ineligible(
      `$${fmt(t90.total)} collected in the last 90 days — offers start at $${fmt(UNDERWRITING.minTrailing90Gpv)}.`,
    );
  }
  if (outstanding > 0) {
    return ineligible(`An advance of $${fmt(outstanding)} is still outstanding — repay at least half before drawing again.`);
  }

  // --- amount -------------------------------------------------------------
  let amount = t90.total * UNDERWRITING.baseAdvanceRate;
  reasons.push(`Based on $${fmt(t90.total)} collected in the last 90 days.`);

  // Verified rails count fully; checks and cash count at half weight.
  const verifiedWeight = t90.digitalShare + (1 - t90.digitalShare) * 0.5;
  amount *= verifiedWeight;
  if (t90.digitalShare >= 0.7) reasons.push(`${pct(t90.digitalShare)} settled by card/ACH/financing — fully verified, no haircut.`);
  else reasons.push(`Only ${pct(t90.digitalShare)} settled digitally; check and cash volume counts at half weight.`);

  // Momentum: last 30 days vs the average of the prior 60.
  const priorMonthly = prior.total / 2;
  const momentum = priorMonthly > 0 ? t30.total / priorMonthly : 1;
  if (momentum >= 1.15) {
    amount *= 1.1;
    reasons.push(`Collections are up ${pct(momentum - 1)} vs the prior two months.`);
  } else if (momentum <= 0.7) {
    amount *= 0.8;
    reasons.push(`Collections are down ${pct(1 - momentum)} vs the prior two months — offer reduced.`);
  }

  // Concentration: one customer being most of the volume is risk.
  if (t90.topCustomerShare > 0.4) {
    amount *= 0.75;
    reasons.push(`${pct(t90.topCustomerShare)} of collections came from one customer — offer reduced for concentration.`);
  } else if (t90.distinctCustomers >= 15) {
    reasons.push(`${t90.distinctCustomers} paying customers in 90 days — well diversified.`);
  }

  amount = Math.min(UNDERWRITING.maxAmount, Math.floor(amount / 100) * 100);
  if (amount < 1000) return ineligible('Verified volume supports less than $1,000 — not enough to offer an advance yet.');

  // --- price ----------------------------------------------------------------
  // Better data → better price: high digital share and long history earn down
  // from the base factor toward the best.
  let factorRate: number = UNDERWRITING.baseFactorRate;
  if (t90.digitalShare >= 0.85) factorRate -= 0.02;
  if (days >= 180) factorRate -= 0.02;
  if (t90.distinctCustomers >= 15 && t90.topCustomerShare <= 0.2) factorRate -= 0.01;
  factorRate = Math.max(UNDERWRITING.bestFactorRate, round2(factorRate));
  const fee = round2(amount * (factorRate - 1));

  // --- repayment pace -------------------------------------------------------
  const dailyCollections = t90.total / 90;
  const dailyRemit = dailyCollections * UNDERWRITING.remittanceRate;
  const estimatedDaysToRepay = dailyRemit > 0 ? Math.ceil((amount + fee) / dailyRemit) : 0;
  reasons.push(
    `Repaid automatically from ${pct(UNDERWRITING.remittanceRate)} of daily collections — about ${estimatedDaysToRepay} days at your current pace.`,
  );

  return {
    eligible: true,
    amount,
    factorRate,
    fee,
    remittanceRate: UNDERWRITING.remittanceRate,
    estimatedDaysToRepay,
    inputs,
    reasons,
  };
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (n: number) => `${Math.round(n * 100)}%`;
