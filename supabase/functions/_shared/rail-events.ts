// Rail-side outcomes → domain events. The webhook handlers stay thin; the
// state change + outbox emit live here, over Q, so PGlite contract tests and
// the Deno function run the same code (the commands/* pattern).

import { newId } from '@field-os/types';

import type { Q } from './commands/context.ts';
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
 *   - invoice already PAID → the stray payment is stamped failed, never
 *     booked (second intent, or card-after-check race) → null;
 *   - else: balanced ledger event keyed `stripe:{eventId}` (fee → expenses),
 *     payment succeeded, invoice paid, the JOB paid (the manual and mock
 *     paths always did this; the webhook path silently didn't), and the
 *     `invoice.paid` outbox row — one transaction, the caller's.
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

  const { rows: invRows } = await db.query<{ status: string; job_id: string | null }>(
    `select status, job_id from invoice where tenant_id = $1 and id = $2`,
    [p.tenant_id, p.invoice_id],
  );
  if (invRows[0]?.status === 'paid') {
    await db.query(`update payment set status = 'failed' where id = $1`, [p.id]);
    return null;
  }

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
  await db.query(`update invoice set status = 'paid', paid_via = $3, paid_at = now() where tenant_id = $1 and id = $2`, [p.tenant_id, p.invoice_id, p.method]);
  if (invRows[0]?.job_id) {
    await db.query(
      `update job set status = 'paid', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
      [p.tenant_id, invRows[0].job_id],
    );
  }
  await db.query(
    `insert into domain_event_outbox (id, tenant_id, type, payload) values ($1, $2, 'invoice.paid', $3)`,
    [newId(), p.tenant_id, { invoice_id: p.invoice_id, amount_cents: amountCents }],
  );
  return { tenantId: p.tenant_id, invoiceId: p.invoice_id, amountCents };
}
