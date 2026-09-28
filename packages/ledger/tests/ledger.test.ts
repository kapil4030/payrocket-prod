import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  openingBalance,
  invoiceIssued,
  invoiceVoided,
  paymentReceived,
  earnedPayCents,
  refundIssued,
  salesTax,
  payout,
  payrollRun,
  billPaid,
  expenseLogged,
  financingDraw,
  financingRemittance,
  balance,
  balances,
  cashBalance,
  receivables,
  outstandingFinancing,
  techCardBalance,
  gpv,
  windowEndingAt,
  historyDays,
  netCashFlow,
  statement,
  financingOffer,
  UNDERWRITING,
  jobProfit,
  rollupProfits,
} from '../src/index.ts';
import type { LedgerEvent, PaymentMethod } from '../src/index.ts';

const T0 = '2026-08-27T12:00:00.000Z';
const daysAgo = (n: number, from = T0) => new Date(new Date(from).getTime() - n * 86_400_000).toISOString();

test('every builder produces balanced postings', () => {
  const evs: LedgerEvent[] = [
    openingBalance(T0, 1000),
    invoiceIssued(T0, 250.5, { invoiceId: 'i1' }),
    invoiceVoided(T0, 250.5, { invoiceId: 'i1' }),
    paymentReceived(T0, 99.99, 'card', { invoiceId: 'i2', customerId: 'c1' }),
    payout(T0, 'tech-1', 400, 'card'),
    payout(T0, 'tech-1', 400, 'bank', 7),
    payrollRun(T0, 'tech-1', 1000, 220),
    payrollRun(T0, 'tech-2', 1000, 0),
    billPaid(T0, 300, { billId: 'b1' }),
    expenseLogged(T0, 'tech-1', 45.25),
    financingDraw(T0, 5000, { advanceId: 'a1' }),
    financingRemittance(T0, 100, 12, { advanceId: 'a1' }),
  ];
  for (const e of evs) {
    const sum = e.postings.reduce((s, p) => s + p.deltaCents, 0);
    assert.equal(sum, 0, `${e.kind} unbalanced`);
    assert.ok(e.amountCents >= 0);
  }
});

test('cash balance is derived, not stored', () => {
  const evs = [
    openingBalance(T0, 24_500),
    invoiceIssued(T0, 1200, { invoiceId: 'i1' }),
    paymentReceived(T0, 1200, 'ach', { invoiceId: 'i1', customerId: 'c1' }),
    payrollRun(T0, 'tech-1', 2000, 440), // net 1560 leaves cash
    billPaid(T0, 350, { billId: 'b1' }),
    payout(T0, 'tech-2', 500, 'card'), // internal move: cash → tech card
  ];
  assert.equal(cashBalance(evs), 24_500 + 1200 - 1560 - 350 - 500);
  assert.equal(receivables(evs), 0);
  assert.equal(techCardBalance(evs, 'tech-2'), 500);
  assert.equal(balance(evs, 'business:tax_withheld'), -440);
  const all = balances(evs);
  assert.equal(all['business:revenue'], -1200);
});

test('money never leaks: sum of all balances is zero', () => {
  const evs = [
    openingBalance(T0, 10_000),
    invoiceIssued(T0, 800, { invoiceId: 'i1' }),
    paymentReceived(T0, 800, 'check', { invoiceId: 'i1', customerId: 'c1' }),
    financingDraw(T0, 3000, { advanceId: 'a1' }),
    financingRemittance(T0, 300, 36, { advanceId: 'a1' }),
    expenseLogged(T0, 'tech-1', 20),
  ];
  const total = Object.values(balances(evs)).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(total) < 1e-9);
  assert.equal(outstandingFinancing(evs), 2700);
});

test('float-unsafe dollar amounts round-trip exactly through cents', () => {
  const evs = [paymentReceived(T0, 0.1, 'card', {}), paymentReceived(T0, 0.2, 'card', {})];
  assert.equal(cashBalance(evs), 0.3);
});

test('gpv splits by rail and measures concentration', () => {
  const evs = [
    paymentReceived(daysAgo(5), 1000, 'card', { customerId: 'a' }),
    paymentReceived(daysAgo(10), 1000, 'check', { customerId: 'b' }),
    paymentReceived(daysAgo(20), 2000, 'ach', { customerId: 'a' }),
    paymentReceived(daysAgo(200), 9999, 'card', { customerId: 'z' }), // outside window
  ];
  const g = gpv(evs, windowEndingAt(T0, 90));
  assert.equal(g.total, 4000);
  assert.equal(g.byMethod.card, 1000);
  assert.equal(g.byMethod.check, 1000);
  assert.equal(g.digitalShare, 0.75);
  assert.equal(g.paymentCount, 3);
  assert.equal(g.distinctCustomers, 2);
  assert.equal(g.topCustomerShare, 0.75);
  assert.equal(historyDays(evs, T0), 200);
});

test('netCashFlow and statement only look at the cash account', () => {
  const evs = [
    openingBalance(daysAgo(100), 5000),
    paymentReceived(daysAgo(2), 300, 'card', {}),
    invoiceIssued(daysAgo(1), 900, {}), // no cash impact
    billPaid(daysAgo(1), 100, {}),
  ];
  assert.equal(netCashFlow(evs, windowEndingAt(T0, 7)), 200);
  const rows = statement(evs);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].delta, -100); // newest first
});

function seedBusiness(opts: { days: number; monthly: number; digital: number; customers: number; from?: string }) {
  const evs: LedgerEvent[] = [openingBalance(daysAgo(opts.days + 1), 20_000)];
  const perDay = opts.monthly / 30;
  let i = 0;
  for (let d = opts.days; d >= 1; d--) {
    const method: PaymentMethod = i % 100 < opts.digital * 100 ? 'card' : 'check';
    evs.push(paymentReceived(daysAgo(d), perDay, method, { customerId: `c${i % opts.customers}` }));
    i += 1;
  }
  return evs;
}

test('financing: not enough history → ineligible with a reason', () => {
  const o = financingOffer(seedBusiness({ days: 30, monthly: 40_000, digital: 1, customers: 10 }), T0);
  assert.equal(o.eligible, false);
  assert.equal(o.amount, 0);
  assert.match(o.reasons[0], /days of payment history/);
});

test('financing: healthy diversified digital business gets the best price', () => {
  const evs = seedBusiness({ days: 200, monthly: 45_000, digital: 0.9, customers: 30 });
  const o = financingOffer(evs, T0);
  assert.equal(o.eligible, true);
  // ~135k trailing-90 × 0.33 × (0.9 + 0.05) ≈ 42k, rounded down to $100
  assert.ok(o.amount > 35_000 && o.amount < 50_000, `amount ${o.amount}`);
  assert.equal(o.factorRate, UNDERWRITING.bestFactorRate);
  assert.equal(o.fee, Math.round(o.amount * (o.factorRate - 1) * 100) / 100);
  assert.ok(o.estimatedDaysToRepay > 30 && o.estimatedDaysToRepay < 400);
  assert.ok(o.reasons.some((r) => /fully verified/.test(r)));
});

test('financing: check-heavy business gets a haircut and a worse rate', () => {
  const digital = financingOffer(seedBusiness({ days: 200, monthly: 45_000, digital: 0.9, customers: 30 }), T0);
  const checks = financingOffer(seedBusiness({ days: 200, monthly: 45_000, digital: 0.2, customers: 30 }), T0);
  assert.ok(checks.amount < digital.amount);
  assert.ok(checks.factorRate > digital.factorRate);
  assert.ok(checks.reasons.some((r) => /half weight/.test(r)));
});

test('financing: concentration reduces the offer', () => {
  const spread = financingOffer(seedBusiness({ days: 200, monthly: 45_000, digital: 0.9, customers: 30 }), T0);
  const concentrated = financingOffer(seedBusiness({ days: 200, monthly: 45_000, digital: 0.9, customers: 2 }), T0);
  assert.ok(concentrated.amount < spread.amount);
  assert.ok(concentrated.reasons.some((r) => /one customer/.test(r)));
});

test('financing: an outstanding advance blocks a new draw, remittance re-opens it', () => {
  const evs = seedBusiness({ days: 200, monthly: 45_000, digital: 0.9, customers: 30 });
  const first = financingOffer(evs, T0);
  evs.push(financingDraw(daysAgo(0.5), first.amount, { advanceId: 'a1' }, 'Advance', first.fee));
  assert.equal(financingOffer(evs, T0).eligible, false);
  assert.equal(outstandingFinancing(evs), Math.round((first.amount + first.fee) * 100) / 100); // payoff includes the flat fee
  evs.push(financingRemittance(daysAgo(0.25), first.amount + first.fee, 0, { advanceId: 'a1' }));
  assert.equal(financingOffer(evs, T0).eligible, true);
});

test('seedLedger: derived cash lands on target, offer is eligible, history is ≥ 90 days', async () => {
  const { seedLedger } = await import('../src/seed.ts');
  const today = '2026-08-27';
  const invoices = Array.from({ length: 60 }, (_, i) => ({
    id: `inv-${i}`,
    jobId: `j-${i}`,
    customerId: `c-${i % 12}`,
    amount: 150 + (i % 5) * 40,
    status: i % 4 === 0 ? 'sent' : 'paid',
    issuedDate: `2026-08-${String(1 + (i % 26)).padStart(2, '0')}`,
    dueDate: '2026-09-15',
    paidVia: ['card', 'check', 'ach', 'cash'][i % 4],
  }));
  const evs = seedLedger({
    today,
    targetCash: 24_500,
    invoices,
    payStubs: [{ id: 'ps-1', technicianId: 't1', gross: 1309, taxWithheld: 288, createdAt: '2026-08-14T09:00:00' }],
    bills: [{ id: 'b1', vendor: 'Insurer', amount: 900, status: 'paid', paidDate: '2026-08-10' }],
    customerIds: Array.from({ length: 12 }, (_, i) => `c-${i}`),
  });
  const total = Object.values(balances(evs)).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(total) < 1e-9, 'seed ledger is balanced');
  assert.ok(historyDays(evs, `${today}T12:00:00`) >= 90);
  const o = financingOffer(evs, `${today}T12:00:00`);
  assert.equal(o.eligible, true, o.reasons.join(' / '));
  assert.ok(o.amount >= 5_000 && o.amount <= 60_000, `amount ${o.amount}`);
  // opening balance is the first event and is what makes cash land on target
  assert.equal(evs[0].kind, 'opening_balance');
  assert.ok(cashBalance(evs) >= 24_500 - 0.01);
});

test('refs carry the estimate an invoice came from, through issue and payment', () => {
  const refs = { invoiceId: 'i1', estimateId: 'est-1', customerId: 'c1', jobId: 'j1' };
  const issued = invoiceIssued(T0, 500, refs);
  const paid = paymentReceived(T0, 500, 'financing', { ...refs, paymentId: 'pay-1' });
  assert.equal(issued.refs.estimateId, 'est-1');
  assert.equal(paid.refs.estimateId, 'est-1');
  assert.equal(paid.refs.paymentId, 'pay-1');
  assert.equal(receivables([issued, paid]), 0);
});

test('jobProfit: price minus clocked labor minus expenses, to the cent', () => {
  // 2h at $45/h + 30m at $60/h = 9000 + 3000 = 12000; price 45000, expenses 8500
  const p = jobProfit(45000, [
    { minutes: 120, hourlyRateCents: 4500 },
    { minutes: 30, hourlyRateCents: 6000 },
  ], 8500);
  assert.equal(p.laborCostCents, 12000);
  assert.equal(p.profitCents, 45000 - 12000 - 8500);
  assert.equal(p.marginPct, 54); // 24500/45000 = 54.44 → 54
});

test('jobProfit: edges — no labor, zero price, rounding, refusals', () => {
  assert.equal(jobProfit(20000, []).profitCents, 20000);
  assert.equal(jobProfit(0, [{ minutes: 60, hourlyRateCents: 4500 }]).marginPct, null);
  // 7 minutes at $45/h = 525.0 → 525; 1 minute at $50/h = 83.33 → 83
  assert.equal(jobProfit(1000, [{ minutes: 1, hourlyRateCents: 5000 }]).laborCostCents, 83);
  assert.throws(() => jobProfit(-1, []));
  assert.throws(() => jobProfit(100, [{ minutes: -5, hourlyRateCents: 100 }]));
  assert.throws(() => jobProfit(100, [], 10.5));
});

test('rollupProfits: sums are exact; the margin is recomputed, never averaged', () => {
  const a = jobProfit(45000, [{ minutes: 120, hourlyRateCents: 4500 }], 8500); // margin 54
  const b = jobProfit(10000, [{ minutes: 60, hourlyRateCents: 9000 }]);        // margin 10
  const r = rollupProfits([a, b]);
  assert.equal(r.priceCents, 55000);
  assert.equal(r.laborCostCents, 9000 + 9000);
  assert.equal(r.expenseCents, 8500);
  assert.equal(r.profitCents, 55000 - 18000 - 8500);
  assert.equal(r.marginPct, Math.round((28500 / 55000) * 100)); // 52 — not avg of margins
  assert.equal(rollupProfits([]).marginPct, null);
});

test('refundIssued (0019): balanced reversal of the settled net — cash out, revenue back', () => {
  const ev = refundIssued('2026-09-01T12:00:00Z', 500, 'check', { invoiceId: 'i1', paymentId: 'p1' });
  assert.equal(ev.kind, 'refund_issued');
  assert.equal(ev.amountCents, 50000);
  assert.equal(ev.postings.reduce((s, p) => s + p.deltaCents, 0), 0, 'balanced');
  assert.deepEqual(ev.postings, [
    { account: 'business:cash', deltaCents: -50000 },
    { account: 'business:revenue', deltaCents: 50000 },
  ]);
  // A payment then its refund nets the books to where they stood before the
  // sale: cash delta zero, revenue delta zero.
  const paid = paymentReceived('2026-09-01T10:00:00Z', 500, 'check', { invoiceId: 'i1' });
  const issued = invoiceIssued('2026-09-01T09:00:00Z', 500, { invoiceId: 'i1' });
  const all = [...issued.postings, ...paid.postings, ...ev.postings];
  const by = (acct: string) => all.filter((p) => p.account === acct).reduce((s, p) => s + p.deltaCents, 0);
  assert.equal(by('business:cash'), 0);
  assert.equal(by('business:revenue'), 0);
  assert.throws(() => refundIssued('2026-09-01T12:00:00Z', -1, 'check', {}));
});

test('salesTax (docs/19 #1): integer cents, per-line taxable flag, stored-rate math', () => {
  const items = [
    { qty: 1, unitCents: 100_000 },                    // taxable by default
    { qty: 2, unitCents: 5_000, taxable: true },       // explicit
    { qty: 3, unitCents: 2_000, taxable: false },      // labor in a labor-exempt state
  ];
  // WA-ish 10.25% = 1025 bps on the 110,000¢ taxable base → 11,275¢ exactly.
  const t = salesTax(items, 1025);
  assert.equal(t.subtotalCents, 116_000);
  assert.equal(t.taxCents, 11_275);
  assert.equal(t.totalCents, 127_275);
  // Rounding is half-up on the aggregate, never per line: 3 × 33¢ at 7%
  // taxes the 99¢ base once (6.93 → 7¢), not 3 × round(2.31¢).
  assert.equal(salesTax([{ qty: 3, unitCents: 33 }], 700).taxCents, 7);
  assert.equal(salesTax([], 1025).totalCents, 0);
  assert.equal(salesTax(items, 0).taxCents, 0);
  assert.throws(() => salesTax(items, -1));
  assert.throws(() => salesTax(items, 2001), /rate/i);
  assert.throws(() => salesTax([{ qty: 1, unitCents: 10.5 }], 100));
});

test('invoiceIssued/voided/refundIssued carry sales tax as a LIABILITY, never revenue', () => {
  // $1,000 job + $102.50 tax: revenue earns 1000, the 102.50 is owed onward.
  const issued = invoiceIssued('2026-09-25T10:00:00Z', 1102.50, { invoiceId: 'i1' }, 'Invoice sent', 102.50);
  assert.equal(issued.postings.reduce((s, p) => s + p.deltaCents, 0), 0, 'balanced');
  const get = (ev: LedgerEvent, acct: string) => ev.postings.filter((p) => p.account === acct).reduce((s, p) => s + p.deltaCents, 0);
  assert.equal(get(issued, 'business:receivables'), 110_250);
  assert.equal(get(issued, 'business:revenue'), -100_000, 'revenue is the pre-tax amount');
  assert.equal(get(issued, 'business:sales_tax_payable'), -10_250, 'tax is a liability owed to the state');

  // Void reverses all three; issue + void nets to zero everywhere.
  const voided = invoiceVoided('2026-09-25T11:00:00Z', 1102.50, { invoiceId: 'i1' }, 'Voided', 102.50);
  for (const acct of ['business:receivables', 'business:revenue', 'business:sales_tax_payable']) {
    assert.equal(get(issued, acct) + get(voided, acct), 0, `${acct} nets to zero`);
  }

  // Refund of a paid taxed invoice: cash out, revenue back, liability back.
  const refund = refundIssued('2026-09-25T12:00:00Z', 1102.50, 'check', { invoiceId: 'i1' }, 'Refund', 102.50);
  assert.equal(refund.postings.reduce((s, p) => s + p.deltaCents, 0), 0);
  assert.equal(get(refund, 'business:cash'), -110_250);
  assert.equal(get(refund, 'business:revenue'), 100_000);
  assert.equal(get(refund, 'business:sales_tax_payable'), 10_250);

  // No tax argument = the old shape, unchanged.
  const plain = invoiceIssued('2026-09-25T10:00:00Z', 500, { invoiceId: 'i2' });
  assert.equal(get(plain, 'business:revenue'), -50_000);
  assert.equal(plain.postings.length, 2);
  // Tax can never exceed the total.
  assert.throws(() => invoiceIssued('2026-09-25T10:00:00Z', 100, { invoiceId: 'i3' }, 'x', 200));
});

test('earnedPayCents (docs/19 #7): clocked labor at the tech rate, per-line rounding, guards', () => {
  assert.equal(earnedPayCents([{ minutes: 120, hourlyRateCents: 4500 }]), 9_000);
  // Per-line half-up, same rule jobProfit costs labor with: 1 min at $50/h = 83¢.
  assert.equal(earnedPayCents([{ minutes: 1, hourlyRateCents: 5000 }, { minutes: 1, hourlyRateCents: 5000 }]), 166);
  assert.equal(earnedPayCents([]), 0);
  assert.throws(() => earnedPayCents([{ minutes: -1, hourlyRateCents: 100 }]));
  assert.throws(() => earnedPayCents([{ minutes: 10, hourlyRateCents: -1 }]));
});

test('depositTaxSplit (docs/21 T1): the deposit carries its proportional tax slice; the parts always rebuild the whole', async () => {
  const { depositTaxSplit } = await import('../src/post.ts');
  // The T1 repro: $1,100 taxed total ($1,000 + 10%), $1,050 deposit.
  const s = depositTaxSplit(105_000, 10_000, 110_000);
  assert.equal(s.depositTaxCents, 9_545, 'round(105000 × 10000 / 110000)');
  assert.equal(s.remainderTaxCents, 455, 'the final bill owes only the rest');
  // Both slices fit inside their own invoice amounts — the invariant the bug broke.
  assert.ok(s.depositTaxCents <= 105_000);
  assert.ok(s.remainderTaxCents <= 110_000 - 105_000);
  // Edges: no deposit, full deposit, no tax.
  assert.deepEqual(depositTaxSplit(0, 10_000, 110_000), { depositTaxCents: 0, remainderTaxCents: 10_000 });
  assert.deepEqual(depositTaxSplit(110_000, 10_000, 110_000), { depositTaxCents: 10_000, remainderTaxCents: 0 });
  assert.deepEqual(depositTaxSplit(50_000, 0, 100_000), { depositTaxCents: 0, remainderTaxCents: 0 });
  // The parts sum exactly for every split point (rounding never leaks a cent).
  for (const dep of [1, 33_333, 55_000, 109_999]) {
    const p = depositTaxSplit(dep, 10_000, 110_000);
    assert.equal(p.depositTaxCents + p.remainderTaxCents, 10_000, `sum at deposit=${dep}`);
    assert.ok(p.depositTaxCents <= dep && p.remainderTaxCents <= 110_000 - dep, `fits at deposit=${dep}`);
  }
  // Bad input refuses loudly.
  assert.throws(() => depositTaxSplit(120_000, 10_000, 110_000));
  assert.throws(() => depositTaxSplit(10.5 as number, 10_000, 110_000));
  assert.throws(() => depositTaxSplit(10_000, 120_000, 110_000));
});
