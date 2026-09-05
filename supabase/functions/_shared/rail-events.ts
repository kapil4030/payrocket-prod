// Rail-side outcomes → domain events. The webhook handlers stay thin; the
// state change + outbox emit live here, over Q, so PGlite contract tests and
// the Deno function run the same code (the commands/* pattern).

import { newId } from '@field-os/types';

import type { Q } from './commands/context.ts';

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
    [newId(), info.tenantId, JSON.stringify({ paymentId: info.paymentId, invoiceId: info.invoiceId, customerId: info.customerId, amountCents: info.amountCents, reason })],
  );
  return info;
}
