// schedule.planWeek / schedule.applyPlan — the prototype's "Plan week" made
// real. The server proposes which DAY each flexible job should run
// (@field-os/scheduler: cluster-first, deterministic, explainable); a person
// reviews the moves and applies them in one command. Nothing moves without
// the human tap — the plan is a draft by construction.

import { planWeek } from '@field-os/scheduler';
import type { PlannerJob } from '@field-os/scheduler';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';
import { rescheduleJob } from './jobs.ts';

const DEFAULT_DAYS = 5;
const DEFAULT_DURATION_MIN = 90;

export interface PlanWeekInput {
  /** First day of the window, YYYY-MM-DD; defaults to today. */
  startDate?: string;
  /** Window length in days (1–14, default 5). */
  days?: number;
  mode?: 'cluster' | 'compress';
  compressDays?: number;
}

export interface PlannedMove {
  jobId: string;
  title: string;
  customerName: string;
  fromDate: string | null;
  toDate: string;
}

export interface PlanWeekResult {
  dates: string[];
  moves: PlannedMove[];
  currentDrive: number;
  plannedDrive: number;
  /** Job ids that did not fit (compress mode) — shown, never dropped. */
  unplacedIds: string[];
}

interface JobRowForPlan {
  id: string;
  title: string;
  customer_name: string;
  status: string;
  date: string | Date | null;
  start_at: string | null;
  end_at: string | null;
  address: string;
}

const dayOf = (d: string | Date | null): string | null => (d ? new Date(d as string).toISOString().slice(0, 10) : null);

export async function planWeekCommand(ctx: CommandCtx, input: PlanWeekInput = {}): Promise<PlanWeekResult> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const start = input.startDate ?? ctx.now().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new CommandError('invalid_plan', 'startDate must be YYYY-MM-DD');
  const nDays = Math.min(14, Math.max(1, input.days ?? DEFAULT_DAYS));
  let dates: string[] = [];
  for (let i = 0; i < nDays; i++) {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  // Time off (0012): a day the WHOLE bench is out takes no work. (Solo shops
  // with no 'technician' rows keep every day — the owner is the bench.)
  const { rows: bench } = await ctx.db.query<{ n: number }>(
    `select count(*)::int as n from app_user where tenant_id = $1 and role = 'technician'`,
    [ctx.tenantId],
  );
  if (Number(bench[0].n) > 0) {
    const { rows: offs } = await ctx.db.query<{ user_id: string; start_date: string; end_date: string }>(
      `select o.user_id, o.start_date::text as start_date, o.end_date::text as end_date
       from time_off o join app_user u on u.tenant_id = o.tenant_id and u.id = o.user_id
       where o.tenant_id = $1 and u.role = 'technician' and o.end_date >= $2::date and o.start_date <= $3::date`,
      [ctx.tenantId, dates[0], dates[dates.length - 1]],
    );
    const isDark = (day: string) => {
      const outThatDay = new Set(offs.filter((o) => day >= o.start_date.slice(0, 10) && day <= o.end_date.slice(0, 10)).map((o) => o.user_id));
      return outThatDay.size >= Number(bench[0].n);
    };
    const kept = dates.filter((d) => !isDark(d));
    if (kept.length > 0) dates = kept;
  }

  const { rows } = await ctx.db.query<JobRowForPlan>(
    `select j.id, j.title, c.name as customer_name, j.status, j.date, j.start_at, j.end_at, j.address
     from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
     where j.tenant_id = $1
       and (j.status = 'unscheduled' or (j.status in ('scheduled', 'en_route', 'in_progress') and j.date >= $2::date and j.date <= $3::date))`,
    [ctx.tenantId, dates[0], dates[dates.length - 1]],
  );

  const byId = new Map(rows.map((r) => [r.id, r]));
  const jobs: PlannerJob[] = rows.map((r) => {
    const durationMin =
      r.start_at && r.end_at
        ? Math.max(30, Math.round((new Date(r.end_at).getTime() - new Date(r.start_at).getTime()) / 60000))
        : DEFAULT_DURATION_MIN;
    return {
      id: r.id,
      // Unscheduled work enters the window on day one and flows to wherever
      // it fits best — that's how it gets ONTO the board.
      date: dayOf(r.date) ?? dates[0],
      address: r.address || r.customer_name, // some address beats none for clustering
      durationMin,
      // Pinned: in-flight work, and anything with a promised time (start_at).
      pinned: r.status === 'en_route' || r.status === 'in_progress' || (r.status === 'scheduled' && r.start_at !== null),
    };
  });

  const plan = planWeek(jobs, dates, { mode: input.mode, compressDays: input.compressDays });

  const moves: PlannedMove[] = plan.moves
    // A previously-unscheduled job "moving" from its synthetic day-one slot is
    // a placement, not a churn move — report its fromDate honestly as null.
    .map((m) => {
      const r = byId.get(m.jobId);
      return {
        jobId: m.jobId,
        title: r?.title ?? m.jobId,
        customerName: r?.customer_name ?? '',
        fromDate: r?.date ? dayOf(r.date) : null,
        toDate: m.toDate,
      };
    })
    // Placements for unscheduled jobs that landed on day one produce no move
    // entry from the planner; synthesize them so Apply schedules them too.
    .concat(
      rows
        .filter((r) => r.status === 'unscheduled' && plan.days[dates[0]]?.includes(r.id))
        .map((r) => ({ jobId: r.id, title: r.title, customerName: r.customer_name, fromDate: null, toDate: dates[0] })),
    );

  return { dates, moves, currentDrive: plan.currentDrive, plannedDrive: plan.plannedDrive, unplacedIds: plan.unplacedIds };
}

export interface ApplyPlanInput {
  moves: { jobId: string; toDate: string }[];
}

export interface ApplyPlanResult {
  applied: number;
  skipped: { jobId: string; reason: string }[];
}

/** Apply the reviewed moves — each through the real reschedule command, so
 * status rules hold (in-flight work refuses to move, and that's reported). */
export async function applyPlan(ctx: CommandCtx, input: ApplyPlanInput): Promise<ApplyPlanResult> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const moves = input?.moves ?? [];
  if (moves.length === 0) throw new CommandError('empty_plan', 'no moves to apply');
  if (moves.length > 100) throw new CommandError('invalid_plan', 'too many moves in one apply');

  let applied = 0;
  const skipped: ApplyPlanResult['skipped'] = [];
  for (const m of moves) {
    try {
      await rescheduleJob(ctx, m.jobId, { date: m.toDate });
      applied++;
    } catch (e) {
      skipped.push({ jobId: m.jobId, reason: e instanceof CommandError ? e.message : 'failed' });
    }
  }
  await logActivity(ctx, 'job_assigned', 'schedule', ctx.now().slice(0, 10),
    `Week planned: ${applied} job${applied === 1 ? '' : 's'} moved onto the best days${skipped.length ? `, ${skipped.length} skipped` : ''}`);
  return { applied, skipped };
}
