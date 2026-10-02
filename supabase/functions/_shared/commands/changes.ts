// Mid-job change orders (field research J3): the tech finds the broken
// flange, proposes the added work from the job, the customer taps Approve on
// their phone, and the job's line items — and therefore the invoice — update,
// all linked. The pending line lives INSIDE job.line_items jsonb with an
// `approval` key ('pending' | 'approved' | 'declined'), the same shape the
// prototype proved out; nothing pending or declined is ever billable
// (invoice.createFromJob filters — never lose OR overstate money).
import type { CommandCtx } from './context.ts';
import { CommandError, emitOutbox, logActivity, requireOnJob, requireRole } from './context.ts';

export interface ChangeLineItem {
  description: string;
  qty: number;
  unit_cents: number;
  approval?: 'pending' | 'approved' | 'declined';
}

export interface ProposeChangeInput {
  jobId: string;
  description: string;
  qty: number;
  unitCents: number;
}

export interface ProposeChangeResult {
  jobId: string;
  description: string;
  qty: number;
  unitCents: number;
  pendingCount: number;
}

export interface DecideChangeResult {
  jobId: string;
  approved: boolean;
  amountCents: number;
  decidedCount: number;
}

async function loadJob(ctx: CommandCtx, jobId: string): Promise<{ title: string; status: string; items: ChangeLineItem[] }> {
  const { rows } = await ctx.db.query<{ title: string; status: string; line_items: ChangeLineItem[] }>(
    `select title, status::text as status, line_items from job where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, jobId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such job in this tenant');
  return { title: rows[0].title, status: rows[0].status, items: rows[0].line_items ?? [] };
}

export async function proposeChange(ctx: CommandCtx, input: ProposeChangeInput): Promise<ProposeChangeResult> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireOnJob(ctx, input.jobId);
  const description = input.description?.trim();
  if (!description) throw new CommandError('invalid_change', 'describe the added work');
  const qty = Math.trunc(input.qty);
  if (!Number.isFinite(qty) || qty < 1) throw new CommandError('invalid_change', 'qty must be at least 1');
  if (!Number.isInteger(input.unitCents) || input.unitCents <= 0) {
    throw new CommandError('invalid_change', 'unitCents must be positive integer cents');
  }

  const job = await loadJob(ctx, input.jobId);
  const { rows: inv } = await ctx.db.query<{ id: string }>(
    `select id from invoice where tenant_id = $1 and job_id = $2 and status <> 'void' limit 1`,
    [ctx.tenantId, input.jobId],
  );
  if (inv.length > 0 || job.status === 'invoiced' || job.status === 'paid') {
    throw new CommandError('already_invoiced', 'this job is already billed — quote the extra work separately');
  }

  const items = [...job.items, { description, qty, unit_cents: input.unitCents, approval: 'pending' as const }];
  await ctx.db.query(
    `update job set line_items = $3, updated_at = now() where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.jobId, items],
  );
  await logActivity(ctx, 'job_updated', 'job', input.jobId,
    `Change order proposed on "${job.title}": ${description} ($${((qty * input.unitCents) / 100).toFixed(2)}) — waiting on the customer's OK`);
  await emitOutbox(ctx, 'job.change_proposed', {
    jobId: input.jobId, description, qty, unitCents: input.unitCents,
  });
  return { jobId: input.jobId, description, qty, unitCents: input.unitCents, pendingCount: items.filter((i) => i.approval === 'pending').length };
}

/** The customer's answer (via their share link, or staff recording it):
 * every pending line flips at once — the link was minted for this proposal
 * and a partial yes is a phone call, not a form. */
export async function decideJobChange(ctx: CommandCtx, jobId: string, approved: boolean): Promise<DecideChangeResult> {
  // The customer's own answer arrives through their share link; staff may RECORD one (a phone yes), but never the
  // tech who proposed it — r5 M4: propose → self-approve → invoice billed a customer with no customer action.
  requireRole(ctx, ['owner', 'dispatcher']);
  const job = await loadJob(ctx, jobId);
  const pending = job.items.filter((i) => i.approval === 'pending');
  if (pending.length === 0) throw new CommandError('nothing_pending', 'no added work is waiting for a decision');

  const items = job.items.map((i) => (i.approval === 'pending' ? { ...i, approval: approved ? ('approved' as const) : ('declined' as const) } : i));
  await ctx.db.query(
    `update job set line_items = $3, updated_at = now() where tenant_id = $1 and id = $2`,
    [ctx.tenantId, jobId, items],
  );
  const amountCents = pending.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  await logActivity(ctx, 'job_updated', 'job', jobId,
    approved
      ? `Customer approved the added work on "${job.title}" ($${(amountCents / 100).toFixed(2)}) — it will appear on the invoice`
      : `Customer declined the added work on "${job.title}" — it will NOT be billed`);
  await emitOutbox(ctx, 'job.change_decided', { jobId, approved, amountCents });
  return { jobId, approved, amountCents, decidedCount: pending.length };
}
