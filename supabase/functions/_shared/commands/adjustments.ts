// Manual money corrections (0031; Kapil, Sep 28): the owner can take money
// off an open balance, or undo a payment that was recorded but never really
// arrived. Partial refunds live with refundInvoice (invoices.ts). Every move
// is a balanced ledger event built by @field-os/ledger (rule 3) plus a
// reason in the activity log — nothing edits a money row in place.

import { balanceDue, invoiceAdjusted, paymentReversed, taxSlice } from '@field-os/ledger';
import type { PaymentMethod } from '@field-os/ledger';
import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';
import type { InvoiceRow, PaymentRow } from './invoices.ts';
import { resolveOrRefuse, reversedCents, settledCents, writeLedger } from './invoices.ts';
import { notifyTeam } from './notify.ts';

const RETURNING = 'id, customer_id, job_id, estimate_id, title, amount_cents, status, issued_on, due_on, tax_cents, tax_rate_bps';

function requireReason(reason: unknown): string {
  const r = typeof reason === 'string' ? reason.trim() : '';
  if (r.length < 1 || r.length > 300) {
    throw new CommandError('invalid_reason', 'say why in a few words (up to 300 characters) — it goes in the books');
  }
  return r;
}

export interface AdjustmentRow {
  id: string; invoice_id: string; amount_cents: number | string; tax_cents: number | string; reason: string;
}
export interface AdjustInvoiceResult { invoice: InvoiceRow; adjustment: AdjustmentRow; balanceCents: number }

/**
 * invoice.adjust — take `amountCents` off an OPEN invoice's balance (a
 * discount after the fact, goodwill, a customer who short-paid by a few
 * dollars). No money moves: the receivable shrinks and revenue plus its share
 * of sales tax come back (invoice_adjusted). Can't exceed what's still owed;
 * can't forgive an invoice nobody paid a cent of (void it instead); never on a
 * deposit (the final bill's credit assumes a whole deposit). If it clears the
 * balance the invoice closes as paid — no customer receipt, since no money
 * arrived.
 */
export async function adjustInvoice(
  ctx: CommandCtx,
  input: { invoiceId: string; amountCents: number; reason: string },
): Promise<AdjustInvoiceResult> {
  requireRole(ctx, ['owner']);
  const reason = requireReason(input?.reason);
  const { rows: found } = await ctx.db.query<InvoiceRow & { is_deposit: boolean }>(
    `select ${RETURNING}, is_deposit from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, input?.invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  const inv = found[0];
  if (inv.status !== 'sent' && inv.status !== 'overdue') {
    throw new CommandError('not_adjustable', inv.status === 'paid'
      ? 'this invoice is paid — give money back with a refund instead'
      : 'only a sent or overdue invoice can be adjusted');
  }
  if (inv.is_deposit) throw new CommandError('not_adjustable', 'a deposit is collected in full — change the quote instead');
  if (input.amountCents === undefined || input.amountCents === null) {
    throw new CommandError('invalid_amount', 'enter how much to take off');
  }
  const total = Number(inv.amount_cents);
  const credited = await settledCents(ctx.db, ctx.tenantId, inv.id);
  const amt = resolveOrRefuse(total, credited, input.amountCents);
  const { rows: paidRows } = await ctx.db.query<{ n: number }>(
    `select count(*)::int as n from payment where tenant_id = $1 and invoice_id = $2 and status = 'succeeded'`,
    [ctx.tenantId, inv.id],
  );
  if (amt.settles && paidRows[0].n === 0) {
    throw new CommandError('use_void', 'nothing has been paid — void the invoice instead of writing all of it off');
  }
  const taxCents = taxSlice(total, Number(inv.tax_cents ?? 0), await reversedCents(ctx.db, ctx.tenantId, inv.id), amt.amountCents);

  const id = newId();
  const ev = invoiceAdjusted(ctx.now(), amt.amountCents / 100,
    { invoiceId: inv.id, jobId: inv.job_id ?? undefined, customerId: inv.customer_id },
    `Balance adjusted: ${inv.title} — ${reason}`, taxCents / 100);
  const eventId = await writeLedger(ctx, ev, `invoice_adjusted:${id}`);
  const { rows: adj } = await ctx.db.query<AdjustmentRow>(
    `insert into invoice_adjustment (id, tenant_id, invoice_id, amount_cents, tax_cents, reason, actor_id, ledger_event_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, invoice_id, amount_cents, tax_cents, reason`,
    [id, ctx.tenantId, inv.id, amt.amountCents, taxCents, reason, ctx.actorId, eventId],
  );
  if (amt.settles) {
    await ctx.db.query(`update invoice set status = 'paid', paid_at = $3 where tenant_id = $1 and id = $2`, [ctx.tenantId, inv.id, ctx.now()]);
    if (inv.job_id) {
      await ctx.db.query(
        `update job set status = 'paid', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
        [ctx.tenantId, inv.job_id],
      );
    }
  }
  const { rows: updated } = await ctx.db.query<InvoiceRow>(`select ${RETURNING} from invoice where tenant_id = $1 and id = $2`, [ctx.tenantId, inv.id]);
  const dollars = `$${(amt.amountCents / 100).toFixed(2)}`;
  await logActivity(ctx, 'invoice_adjusted', 'invoice', inv.id,
    `Took ${dollars} off "${inv.title}" — ${reason}${amt.settles ? ' (closed as paid)' : `; $${(amt.remainingAfterCents / 100).toFixed(2)} still owed`}`);
  return { invoice: updated[0], adjustment: adj[0], balanceCents: amt.remainingAfterCents };
}

export interface ReversePaymentResult { invoice: InvoiceRow; payment: PaymentRow; balanceCents: number }

/**
 * payment.reverse — undo a payment that was recorded but never really
 * arrived: a bounced check, cash entered twice, the wrong invoice. The books
 * take the exact inverse (payment_reversed: cash down, receivable back), the
 * payment row becomes 'reversed' (kept, with its settle event), and a paid
 * invoice reopens (sent, or overdue past its due date) with its job back to
 * invoiced. To correct an amount: reverse, then record the right one.
 * Refused for real card money (that's a refund or a Stripe dispute) and for a
 * payment that already has refunds against it.
 */
export async function reversePayment(
  ctx: CommandCtx,
  input: { paymentId: string; reason: string },
): Promise<ReversePaymentResult> {
  requireRole(ctx, ['owner']);
  const reason = requireReason(input?.reason);
  const { rows: payRows } = await ctx.db.query<{ invoice_id: string }>(
    `select invoice_id from payment where tenant_id = $1 and id = $2`, [ctx.tenantId, input?.paymentId],
  );
  if (payRows.length === 0) throw new CommandError('not_found', 'no such payment in this tenant');
  // Lock order everywhere is invoice → payment.
  const { rows: invRows } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`, [ctx.tenantId, payRows[0].invoice_id],
  );
  const inv = invRows[0];
  const { rows: found } = await ctx.db.query<PaymentRow & { refunded: string | number }>(
    `select p.id, p.invoice_id, p.customer_id, p.method::text as method, p.amount_cents, p.fee_cents, p.status::text as status,
            p.rail::text as rail, p.rail_ref,
            coalesce((select sum(e.amount_cents) from ledger_event e where e.tenant_id = p.tenant_id
                      and e.kind::text = 'refund_issued' and e.refs ->> 'payment_id' = p.id), 0) as refunded
     from payment p where p.tenant_id = $1 and p.id = $2 for update`,
    [ctx.tenantId, input.paymentId],
  );
  const pay = found[0];
  if (pay.status !== 'succeeded') throw new CommandError('not_reversible', `this payment is ${pay.status} — only a settled payment can be reversed`);
  if (pay.rail === 'stripe' && !pay.rail_ref.startsWith('pi_mock_')) {
    throw new CommandError('use_refund', 'card money really moved — give it back with a refund; a chargeback arrives from Stripe on its own');
  }
  if (Number(pay.refunded) > 0) throw new CommandError('not_reversible', 'part of this payment was already refunded — refund the rest instead');
  if (inv.status !== 'sent' && inv.status !== 'overdue' && inv.status !== 'paid') {
    throw new CommandError('not_reversible', `the invoice is ${inv.status}`);
  }

  const amountCents = Number(pay.amount_cents);
  const ev = paymentReversed(ctx.now(), amountCents / 100, pay.method as PaymentMethod,
    { invoiceId: inv.id, jobId: inv.job_id ?? undefined, customerId: inv.customer_id, paymentId: pay.id },
    `Payment reversed (${pay.method}): ${inv.title} — ${reason}`);
  await writeLedger(ctx, ev, `payment_reversed:${pay.id}`);
  await ctx.db.query(`update payment set status = 'reversed' where tenant_id = $1 and id = $2`, [ctx.tenantId, pay.id]);
  if (inv.status === 'paid') {
    const today = ctx.now().slice(0, 10);
    const due = inv.due_on ? new Date(inv.due_on as unknown as string).toISOString().slice(0, 10) : null;
    const reopened = due && due < today ? 'overdue' : 'sent';
    await ctx.db.query(
      `update invoice set status = $3, paid_via = null, paid_at = null where tenant_id = $1 and id = $2`,
      [ctx.tenantId, inv.id, reopened],
    );
    if (inv.job_id) {
      await ctx.db.query(
        `update job set status = 'invoiced', updated_at = now() where tenant_id = $1 and id = $2 and status = 'paid'`,
        [ctx.tenantId, inv.job_id],
      );
    }
  }
  const { rows: updated } = await ctx.db.query<InvoiceRow>(`select ${RETURNING} from invoice where tenant_id = $1 and id = $2`, [ctx.tenantId, inv.id]);
  const { rows: payOut } = await ctx.db.query<PaymentRow>(
    `select id, invoice_id, customer_id, method::text as method, amount_cents, fee_cents, status::text as status, rail::text as rail, rail_ref
     from payment where tenant_id = $1 and id = $2`, [ctx.tenantId, pay.id],
  );
  const balanceCents = balanceDue(Number(inv.amount_cents), await settledCents(ctx.db, ctx.tenantId, inv.id));
  const dollars = `$${(amountCents / 100).toFixed(2)}`;
  await logActivity(ctx, 'payment_reversed', 'invoice', inv.id, `Reversed a ${dollars} ${pay.method} payment on "${inv.title}" — ${reason}`);
  await notifyTeam(ctx, 'payments', `Payment reversed: ${dollars} (${pay.method}) on "${inv.title}" — ${reason}. It's owed again.`);
  return { invoice: updated[0], payment: payOut[0], balanceCents };
}
