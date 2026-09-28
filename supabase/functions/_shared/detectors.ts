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
              -- O16: a reminder asks for what's still owed, not the original total.
              'amount', round((i.amount_cents - coalesce((select sum(p.amount_cents) from payment p
                         where p.tenant_id = i.tenant_id and p.invoice_id = i.id and p.status = 'succeeded'), 0)
                       - coalesce((select sum(a.amount_cents) from invoice_adjustment a
                         where a.tenant_id = i.tenant_id and a.invoice_id = i.id), 0)) / 100.0, 2),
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

/** How many days before next_visit_on a plan's job appears on the board. */
export const PLAN_VISIT_LEAD_DAYS = 7;

/**
 * Maintenance plans (0014): each active plan whose next visit is inside the
 * lead window gets its JOB created (deterministic id — running the sweep
 * twice never doubles a visit), a `job.created` outbox row (the autoAssign
 * policy then staffs it), and its next_visit_on rolled one cadence forward.
 * The job flows through the normal spine from here — plan revenue is
 * ordinary ledger revenue.
 */
export async function generatePlanVisits(db: Q, today: string, leadDays = PLAN_VISIT_LEAD_DAYS): Promise<DetectorResult> {
  const { rows: created } = await db.query<{ id: string; tenant_id: string }>(
    `with due as (
       select p.*, c.address as customer_address
       from service_plan p join customer c on c.tenant_id = p.tenant_id and c.id = p.customer_id
       where p.status = 'active'
         and p.next_visit_on <= ($1::date + make_interval(days => $2))
         and (p.last_generated_on is null or p.last_generated_on < p.next_visit_on)
       for update of p
     ), made as (
       insert into job (id, tenant_id, customer_id, title, trade, status, date, address, line_items)
       select 'plan:' || d.id || ':' || d.next_visit_on, d.tenant_id, d.customer_id,
              d.name || ' — maintenance visit', d.trade, 'scheduled', d.next_visit_on,
              coalesce(d.customer_address, ''), d.line_items
       from due d
       on conflict (id) do nothing
       returning id, tenant_id
     ), rolled as (
       update service_plan p set
         last_generated_on = $1::date,
         next_visit_on = (p.next_visit_on + make_interval(months => p.cadence_months))::date
       from due d where p.tenant_id = d.tenant_id and p.id = d.id
       returning p.id
     )
     insert into domain_event_outbox (id, tenant_id, type, payload)
     select 'planjob:' || m.id, m.tenant_id, 'job.created', jsonb_build_object('jobId', m.id)
     from made m
     on conflict (id) do nothing
     returning id, tenant_id`,
    [today, leadDays]);
  return { flipped: 0, emitted: created.length };
}

/**
 * One evening summary per tenant per day (docs/19 #13) — jobs completed,
 * cash collected, quotes still out, and how many things are waiting on a
 * decision (open proposals). Deterministic id ('digest:<tenant>:<day>') means
 * running the sweep more than once in a day still emits exactly one; the
 * NUMBERS themselves reflect whatever has happened as of whenever this runs,
 * so which clock time counts as "evening" is entirely a pg_cron schedule
 * decision, not something this function can enforce — this schema has no
 * per-tenant timezone yet, so a single cron time (evening in the shop's own
 * timezone) is the honest v1, same simplification the other detectors make.
 */
export async function detectEveningDigest(db: Q, today: string): Promise<DetectorResult> {
  const { rows } = await db.query<{ id: string }>(
    `insert into domain_event_outbox (id, tenant_id, type, payload)
     select
       'digest:' || t.id || ':' || $1, t.id, 'digest.evening',
       jsonb_build_object(
         'date', $1,
         'jobsCompleted', coalesce(jc.n, 0),
         'collectedCents', coalesce(pay.cents, 0),
         'quotesOut', coalesce(qo.n, 0),
         'needsAttention', coalesce(na.n, 0)
       )
     from tenant t
     left join lateral (
       select count(*)::int as n from activity_log a
       where a.tenant_id = t.id and a.action = 'job_completed' and a.created_at::date = $1::date
     ) jc on true
     left join lateral (
       select coalesce(sum(lp.delta_cents), 0)::bigint as cents
       from ledger_event le join ledger_posting lp on lp.tenant_id = le.tenant_id and lp.event_id = le.id
       where le.tenant_id = t.id and le.kind = 'payment_received' and lp.account = 'business:cash' and le.at::date = $1::date
     ) pay on true
     left join lateral (
       select count(*)::int as n from estimate e where e.tenant_id = t.id and e.status = 'sent'
     ) qo on true
     left join lateral (
       select count(*)::int as n from proposal p where p.tenant_id = t.id and p.status = 'pending'
     ) na on true
     on conflict (id) do nothing
     returning id`,
    [today],
  );
  return { flipped: 0, emitted: rows.length };
}

/** O13: days a sent quote may sit unanswered before the agent drafts a nudge.
 * Mirrors @field-os/agent's QUOTE_FOLLOWUP_DAYS (the policy re-checks it). */
export const QUOTE_FOLLOWUP_DAYS = 3;

/**
 * Sent quotes with no answer for N days → one `estimate.stale` event per quote
 * per SEND ('qfu:<estimate>:<sent day>'), so a re-sent quote can be nudged
 * again but a sweep run twice, or every day after, never repeats. "No answer"
 * = still 'sent' (not approved / declined / expired / changes requested) and
 * no inbound customer message since it was sent. The mapper re-checks both at
 * drain time and the executor again at send time.
 */
export async function detectStaleQuotes(db: Q, today: string, days = QUOTE_FOLLOWUP_DAYS): Promise<DetectorResult> {
  const { rows } = await db.query<{ id: string }>(
    `insert into domain_event_outbox (id, tenant_id, type, payload)
     select 'qfu:' || e.id || ':' || e.sent_at::date, e.tenant_id, 'estimate.stale',
            jsonb_build_object('estimateId', e.id, 'customerId', e.customer_id,
                               'daysSinceSent', ($1::date - e.sent_at::date))
     from estimate e
     where e.status = 'sent' and e.sent_at is not null
       and e.sent_at::date <= ($1::date - make_interval(days => $2))::date
       and not exists (
         select 1 from message m
         where m.tenant_id = e.tenant_id and m.customer_id = e.customer_id
           and m.direction = 'in' and m.created_at > e.sent_at)
     on conflict (id) do nothing
     returning id`,
    [today, days],
  );
  return { flipped: 0, emitted: rows.length };
}
