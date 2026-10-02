// expense.log — a tech (or the office) logs non-part spend against a job:
// permits, dump fees, supply runs. One balanced ledger event (rule 3: the
// arithmetic and the postings come from @field-os/ledger's expenseLogged),
// ref'd to the job so job.costing and the QBO journal export pick it up with
// zero extra wiring. Idempotency-keyed like every money write.
import { newId } from '@field-os/types';
import { expenseLogged } from '@field-os/ledger';
import type { LedgerEvent } from '@field-os/ledger';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireOnJob, requireRole } from './context.ts';

export interface LogExpenseInput {
  jobId: string;
  amountCents: number;
  description: string;
}

export interface LogExpenseResult {
  eventId: string;
  jobId: string;
  amountCents: number;
  description: string;
}

/** Same single-code-path insert the invoice commands use (ADR-3 shape). */
async function writeLedger(ctx: CommandCtx, ev: LedgerEvent, idempotencyKey: string): Promise<string> {
  const { rows: existing } = await ctx.db.query<{ id: string }>(
    `select id from ledger_event where tenant_id = $1 and idempotency_key = $2 limit 1`,
    [ctx.tenantId, idempotencyKey],
  );
  if (existing.length) return existing[0].id;

  const eventId = newId();
  const refs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev.refs)) {
    if (v !== undefined && v !== null) refs[k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase())] = v;
  }
  await ctx.db.query(
    `insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [eventId, ctx.tenantId, ev.kind, ev.at, ev.amountCents, ev.memo, refs, idempotencyKey],
  );
  let seq = 0;
  for (const p of ev.postings) {
    await ctx.db.query(
      `insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values ($1, $2, $3, $4, $5, $6)`,
      [newId(), ctx.tenantId, eventId, p.account, p.deltaCents, seq++],
    );
  }
  return eventId;
}

export async function logExpense(ctx: CommandCtx, input: LogExpenseInput): Promise<LogExpenseResult> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireOnJob(ctx, input.jobId);
  const description = input.description?.trim();
  if (!description) throw new CommandError('invalid_expense', 'say what the money went to');
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new CommandError('invalid_expense', 'amountCents must be positive integer cents');
  }

  const { rows: jobs } = await ctx.db.query<{ id: string; title: string }>(
    `select id, title from job where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.jobId],
  );
  if (jobs.length === 0) throw new CommandError('not_found', 'no such job in this tenant');

  const ev = expenseLogged(ctx.now(), ctx.actorId, input.amountCents / 100, { jobId: input.jobId }, description);
  const eventId = await writeLedger(ctx, ev, `expense:${input.jobId}:${newId()}`);
  await logActivity(ctx, 'expense_logged', 'job', input.jobId,
    `Expense on "${jobs[0].title}": ${description} ($${(input.amountCents / 100).toFixed(2)})`);
  return { eventId, jobId: input.jobId, amountCents: input.amountCents, description };
}
