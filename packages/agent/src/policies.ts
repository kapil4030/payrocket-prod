import type { AgentAction, DomainEvent, Policy, PolicyContext, Proposal, TrustLevel, PriceBookHit } from './types.ts';

let seq = 0;
const pid = () => `prop-${Date.now().toString(36)}-${(++seq).toString(36)}`;

function propose(event: DomainEvent, action: AgentAction, trust: TrustLevel, rationale: string, ctx: PolicyContext): Proposal {
  // The owner's dial can only make the agent MORE cautious than the policy,
  // never less: a 'human' override wins over 'auto', not the other way round.
  const override = ctx.trustOverrides?.[action.kind];
  const rank: Record<TrustLevel, number> = { auto: 0, draft: 1, human: 2 };
  const effective = override && rank[override] > rank[trust] ? override : trust;
  return { id: pid(), createdAt: ctx.now, event, action, trust: effective, rationale, status: 'pending' };
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A finished job with no invoice → invoice it. When the work matches the
 * approved estimate TO THE CENT, the invoice is exactly what the customer
 * already said yes to — it creates itself (policy default AUTO, decided by
 * Kapil Sep 5; the dial can tighten it). Any difference from the estimate,
 * or no estimate at all, drafts for a human tap. */
export const invoiceOnCompletion: Policy = (e, ctx) => {
  if (e.type !== 'job.completed' || e.hasInvoice || e.amount <= 0) return null;
  const exactMatch = e.estimateTotal !== null && e.amount === e.estimateTotal;
  if (exactMatch) {
    return propose(e, { kind: 'draft_invoice', jobId: e.jobId, amount: e.amount }, 'auto',
      `Job "${e.title}" finished at exactly the approved estimate (${money(e.amount)}) — the customer already agreed to this number, so the invoice created itself.`, ctx);
  }
  return propose(e, { kind: 'draft_invoice', jobId: e.jobId, amount: e.amount }, 'draft',
    `Job "${e.title}" is complete with ${money(e.amount)} of logged work and no invoice${e.estimateTotal !== null ? ` (estimate was ${money(e.estimateTotal)})` : ''}. Drafted from the line items — one tap to send.`, ctx);
};

/** A new unassigned job → assign the best-fit tech automatically (reversible: it's a calendar move). */
export const autoAssign: Policy = (e, ctx) => {
  if (e.type !== 'job.created' || e.technicianId) return null;
  const s = ctx.suggestTechnician?.(e.jobId);
  if (!s) return propose(e, { kind: 'notify_owner', title: 'Unassigned job needs a tech', body: `No available ${e.trade} tech found for ${e.date}.` }, 'human', 'No candidate cleared the scheduling checks.', ctx);
  return propose(e, { kind: 'assign_job', jobId: e.jobId, technicianId: s.technicianId, technicianName: s.technicianName, reason: s.reason }, 'auto',
    `Assigned automatically — ${s.reason}. Reassign from Dispatch if you disagree.`, ctx);
};

export const ESCALATION_DAYS = { secondReminder: 3, escalateToHuman: 4 } as const;

/** Overdue invoice → escalating reminders; the owner is only looped in after two were ignored. */
export const reminderEscalation: Policy = (e, ctx) => {
  if (e.type !== 'invoice.overdue') return null;
  const flag = ctx.customerFlag?.(e.customerId) ?? 'none';
  if (flag === 'frustrated') {
    return propose(e, { kind: 'notify_owner', title: `Overdue: ${money(e.amount)}`, body: `Invoice ${e.invoiceId} is ${e.daysOverdue} days late and this customer is flagged. Handle personally.` }, 'human',
      'Customer is flagged — an automated nudge would cost more trust than it saves.', ctx);
  }
  // Escalation is paced in days, not renders: nothing happens until the
  // previous nudge has had time to work.
  const since = e.daysSinceLastReminder ?? Infinity;
  if (e.remindersSent === 1 && since < ESCALATION_DAYS.secondReminder) return null;
  if (e.remindersSent >= 2 && since < ESCALATION_DAYS.escalateToHuman) return null;
  if (e.remindersSent === 0) {
    return propose(e, { kind: 'send_reminder', invoiceId: e.invoiceId, channel: 'email', text: `Friendly reminder: invoice ${e.invoiceId} for ${money(e.amount)} was due ${e.daysOverdue} day${e.daysOverdue === 1 ? '' : 's'} ago. Pay online any time.` }, 'auto',
      'First reminder on an overdue invoice is routine and reversible — sent automatically.', ctx);
  }
  if (e.remindersSent === 1) {
    return propose(e, { kind: 'send_reminder', invoiceId: e.invoiceId, channel: 'sms', text: `Hi — invoice ${e.invoiceId} (${money(e.amount)}) is now ${e.daysOverdue} days past due. Reply here if something's wrong, or pay in one tap.` }, 'auto',
      'Second reminder escalates channel (email → text). Still routine.', ctx);
  }
  return propose(e, { kind: 'notify_owner', title: `Two reminders ignored: ${money(e.amount)}`, body: `Invoice ${e.invoiceId} is ${e.daysOverdue} days overdue after email and text. Suggested next step: a call.` }, 'human',
    'Two automated reminders were ignored — a person should decide what happens next.', ctx);
};

const EMERGENCY = /\b(no heat|no cooling|no ac|flood|flooding|gas smell|smell gas|sparks?|burning|leak(ing)? bad|emergency)\b/i;
const STATUS_Q = /\b(where|when|what time|eta|on (his|her|their|the) way|running late|arriv)/i;
const BALANCE_Q = /\b(owe|balance|how much|pay|invoice|bill)\b/i;
const RESCHEDULE = /\b(reschedule|move|change|cancel|different (day|time)|can'?t make)\b/i;
const COMPLAINT = /\b(unhappy|angry|terrible|worst|refund|not fixed|still broken|complain|ridiculous|unacceptable)\b/i;

/** Inbound customer message → auto-answer lookups; draft the rest; complaints always human. */
export const inboundTriage: Policy = (e, ctx) => {
  if (e.type !== 'message.received') return null;
  const t = e.text;
  if (EMERGENCY.test(t)) {
    return propose(e, { kind: 'page_oncall', reason: `Emergency keyword in customer message: "${t.slice(0, 80)}"`, threadId: e.threadId }, 'auto',
      'Emergency keywords skip triage — speed beats routing accuracy here.', ctx);
  }
  if (COMPLAINT.test(t)) {
    return propose(e, { kind: 'notify_owner', title: 'Customer message needs a person', body: t.slice(0, 200) }, 'human',
      'Emotionally charged message — never auto-sent.', ctx);
  }
  if (STATUS_Q.test(t)) {
    const appt = ctx.lookup?.nextAppointment?.(e.customerId);
    if (appt) {
      const first = appt.technicianName.split(' ')[0];
      const tail = appt.etaMinutes != null ? ` ${first} is on the way — about ${appt.etaMinutes} minutes out.` : ` We'll text you when ${first} is on the way.`;
      return propose(e, { kind: 'reply_customer', threadId: e.threadId, text: `Your appointment is ${appt.when} with ${appt.technicianName}.${tail}` }, 'auto',
        'Pure lookup against live schedule data — zero downside if correct.', ctx);
    }
  }
  if (BALANCE_Q.test(t)) {
    const due = ctx.lookup?.balanceDue?.(e.customerId);
    if (due) {
      const link = due.payLink ? ` Pay online any time: ${due.payLink}` : ' You can pay online any time from your account.';
      const text = due.amount > 0
        ? `Your balance is ${money(due.amount)} across ${due.invoiceIds.length} invoice${due.invoiceIds.length === 1 ? '' : 's'}.${link}`
        : `You're all paid up — no balance due. Thanks!`;
      return propose(e, { kind: 'reply_customer', threadId: e.threadId, text }, 'auto', 'Pure lookup against the ledger — zero downside if correct.', ctx);
    }
  }
  if (RESCHEDULE.test(t)) {
    const openings = ctx.nextOpenings?.(e.customerId) ?? [];
    const offer = openings.length ? `Here are the next openings: ${openings.join(' or ')} — reply with the one that works.` : `What day works best for you? I'll find the nearest opening.`;
    return propose(e, { kind: 'reply_customer', threadId: e.threadId, text: `Happy to move it. ${offer}` }, 'draft',
      'Reschedules touch the board; drafted for the dispatcher to confirm.', ctx);
  }
  return propose(e, { kind: 'reply_customer', threadId: e.threadId, text: `Thanks for the message — a member of the team will get back to you shortly.` }, 'draft',
    'Intent unclear — drafted, not sent.', ctx);
};

/** A payment attempt failed on the rail (card declined, bank refused). The
 * customer usually doesn't realize; the money is still owed. Draft a gentle
 * SMS with a fresh pay link — a person approves the wording before it goes,
 * because a money-failed message to a customer is never routine. */
export const paymentFailed: Policy = (e, ctx) => {
  if (e.type !== 'payment.failed') return null;
  return propose(e, {
    kind: 'send_reminder', invoiceId: e.invoiceId, channel: 'sms',
    text: `Hi — your payment of ${money(e.amount)} didn't go through (${e.reason}), and you were not charged. You can retry any time.`,
  }, 'draft',
    `A ${money(e.amount)} payment attempt failed: ${e.reason}. The customer likely doesn't know — drafted a retry text with a fresh pay link for your approval.`, ctx);
};

/** Negative cash-flow projection → explain it, don't just show a number. */
export const cashflowExplainer: Policy = (e, ctx) => {
  if (e.type !== 'cashflow.negative') return null;
  return propose(e, { kind: 'explain_cashflow', weekOf: e.weekOf, text: `Week of ${e.weekOf} projects ${money(e.projected)}: ${e.drivers.join('; ')}.` }, 'auto',
    'An explanation is informational — always safe to show.', ctx);
};

/** One evening summary a day (docs/19 #13) — "the single feature that makes
 * the agent felt daily" even on a day nothing needed a decision. Purely
 * informational, same as cashflowExplainer above: persisting the proposal IS
 * the delivery (notify_owner, executeAction) — never a decision to make, so
 * always 'auto'. */
export const eveningDigest: Policy = (e, ctx) => {
  if (e.type !== 'digest.evening') return null;
  const parts = [
    `${e.jobsCompleted} job${e.jobsCompleted === 1 ? '' : 's'} done`,
    `${money(e.collected)} collected`,
    `${e.quotesOut} quote${e.quotesOut === 1 ? '' : 's'} out`,
  ];
  if (e.needsAttention > 0) parts.push(`${e.needsAttention} thing${e.needsAttention === 1 ? '' : 's'} needs you`);
  return propose(e, {
    kind: 'notify_owner',
    title: `Today: ${parts.join(', ')}`,
    body: e.needsAttention > 0
      ? 'Check the Agent tab for what needs a decision.'
      : "Nothing needs a decision today — just a wrap-up.",
  }, 'auto', 'End-of-day summary — informational, always safe to show; never asks for a decision.', ctx);
};

/** Days a sent quote may sit unanswered before the agent drafts a nudge (O13). */
export const QUOTE_FOLLOWUP_DAYS = 3;

/** A quote that went quiet → ONE friendly nudge, the quote-side twin of the
 * invoice reminder ladder. Quotes are the revenue moment and nothing followed
 * them up. Default DRAFT, not auto: a sales touch in the owner's voice is a
 * judgment call (too pushy on a $4,900 furnace loses it), so a person taps
 * send. The detector guarantees once-per-quote and silence on reply,
 * approve, decline or expiry; the executor re-checks both at send time. */
export const quoteFollowup: Policy = (e, ctx) => {
  if (e.type !== 'estimate.stale' || e.daysSinceSent < QUOTE_FOLLOWUP_DAYS) return null;
  const amount = money(e.totalCents / 100);
  if (!e.phone) {
    return propose(e, { kind: 'notify_owner', title: `Quote gone quiet: ${e.title}`, body: `${e.customerName} hasn't answered the ${amount} quote in ${e.daysSinceSent} days and there's no phone on file — worth a call.` }, 'human',
      `Quote sent ${e.daysSinceSent} days ago with no reply, and no number to text — a person decides how to follow up.`, ctx);
  }
  const first = e.customerName.split(' ')[0] || 'there';
  return propose(e, {
    kind: 'send_quote_followup', estimateId: e.estimateId, phone: e.phone,
    text: `Hi ${first} — just checking in on the quote for "${e.title}" (${amount}) from ${e.businessName}. Any questions? You can approve it here: {link}`,
  }, 'draft',
    `Quote sent ${e.daysSinceSent} days ago with no reply — a friendly nudge drafted for you to send. Follow-ups touch the sale, so a person decides; tighten this in Trust settings.`, ctx);
};

/** A job running late with no status → customer gets an update without anyone tapping. */
export const atRiskUpdate: Policy = (e, ctx) => {
  if (e.type !== 'job.at_risk') return null;
  if (e.minutesLate < 15) return null;
  return propose(e, { kind: 'reply_customer', threadId: e.customerId, text: `Quick update: we're running about ${e.minutesLate} minutes behind on your appointment. Sorry for the wait — we'll text when the tech is on the way.` }, 'draft',
    'Lateness messages are drafted — a dispatcher confirms the ETA before it goes out.', ctx);
};


/** A new inbound lead → the owner hears about it immediately (spine, Sep 1).
 * Leads are how money walks in; notification is informational and reversible,
 * so it runs auto. Converting stays a human action on the Leads screen. */
export const leadCreated: Policy = (e, ctx) => {
  if (e.type !== 'lead.created') return null;
  return propose(e, {
    kind: 'notify_owner',
    title: `New ${e.source} lead: ${e.name}`,
    body: `${e.name} asked about ${e.trade || 'work'} via ${e.source}. Open Leads to convert to a customer + quote.`,
  }, 'auto', 'A new inbound request is time-critical and the notification is reversible — sent automatically.', ctx);
};

/** A new lead whose own words name price-book work → the quote drafts
 * itself (docs/12 reduction #5: quote in <60s). Matching is deliberately
 * transparent, not clever: an active item matches when nearly all the
 * significant words of its name appear in the lead's message (short names
 * need every word) — so "water heater is leaking, needs replacement" drafts
 * the 50-gal swap without also dragging in the tankless install. DRAFT trust — approving converts the lead to a customer
 * and creates the draft quote in one transaction; a person always reviews
 * the lines before anything is sent. No match → no proposal; a human quotes
 * it like today. */
/** The near-all-words price-book matcher (shared by quoteDrafter and the
 * driveway-estimating command): an item matches when nearly every significant
 * word (>3 chars) of its name appears in the message — 'water heater flush'
 * needs 2 of its 3 words, so a 50-gal request never drags in the tankless
 * install. Pure; capped at 5 matches by callers. */
export function matchPriceBook(message: string, book: PriceBookHit[]): PriceBookHit[] {
  const msg = message.toLowerCase();
  if (!msg.trim()) return [];
  return book.filter((it) => {
    const words = it.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    if (words.length === 0) return false;
    const hits = words.filter((w) => msg.includes(w)).length;
    const needed = Math.min(words.length, Math.max(2, words.length - 1));
    return hits >= needed;
  });
}

export const quoteDrafter: Policy = (e, ctx) => {
  if (e.type !== 'lead.created') return null;
  const book = ctx.priceBook?.(e.trade) ?? [];
  if (book.length === 0 || !e.message.trim()) return null;
  const matches = matchPriceBook(e.message, book);
  if (matches.length === 0) return null;
  const top = matches.slice(0, 5);
  const lineItems = top.map((m) => ({ description: m.name, qty: 1, unitCents: m.unitCents }));
  const total = lineItems.reduce((s, li) => s + li.qty * li.unitCents, 0);
  return propose(e, {
    kind: 'draft_estimate',
    leadId: e.leadId,
    title: `${top[0].name} — ${e.name}`,
    trade: e.trade || top[0].trade || 'general',
    lineItems,
  }, 'draft',
    `${e.name}'s request matches the price book: ${top.map((m) => `${m.name} (${money(m.unitCents / 100)})`).join(', ')}. Approving converts the lead and creates this ${money(total / 100)} draft quote — review the lines, then send.`, ctx);
};

/** A customer approved a quote → the job exists; get it on the calendar while
 * the yes is hot. With a scheduling suggestion available it proposes the
 * assignment as a DRAFT (bigger than a routine calendar move); otherwise it
 * asks a person. */
export const estimateApproved: Policy = (e, ctx) => {
  if (e.type !== 'estimate.approved') return null;
  const s = ctx.suggestTechnician?.(e.jobId);
  if (s) {
    return propose(e, { kind: 'assign_job', jobId: e.jobId, technicianId: s.technicianId, technicianName: s.technicianName, reason: s.reason }, 'draft',
      `Quote approved for ${money(e.totalCents / 100)} — the job is created. Suggested ${s.technicianName ?? 'a tech'}: ${s.reason}. Approve to schedule while the yes is hot.`, ctx);
  }
  return propose(e, { kind: 'notify_owner', title: 'Approved quote needs scheduling', body: `A ${money(e.totalCents / 100)} job was created from an approved quote and has no crew yet.` }, 'human',
    'No scheduling candidate cleared the checks — a person picks the slot.', ctx);
};

/** Paid invoice → thank the customer and ask for the review, while the good
 * feeling is fresh. AUTO by default (routine, post-payment, and the review
 * link is one the owner chose to set); the dial can tighten it. Fires only
 * when a review link is configured and the customer has a phone. */
/** Money landed → the customer gets their receipt by text, every time,
 * whatever the rail (card, check, cash — the ledger already knows). Pure
 * confirmation of a fact, so AUTO. */
export const paymentReceipt: Policy = (e, ctx) => {
  if (e.type !== 'invoice.paid' && e.type !== 'invoice.partially_paid') return null;
  if (!e.phone) return null;
  const first = e.customerName.split(' ')[0] || 'there';
  const how = e.method === 'card' ? 'by card' : e.method === 'ach' ? 'by bank transfer' : `by ${e.method}`;
  // O16: a part payment's receipt states what's still owed; only the piece
  // that clears the balance says "you're all set".
  const close = e.type === 'invoice.partially_paid'
    ? `Balance remaining: ${money(e.remaining)}. Thanks, ${first}!`
    : `Thanks, ${first} — you're all set.`;
  return propose(e, {
    kind: 'send_receipt', invoiceId: e.invoiceId, phone: e.phone,
    text: `Receipt: ${money(e.amount)} received ${how}${e.title ? ` for "${e.title}"` : ''}. ${close}`,
  }, 'auto',
    'A receipt states a fact the ledger already recorded — zero judgment involved, always sent.', ctx);
};

export const reviewAsk: Policy = (e, ctx) => {
  if (e.type !== 'invoice.paid') return null;
  if (!e.reviewLink || !e.phone) return null;
  const first = e.customerName.split(' ')[0] || 'there';
  return propose(e, {
    kind: 'send_review_ask', invoiceId: e.invoiceId, phone: e.phone,
    text: `Thanks for your business, ${first}! If we did right by you, a quick review means the world: ${e.reviewLink}`,
  }, 'auto',
    'Payment just landed — the happiest moment to ask. The link is the one the owner configured; the dial can tighten this to draft any time.', ctx);
};

/** The customer asked for quote changes from their link. Time-critical and
 * purely informational — the owner hears it in the customer's own words,
 * immediately; editing and re-sending stays a human move. */
export const changesRequested: Policy = (e, ctx) => {
  if (e.type !== 'estimate.changes_requested') return null;
  return propose(e, {
    kind: 'notify_owner',
    title: `${e.customerName} wants changes to "${e.title}"`,
    body: e.note ? `In their words: "${e.note}". Edit the quote and re-send — it's unlocked for editing.` : 'No note left — the quote is unlocked for editing; re-send when ready.',
  }, 'auto', "A customer answering a quote is the hottest moment in the funnel — the ask is relayed verbatim, and what to change stays the owner's call.", ctx);
};

/** A tech proposed added work mid-job — the owner should know scope moved
 * even before the customer answers. Informational, so AUTO. */
export const changeProposed: Policy = (e, ctx) => {
  if (e.type !== 'job.change_proposed') return null;
  return propose(e, {
    kind: 'notify_owner',
    title: `Added work proposed on "${e.title}"`,
    body: `${e.description}${e.qty > 1 ? ` ×${e.qty}` : ''} (${money((e.qty * e.unitCents) / 100)}) — ${e.customerName} was asked to OK it. It only bills if they approve.`,
  }, 'auto', 'Mid-job scope changes move money; the owner hears about every one the moment it is proposed, not at invoice time.', ctx);
};

/** The customer answered a change order — relay the yes/no immediately. */
export const changeDecided: Policy = (e, ctx) => {
  if (e.type !== 'job.change_decided') return null;
  return propose(e, {
    kind: 'notify_owner',
    title: e.approved ? `${e.customerName} approved the added work` : `${e.customerName} declined the added work`,
    body: e.approved
      ? `"${e.title}" grew by ${money(e.amountCents / 100)} — it will appear on the invoice.`
      : `The added work on "${e.title}" will NOT be billed. The original scope stands.`,
  }, 'auto', "A customer's answer on money is never held back — the crew on site needs it to keep working or stop.", ctx);
};

/** Staff minted a customer link → text it to the customer. AUTO because the
 * human decision already happened: tapping "Send quote"/"Send invoice" IS the
 * approval; the agent only saves the copy/paste into a texting app (docs/12,
 * reduction #2). `{link}` is substituted by the executor, which knows the
 * deployment's share URL. No phone on file → nothing to send; the app keeps
 * showing the link for manual delivery. */
export const shareLinkTexter: Policy = (e, ctx) => {
  if (e.type !== 'share.created') return null;
  if (!e.phone) return null;
  const first = e.customerName.split(' ')[0] || 'there';
  const text = e.shareKind === 'estimate'
    ? `Hi ${first} — your quote "${e.title}" (${money(e.totalCents / 100)}) from ${e.businessName} is ready. View and approve here: {link}`
    : e.shareKind === 'job_change'
    ? `Hi ${first} — quick OK needed on "${e.title}": the crew found added work (${money(e.totalCents / 100)}). Review and approve here: {link}`
    : `Hi ${first} — your invoice "${e.title}" (${money(e.totalCents / 100)}) from ${e.businessName}: {link}. Thank you!`;
  return propose(e, { kind: 'send_share_link', shareKind: e.shareKind, id: e.entityId, code: e.code, phone: e.phone, text }, 'auto',
    `Texted automatically — staff created this ${e.shareKind === 'estimate' ? 'quote' : e.shareKind === 'job_change' ? 'change-order' : 'invoice'} link on purpose; delivering it is the last step of that same action.`, ctx);
};

export const DEFAULT_POLICIES: Policy[] = [invoiceOnCompletion, autoAssign, reminderEscalation, inboundTriage, cashflowExplainer, eveningDigest, atRiskUpdate,
  paymentFailed,
  leadCreated,
  quoteDrafter,
  changesRequested,
  changeProposed,
  changeDecided,
  paymentReceipt,
  reviewAsk,
  estimateApproved,
  shareLinkTexter,
  quoteFollowup,
];
