import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, triage } from '../src/index.ts';
import type { PolicyContext } from '../src/index.ts';

const NOW = '2026-08-27T10:00:00';
const ctx = (extra: Partial<PolicyContext> = {}): PolicyContext => ({ now: NOW, ...extra });

test('job.completed without an invoice → draft invoice (no estimate to match)', () => {
  const ps = decide({ type: 'job.completed', at: NOW, jobId: 'j1', customerId: 'c1', technicianId: 't1', hasInvoice: false, amount: 340, title: 'Blower motor repair', estimateTotal: null }, ctx());
  assert.equal(ps.length, 1);
  assert.equal(ps[0].action.kind, 'draft_invoice');
  assert.equal(ps[0].trust, 'draft');
  const already = decide({ type: 'job.completed', at: NOW, jobId: 'j1', customerId: 'c1', technicianId: 't1', hasInvoice: true, amount: 340, title: 'x', estimateTotal: null }, ctx());
  assert.equal(already.length, 0);
});

test('job.created unassigned → auto-assign when the scheduler has a candidate, human otherwise', () => {
  const withCandidate = decide({ type: 'job.created', at: NOW, jobId: 'j2', technicianId: null, trade: 'HVAC', date: '2026-08-28' }, ctx({ suggestTechnician: () => ({ technicianId: 't3', reason: 'closest HVAC tech, 2 jobs today' }) }));
  assert.equal(withCandidate[0].action.kind, 'assign_job');
  assert.equal(withCandidate[0].trust, 'auto');
  const none = decide({ type: 'job.created', at: NOW, jobId: 'j2', technicianId: null, trade: 'HVAC', date: '2026-08-28' }, ctx({ suggestTechnician: () => null }));
  assert.equal(none[0].trust, 'human');
});

test('reminder escalation: email → text → human', () => {
  const base = { type: 'invoice.overdue' as const, at: NOW, invoiceId: 'inv-1', customerId: 'c1', amount: 450, daysOverdue: 3, daysSinceLastReminder: null as number | null };
  const first = decide({ ...base, remindersSent: 0 }, ctx())[0];
  const second = decide({ ...base, remindersSent: 1, daysOverdue: 10, daysSinceLastReminder: 5 }, ctx())[0];
  const third = decide({ ...base, remindersSent: 2, daysOverdue: 17, daysSinceLastReminder: 6 }, ctx())[0];
  // too soon after the last nudge → nothing happens yet
  assert.equal(decide({ ...base, remindersSent: 1, daysOverdue: 4, daysSinceLastReminder: 0 }, ctx()).length, 0);
  assert.equal(decide({ ...base, remindersSent: 2, daysOverdue: 8, daysSinceLastReminder: 1 }, ctx()).length, 0);
  assert.deepEqual([first.trust, second.trust, third.trust], ['auto', 'auto', 'human']);
  assert.equal(first.action.kind === 'send_reminder' && first.action.channel, 'email');
  assert.equal(second.action.kind === 'send_reminder' && second.action.channel, 'sms');
  assert.equal(third.action.kind, 'notify_owner');
});

test('a flagged customer is always a human decision', () => {
  const p = decide({ type: 'invoice.overdue', at: NOW, invoiceId: 'inv-1', customerId: 'c9', amount: 450, daysOverdue: 3, remindersSent: 0, daysSinceLastReminder: null }, ctx({ customerFlag: () => 'frustrated' }))[0];
  assert.equal(p.trust, 'human');
});

test('inbound triage: lookups auto-answer, emergencies page, complaints go to a person, unclear drafts', () => {
  const c = ctx({
    lookup: {
      nextAppointment: () => ({ when: 'today 2:00 PM', technicianName: 'Marcus', etaMinutes: 12 }),
      balanceDue: () => ({ amount: 310, invoiceIds: ['inv-7'] }),
    },
  });
  const msg = (text: string) => decide({ type: 'message.received', at: NOW, threadId: 'c1', customerId: 'c1', text }, c)[0];
  const eta = msg("Hey where's the tech? what time is he arriving");
  assert.equal(eta.trust, 'auto');
  assert.match(eta.action.kind === 'reply_customer' ? eta.action.text : '', /Marcus.*12 minutes/);
  const bal = msg('how much do I owe you?');
  assert.equal(bal.trust, 'auto');
  assert.match(bal.action.kind === 'reply_customer' ? bal.action.text : '', /\$310\.00/);
  const emerg = msg('we have NO HEAT and it is freezing');
  assert.equal(emerg.action.kind, 'page_oncall');
  assert.equal(emerg.trust, 'auto');
  const angry = msg('this is unacceptable, the unit is still broken and I want a refund');
  assert.equal(angry.trust, 'human');
  const resched = msg('can we move it to a different day?');
  assert.equal(resched.trust, 'draft');
  const vague = msg('hello?');
  assert.equal(vague.trust, 'draft');
});

test("the owner's trust dial can tighten a policy but never loosen it", () => {
  const ev = { type: 'invoice.overdue' as const, at: NOW, invoiceId: 'i', customerId: 'c', amount: 100, daysOverdue: 2, remindersSent: 0, daysSinceLastReminder: null };
  const tightened = decide(ev, ctx({ trustOverrides: { send_reminder: 'draft' } }))[0];
  assert.equal(tightened.trust, 'draft');
  const complaint = decide({ type: 'message.received', at: NOW, threadId: 'c', customerId: 'c', text: 'worst service, refund me' }, ctx({ trustOverrides: { notify_owner: 'auto' } }))[0];
  assert.equal(complaint.trust, 'human');
});

test('triage buckets proposals by trust', () => {
  const ps = [
    ...decide({ type: 'cashflow.negative', at: NOW, weekOf: '2026-09-07', projected: -4200, drivers: ['payroll on the 11th', '$4,200 outstanding across 3 invoices'] }, ctx()),
    ...decide({ type: 'job.at_risk', at: NOW, jobId: 'j', customerId: 'c', minutesLate: 25 }, ctx()),
    ...decide({ type: 'job.at_risk', at: NOW, jobId: 'j', customerId: 'c', minutesLate: 5 }, ctx()),
  ];
  const t = triage(ps);
  assert.equal(t.execute.length, 1);
  assert.equal(t.review.length, 1);
  assert.equal(t.escalate.length, 0);
});

test('a minted share link with a phone on file is texted automatically; without one, nothing fires', () => {
  const ev = {
    type: 'share.created' as const, at: NOW, shareKind: 'estimate' as const, entityId: 'est-1', code: 'tok123',
    title: 'AC replacement', totalCents: 875000, businessName: 'Bansal HVAC', customerName: 'Linda Harper', phone: '+15122201145',
  };
  const [p] = decide(ev, ctx());
  assert.equal(p.trust, 'auto');
  assert.equal(p.action.kind, 'send_share_link');
  if (p.action.kind === 'send_share_link') {
    assert.equal(p.action.phone, '+15122201145');
    assert.match(p.action.text, /Linda.*quote "AC replacement" \(\$8,750\.00\) from Bansal HVAC/);
    assert.match(p.action.text, /\{link\}/);
  }
  assert.ok(p.rationale.length > 0);
  assert.equal(decide({ ...ev, phone: null }, ctx()).length, 0);
  // The dial can pull link-texting back to a human review.
  const tightened = decide(ev, ctx({ trustOverrides: { send_share_link: 'draft' } }))[0];
  assert.equal(tightened.trust, 'draft');
  // Invoice wording differs from quote wording.
  const [inv] = decide({ ...ev, shareKind: 'invoice' as const, title: 'Final invoice' }, ctx());
  if (inv.action.kind === 'send_share_link') assert.match(inv.action.text, /invoice "Final invoice"/);
});

test('job.completed at exactly the approved estimate → the invoice creates itself (auto)', () => {
  const e = { type: 'job.completed' as const, at: NOW, jobId: 'j1', customerId: 'c1', technicianId: 't1', hasInvoice: false, title: 'Water heater swap' };
  const exact = decide({ ...e, amount: 340, estimateTotal: 340 }, ctx());
  assert.equal(exact[0].action.kind, 'draft_invoice');
  assert.equal(exact[0].trust, 'auto');
  // Any drift from the agreed number — even a cent — goes back to draft.
  const drifted = decide({ ...e, amount: 340.01, estimateTotal: 340 }, ctx());
  assert.equal(drifted[0].trust, 'draft');
  assert.match(drifted[0].rationale, /estimate was/);
  // The dial still tightens: an owner override to draft wins over the auto default.
  const tightened = decide({ ...e, amount: 340, estimateTotal: 340 }, ctx({ trustOverrides: { draft_invoice: 'draft' } }));
  assert.equal(tightened[0].trust, 'draft');
});

const BOOK = [
  { id: 'pb1', name: 'Water heater replacement (50 gal)', unit: 'each', unitCents: 185000, trade: 'plumbing' },
  { id: 'pb2', name: 'Drain cleaning', unit: 'each', unitCents: 24500, trade: 'plumbing' },
  { id: 'pb3', name: 'AC tune-up', unit: 'each', unitCents: 12900, trade: 'HVAC' },
  // Shares "water heater" with pb1 — the matcher must NOT drag it in unless
  // the customer's words actually say tankless/install (near-all-words rule).
  { id: 'pb4', name: 'Tankless water heater install', unit: 'each', unitCents: 395000, trade: 'plumbing' },
];

test("quoteDrafter: a lead's own words assemble a draft quote from the price book", () => {
  const ps = decide(
    { type: 'lead.created', at: NOW, leadId: 'l1', source: 'text', trade: 'plumbing', name: 'Dana Fox', phone: '+15550100',
      message: 'our water heater is leaking, probably needs replacement — also the shower drain is slow, maybe a cleaning?' },
    ctx({ priceBook: () => BOOK.filter((b) => b.trade === 'plumbing') }),
  );
  const draft = ps.find((p) => p.action.kind === 'draft_estimate');
  assert.ok(draft, 'expected a draft_estimate proposal');
  assert.equal(draft.trust, 'draft');
  if (draft.action.kind !== 'draft_estimate') throw new Error('unreachable');
  assert.equal(draft.action.leadId, 'l1');
  assert.equal(draft.action.lineItems.length, 2, 'the tankless lookalike stays out');
  assert.equal(draft.action.lineItems.reduce((s, li) => s + li.qty * li.unitCents, 0), 209500);
  assert.match(draft.rationale, /Water heater replacement/);
  // The owner still hears about the lead itself — drafting adds, never replaces.
  assert.ok(ps.some((p) => p.action.kind === 'notify_owner'));
});

test('quoteDrafter: no wordmatch, empty book, or empty message → no proposal (a human quotes it)', () => {
  const lead = { type: 'lead.created' as const, at: NOW, leadId: 'l2', source: 'email' as const, trade: 'plumbing', name: 'Sam', phone: null };
  const noMatch = decide({ ...lead, message: 'my fence blew over in the storm' }, ctx({ priceBook: () => BOOK }));
  assert.ok(!noMatch.some((p) => p.action.kind === 'draft_estimate'));
  const noBook = decide({ ...lead, message: 'water heater replacement please' }, ctx());
  assert.ok(!noBook.some((p) => p.action.kind === 'draft_estimate'));
  const noWords = decide({ ...lead, message: '' }, ctx({ priceBook: () => BOOK }));
  assert.ok(!noWords.some((p) => p.action.kind === 'draft_estimate'));
});

test('change orders: proposal and decision both notify the owner immediately (auto)', () => {
  const proposed = decide({
    type: 'job.change_proposed' as const, at: NOW, jobId: 'j-1', title: 'AC replacement',
    customerName: 'Linda Harper', description: 'Expansion valve', qty: 1, unitCents: 8000,
  }, ctx());
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].trust, 'auto');
  assert.equal(proposed[0].action.kind, 'notify_owner');
  if (proposed[0].action.kind === 'notify_owner') {
    assert.match(proposed[0].action.body, /Expansion valve.*\$80\.00.*Linda Harper/s);
    assert.match(proposed[0].action.body, /only bills if they approve/);
  }
  assert.ok(proposed[0].rationale.length > 0);

  const yes = decide({
    type: 'job.change_decided' as const, at: NOW, jobId: 'j-1', title: 'AC replacement',
    customerName: 'Linda Harper', approved: true, amountCents: 8000,
  }, ctx())[0];
  assert.equal(yes.action.kind, 'notify_owner');
  if (yes.action.kind === 'notify_owner') assert.match(yes.action.body, /grew by \$80\.00/);
  const no = decide({
    type: 'job.change_decided' as const, at: NOW, jobId: 'j-1', title: 'AC replacement',
    customerName: 'Linda Harper', approved: false, amountCents: 8000,
  }, ctx())[0];
  if (no.action.kind === 'notify_owner') assert.match(no.action.body, /NOT be billed/);
});

test('a job_change share link with a phone on file texts the OK request', () => {
  const [p] = decide({
    type: 'share.created' as const, at: NOW, shareKind: 'job_change' as const, entityId: 'j-1', code: 'tok9',
    title: 'AC replacement', totalCents: 8000, businessName: 'Bansal HVAC', customerName: 'Linda Harper', phone: '+15122201145',
  }, ctx());
  assert.equal(p.action.kind, 'send_share_link');
  if (p.action.kind === 'send_share_link') assert.match(p.action.text, /quick OK needed.*added work \(\$80\.00\).*\{link\}/s);
});

test('paymentReceipt: every settle texts a receipt; no phone, no send', () => {
  const paid = {
    type: 'invoice.paid' as const, at: NOW, invoiceId: 'inv1', customerId: 'c1',
    amount: 450, method: 'card', customerName: 'Dana Fox', phone: '+12125550001',
    reviewLink: '', title: 'Furnace swap',
  };
  const props = decide(paid, { now: NOW });
  const receipt = props.find((p) => p.action.kind === 'send_receipt');
  assert.ok(receipt, 'receipt proposed');
  assert.equal(receipt.trust, 'auto');
  assert.match((receipt.action as { text: string }).text, /\$450\.00.*by card.*Furnace swap/s);
  // No review link → no review ask, but the receipt still goes.
  assert.ok(!props.some((p) => p.action.kind === 'send_review_ask'));
  // No phone → nothing to send.
  assert.equal(decide({ ...paid, phone: null }, { now: NOW }).filter((p) => p.action.kind === 'send_receipt').length, 0);
});

test('paymentReceipt (O16): a part payment texts a receipt with the balance left and asks for no review yet', () => {
  const part = {
    type: 'invoice.partially_paid' as const, at: NOW, invoiceId: 'inv1', customerId: 'c1',
    amount: 200, remaining: 250, method: 'check', customerName: 'Dana Fox', phone: '+12125550001', title: 'Furnace swap',
  };
  const props = decide(part, { now: NOW });
  const receipt = props.find((p) => p.action.kind === 'send_receipt');
  assert.ok(receipt, 'receipt proposed');
  assert.equal(receipt.trust, 'auto');
  const text = (receipt.action as { text: string }).text;
  assert.match(text, /\$200\.00 received by check for "Furnace swap"\. Balance remaining: \$250\.00/);
  assert.doesNotMatch(text, /all set/);
  assert.ok(!props.some((p) => p.action.kind === 'send_review_ask'), 'review ask waits for payment in full');
});

test('eveningDigest: always auto, always informational, phrasing matches the doc example', () => {
  const busy = decide({ type: 'digest.evening', at: NOW, date: '2026-09-25', jobsCompleted: 3, collected: 234_000, quotesOut: 2, needsAttention: 1 }, ctx());
  assert.equal(busy.length, 1);
  assert.equal(busy[0].trust, 'auto');
  assert.equal(busy[0].action.kind, 'notify_owner');
  if (busy[0].action.kind === 'notify_owner') {
    assert.equal(busy[0].action.title, 'Today: 3 jobs done, $234,000.00 collected, 2 quotes out, 1 thing needs you');
  }
  // A quiet day still gets a digest (the point is a daily heartbeat), just no "needs you" clause.
  const quiet = decide({ type: 'digest.evening', at: NOW, date: '2026-09-25', jobsCompleted: 0, collected: 0, quotesOut: 0, needsAttention: 0 }, ctx())[0];
  if (quiet.action.kind === 'notify_owner') {
    assert.equal(quiet.action.title, 'Today: 0 jobs done, $0.00 collected, 0 quotes out');
    assert.match(quiet.action.body, /Nothing needs a decision/);
  }
  // The trust dial can only tighten this, same rule as everything else — never loosens the default.
  const tightened = decide({ type: 'digest.evening', at: NOW, date: '2026-09-25', jobsCompleted: 1, collected: 0, quotesOut: 0, needsAttention: 0 }, ctx({ trustOverrides: { notify_owner: 'draft' } }))[0];
  assert.equal(tightened.trust, 'draft');
});
