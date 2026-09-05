// estimate.create / update / send / approve / decline — spine step 2.
// The quote lifecycle: draft → sent → approved | declined. Approval creates
// the JOB in the same transaction (the schema's estimate.job_id ↔ job FK
// pair) and emits estimate.approved to the outbox so the agent can propose
// scheduling. Totals are always recomputed from line items in cents — never
// trusted from the caller (rule 3: the only arithmetic here is qty × cents,
// the schema's own definition of total_cents).

import { newId } from '@field-os/types';

import type { CommandCtx, LineItemIn } from './context.ts';
import { CommandError, emitOutbox, logActivity, normalizeLineItems, requireRole } from './context.ts';

export interface EstimateRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  title: string;
  trade: string;
  status: 'draft' | 'sent' | 'changes_requested' | 'approved' | 'declined' | 'expired';
  total_cents: string | number;
}

const RETURNING = 'id, customer_id, job_id, title, trade, status, total_cents';

export interface CreateEstimateInput {
  customerId: string;
  title: string;
  trade: string;
  lineItems?: LineItemIn[];
  notes?: string;
  financingShown?: boolean;
}

export async function createEstimate(ctx: CommandCtx, input: CreateEstimateInput): Promise<EstimateRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const title = input.title?.trim();
  const trade = input.trade?.trim();
  if (!title || !trade) throw new CommandError('invalid_estimate', 'estimate needs a title and a trade');
  const { rows: customer } = await ctx.db.query(
    `select id from customer where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.customerId],
  );
  if (customer.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');

  const { rows: items, totalCents } = normalizeLineItems(input.lineItems);
  const id = newId();
  const { rows } = await ctx.db.query<EstimateRow>(
    `insert into estimate (id, tenant_id, customer_id, title, trade, line_items, notes, total_cents, financing_shown)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning ${RETURNING}`,
    [id, ctx.tenantId, input.customerId, title, trade, JSON.stringify(items), input.notes?.trim() ?? '', totalCents, input.financingShown ?? true],
  );
  await logActivity(ctx, 'estimate_created', 'estimate', id, `Estimate drafted: ${title}`);
  return rows[0];
}

export interface UpdateEstimateInput {
  title?: string;
  lineItems?: LineItemIn[];
  notes?: string;
}

/** Drafts and change-requested quotes are editable — a SENT quote is what
 * the customer saw and stays frozen until they answer or ask for changes. */
export async function updateEstimate(ctx: CommandCtx, estimateId: string, patch: UpdateEstimateInput): Promise<EstimateRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  if (patch.title !== undefined && !patch.title.trim()) throw new CommandError('invalid_estimate', 'title cannot be blank');
  const items = patch.lineItems === undefined ? null : normalizeLineItems(patch.lineItems);
  const { rows } = await ctx.db.query<EstimateRow>(
    `update estimate set
       title       = coalesce($3, title),
       line_items  = coalesce($4, line_items),
       total_cents = coalesce($5, total_cents),
       notes       = coalesce($6, notes)
     where tenant_id = $1 and id = $2 and status in ('draft', 'changes_requested')
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, patch.title?.trim() ?? null,
     items === null ? null : JSON.stringify(items.rows), items === null ? null : items.totalCents,
     patch.notes?.trim() ?? null],
  );
  if (rows.length === 0) throw new CommandError('not_draft', 'only a draft or changes-requested estimate can be edited');
  return rows[0];
}

export async function sendEstimate(ctx: CommandCtx, estimateId: string): Promise<EstimateRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows } = await ctx.db.query<EstimateRow>(
    `update estimate set status = 'sent', sent_at = $3
     where tenant_id = $1 and id = $2 and status in ('draft', 'changes_requested')
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, ctx.now()],
  );
  if (rows.length === 0) throw new CommandError('not_draft', 'only a draft or changes-requested estimate can be sent');
  await logActivity(ctx, 'estimate_sent', 'estimate', estimateId, `Estimate sent: ${rows[0].title}`);
  return rows[0];
}

/**
 * The customer asked for changes from their share link. The quote unfreezes
 * for editing, the note travels with the event so the owner reads the ask in
 * the customer's own words, and re-sending goes back to 'sent'.
 */
export async function requestEstimateChanges(ctx: CommandCtx, estimateId: string, note: string): Promise<EstimateRow> {
  const { rows } = await ctx.db.query<EstimateRow>(
    `update estimate set status = 'changes_requested'
     where tenant_id = $1 and id = $2 and status = 'sent'
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId],
  );
  if (rows.length === 0) throw new CommandError('not_sent', 'only a sent quote can have changes requested');
  const trimmed = note.trim().slice(0, 500);
  await emitOutbox(ctx, 'estimate.changes_requested', { estimateId, note: trimmed });
  await logActivity(ctx, 'estimate_changes_requested', 'estimate', estimateId,
    trimmed ? `Customer asked for changes: "${trimmed}"` : 'Customer asked for changes to the quote');
  return rows[0];
}

export interface ApproveEstimateResult {
  estimate: EstimateRow;
  jobId: string;
}

/**
 * Customer said yes → the estimate locks and the JOB is born in the same
 * transaction, unscheduled, carrying the estimate's scope and line items.
 * Dispatch schedules it from the board (jobs.ts).
 */
export async function approveEstimate(ctx: CommandCtx, estimateId: string): Promise<ApproveEstimateResult> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows: found } = await ctx.db.query<EstimateRow & { line_items: unknown; notes: string }>(
    `select ${RETURNING}, line_items, notes from estimate
     where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, estimateId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such estimate in this tenant');
  const est = found[0];
  if (est.status === 'approved') throw new CommandError('already_decided', 'this estimate is already approved');
  if (est.status !== 'sent') throw new CommandError('not_sent', 'only a sent estimate can be approved');

  const jobId = newId();
  const { rows: customer } = await ctx.db.query<{ address: string }>(
    `select address from customer where tenant_id = $1 and id = $2`,
    [ctx.tenantId, est.customer_id],
  );
  await ctx.db.query(
    `insert into job (id, tenant_id, customer_id, estimate_id, title, trade, status, address, line_items)
     values ($1, $2, $3, $4, $5, $6, 'unscheduled', $7, $8)`,
    [jobId, ctx.tenantId, est.customer_id, estimateId, est.title, est.trade, customer[0]?.address ?? '', JSON.stringify(est.line_items)],
  );
  const { rows: updated } = await ctx.db.query<EstimateRow>(
    `update estimate set status = 'approved', decided_at = $3, job_id = $4
     where tenant_id = $1 and id = $2
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, ctx.now(), jobId],
  );
  await emitOutbox(ctx, 'estimate.approved', { estimateId, jobId, customerId: est.customer_id, totalCents: Number(est.total_cents) });
  await logActivity(ctx, 'estimate_approved', 'estimate', estimateId, `Estimate approved: ${est.title} — job created`);
  return { estimate: updated[0], jobId };
}

export async function declineEstimate(ctx: CommandCtx, estimateId: string): Promise<EstimateRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows } = await ctx.db.query<EstimateRow>(
    `update estimate set status = 'declined', decided_at = $3
     where tenant_id = $1 and id = $2 and status = 'sent'
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, ctx.now()],
  );
  if (rows.length === 0) throw new CommandError('not_sent', 'only a sent estimate can be declined');
  await logActivity(ctx, 'estimate_declined', 'estimate', estimateId, `Estimate declined: ${rows[0].title}`);
  return rows[0];
}
