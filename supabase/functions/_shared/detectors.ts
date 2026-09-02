// DETECTORS — time makes events happen. Commands emit outbox rows when a
// person acts; detectors emit them when a date passes with nobody acting.
// Run daily (pg_cron → functions/detectors), pure over Q like everything
// else, so PGlite proves them on the real schema.
//
// Idempotency is deterministic ids: 'ovd:<invoice>:<day>' means running the
// sweep five times a day still tells the agent about an overdue invoice once.
// The escalation POLICY then decides pacing (reminder 1 → 2 → human) off
// remindersSent / daysSinceLastReminder enriched here — the detector only
// states the fact "still overdue today".

import type { Q } from './commands/context.ts';

/** Sent estimates go stale; a stale quote misleads more than it sells. */
export const ESTIMATE_EXPIRY_DAYS = 30;

export interface DetectorResult {
  flipped: number;
  emitted: number;
}

/**
 * Sent invoices past due_on: flip to `overdue` (once) and emit one
 * invoice.overdue outbox event per invoice per day, enriched with the
 * reminder history the escalation policy paces on.
 */
export async function detectOverdueInvoices(db: Q, today: string): Promise<DetectorResult> {
  const { rows: flippedRows } = await db.query<{ id: string }>(
    `update invoice set status = 'overdue' where status = 'sent' and due_on < $1 returning id`,
    [today],
  );

  const { rows: emittedRows } = await db.query<{ id: string }>(
    `insert into domain_event_outbox (id, tenant_id, type, payload)
     select 'ovd:' || i.id || ':' || $1,
            i.tenant_id,
            'invoice.overdue',
            jsonb_build_object(
              'invoiceId', i.id,
              'customerId', i.customer_id,
              'amount', round(i.amount_cents / 100.0, 2),
              'daysOverdue', ($1::date - i.due_on),
              'remindersSent', r.sent,
              'daysSinceLastReminder', case when r.last_at is null then null else ($1::date - r.last_at::date) end
            )
     from invoice i
     cross join lateral (
       select count(*)::int as sent, max(p.executed_at) as last_at
       from proposal p
       where p.tenant_id = i.tenant_id
         and p.action ->> 'kind' = 'send_reminder'
         and p.action ->> 'invoiceId' = i.id
         and p.status in ('executed', 'approved')
     ) r
     where i.status = 'overdue'
     on conflict (id) do nothing
     returning id`,
    [today],
  );

  return { flipped: flippedRows.length, emitted: emittedRows.length };
}

/**
 * Sent estimates older than the expiry window flip to `expired`. No outbox
 * event yet: no policy speaks estimate.expired, and the enum value would need
 * a migration — add both together when the follow-up policy lands.
 */
export async function detectExpiredEstimates(db: Q, today: string, expiryDays = ESTIMATE_EXPIRY_DAYS): Promise<DetectorResult> {
  const { rows } = await db.query<{ id: string }>(
    `update estimate set status = 'expired'
     where status = 'sent' and sent_at < ($1::date - make_interval(days => $2))
     returning id`,
    [today, expiryDays],
  );
  return { flipped: rows.length, emitted: 0 };
}
