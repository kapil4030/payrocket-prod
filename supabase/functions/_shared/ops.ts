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
