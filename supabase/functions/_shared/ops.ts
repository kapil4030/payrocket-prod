// Platform health, computed from tables we already write — no new schema,
// no vendor. One snapshot answers "is the machine running?": is the outbox
// draining, are automated actions failing, are payments bouncing, is work
// flowing. The /ops function serves it as JSON so an uptime checker can both
// ping liveness AND alert on `status: degraded` (docs/11 wires this up).
//
// Pure over Q — PGlite tests and the Deno function run the same code.

import type { Q } from './commands/context.ts';

export interface OpsSnapshot {
  at: string;
  /** ok | degraded — degraded lists why in `problems`. */
  status: 'ok' | 'degraded';
  problems: string[];
  outbox: {
    unpublished: number;
    /** seconds the OLDEST unpublished event has waited; null when empty.
     * The drain runs every minute — minutes of lag means it is stuck. */
    oldestWaitSeconds: number | null;
  };
  proposals: { pending: number; failed24h: number; executed24h: number };
  payments: { failed24h: number };
  activity: { rows24h: number; agentRows24h: number };
  leads: { created24h: number };
}

/** Drain lag beyond this is a stuck worker, not a busy one (it runs every minute). */
export const DRAIN_LAG_DEGRADED_SECONDS = 600;
/** More failures than this in a day means a partner or config problem, not noise. */
export const FAILED_PROPOSALS_DEGRADED = 5;

export async function computeOpsSnapshot(db: Q, nowIso: string): Promise<OpsSnapshot> {
  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
    (await db.query<T>(sql, params)).rows[0];

  const outbox = await one<{ unpublished: number; oldest: string | null }>(
    `select count(*)::int as unpublished,
            extract(epoch from ($1::timestamptz - min(created_at)))::text as oldest
     from domain_event_outbox where published_at is null`,
    [nowIso],
  );
  const props = await one<{ pending: number; failed24h: number; executed24h: number }>(
    `select count(*) filter (where status = 'pending')::int as pending,
            count(*) filter (where status = 'failed' and created_at > $1::timestamptz - interval '24 hours')::int as "failed24h",
            count(*) filter (where status = 'executed' and executed_at > $1::timestamptz - interval '24 hours')::int as "executed24h"
     from proposal`,
    [nowIso],
  );
  const pay = await one<{ failed24h: number }>(
    `select count(*)::int as "failed24h" from payment
     where status = 'failed' and created_at > $1::timestamptz - interval '24 hours'`,
    [nowIso],
  );
  const act = await one<{ rows24h: number; agent24h: number }>(
    `select count(*)::int as "rows24h",
            count(*) filter (where actor_role = 'system')::int as "agent24h"
     from activity_log where created_at > $1::timestamptz - interval '24 hours'`,
    [nowIso],
  );
  const leads = await one<{ created24h: number }>(
    `select count(*)::int as "created24h" from lead where created_at > $1::timestamptz - interval '24 hours'`,
    [nowIso],
  );

  const oldestWaitSeconds = outbox.oldest === null ? null : Math.max(0, Math.round(Number(outbox.oldest)));
  const problems: string[] = [];
  if (oldestWaitSeconds !== null && oldestWaitSeconds > DRAIN_LAG_DEGRADED_SECONDS) {
    problems.push(`outbox drain is stuck: oldest event has waited ${oldestWaitSeconds}s (worker runs every minute)`);
  }
  if (props.failed24h > FAILED_PROPOSALS_DEGRADED) {
    problems.push(`${props.failed24h} automated actions failed in 24h — check the partner rails`);
  }

  return {
    at: nowIso,
    status: problems.length ? 'degraded' : 'ok',
    problems,
    outbox: { unpublished: outbox.unpublished, oldestWaitSeconds },
    proposals: { pending: props.pending, failed24h: props.failed24h, executed24h: props.executed24h },
    payments: { failed24h: pay.failed24h },
    activity: { rows24h: act.rows24h, agentRows24h: act.agent24h },
    leads: { created24h: leads.created24h },
  };
}

// ---------------------------------------------------------------- metrics

/** The console's numbers: what the PLATFORM is doing, across every tenant.
 * Gated behind the ops secret at the HTTP door — this is the one read in
 * the codebase that deliberately crosses tenants (ADR-3 note: operator
 * surface, not app surface). */
export interface PlatformMetrics {
  at: string;
  tenants: { total: number; new7d: number };
  users: { total: number; owners: number; technicians: number };
  customers: { total: number; new7d: number };
  work: { jobsCreated7d: number; jobsCompleted7d: number; quotesSent7d: number; quoteApprovals7d: number };
  money: {
    /** gross payment volume actually received, from the ledger */
    gpvAllTimeCents: number;
    gpv30dCents: number;
    invoicesSent30d: number;
    invoicesPaid30d: number;
    outstandingCents: number;
  };
  agent: { actions30d: number; autoShare30dPct: number | null; failed7d: number; pending: number };
}

export async function computePlatformMetrics(db: Q, nowIso: string): Promise<PlatformMetrics> {
  const one = async <T>(sql: string): Promise<T> =>
    (await db.query<T>(sql, sql.includes('$1') ? [nowIso] : [])).rows[0];

  const t = await one<{ total: number; new7d: number }>(
    `select count(*)::int as total,
            count(*) filter (where created_at > $1::timestamptz - interval '7 days')::int as "new7d"
     from tenant`);
  const u = await one<{ total: number; owners: number; technicians: number }>(
    `select count(*)::int as total,
            count(*) filter (where role = 'owner')::int as owners,
            count(*) filter (where role = 'technician')::int as technicians
     from app_user`);
  const c = await one<{ total: number; new7d: number }>(
    `select count(*)::int as total,
            count(*) filter (where created_at > $1::timestamptz - interval '7 days')::int as "new7d"
     from customer`);
  const w = await one<{ jc: number; jd: number; qs: number; qa: number }>(
    `select
       (select count(*) from job where created_at > $1::timestamptz - interval '7 days')::int as jc,
       (select count(*) from activity_log where action = 'job_completed' and created_at > $1::timestamptz - interval '7 days')::int as jd,
       (select count(*) from activity_log where action = 'estimate_sent' and created_at > $1::timestamptz - interval '7 days')::int as qs,
       (select count(*) from activity_log where action = 'estimate_approved' and created_at > $1::timestamptz - interval '7 days')::int as qa`);
  const m = await one<{ gpv_all: string | number; gpv30: string | number; sent30: number; paid30: number; outstanding: string | number }>(
    `select
       (select coalesce(sum(amount_cents), 0) from ledger_event where kind = 'payment_received') as gpv_all,
       (select coalesce(sum(amount_cents), 0) from ledger_event where kind = 'payment_received' and at > $1::timestamptz - interval '30 days') as gpv30,
       (select count(*) from activity_log where action = 'invoice_sent' and created_at > $1::timestamptz - interval '30 days')::int as sent30,
       (select count(*) from invoice where status = 'paid' and created_at > $1::timestamptz - interval '30 days')::int as paid30,
       (select coalesce(sum(delta_cents), 0) from ledger_posting where account = 'business:receivables') as outstanding`);
  const a = await one<{ actions: number; auto: number; failed7d: number; pending: number }>(
    `select
       (select count(*) from activity_log where created_at > $1::timestamptz - interval '30 days')::int as actions,
       (select count(*) from activity_log where actor_role = 'system' and created_at > $1::timestamptz - interval '30 days')::int as auto,
       (select count(*) from proposal where status = 'failed' and created_at > $1::timestamptz - interval '7 days')::int as "failed7d",
       (select count(*) from proposal where status = 'pending')::int as pending`);

  return {
    at: nowIso,
    tenants: { total: t.total, new7d: t.new7d },
    users: { total: u.total, owners: u.owners, technicians: u.technicians },
    customers: { total: c.total, new7d: c.new7d },
    work: { jobsCreated7d: w.jc, jobsCompleted7d: w.jd, quotesSent7d: w.qs, quoteApprovals7d: w.qa },
    money: {
      gpvAllTimeCents: Number(m.gpv_all), gpv30dCents: Number(m.gpv30),
      invoicesSent30d: m.sent30, invoicesPaid30d: m.paid30, outstandingCents: Number(m.outstanding),
    },
    agent: {
      actions30d: a.actions,
      autoShare30dPct: a.actions === 0 ? null : Math.round((a.auto / a.actions) * 100),
      failed7d: a.failed7d, pending: a.pending,
    },
  };
}

/** One row per tenant for the console's book-of-business table. */
export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  users: number;
  customers: number;
  openJobs: number;
  gpvCents: number;
  outstandingCents: number;
  lastActivityAt: string | null;
  /** Another tenant this one's name near-duplicates (docs/18 #9): same
   * normalized name, or a numeric-suffix slug of an earlier slug. Null when
   * the name is its own. The console shows it as an impersonation flag. */
  similarTo: { id: string; name: string; slug: string } | null;
}

export async function computeTenantRows(db: Q, limit = 200): Promise<TenantRow[]> {
  const { rows } = await db.query<{
    id: string; name: string; slug: string; created_at: string;
    users: number; customers: number; open_jobs: number;
    gpv: string | number; outstanding: string | number; last_activity: string | null;
  }>(
    `select t.id, t.name, t.slug, t.created_at::text as created_at,
            (select count(*)::int from app_user u where u.tenant_id = t.id and u.role <> 'customer') as users,
            (select count(*)::int from customer c where c.tenant_id = t.id) as customers,
            (select count(*)::int from job j where j.tenant_id = t.id and j.status in ('unscheduled', 'scheduled', 'en_route', 'in_progress')) as open_jobs,
            (select coalesce(sum(e.amount_cents), 0) from ledger_event e where e.tenant_id = t.id and e.kind = 'payment_received') as gpv,
            (select coalesce(sum(p.delta_cents), 0) from ledger_posting p where p.tenant_id = t.id and p.account = 'business:receivables') as outstanding,
            (select max(a.created_at)::text from activity_log a where a.tenant_id = t.id) as last_activity
     from tenant t order by t.created_at desc limit $1`,
    [limit],
  );
  // Near-duplicate flag (docs/18 #9): normalized-name collisions and
  // numeric-suffix slugs point at the OLDER tenant — the likely original.
  const norm = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const asc = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const byName = new Map<string, { id: string; name: string; slug: string }>();
  const bySlug = new Map<string, { id: string; name: string; slug: string }>();
  const similar = new Map<string, { id: string; name: string; slug: string }>();
  for (const r of asc) {
    const key = norm(r.name);
    const suffix = /^(.*)-\d+$/.exec(r.slug)?.[1];
    const hit = byName.get(key) ?? (suffix ? bySlug.get(suffix) : undefined);
    if (hit && hit.id !== r.id) similar.set(r.id, hit);
    if (!byName.has(key)) byName.set(key, { id: r.id, name: r.name, slug: r.slug });
    if (!bySlug.has(r.slug)) bySlug.set(r.slug, { id: r.id, name: r.name, slug: r.slug });
  }
  return rows.map((r) => ({
    id: r.id, name: r.name, slug: r.slug, createdAt: r.created_at,
    users: r.users, customers: r.customers, openJobs: r.open_jobs,
    gpvCents: Number(r.gpv), outstandingCents: Number(r.outstanding),
    lastActivityAt: r.last_activity,
    similarTo: similar.get(r.id) ?? null,
  }));
}
