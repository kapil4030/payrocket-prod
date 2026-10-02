// invoice.createFromJob / create (standalone) / send / void — spine step 4,
// the END of the spine for now (Sep-1 decision: money flows deferred — an
// invoice is created and SENT here; collection, settlement, and rails come
// later and nothing in this file touches a vendor).
//
// The money math is the ledger's (rule 3): sending an invoice writes the
// balanced invoice_issued event (receivables / revenue) through the
// @field-os/ledger builder; voiding a sent invoice writes invoice_voided.
// Amounts are recomputed from line items in cents — never trusted.

import { newId } from '@field-os/types';
import { allocatePartialRefund, allocateRefund, invoiceIssued, invoiceVoided, LedgerAmountError, paymentReceived, refundIssued, resolvePayment, salesTax } from '@field-os/ledger';
import type { PaymentMethod } from '@field-os/ledger';
import type { LedgerEvent } from '@field-os/ledger';

import type { CommandCtx, LineItemIn, Q } from './context.ts';
import { CommandError, emitOutbox, logActivity, normalizeLineItems, requireOnJob, requireRole, tenantTaxRateBps } from './context.ts';
import { notifyTeam } from './notify.ts';

export interface InvoiceRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  estimate_id: string | null;
  title: string;
  amount_cents: string | number;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void' | 'refunded';
  issued_on: string | null;
  due_on: string | null;
  tax_cents: string | number;
  tax_rate_bps: number;
}

const RETURNING = 'id, customer_id, job_id, estimate_id, title, amount_cents, status, issued_on, due_on, tax_cents, tax_rate_bps';
const NET_DAYS = 14;

/** Write a ledger event built by @field-os/ledger through the parameterized-Q
 * path (the Edge wrapper and PGlite tests share it). Same shape as
 * ledger-write.ts: event + postings in the caller's transaction; the deferred
 * trigger re-proves balance at commit; idempotency key makes retries safe. */
export async function writeLedger(ctx: CommandCtx, ev: LedgerEvent, idempotencyKey: string): Promise<string> {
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

/** Completed work → a draft invoice carrying the job's line items. */
export async function createInvoiceFromJob(ctx: CommandCtx, jobId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  await requireOnJob(ctx, jobId);
  const { rows: jobs } = await ctx.db.query<{
    id: string; customer_id: string; estimate_id: string | null; title: string; status: string; line_items: unknown;
  }>(
    `select id, customer_id, estimate_id, title, status, line_items from job where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, jobId],
  );
  if (jobs.length === 0) throw new CommandError('not_found', 'no such job in this tenant');
  const job = jobs[0];
  if (job.status !== 'completed') throw new CommandError('not_completed', 'finish the job before invoicing it');

  // Idempotent by intent (docs/17 P0-7): if the job already has its one
  // non-void invoice (often the agent's auto-draft), hand THAT back instead
  // of letting invoice_one_per_job turn a double tap into a raw 500.
  const { rows: existingInv } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and job_id = $2 and status <> 'void' limit 1`,
    [ctx.tenantId, jobId],
  );
  if (existingInv.length > 0) return existingInv[0];
  const all = (job.line_items as { description: string; qty: number; unit_cents: number; approval?: string }[]) ?? [];
  // Change orders: pending or declined added work is NEVER billable — only
  // what the customer OK'd (or ordinary lines with no approval field) bills.
  const items = all.filter((li) => li.approval !== 'pending' && li.approval !== 'declined')
    .map(({ approval: _a, ...li }) => li);
  if (items.length === 0) throw new CommandError('no_line_items', 'add a line item to invoice this job');
  // Sales tax (0023) on the billable WORK, before any deposit credit — a
  // prepayment reduces what's owed, never the taxable sale. The rate comes
  // from the originating QUOTE (the number the customer approved); a job
  // with no quote uses the shop default at billing time.
  let rateBps = 0;
  if (job.estimate_id) {
    const { rows: est } = await ctx.db.query<{ tax_rate_bps: number }>(
      `select tax_rate_bps from estimate where tenant_id = $1 and id = $2`,
      [ctx.tenantId, job.estimate_id],
    );
    rateBps = Number(est[0]?.tax_rate_bps ?? 0);
  } else {
    rateBps = await tenantTaxRateBps(ctx);
  }
  const tax = salesTax(items.map((li) => ({ qty: li.qty, unitCents: li.unit_cents, taxable: (li as { taxable?: boolean }).taxable })), rateBps);
  let amountCents = tax.totalCents;

  // Deposits (0013): the final bill supersedes the deposit invoice. A PAID
  // deposit is credited as a line the customer can see; an unpaid one is
  // voided here (its ledger entry reverses) so nothing is billed twice.
  // docs/21 T1: a paid deposit already billed its proportional tax slice, so
  // the final bill owes only the remainder — clamped so it can never exceed
  // the final amount even if the job's scope shrank after the deposit.
  let taxCents = tax.taxCents;
  if (job.estimate_id) {
    const { rows: deps } = await ctx.db.query<{ id: string; status: string; amount_cents: string | number; tax_cents: string | number; title: string }>(
      `select id, status, amount_cents, tax_cents, title from invoice
       where tenant_id = $1 and estimate_id = $2 and is_deposit and status <> 'void' for update`,
      [ctx.tenantId, job.estimate_id],
    );
    for (const d of deps) {
      if (d.status === 'paid') {
        const credit = Math.min(Number(d.amount_cents), amountCents);
        if (credit > 0) {
          // taxable:false — a prepayment credit never shrinks the tax base.
          items.push({ description: 'Less deposit received — thank you', qty: 1, unit_cents: -credit, taxable: false } as typeof items[number]);
          amountCents -= credit;
        }
        taxCents = Math.max(0, taxCents - Number(d.tax_cents ?? 0));
      } else {
        // System supersession, not a person's void — inline so a technician
        // finishing the job isn't blocked by voidInvoice's office-only rule.
        await ctx.db.query(`update invoice set status = 'void' where tenant_id = $1 and id = $2`, [ctx.tenantId, d.id]);
        if (d.status !== 'draft') {
          const ev = invoiceVoided(ctx.now(), Number(d.amount_cents) / 100, {
            invoiceId: d.id, estimateId: job.estimate_id, customerId: job.customer_id,
          }, `Deposit invoice superseded by the final bill: ${d.title}`, Number(d.tax_cents ?? 0) / 100);
          await writeLedger(ctx, ev, `invoice_voided:${d.id}`);
        }
        await logActivity(ctx, 'invoice_voided', 'invoice', d.id, `Unpaid deposit folded into the final bill: ${d.title}`);
      }
    }
  }

  // Belt-and-braces: the remainder always fits the final amount by
  // construction (depositTaxSplit); the clamp covers a job whose scope
  // shrank after the deposit billed, so send can never 500 on its own math.
  taxCents = Math.min(taxCents, Math.max(0, amountCents));
  const id = newId();
  const { rows } = await ctx.db.query<InvoiceRow>(
    `insert into invoice (id, tenant_id, customer_id, job_id, estimate_id, title, line_items, amount_cents, status, tax_cents, tax_rate_bps)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', $9, $10)
     returning ${RETURNING}`,
    [id, ctx.tenantId, job.customer_id, jobId, job.estimate_id, job.title, items, amountCents, taxCents, rateBps],
  );
  await logActivity(ctx, 'invoice_created', 'invoice', id, `Invoice drafted for ${job.title}`);
  return rows[0];
}

/** A standalone invoice (no job) — counter sales, callbacks, misc. */
export async function createInvoice(ctx: CommandCtx, input: { customerId: string; title: string; lineItems: LineItemIn[] }): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const title = input.title?.trim();
  if (!title) throw new CommandError('invalid_invoice', 'invoice needs a title');
  const { rows: customer } = await ctx.db.query(`select id from customer where tenant_id = $1 and id = $2`, [ctx.tenantId, input.customerId]);
  if (customer.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');
  const { rows: items } = normalizeLineItems(input.lineItems);
  if (items.length === 0) throw new CommandError('no_line_items', 'an invoice needs at least one line item');
  const rateBps = await tenantTaxRateBps(ctx);
  const tax = salesTax((items as { qty: number; unit_cents: number; taxable?: boolean }[]).map((li) => ({ qty: li.qty, unitCents: li.unit_cents, taxable: li.taxable })), rateBps);

  const id = newId();
  const { rows } = await ctx.db.query<InvoiceRow>(
    `insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, tax_cents, tax_rate_bps)
     values ($1, $2, $3, $4, $5, $6, 'draft', $7, $8)
     returning ${RETURNING}`,
    [id, ctx.tenantId, input.customerId, title, items, tax.totalCents, tax.taxCents, rateBps],
  );
  await logActivity(ctx, 'invoice_created', 'invoice', id, `Invoice drafted: ${title}`);
  return rows[0];
}

/**
 * Send the invoice: draft → sent, due in NET_DAYS, the job (if any) marked
 * invoiced, and the balanced invoice_issued ledger event written — receivable
 * up, revenue up. This is where the spine currently ENDS; nothing here
 * collects money.
 */
export async function sendInvoice(ctx: CommandCtx, invoiceId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  if (ctx.actorRole === 'technician') {
    // a tech sends only the invoice of a job they're on — never the office's standalone invoices (r5 M4)
    const { rows } = await ctx.db.query<{ job_id: string | null }>(`select job_id from invoice where tenant_id = $1 and id = $2`, [ctx.tenantId, invoiceId]);
    if (!rows[0]?.job_id) throw new CommandError('forbidden', 'only the office can send this invoice');
    await requireOnJob(ctx, rows[0].job_id);
  }
  const { rows: found } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  if (found[0].status !== 'draft') throw new CommandError('not_draft', 'only a draft invoice can be sent');
  const inv = found[0];

  const issuedOn = ctx.now().slice(0, 10);
  const dueOn = new Date(new Date(ctx.now()).getTime() + NET_DAYS * 86400_000).toISOString().slice(0, 10);
  const { rows } = await ctx.db.query<InvoiceRow>(
    `update invoice set status = 'sent', issued_on = $3, due_on = $4 where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, invoiceId, issuedOn, dueOn],
  );
  if (inv.job_id) {
    await ctx.db.query(
      `update job set status = 'invoiced', updated_at = now() where tenant_id = $1 and id = $2 and status = 'completed'`,
      [ctx.tenantId, inv.job_id],
    );
  }

  // The ledger builder does the money math (dollars in, balanced postings out).
  const ev = invoiceIssued(ctx.now(), Number(inv.amount_cents) / 100, {
    invoiceId, jobId: inv.job_id ?? undefined, estimateId: inv.estimate_id ?? undefined, customerId: inv.customer_id,
  }, `Invoice sent: ${inv.title}`, Number(inv.tax_cents ?? 0) / 100);
  await writeLedger(ctx, ev, `invoice_issued:${invoiceId}`);
  await logActivity(ctx, 'invoice_sent', 'invoice', invoiceId, `Invoice sent: ${inv.title}`);
  return rows[0];
}

/** Cancel a sent invoice before collection — writes the reversing ledger event. */
export async function voidInvoice(ctx: CommandCtx, invoiceId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows: found } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  const inv = found[0];
  if (inv.status !== 'sent' && inv.status !== 'overdue' && inv.status !== 'draft') {
    throw new CommandError('not_voidable', 'a paid invoice cannot be voided — refund it instead (later spine)');
  }
  if ((await settledCents(ctx.db, ctx.tenantId, invoiceId)) > 0) {
    throw new CommandError('not_voidable', 'part of this invoice is already paid or adjusted — refund it instead');
  }

  const { rows } = await ctx.db.query<InvoiceRow>(
    `update invoice set status = 'void' where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, invoiceId],
  );
  if (inv.job_id) {
    await ctx.db.query(
      `update job set status = 'completed', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
      [ctx.tenantId, inv.job_id],
    );
  }
  if (inv.status !== 'draft') {
    // Only a SENT invoice reached the books; voiding a draft reverses nothing.
    const ev = invoiceVoided(ctx.now(), Number(inv.amount_cents) / 100, {
      invoiceId, jobId: inv.job_id ?? undefined, estimateId: inv.estimate_id ?? undefined, customerId: inv.customer_id,
    }, `Invoice voided: ${inv.title}`, Number(inv.tax_cents ?? 0) / 100);
    await writeLedger(ctx, ev, `invoice_voided:${invoiceId}`);
  }
  await logActivity(ctx, 'invoice_voided', 'invoice', invoiceId, `Invoice voided: ${inv.title}`);
  return rows[0];
}

// ---------------------------------------------------------------- collection

export interface PaymentRow {
  id: string;
  invoice_id: string;
  customer_id: string;
  method: string;
  amount_cents: number | string;
  fee_cents: number | string;
  status: string;
  rail: string;
  rail_ref: string;
}

export interface RecordPaymentResult {
  invoice: InvoiceRow;
  payment: PaymentRow;
  /** O16: what is still owed after this payment (0 = paid in full). */
  balanceCents: number;
}

/** Cents already credited against an invoice: succeeded payments plus any
 * balance write-offs (0031). What resolvePayment treats as "paid". */
export async function settledCents(db: Q, tenantId: string, invoiceId: string): Promise<number> {
  const { rows } = await db.query<{ s: string | number }>(
    `select coalesce((select sum(amount_cents) from payment
                      where tenant_id = $1 and invoice_id = $2 and status = 'succeeded'), 0)
          + coalesce((select sum(amount_cents) from invoice_adjustment
                      where tenant_id = $1 and invoice_id = $2), 0) as s`,
    [tenantId, invoiceId],
  );
  return Number(rows[0]?.s ?? 0);
}

/** How much of an invoice's revenue has already been reversed by partial
 * refunds and write-offs — the running total the ledger's tax slices chain on. */
export async function reversedCents(db: Q, tenantId: string, invoiceId: string): Promise<number> {
  const { rows } = await db.query<{ s: string | number }>(
    `select coalesce(sum(amount_cents), 0) as s from ledger_event
     where tenant_id = $1 and refs ->> 'invoice_id' = $2 and kind::text in ('refund_issued', 'invoice_adjusted')`,
    [tenantId, invoiceId],
  );
  return Number(rows[0]?.s ?? 0);
}

/** The ledger's amount rules as a command refusal (4xx, not 500). */
export function resolveOrRefuse(totalCents: number, paidCents: number, requestedCents?: number) {
  try {
    return resolvePayment(totalCents, paidCents, requestedCents);
  } catch (e) {
    if (e instanceof LedgerAmountError) {
      const msg = e.code === 'overpay'
        ? `that's more than the $${((totalCents - paidCents) / 100).toFixed(2)} still owed`
        : e.code === 'nothing_owed' ? 'this invoice has nothing left to pay' : 'enter an amount above $0.00, in whole cents';
      if (e.code === 'over_refund') throw new CommandError('over_refund', 'that is more than was paid and not yet refunded');
      throw new CommandError(e.code === 'nothing_owed' ? 'already_paid' : e.code, msg);
    }
    throw e;
  }
}

/**
 * After a payment row settled (manual, mock /s, or the Stripe webhook): the
 * piece that clears the balance flips the invoice (and its job) to paid and
 * emits `invoice.paid` — exactly once per invoice; any earlier piece emits
 * `invoice.partially_paid` so the customer still gets a receipt that says
 * what's left. Amount keys are snake_case (the mapper's emit-time shape).
 */
export async function afterPaymentSettled(db: Q, a: {
  tenantId: string; invoiceId: string; jobId: string | null; customerId: string; paymentId: string;
  amountCents: number; method: string; settles: boolean; remainingCents: number; at: string;
}): Promise<void> {
  if (a.settles) {
    await db.query(
      `update invoice set status = 'paid', paid_via = $3, paid_at = $4 where tenant_id = $1 and id = $2`,
      [a.tenantId, a.invoiceId, a.method, a.at],
    );
    if (a.jobId) {
      await db.query(
        `update job set status = 'paid', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
        [a.tenantId, a.jobId],
      );
    }
  }
  await db.query(
    `insert into domain_event_outbox (id, tenant_id, type, payload) values ($1, $2, $3, $4)`,
    [newId(), a.tenantId, a.settles ? 'invoice.paid' : 'invoice.partially_paid', {
      invoice_id: a.invoiceId, payment_id: a.paymentId, amount_cents: a.amountCents,
      remaining_cents: a.remainingCents, method: a.method, customer_id: a.customerId,
    }],
  );
}

/**
 * payment.record — the owner (or dispatcher) collects an invoice by hand:
 * a check in the truck, cash at the door, a card run outside the app. This is
 * the MANUAL rail; online card collection settles through stripe-webhook.
 * O16: `amountCents` may be less than the balance (the customer paid part);
 * omitted, it is the whole remaining balance. Each piece is its own balanced
 * payment_received event keyed by the payment id; the invoice flips to paid
 * only when the balance reaches zero. Overpaying is refused (the ledger's
 * rule and, behind it, invariant 4). A deposit invoice is paid in full only —
 * the final bill's deposit credit assumes a whole deposit.
 */
export async function recordPayment(
  ctx: CommandCtx,
  input: { invoiceId: string; method: PaymentMethod; amountCents?: number },
): Promise<RecordPaymentResult> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const method = input.method;
  if (!['card', 'ach', 'check', 'cash'].includes(method)) {
    throw new CommandError('invalid_method', 'method must be card, ach, check, or cash');
  }
  const { rows: found } = await ctx.db.query<InvoiceRow & { is_deposit: boolean }>(
    `select ${RETURNING}, is_deposit from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, input.invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  const inv = found[0];
  if (inv.status === 'paid') throw new CommandError('already_paid', 'this invoice is already collected');
  if (inv.status !== 'sent' && inv.status !== 'overdue') {
    throw new CommandError('not_collectible', 'only a sent or overdue invoice can be collected');
  }
  const paid = await settledCents(ctx.db, ctx.tenantId, input.invoiceId);
  const amt = resolveOrRefuse(Number(inv.amount_cents), paid, input.amountCents ?? undefined);
  if (inv.is_deposit && !amt.settles) {
    throw new CommandError('partial_not_allowed', 'a deposit is collected in full');
  }
  const amountCents = amt.amountCents;

  // The books move first: the payment row may only exist as 'succeeded' WITH
  // its ledger event (DB invariant payment_ledger_event_iff_succeeded).
  const paymentId = newId();
  const ev = paymentReceived(ctx.now(), amountCents / 100, method, {
    invoiceId: input.invoiceId, jobId: inv.job_id ?? undefined, customerId: inv.customer_id, paymentId,
  }, `Payment received (${method}): ${inv.title}${amt.settles ? '' : ' (part)'}`);
  const eventId = await writeLedger(ctx, ev, `payment_received:${paymentId}`);

  const { rows: payment } = await ctx.db.query<PaymentRow>(
    `insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
     values ($1, $2, $3, $4, $5, $6, 0, 'succeeded', 'manual', $7, $8, $9, $10)
     returning id, invoice_id, customer_id, method::text as method, amount_cents, fee_cents, status::text as status, rail::text as rail, rail_ref`,
    [paymentId, ctx.tenantId, input.invoiceId, inv.customer_id, method, amountCents,
     `manual:${paymentId}`, eventId, method === 'card' || method === 'ach', ctx.now()],
  );

  await afterPaymentSettled(ctx.db, {
    tenantId: ctx.tenantId, invoiceId: input.invoiceId, jobId: inv.job_id, customerId: inv.customer_id, paymentId,
    amountCents, method, settles: amt.settles, remainingCents: amt.remainingAfterCents, at: ctx.now(),
  });
  const { rows: updated } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2`, [ctx.tenantId, input.invoiceId],
  );
  const left = amt.settles ? '' : ` — $${(amt.remainingAfterCents / 100).toFixed(2)} still owed`;
  // Notification routing (0015): money landing is the buzz every owner wants.
  await notifyTeam(ctx, 'payments',
    `Payment received: $${(amountCents / 100).toFixed(2)} (${method}) for "${inv.title}"${left}.`);
  await logActivity(ctx, 'payment_received', 'invoice', input.invoiceId,
    `${amt.settles ? 'Paid' : 'Part paid'} (${method}, $${(amountCents / 100).toFixed(2)}): ${inv.title}${left}`);
  return { invoice: updated[0], payment: payment[0], balanceCents: amt.remainingAfterCents };
}

export type RefundResult = InvoiceRow & { refundedCents: number };

/**
 * Refund (0019, owner-only; O16 pieces; 0031 partial).
 *
 * Without `amountCents` — the FULL refund: everything still refundable on
 * each settled payment goes back (one refund_issued per payment, with its
 * tax share), whatever was never paid is written off with invoice_voided, the
 * payments flip to 'refunded' and the invoice to 'refunded' (terminal). Every
 * account nets to zero for the invoice, including after earlier partial
 * refunds and write-offs (the ledger chains the tax slices).
 *
 * With `amountCents` — a PARTIAL refund of a PAID invoice (a goodwill credit,
 * a part returned): that much goes back, newest payment first, each piece
 * capped at what's left on its payment (the DB refuses more — 0031
 * refund_cap_guard). The invoice stays paid until everything is refunded.
 * An OPEN invoice is corrected with invoice.adjust instead.
 *
 * Card money that REALLY moved through Stripe refuses until the vendor refund
 * call exists (docs/16 flip) — mock cards and check/cash book directly.
 */
export async function refundInvoice(
  ctx: CommandCtx,
  invoiceId: string,
  opts: { amountCents?: number; reason?: string } = {},
): Promise<RefundResult> {
  requireRole(ctx, ['owner']);
  const { rows: found } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  const inv = found[0];
  if (inv.status !== 'paid' && inv.status !== 'sent' && inv.status !== 'overdue') {
    throw new CommandError('not_refundable', 'only a paid or part-paid invoice can be refunded');
  }
  const partial = opts.amountCents !== undefined && opts.amountCents !== null;
  if (partial && inv.status !== 'paid') {
    throw new CommandError('not_refundable', 'a part refund is for a paid invoice — use Adjust balance to take money off an open one');
  }
  const reason = (opts.reason ?? '').trim().slice(0, 300);
  const { rows: pays } = await ctx.db.query<{ id: string; method: string; rail: string; rail_ref: string; amount_cents: string | number; refunded: string | number }>(
    `select p.id, p.method::text as method, p.rail::text as rail, p.rail_ref, p.amount_cents,
            coalesce((select sum(e.amount_cents) from ledger_event e where e.tenant_id = p.tenant_id
                      and e.kind::text = 'refund_issued' and e.refs ->> 'payment_id' = p.id), 0) as refunded
     from payment p where p.tenant_id = $1 and p.invoice_id = $2 and p.status = 'succeeded'
     order by p.settled_at, p.id`,
    [ctx.tenantId, invoiceId],
  );
  const refundable = pays
    .map((p) => ({ ...p, left: Number(p.amount_cents) - Number(p.refunded) }))
    .filter((p) => p.left > 0);
  if (refundable.length === 0) {
    throw new CommandError('not_refundable', inv.status === 'paid' ? 'nothing left to refund on this invoice' : 'nothing has been paid on this invoice yet');
  }
  const isRealStripe = (p: { rail: string; rail_ref: string }) => p.rail === 'stripe' && !p.rail_ref.startsWith('pi_mock_');
  const total = Number(inv.amount_cents);
  const tax = Number(inv.tax_cents ?? 0);
  const before = await reversedCents(ctx.db, ctx.tenantId, invoiceId);

  let pieces: { id: string; amountCents: number; taxCents: number }[];
  let voided = { amountCents: 0, taxCents: 0 };
  if (partial) {
    try {
      pieces = allocatePartialRefund(total, tax, before,
        [...refundable].reverse().map((p) => ({ id: p.id, refundableCents: p.left })), opts.amountCents as number);
    } catch (e) {
      if (e instanceof LedgerAmountError) {
        throw new CommandError(e.code === 'over_refund' ? 'over_refund' : 'invalid_amount',
          e.code === 'over_refund' ? 'that is more than was paid and not yet refunded' : 'enter an amount above $0.00, in whole cents');
      }
      throw e;
    }
  } else {
    const plan = allocateRefund(total, tax, refundable.map((p) => ({ id: p.id, amountCents: p.left })), before);
    pieces = plan.refunds;
    voided = plan.voided;
  }
  const touched = pieces.map((r) => refundable.find((p) => p.id === r.id)!);
  if (touched.some(isRealStripe) && !ctx.vendor?.stripeRefund) {
    throw new CommandError('rails_unavailable',
      'this was a real card payment — card refunds go through Stripe and arrive with the card rail flip; refund by check for now');
  }

  const refs = { invoiceId, jobId: inv.job_id ?? undefined, customerId: inv.customer_id };
  const batch = newId();
  let refunded = 0;
  const eventIds: string[] = [];
  for (const r of pieces) {
    const pay = refundable.find((p) => p.id === r.id)!;
    const ev = refundIssued(ctx.now(), r.amountCents / 100, pay.method as PaymentMethod, { ...refs, paymentId: pay.id },
      `Refund issued (${pay.method}${partial ? ', part' : ''}): ${inv.title}${reason ? ` — ${reason}` : ''}`, r.taxCents / 100);
    eventIds.push(await writeLedger(ctx, ev, `refund_issued:${pay.id}:${batch}`));
    if (r.amountCents === pay.left) {
      await ctx.db.query(`update payment set status = 'refunded' where tenant_id = $1 and id = $2`, [ctx.tenantId, pay.id]);
    }
    refunded += r.amountCents;
  }
  if (voided.amountCents > 0) {
    const ev = invoiceVoided(ctx.now(), voided.amountCents / 100, refs,
      `Unpaid balance written off with the refund: ${inv.title}`, voided.taxCents / 100);
    await writeLedger(ctx, ev, `invoice_voided:${invoiceId}`);
  }
  const everythingBack = !partial || refundable.reduce((s, p) => s + p.left, 0) === refunded;
  const { rows: updated } = await ctx.db.query<InvoiceRow>(
    everythingBack
      ? `update invoice set status = 'refunded' where tenant_id = $1 and id = $2 returning ${RETURNING}`
      : `select ${RETURNING} from invoice where tenant_id = $1 and id = $2`,
    [ctx.tenantId, invoiceId],
  );
  const methods = [...new Set(touched.map((p) => p.method))].join(' + ');
  await logActivity(ctx, 'payment_refunded', 'invoice', invoiceId,
    `Refunded $${(refunded / 100).toFixed(2)}${partial ? ' (part)' : ''} (${methods}): ${inv.title}${reason ? ` — ${reason}` : ''} — ledger ${eventIds.join(', ')}`);
  await notifyTeam(ctx, 'payments', `Refund issued: $${(refunded / 100).toFixed(2)} for "${inv.title}".`);
  // Vendor money moves LAST (playbook: sends last): if Stripe refuses, the
  // throw rolls the whole transaction back and the invoice stays as it was.
  for (const r of pieces) {
    const pay = refundable.find((p) => p.id === r.id)!;
    if (isRealStripe(pay) && ctx.vendor?.stripeRefund) {
      try {
        await ctx.vendor.stripeRefund(pay.rail_ref, r.amountCents, { tenant_id: ctx.tenantId, invoice_id: invoiceId, payment_id: pay.id });
      } catch {
        // O24: the whole refund rolls back with this throw — books and invoice untouched.
        throw new CommandError('rails_unavailable', "Stripe didn't accept the refund — nothing changed. Try again shortly.");
      }
    }
  }
  return { ...updated[0], refundedCents: refunded };
}
