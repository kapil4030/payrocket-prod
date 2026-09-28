// estimate.create / update / send / approve / decline — spine step 2.
// The quote lifecycle: draft → sent → approved | declined. Approval creates
// the JOB in the same transaction (the schema's estimate.job_id ↔ job FK
// pair) and emits estimate.approved to the outbox so the agent can propose
// scheduling. Totals are always recomputed from line items in cents — never
// trusted from the caller (rule 3: the only arithmetic here is qty × cents,
// the schema's own definition of total_cents).

import { depositTaxSplit, salesTax } from '@field-os/ledger';
import { newId } from '@field-os/types';

import type { CommandCtx, LineItemIn } from './context.ts';
import { assertSmsAllowed } from '../optout.ts';
import { CommandError, emitOutbox, logActivity, normalizeLineItems, requireRole, tenantTaxRateBps } from './context.ts';
import { sendInvoice } from './invoices.ts';
// share.ts imports this module, so the deposit pay link is signed directly
// (same claims shape as createShareLink) rather than importing it back.
import { signJwt } from '../jwt.ts';

export interface EstimateRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  title: string;
  trade: string;
  status: 'draft' | 'sent' | 'changes_requested' | 'approved' | 'declined' | 'expired';
  total_cents: string | number;
  deposit_cents: string | number;
  tax_cents: string | number;
  tax_rate_bps: number;
}

const RETURNING = 'id, customer_id, job_id, title, trade, status, total_cents, deposit_cents, tax_cents, tax_rate_bps';

/** Stored line rows (snake_case jsonb) → salesTax's input shape. */
function taxInput(rows: object[]): { qty: number; unitCents: number; taxable?: boolean }[] {
  return (rows as { qty: number; unit_cents: number; taxable?: boolean }[])
    .map((r) => ({ qty: r.qty, unitCents: r.unit_cents, taxable: r.taxable }));
}

/** Deposit ask (0013): integer cents, never more than the quote itself. */
function checkDeposit(depositCents: number | undefined, totalCents: number): number | null {
  if (depositCents === undefined) return null;
  if (!Number.isInteger(depositCents) || depositCents < 0) {
    throw new CommandError('invalid_deposit', 'depositCents must be non-negative integer cents');
  }
  if (depositCents > totalCents) throw new CommandError('invalid_deposit', 'a deposit cannot exceed the quote total');
  return depositCents;
}

export interface CreateEstimateInput {
  customerId: string;
  title: string;
  trade: string;
  lineItems?: LineItemIn[];
  notes?: string;
  financingShown?: boolean;
  /** Ask for this much up front; approval creates + texts the deposit invoice. */
  depositCents?: number;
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

  const { rows: items } = normalizeLineItems(input.lineItems);
  // Sales tax (0023): computed from the tenant's rate at CREATE time and
  // STORED — a later rate change never mutates this quote. total_cents is
  // the grand total the customer approves (subtotal + tax).
  const rateBps = await tenantTaxRateBps(ctx);
  const tax = salesTax(taxInput(items), rateBps);
  const deposit = checkDeposit(input.depositCents, tax.totalCents) ?? 0;
  const id = newId();
  const { rows } = await ctx.db.query<EstimateRow>(
    `insert into estimate (id, tenant_id, customer_id, title, trade, line_items, notes, total_cents, financing_shown, deposit_cents, tax_cents, tax_rate_bps)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning ${RETURNING}`,
    [id, ctx.tenantId, input.customerId, title, trade, items, input.notes?.trim() ?? '', tax.totalCents, input.financingShown ?? true, deposit, tax.taxCents, rateBps],
  );
  await logActivity(ctx, 'estimate_created', 'estimate', id, `Estimate drafted: ${title}`);
  return rows[0];
}

export interface UpdateEstimateInput {
  title?: string;
  lineItems?: LineItemIn[];
  notes?: string;
  depositCents?: number;
}

/** Drafts and change-requested quotes are editable — a SENT quote is what
 * the customer saw and stays frozen until they answer or ask for changes. */
export async function updateEstimate(ctx: CommandCtx, estimateId: string, patch: UpdateEstimateInput): Promise<EstimateRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  if (patch.title !== undefined && !patch.title.trim()) throw new CommandError('invalid_estimate', 'title cannot be blank');
  const items = patch.lineItems === undefined ? null : normalizeLineItems(patch.lineItems);
  // New items → recompute tax at the quote's STORED rate (fixed at creation;
  // an owner changing the shop default later never mutates this quote).
  let newTotals: { taxCents: number; totalCents: number } | null = null;
  if (items !== null) {
    const { rows: cur } = await ctx.db.query<{ tax_rate_bps: number }>(
      `select tax_rate_bps from estimate where tenant_id = $1 and id = $2`,
      [ctx.tenantId, estimateId],
    );
    if (cur.length === 0) throw new CommandError('not_found', 'no such estimate in this tenant');
    newTotals = salesTax(taxInput(items.rows), Number(cur[0].tax_rate_bps ?? 0));
  }
  const { rows } = await ctx.db.query<EstimateRow>(
    `update estimate set
       title       = coalesce($3, title),
       line_items  = coalesce($4, line_items),
       total_cents = coalesce($5, total_cents),
       notes       = coalesce($6, notes),
       deposit_cents = coalesce($7, deposit_cents),
       tax_cents   = coalesce($8, tax_cents)
     where tenant_id = $1 and id = $2 and status in ('draft', 'changes_requested')
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, patch.title?.trim() ?? null,
     items === null ? null : items.rows, newTotals === null ? null : newTotals.totalCents,
     patch.notes?.trim() ?? null,
     patch.depositCents === undefined ? null : patch.depositCents,
     newTotals === null ? null : newTotals.taxCents],
  );
  if (rows.length === 0) throw new CommandError('not_draft', 'only a draft or changes-requested estimate can be edited');
  // Validate the deposit against the row as it now stands (items may have changed too).
  checkDeposit(Number(rows[0].deposit_cents), Number(rows[0].total_cents));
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
  /** Set when the quote asked for a deposit — created + sent in this same tx. */
  depositInvoiceId?: string;
  /** Signed /s code for that deposit invoice, so the page the customer just
   * approved on can offer "Pay your deposit now" without another text hop. */
  depositShareCode?: string;
  /** True only when a REAL text carried the pay link (live rails, phone on
   * file, not opted out) — the approve page must not claim a text on mock. */
  depositTexted?: boolean;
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
    [jobId, ctx.tenantId, est.customer_id, estimateId, est.title, est.trade, customer[0]?.address ?? '', est.line_items],
  );
  const { rows: updated } = await ctx.db.query<EstimateRow>(
    `update estimate set status = 'approved', decided_at = $3, job_id = $4
     where tenant_id = $1 and id = $2
     returning ${RETURNING}`,
    [ctx.tenantId, estimateId, ctx.now(), jobId],
  );
  await emitOutbox(ctx, 'estimate.approved', { estimateId, jobId, customerId: est.customer_id, totalCents: Number(est.total_cents) });
  await logActivity(ctx, 'estimate_approved', 'estimate', estimateId, `Estimate approved: ${est.title} — job created`);

  // Deposit-asap (0013): the yes moment is when people pay. The deposit
  // invoice is born SENT in this same transaction; the pay link is texted
  // best-effort (a rail hiccup never un-approves a quote).
  let depositInvoiceId: string | undefined;
  let depositShareCode: string | undefined;
  let depositTexted = false;
  const deposit = Number(est.deposit_cents ?? 0);
  if (deposit > 0) {
    depositInvoiceId = newId();
    // job_id stays NULL: the job's one non-void invoice slot (0001's
    // invoice_one_per_job) belongs to the FINAL bill; the deposit hangs off
    // the estimate, which is also how the final bill finds it to credit.
    // docs/21 T1: the deposit carries its proportional slice of the quote's
    // tax, so the final bill owes only the rest and can never owe more tax
    // than its own amount. The ASK is unchanged — tax is inside the deposit.
    const { depositTaxCents } = depositTaxSplit(deposit, Number(est.tax_cents ?? 0), Number(est.total_cents));
    await ctx.db.query(
      `insert into invoice (id, tenant_id, customer_id, estimate_id, title, line_items, amount_cents, status, is_deposit, tax_cents, tax_rate_bps)
       values ($1, $2, $3, $4, $5, $6, $7, 'draft', true, $8, $9)`,
      [depositInvoiceId, ctx.tenantId, est.customer_id, estimateId, `Deposit — ${est.title}`,
       [{ description: `Deposit to schedule "${est.title}"`, qty: 1, unit_cents: deposit }], deposit,
       depositTaxCents, Number(est.tax_rate_bps ?? 0)],
    );
    await sendInvoice(ctx, depositInvoiceId);
    if (ctx.rails) {
      try {
        const exp = Math.floor(Date.parse(ctx.now()) / 1000) + 30 * 86400;
        const { rows: cust } = await ctx.db.query<{ phone: string; name: string; link_epoch: number }>(
          `select phone, name, link_epoch from customer where tenant_id = $1 and id = $2`,
          [ctx.tenantId, est.customer_id],
        );
        depositShareCode = await signJwt(
          { sub: depositInvoiceId, tid: ctx.tenantId, kind: 'share', st: 'invoice', exp, ep: Number(cust[0]?.link_epoch ?? 0) },
          ctx.rails.shareSecret);
        if (cust[0]?.phone) {
          await assertSmsAllowed(ctx.db, ctx.tenantId, cust[0].phone);
          await ctx.rails.sendSms(cust[0].phone,
            `Thanks for approving "${est.title}"! One tap to pay your ${money(deposit)} deposit and lock in your spot: ${ctx.rails.shareBaseUrl}${depositShareCode}`, { db: ctx.db, tenantId: ctx.tenantId });
          depositTexted = !String(ctx.rails.mode).startsWith('mock');
        }
      } catch { /* the text is a courtesy; the invoice itself is committed */ }
    }
  }
  return { estimate: updated[0], jobId, depositInvoiceId, depositShareCode, depositTexted };
}

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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
