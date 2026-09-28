/**
 * Payrocket agent spine — Notice → Decide → Act-or-handoff.
 *
 * Domain events are facts ("this invoice just went overdue"). Policies map an
 * event to a proposed action with a TRUST LEVEL:
 *   auto  — reversible and unambiguous: perform it, log it, tell the human after.
 *   draft — do the work, but a human taps "send"/"approve".
 *   human — never act; route to a person with context attached.
 * The trust level is per (action, context), not per feature — the same
 * "send reminder" is auto on the 1st reminder and draft once a customer is
 * frustrated. Pure TypeScript; no React. Tested in tests/agent.test.ts.
 * In production the worker persists every Proposal to the `proposal` table
 * (supabase/migrations/0001_init.sql) before any side effect.
 */

export type DomainEvent =
  | { type: 'job.completed'; at: string; jobId: string; customerId: string; technicianId: string | null; hasInvoice: boolean; amount: number; title: string; estimateTotal: number | null }
  | { type: 'job.created'; at: string; jobId: string; technicianId: string | null; trade: string; date: string; address?: string; title?: string; startTime?: string; endTime?: string }
  | { type: 'invoice.overdue'; at: string; invoiceId: string; customerId: string; amount: number; daysOverdue: number; remindersSent: number; daysSinceLastReminder: number | null }
  | { type: 'invoice.paid'; at: string; invoiceId: string; customerId: string; amount: number; method: string; customerName: string; phone: string | null; reviewLink: string; title: string }
  /** O16: part of an invoice was paid; `remaining` is still owed. No review ask until it's paid in full. */
  | { type: 'invoice.partially_paid'; at: string; invoiceId: string; customerId: string; amount: number; remaining: number; method: string; customerName: string; phone: string | null; title: string }
  | { type: 'payment.failed'; at: string; invoiceId: string; customerId: string; amount: number; reason: string }
  | { type: 'message.received'; at: string; threadId: string; customerId: string; text: string }
  | { type: 'cashflow.negative'; at: string; weekOf: string; projected: number; drivers: string[] }
  | { type: 'job.at_risk'; at: string; jobId: string; customerId: string; minutesLate: number }
  | { type: 'lead.created'; at: string; leadId: string; source: string; trade: string; name: string; message: string; phone: string | null }
  | { type: 'estimate.approved'; at: string; estimateId: string; jobId: string; customerId: string; totalCents: number }
  | { type: 'estimate.changes_requested'; at: string; estimateId: string; title: string; customerName: string; note: string }
  | { type: 'job.change_proposed'; at: string; jobId: string; title: string; customerName: string; description: string; qty: number; unitCents: number }
  | { type: 'job.change_decided'; at: string; jobId: string; title: string; customerName: string; approved: boolean; amountCents: number }
  | { type: 'share.created'; at: string; shareKind: 'estimate' | 'invoice' | 'job_change'; entityId: string; code: string; title: string; totalCents: number; businessName: string; customerName: string; phone: string | null }
  | { type: 'digest.evening'; at: string; date: string; jobsCompleted: number; collected: number; quotesOut: number; needsAttention: number }
  | { type: 'estimate.stale'; at: string; estimateId: string; customerId: string; title: string; totalCents: number; daysSinceSent: number; customerName: string; phone: string | null; businessName: string };

export type TrustLevel = 'auto' | 'draft' | 'human';

/** One active price-book row, as the quote drafter sees it. */
export interface PriceBookHit { id: string; name: string; unit: string; unitCents: number; trade: string }

/** What the agent proposes to do. Each kind maps to one app action the UI can execute. */
export type AgentAction =
  | { kind: 'assign_job'; jobId: string; technicianId: string; technicianName?: string; reason: string }
  | { kind: 'draft_invoice'; jobId: string; amount: number }
  | { kind: 'draft_estimate'; leadId: string; title: string; trade: string; lineItems: { description: string; qty: number; unitCents: number }[] }
  | { kind: 'send_reminder'; invoiceId: string; channel: 'sms' | 'email' | 'call'; text: string }
  /** A nudge on a quote that went quiet; `{link}` is filled with a fresh quote link at send time. */
  | { kind: 'send_quote_followup'; estimateId: string; phone: string; text: string }
  | { kind: 'send_share_link'; shareKind: 'estimate' | 'invoice' | 'job_change'; id: string; code: string; phone: string; text: string }
  | { kind: 'send_review_ask'; invoiceId: string; phone: string; text: string }
  | { kind: 'send_receipt'; invoiceId: string; phone: string; text: string }
  | { kind: 'reply_customer'; threadId: string; text: string }
  | { kind: 'notify_owner'; title: string; body: string }
  | { kind: 'page_oncall'; reason: string; threadId?: string }
  | { kind: 'explain_cashflow'; weekOf: string; text: string };

export interface Proposal {
  id: string;
  createdAt: string;
  event: DomainEvent;
  action: AgentAction;
  trust: TrustLevel;
  /** why this trust level — shown to the human, logged either way */
  rationale: string;
  status: 'pending' | 'executed' | 'approved' | 'dismissed';
}

/** What a policy may look at. Kept narrow so policies stay testable. */
export interface PolicyContext {
  now: string;
  /** trust the business has granted the agent, per action kind — the owner's dial */
  trustOverrides?: Partial<Record<AgentAction['kind'], TrustLevel>>;
  /** ranked technician suggestion for a job, if the scheduler has one */
  suggestTechnician?: (jobId: string) => { technicianId: string; technicianName?: string; reason: string } | null;
  /** the tenant's active price book for a trade ('' matches any) — quote drafting raw material */
  priceBook?: (trade: string) => PriceBookHit[];
  /** the next two real openings for a customer's reschedule, if the board can offer any */
  nextOpenings?: (customerId: string) => string[];
  /** is this customer flagged (complaint, dispute, VIP)? */
  customerFlag?: (customerId: string) => 'none' | 'frustrated' | 'vip';
  /** lookup for auto-answers */
  lookup?: {
    nextAppointment?: (customerId: string) => { when: string; technicianName: string; etaMinutes?: number } | null;
    balanceDue?: (customerId: string) => { amount: number; invoiceIds: string[]; payLink?: string } | null;
  };
}

export type Policy = (event: DomainEvent, ctx: PolicyContext) => Proposal[] | Proposal | null;
