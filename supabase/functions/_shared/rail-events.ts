// Rail-side outcomes → domain events. The webhook handlers stay thin; the
// state change + outbox emit live here, over Q, so PGlite contract tests and
// the Deno function run the same code (the commands/* pattern).

import { resolvePayment } from '@field-os/ledger';
import { newId } from '@field-os/types';

import type { Q } from './commands/context.ts';
import { afterPaymentSettled, settledCents } from './commands/invoices.ts';
import { paymentReceivedPlan } from './rails.ts';

export interface FailedPaymentInfo {
  paymentId: string;
  tenantId: string;
  invoiceId: string;
  customerId: string;
  amountCents: number;
}

/**
 * A rail reported a payment attempt failed. Flip the payment row (never off a
 * succeeded one) and emit `payment.failed` so the agent can tell the customer
 * and the owner — a failed charge must never be a silently updated row.
 * Returns null when no matching non-succeeded payment exists (replay, or an
 * unknown ref): nothing changed, nothing emitted.
 */
export async function markPaymentFailed(db: Q, rail: string, railRef: string, reason: string): Promise<FailedPaymentInfo | null> {
  const { rows } = await db.query<{ id: string; tenant_id: string; invoice_id: string; customer_id: string; amount_cents: string | number }>(
    `update payment set status = 'failed'
     where rail = $1 and rail_ref = $2 and status = 'pending'
     returning id, tenant_id, invoice_id, customer_id, amount_cents`,
    [rail, railRef],
  );
  if (rows.length === 0) return null;
  const p = rows[0];
  const info: FailedPaymentInfo = {
    paymentId: p.id, tenantId: p.tenant_id, invoiceId: p.invoice_id,
    customerId: p.customer_id, amountCents: Number(p.amount_cents),
  };
  await db.query(
    `insert into domain_event_outbox (id, tenant_id, type, payload) values ($1, $2, 'payment.failed', $3)`,
    [newId(), info.tenantId, { paymentId: info.paymentId, invoiceId: info.invoiceId, customerId: info.customerId, amountCents: info.amountCents, reason }],
  );
  return info;
}

export interface SettledPaymentInfo {
  tenantId: string;
  invoiceId: string;
  amountCents: number;
}

/**
 * A Stripe payment intent settled. The WHOLE settle is one shape (docs/17
 * P0-2), extracted from the webhook transport so PGlite contract-tests it:
 *   - unknown rail_ref → null (an intent we never recorded; ignore);
 *   - already-succeeded → null (idempotent replay);
 *   - the piece no longer fits the invoice (already paid, or it would
 *     overpay — second intent, card-after-check race) → the stray payment
 *     is stamped failed, never booked → null;
 *   - else: balanced ledger event keyed `stripe:{eventId}` (fee → expenses),
 *     payment succeeded; if it clears the balance the invoice and JOB flip
 *     to paid with an `invoice.paid` outbox row, otherwise an
 *     `invoice.partially_paid` row (O16) — one transaction, the caller's.
 */
export async function settleStripePayment(
  db: Q,
  railRef: string,
  amountCents: number,
  feeCents: number,
  stripeEventId: string,
  now: () => string = () => new Date().toISOString(),
): Promise<SettledPaymentInfo | null> {
  const { rows } = await db.query<{ id: string; tenant_id: string; invoice_id: string; customer_id: string; method: string; status: string }>(
    `select id, tenant_id, invoice_id, customer_id, method, status
     from payment where rail = 'stripe' and rail_ref = $1 limit 1`,
    [railRef],
  );
  if (rows.length === 0) return null;
  const p = rows[0];
  if (p.status === 'succeeded') return null;

  const { rows: invRows } = await db.query<{ status: string; job_id: string | null; amount_cents: string | number }>(
    `select status, job_id, amount_cents from invoice where tenant_id = $1 and id = $2 for update`,
    [p.tenant_id, p.invoice_id],
  );
  const inv = invRows[0];
  const paidBefore = await settledCents(db, p.tenant_id, p.invoice_id);
  // O16: the guard is now "would this piece overpay?", not "is it paid?" —
  // a stray intent (a second tab, card-after-check) that no longer fits is
  // stamped failed and never booked (the DB's invariant 4 would refuse it).
  let fit: ReturnType<typeof resolvePayment> | null = null;
  if (inv && (inv.status === 'sent' || inv.status === 'overdue')) {
    try { fit = resolvePayment(Number(inv.amount_cents), paidBefore, amountCents); } catch { fit = null; }
  }
  if (!inv || !fit) {
    await db.query(`update payment set status = 'failed' where id = $1`, [p.id]);
    return null;
  }
  const remainingCents = fit.remainingAfterCents;

  const plan = paymentReceivedPlan(amountCents, feeCents, p.method as 'card');
  const idempotencyKey = `stripe:${stripeEventId}`;
  const { rows: existing } = await db.query<{ id: string }>(
    `select id from ledger_event where tenant_id = $1 and idempotency_key = $2 limit 1`,
    [p.tenant_id, idempotencyKey],
  );
  let eventId = existing[0]?.id;
  if (!eventId) {
    eventId = newId();
    await db.query(
      `insert into ledger_event (id, tenant_id, kind, at, amount_cents, method, memo, refs, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [eventId, p.tenant_id, plan.kind, now(), plan.amountCents, plan.method, plan.memo,
       { invoice_id: p.invoice_id, payment_id: p.id }, idempotencyKey],
    );
    let seq = 0;
    for (const post of plan.postings) {
      await db.query(
        `insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values ($1, $2, $3, $4, $5, $6)`,
        [newId(), p.tenant_id, eventId, seq++, post.account, post.deltaCents],
      );
    }
  }

  await db.query(`update payment set status = 'succeeded', ledger_event_id = $2, settled_at = now() where id = $1`, [p.id, eventId]);
  await afterPaymentSettled(db, {
    tenantId: p.tenant_id, invoiceId: p.invoice_id, jobId: inv.job_id, customerId: p.customer_id, paymentId: p.id,
    amountCents, method: p.method, settles: fit.settles, remainingCents, at: now(),
  });
  return { tenantId: p.tenant_id, invoiceId: p.invoice_id, amountCents };
}
