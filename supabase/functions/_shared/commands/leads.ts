// lead.create / lead.convert / lead.archive — the front of the funnel.
// A lead is inbound work (text, email, website form) captured before a
// customer exists. It is decided, never deleted: converting creates the
// customer (and optionally a draft estimate) in the SAME transaction and
// stamps the links back onto the lead. lead.created goes to the outbox so the
// agent can triage new requests.

import { newId } from '@field-os/types';

import type { CommandCtx, LineItemIn } from './context.ts';
import { CommandError, emitOutbox, logActivity, normalizeLineItems, requireRole } from './context.ts';
import { notifyTeam } from './notify.ts';

export type LeadSource = 'text' | 'email' | 'website' | 'phone' | 'referral' | 'other';

export interface LeadRow {
  id: string;
  source: LeadSource;
  name: string;
  phone: string | null;
  email: string | null;
  trade: string;
  message: string;
  status: 'new' | 'contacted' | 'converted' | 'archived';
  converted_customer_id: string | null;
  converted_estimate_id: string | null;
}

export interface CreateLeadInput {
  source: LeadSource;
  name: string;
  phone?: string;
  email?: string;
  trade?: string;
  message?: string;
}

export async function createLead(ctx: CommandCtx, input: CreateLeadInput): Promise<LeadRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  const phone = input.phone?.trim() || null;
  const email = input.email?.trim() || null;
  if (!name) throw new CommandError('invalid_lead', 'lead needs a name');
  if (!phone && !email) throw new CommandError('invalid_lead', 'lead needs a phone or an email to be reachable');

  const id = newId();
  const { rows } = await ctx.db.query<LeadRow>(
    `insert into lead (id, tenant_id, source, name, phone, email, trade, message)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id, source, name, phone, email, trade, message, status, converted_customer_id, converted_estimate_id`,
    [id, ctx.tenantId, input.source, name, phone, email, input.trade?.trim() ?? '', input.message?.trim() ?? ''],
  );
  await emitOutbox(ctx, 'lead.created', { leadId: id, source: input.source, trade: input.trade ?? '', name });
  await logActivity(ctx, 'lead_created', 'lead', id, `New ${input.source} request from ${name}`);
  // Notification routing (0015): opted-in staff hear about new work without
  // watching the app. Best-effort inside notifyTeam; the lead is committed
  // regardless. The agent's in-app proposal still happens via the outbox.
  await notifyTeam(ctx, 'leads',
    `New lead: ${name}${input.trade?.trim() ? ` (${input.trade.trim()})` : ''} — ${(input.message?.trim() || 'no message').slice(0, 100)}`);
  return rows[0];
}

export interface ConvertLeadInput {
  /** Optional draft estimate created alongside the customer, pre-filled from the request. */
  estimate?: { title: string; trade: string; lineItems?: LineItemIn[] };
  /** Address collected during the conversion call, if any. */
  address?: string;
}

export interface ConvertLeadResult {
  lead: LeadRow;
  customerId: string;
  estimateId: string | null;
}

export async function convertLead(ctx: CommandCtx, leadId: string, input: ConvertLeadInput = {}): Promise<ConvertLeadResult> {
  requireRole(ctx, ['owner', 'dispatcher']);

  const { rows: found } = await ctx.db.query<LeadRow>(
    `select id, source, name, phone, email, trade, message, status, converted_customer_id, converted_estimate_id
     from lead where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, leadId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such lead in this tenant');
  const lead = found[0];
  if (lead.status === 'converted') throw new CommandError('already_converted', 'this lead is already a customer');
  if (lead.status === 'archived') throw new CommandError('archived', 'this lead was archived — restore it first');

  // The customer inherits the lead's contact details; phone is required on
  // customer, so an email-only lead gets a placeholder the owner completes.
  const customerId = newId();
  await ctx.db.query(
    `insert into customer (id, tenant_id, name, phone, email, address)
     values ($1, $2, $3, $4, $5, $6)`,
    [customerId, ctx.tenantId, lead.name, lead.phone ?? '', lead.email, input.address?.trim() ?? ''],
  );

  let estimateId: string | null = null;
  if (input.estimate) {
    const title = input.estimate.title?.trim();
    const trade = input.estimate.trade?.trim();
    if (!title || !trade) throw new CommandError('invalid_estimate', 'estimate needs a title and a trade');
    const { rows: items, totalCents } = normalizeLineItems(input.estimate.lineItems);
    estimateId = newId();
    await ctx.db.query(
      `insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status)
       values ($1, $2, $3, $4, $5, $6, $7, 'draft')`,
      [estimateId, ctx.tenantId, customerId, title, trade, items, totalCents],
    );
  }

  const { rows: updated } = await ctx.db.query<LeadRow>(
    `update lead set status = 'converted', converted_customer_id = $3, converted_estimate_id = $4, decided_at = $5
     where tenant_id = $1 and id = $2
     returning id, source, name, phone, email, trade, message, status, converted_customer_id, converted_estimate_id`,
    [ctx.tenantId, leadId, customerId, estimateId, ctx.now()],
  );
  await logActivity(
    ctx,
    'lead_converted',
    'lead',
    leadId,
    `${lead.name} converted to a customer${estimateId ? ' with a draft quote' : ''}`,
  );
  return { lead: updated[0], customerId, estimateId };
}

export async function archiveLead(ctx: CommandCtx, leadId: string): Promise<void> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query(
    `update lead set status = 'archived', decided_at = $3
     where tenant_id = $1 and id = $2 and status in ('new', 'contacted')
     returning id`,
    [ctx.tenantId, leadId, ctx.now()],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no open lead with that id in this tenant');
}
