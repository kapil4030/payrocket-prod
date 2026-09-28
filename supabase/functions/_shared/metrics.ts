// The Business Pulse — the four numbers-groups an owner actually steers by:
// customers, repeat business, payments, jobs (Kapil's cut, Sep 5:
// "comprehensive, simple but effective"). Everything derives from tables
// every command already writes — activity_log for precise event counts,
// the ledger for money truth — zero new schema, zero vendor.
//
// "Subscriptions" note: true maintenance plans (recurring service
// agreements) are not in the production schema yet — the prototype has
// them; porting is a migration away. Until then the repeat-business block
// measures the same underlying health: do customers come back.
//
// Pure over Q — PGlite tests and the Deno command run the same code.

import type { Q } from './commands/context.ts';

export interface BusinessPulse {
  at: string;
  customers: {
    total: number;
    new30d: number;
    /** had a job in the last 90 days */
    active90d: number;
    /** of customers with any job, the share with 2+ (repeat business ≈ plan health) */
    repeatPct: number | null;
  };
  jobs: {
    booked30d: number;
    completed30d: number;
    /** scheduled work on the calendar over the next 7 days */
    scheduledNext7d: number;
    /** finished but never invoiced — money sitting on the table */
    uninvoicedCount: number;
    uninvoicedCents: number;
    /** line-item value of jobs on the calendar over the next 28 days — the forward book */
    bookedNext28dCents: number;
  };
  automation: {
    /** everything logged to the activity trail in the last 30 days */
    actions30d: number;
    /** share of those the agent did itself (actor_role = 'system'); null when nothing happened */
    agentSharePct30d: number | null;
  };
  payments: {
    collected30dCents: number;
    /** the receivables balance, straight off the ledger */
    outstandingCents: number;
    overdueCount: number;
    overdueCents: number;
    failed30d: number;
  };
}

export async function computeBusinessPulse(db: Q, tenantId: string, nowIso: string): Promise<BusinessPulse> {
  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
    (await db.query<T>(sql, [tenantId, nowIso, ...params])).rows[0];

  const cust = await one<{ total: number; new30d: number; active90d: number; with_jobs: number; repeaters: number }>(
    `select
       (select count(*) from customer where tenant_id = $1)::int as total,
       (select count(*) from customer where tenant_id = $1 and created_at > $2::timestamptz - interval '30 days')::int as "new30d",
       (select count(distinct customer_id) from job where tenant_id = $1 and created_at > $2::timestamptz - interval '90 days')::int as "active90d",
       (select count(*) from (select customer_id from job where tenant_id = $1 group by customer_id) t)::int as with_jobs,
       (select count(*) from (select customer_id from job where tenant_id = $1 group by customer_id having count(*) >= 2) t)::int as repeaters`,
  );

  const jobs = await one<{ booked30d: number; completed30d: number; next7d: number; uninv_n: number; uninv_cents: string | number; booked_ahead_cents: string | number }>(
    `select
       (select count(*) from activity_log where tenant_id = $1 and action = 'job_created' and created_at > $2::timestamptz - interval '30 days')::int as "booked30d",
       (select count(*) from activity_log where tenant_id = $1 and action = 'job_completed' and created_at > $2::timestamptz - interval '30 days')::int as "completed30d",
       (select count(*) from job where tenant_id = $1 and status in ('scheduled', 'en_route', 'in_progress')
          and date >= ($2::timestamptz)::date and date < ($2::timestamptz)::date + 7)::int as "next7d",
       (select count(*) from job j where j.tenant_id = $1 and j.status = 'completed'
          and not exists (select 1 from invoice i where i.tenant_id = $1 and i.job_id = j.id and i.status <> 'void'))::int as uninv_n,
       (select coalesce(sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int), 0)
          from job j, jsonb_array_elements(j.line_items) li
          where j.tenant_id = $1 and j.status = 'completed'
          and not exists (select 1 from invoice i where i.tenant_id = $1 and i.job_id = j.id and i.status <> 'void')) as uninv_cents,
       (select coalesce(sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int), 0)
          from job j, jsonb_array_elements(j.line_items) li
          where j.tenant_id = $1 and j.status in ('scheduled', 'en_route', 'in_progress')
          and j.date >= ($2::timestamptz)::date and j.date < ($2::timestamptz)::date + 28) as booked_ahead_cents`,
  );

  const auto = await one<{ actions: number; agent_actions: number }>(
    `select
       (select count(*) from activity_log where tenant_id = $1 and created_at > $2::timestamptz - interval '30 days')::int as actions,
       (select count(*) from activity_log where tenant_id = $1 and actor_role = 'system'
          and created_at > $2::timestamptz - interval '30 days')::int as agent_actions`,
  );

  const pay = await one<{ collected: string | number; outstanding: string | number; overdue_n: number; overdue_cents: string | number; failed30d: number }>(
    `select
       -- Net of refunds (security r4): a refunded sale is not money the shop kept.
       (select coalesce(sum(case when kind = 'refund_issued' then -amount_cents else amount_cents end), 0) from ledger_event
          where tenant_id = $1 and kind in ('payment_received', 'refund_issued') and at > $2::timestamptz - interval '30 days') as collected,
       (select coalesce(sum(delta_cents), 0) from ledger_posting
          where tenant_id = $1 and account = 'business:receivables') as outstanding,
       (select count(*) from invoice where tenant_id = $1 and status in ('sent', 'overdue') and due_on < ($2::timestamptz)::date)::int as overdue_n,
       (select coalesce(sum(amount_cents), 0) from invoice
          where tenant_id = $1 and status in ('sent', 'overdue') and due_on < ($2::timestamptz)::date) as overdue_cents,
       (select count(*) from payment
          where tenant_id = $1 and status = 'failed' and created_at > $2::timestamptz - interval '30 days')::int as "failed30d"`,
  );

  return {
    at: nowIso,
    customers: {
      total: cust.total,
      new30d: cust.new30d,
      active90d: cust.active90d,
      repeatPct: cust.with_jobs === 0 ? null : Math.round((cust.repeaters / cust.with_jobs) * 100),
    },
    jobs: {
      booked30d: jobs.booked30d,
      completed30d: jobs.completed30d,
      scheduledNext7d: jobs.next7d,
      uninvoicedCount: jobs.uninv_n,
      uninvoicedCents: Number(jobs.uninv_cents),
      bookedNext28dCents: Number(jobs.booked_ahead_cents),
    },
    automation: {
      actions30d: auto.actions,
      agentSharePct30d: auto.actions === 0 ? null : Math.round((auto.agent_actions / auto.actions) * 100),
    },
    payments: {
      collected30dCents: Number(pay.collected),
      outstandingCents: Number(pay.outstanding),
      overdueCount: pay.overdue_n,
      overdueCents: Number(pay.overdue_cents),
      failed30d: pay.failed30d,
    },
  };
}
