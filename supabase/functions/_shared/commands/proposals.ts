// proposal.approve / proposal.dismiss — the human half of the trust loop —
// and executeAction(), the ONE place a Proposal's action becomes a real
// command call. The worker uses executeAction for `auto` proposals; approve
// uses it when a person taps yes on a `draft`. Both paths therefore execute
// byte-identical code, and an action kind with no rail yet refuses loudly
// (unsupported_action) instead of pretending.

import type { AgentAction, Proposal } from '@field-os/agent';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from './context.ts';
import { assertSmsAllowed } from '../optout.ts';
import { CommandError, logActivity, requireRole } from './context.ts';
import { assignTechnician } from './jobs.ts';
import { convertLead } from './leads.ts';
import { createInvoiceFromJob } from './invoices.ts';
import { createShareLink } from '../share.ts';

export interface ProposalRow {
  id: string;
  trust: 'auto' | 'draft' | 'human';
  status: 'pending' | 'executed' | 'approved' | 'dismissed' | 'failed';
  rationale: string;
  action: AgentAction;
  decided_by: string | null;
  executed_at: string | null;
}

const RETURNING = 'id, trust, status, rationale, action, decided_by, executed_at';

/** Where an executed action lands in the activity log (invariant 12). */
export function entityOf(action: AgentAction): { type: string; id: string } {
  switch (action.kind) {
    case 'assign_job':
    case 'draft_invoice':
      return { type: 'job', id: action.jobId };
    case 'draft_estimate':
      return { type: 'lead', id: action.leadId };
    case 'send_quote_followup':
      return { type: 'estimate', id: action.estimateId };
    case 'send_reminder':
    case 'send_review_ask':
    case 'send_receipt':
      return { type: 'invoice', id: action.invoiceId };
    case 'send_share_link':
      return { type: action.shareKind, id: action.id };
    case 'reply_customer':
      return { type: 'thread', id: action.threadId };
    case 'explain_cashflow':
      return { type: 'cashflow', id: action.weekOf };
    case 'page_oncall':
      return { type: 'thread', id: action.threadId ?? '-' };
    case 'notify_owner':
    default:
      return { type: 'agent', id: '-' };
  }
}

/**
 * Perform the action. Returns a one-line summary for the activity log.
 * Throws CommandError for refusals (missing rows, no rail yet) — callers
 * decide whether that fails a request (approve) or marks the proposal
 * `failed` (worker, inside a savepoint).
 */
export async function executeAction(ctx: CommandCtx, action: AgentAction): Promise<{ summary: string }> {
  switch (action.kind) {
    case 'assign_job': {
      await assignTechnician(ctx, action.jobId, action.technicianId);
      return { summary: `Assigned ${action.technicianName ?? action.technicianId} — ${action.reason}` };
    }
    case 'draft_invoice': {
      const inv = await createInvoiceFromJob(ctx, action.jobId);
      return { summary: `Invoice drafted: ${inv.title}` };
    }
    // Informational actions: persisting the proposal IS the delivery — the
    // app's agent surface reads pending/executed proposals directly.
    case 'notify_owner':
      return { summary: action.title };
    case 'explain_cashflow':
      return { summary: `Cash-flow note for week of ${action.weekOf}` };
    case 'page_oncall':
      return { summary: `On-call paged: ${action.reason}` };
    // Messaging actions go through ctx.rails (mock by default) — send LAST,
    // after all reads, so a savepoint rollback can't strand a sent message.
    case 'send_review_ask': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      await assertSmsAllowed(ctx.db, ctx.tenantId, action.phone);
      await rails.sendSms(action.phone, action.text, { db: ctx.db, tenantId: ctx.tenantId });
      return { summary: `Review ask texted to ${action.phone} (${rails.mode})` };
    }
    case 'send_receipt': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      await assertSmsAllowed(ctx.db, ctx.tenantId, action.phone);
      await rails.sendSms(action.phone, action.text, { db: ctx.db, tenantId: ctx.tenantId });
      return { summary: `Receipt texted to ${action.phone} (${rails.mode})` };
    }
    case 'send_share_link': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      const url = rails.shareBaseUrl + action.code;
      await assertSmsAllowed(ctx.db, ctx.tenantId, action.phone);
      await rails.sendSms(action.phone, action.text.replaceAll('{link}', url), { db: ctx.db, tenantId: ctx.tenantId });
      return { summary: `Texted the ${action.shareKind === 'estimate' ? 'quote' : 'invoice'} link to ${action.phone} (${rails.mode})` };
    }
    // O13: the quote nudge. Re-check silence at SEND time (a draft can sit in
    // the Agent tab for days): still 'sent', and no customer message since.
    case 'send_quote_followup': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      const { rows } = await ctx.db.query<{ status: string; answered: boolean }>(
        `select e.status::text as status,
                exists (select 1 from message m where m.tenant_id = e.tenant_id and m.customer_id = e.customer_id
                          and m.direction = 'in' and m.created_at > e.sent_at) as answered
         from estimate e where e.tenant_id = $1 and e.id = $2`,
        [ctx.tenantId, action.estimateId],
      );
      if (rows.length === 0) throw new CommandError('not_found', 'no such quote');
      if (rows[0].status !== 'sent' || rows[0].answered) {
        throw new CommandError('no_longer_needed', rows[0].status !== 'sent'
          ? `the quote is already ${rows[0].status} — no follow-up needed`
          : 'the customer has replied since — answer them in the thread instead');
      }
      await assertSmsAllowed(ctx.db, ctx.tenantId, action.phone);
      const link = await createShareLink(ctx.db, rails.shareSecret, { tenantId: ctx.tenantId, actorRole: ctx.actorRole }, 'estimate', action.estimateId);
      await rails.sendSms(action.phone, action.text.replaceAll('{link}', rails.shareBaseUrl + link.code), { db: ctx.db, tenantId: ctx.tenantId });
      return { summary: `Quote follow-up texted to ${action.phone} (${rails.mode})` };
    }
    case 'send_reminder': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      const { rows } = await ctx.db.query<{ phone: string; email: string }>(
        `select c.phone, c.email from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
         where i.tenant_id = $1 and i.id = $2`,
        [ctx.tenantId, action.invoiceId],
      );
      if (rows.length === 0) throw new CommandError('not_found', 'no such invoice');
      const to = action.channel === 'email' ? rows[0].email : rows[0].phone;
      if (!to) throw new CommandError('no_contact', `customer has no ${action.channel === 'email' ? 'email' : 'phone'} on file — remind them another way`);
      const link = await createShareLink(ctx.db, rails.shareSecret,
        { tenantId: ctx.tenantId, actorRole: ctx.actorRole }, 'invoice', action.invoiceId);
      const body = `${action.text} Pay or view your invoice: ${rails.shareBaseUrl}${link.code}`;
      if (action.channel === 'email') await rails.sendEmail(to, 'Payment reminder', body);
      else { await assertSmsAllowed(ctx.db, ctx.tenantId, to); await rails.sendSms(to, body, { db: ctx.db, tenantId: ctx.tenantId }); }
      return { summary: `Reminder sent by ${action.channel} to ${to} (${rails.mode})` };
    }
    // Approving the drafted quote converts the lead and creates the draft
    // estimate in this same transaction (leads.ts) — one tap, one commit.
    case 'draft_estimate': {
      const res = await convertLead(ctx, action.leadId, {
        estimate: { title: action.title, trade: action.trade, lineItems: action.lineItems },
      });
      return { summary: `Lead converted; quote drafted: ${action.title} (${res.estimateId ?? 'no estimate'})` };
    }
    // The agent answers a customer thread: write the outbound row, then SMS
    // it (threadId IS the customerId — messages.ts). sender_id '' = the
    // assistant; the proposal row carries the human-readable why.
    case 'reply_customer': {
      const rails = ctx.rails;
      if (!rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
      const { rows } = await ctx.db.query<{ phone: string }>(
        `select phone from customer where tenant_id = $1 and id = $2`,
        [ctx.tenantId, action.threadId],
      );
      if (rows.length === 0) throw new CommandError('not_found', 'no such customer thread');
      if (!rows[0].phone) throw new CommandError('no_contact', 'customer has no phone on file');
      await assertSmsAllowed(ctx.db, ctx.tenantId, rows[0].phone);
      await ctx.db.query(
        `insert into message (tenant_id, id, customer_id, direction, channel, sender_id, body)
         values ($1, $2, $3, 'out', 'sms', '', $4)`,
        [ctx.tenantId, newId(), action.threadId, action.text],
      );
      await rails.sendSms(rows[0].phone, action.text, { db: ctx.db, tenantId: ctx.tenantId });
      return { summary: `Replied to the customer (${rails.mode}): ${action.text.slice(0, 80)}` };
    }
    default:
      throw new CommandError('unsupported_action', 'unknown action kind');
  }
}

/**
 * An auto action failed at execution (a rail refused, a row was gone). The
 * failure must be LOUD: the proposal is stamped failed AND a pending
 * notify_owner proposal lands in the approval queue, so a person decides the
 * retry — the assistant never retries a failed side effect blindly.
 */
export async function recordProposalFailure(
  db: Q,
  tenantId: string,
  p: Pick<Proposal, 'event' | 'action'> & { id: string },
  message: string,
): Promise<void> {
  await db.query(`update proposal set status = 'failed' where tenant_id = $1 and id = $2`, [tenantId, p.id]);
  const notice: AgentAction = {
    kind: 'notify_owner',
    title: 'An automated action failed — needs a look',
    body: `${describeFailure(p.action)} The attempt failed: ${message}. Nothing was done; handle it your way, or dismiss this.`,
  };
  await db.query(
    `insert into proposal (id, tenant_id, event, action, trust, rationale, status)
     values ($1, $2, $3, $4, 'human', $5, 'pending')`,
    [newId(), tenantId, p.event, notice,
     'The action ran at auto trust and the partner side failed — a person decides whether and how to retry.'],
  );
}

function describeFailure(a: AgentAction): string {
  switch (a.kind) {
    case 'send_share_link': return `The assistant tried to text the ${a.shareKind === 'estimate' ? 'quote' : 'invoice'} link to ${a.phone}.`;
    case 'send_reminder': return `The assistant tried to send a payment reminder by ${a.channel} for invoice ${a.invoiceId}.`;
    case 'send_quote_followup': return `The assistant tried to text a follow-up on quote ${a.estimateId}.`;
    case 'assign_job': return `The assistant tried to assign ${a.technicianName ?? 'a tech'} to a job.`;
    case 'draft_invoice': return 'The assistant tried to draft an invoice for a finished job.';
    default: return `The assistant tried to run "${a.kind}" automatically.`;
  }
}

async function loadPending(ctx: CommandCtx, proposalId: string): Promise<ProposalRow> {
  const { rows } = await ctx.db.query<ProposalRow>(
    `select ${RETURNING} from proposal where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, proposalId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such proposal in this tenant');
  if (rows[0].status !== 'pending') throw new CommandError('already_decided', `proposal is ${rows[0].status}`);
  return rows[0];
}

/** A person says yes to a draft/human proposal: execute it, stamp who decided. */
export async function approveProposal(ctx: CommandCtx, proposalId: string): Promise<ProposalRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const p = await loadPending(ctx, proposalId);
  const { summary } = await executeAction(ctx, p.action);
  const { rows } = await ctx.db.query<ProposalRow>(
    `update proposal set status = 'approved', executed_at = $3, decided_by = $4
     where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, proposalId, ctx.now(), ctx.actorId],
  );
  const ent = entityOf(p.action);
  await logActivity(ctx, 'agent_approved', ent.type, ent.id, summary);
  return rows[0];
}

/** A person says no. The decision is the audit trail (decided_by + status). */
export async function dismissProposal(ctx: CommandCtx, proposalId: string): Promise<ProposalRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  await loadPending(ctx, proposalId);
  const { rows } = await ctx.db.query<ProposalRow>(
    `update proposal set status = 'dismissed', decided_by = $3
     where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, proposalId, ctx.actorId],
  );
  return rows[0];
}
