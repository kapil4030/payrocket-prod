// report.techPerformance / report.crewUtilization — the two of docs/15's six
// reports the client could not honestly compute (per-job costing across a
// range would be an N+1 from the phone). Reads are assembled here in three
// set-based queries; every dollar figure comes from @field-os/ledger
// (jobProfit per job, rollupProfits per group — rule 3).
//
// Attribution is the LEAD's (job.technician_id / job.crew_id): a job's whole
// profit — everyone's labor, all its expenses — lands on whoever led it,
// which is how an owner reasons about "Marco's jobs". Utilization is honest
// hours: clocked minutes over (weekdays − time off) × 8h.

import { jobProfit, rollupProfits } from '@field-os/ledger';
import type { JobProfit } from '@field-os/ledger';

import type { CommandCtx } from './context.ts';
import { CommandError, requireRole } from './context.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DONE = `('completed', 'invoiced', 'paid')`;

export interface ReportRangeInput {
  /** YYYY-MM-DD, inclusive. Defaults: the 30 days ending today. */
  from?: string;
  to?: string;
}

export interface TechPerformanceRow extends JobProfit {
  technicianId: string;
  name: string;
  jobsDone: number;
  minutesClocked: number;
  /** clocked ÷ ((weekdays − days off) × 8h); null when no capacity in range. */
  utilizationPct: number | null;
  /** hourly cost missing → labor (and profit) understate; shown, not hidden. */
  unrated: boolean;
}

export interface CrewUtilizationRow extends JobProfit {
  crewId: string;
  name: string;
  members: number;
  jobsDone: number;
  minutesClocked: number;
  utilizationPct: number | null;
}

function resolveRange(ctx: CommandCtx, input: ReportRangeInput): { from: string; to: string } {
  const to = input.to?.trim() || ctx.now().slice(0, 10);
  const from = input.from?.trim() || new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86400_000).toISOString().slice(0, 10);
  if (!DATE.test(from) || !DATE.test(to)) throw new CommandError('invalid_dates', 'dates are YYYY-MM-DD');
  if (to < from) throw new CommandError('invalid_dates', 'to is before from');
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 366 * 86400_000) {
    throw new CommandError('invalid_dates', 'a report window is at most a year');
  }
  return { from, to };
}

function weekdaysBetween(from: string, to: string): number {
  let n = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400_000) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

interface JobFacts {
  id: string;
  lead: string | null;
  crew: string | null;
  priceCents: number;
  laborLines: { minutes: number; hourlyRateCents: number }[];
  expenseCents: number;
}

/** The shared read: every done job in range with its price, labor, expenses. */
async function jobFacts(ctx: CommandCtx, from: string, to: string): Promise<JobFacts[]> {
  const { rows: jobs } = await ctx.db.query<{ id: string; technician_id: string | null; crew_id: string | null; price_cents: string | number }>(
    `select j.id, j.technician_id, j.crew_id,
            coalesce((select sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int)
                      from jsonb_array_elements(j.line_items) li
                      where coalesce(li ->> 'approval', 'approved') not in ('pending', 'declined')), 0) as price_cents
     from job j where j.tenant_id = $1 and j.status in ${DONE} and j.date >= $2::date and j.date <= $3::date`,
    [ctx.tenantId, from, to],
  );
  const byId = new Map<string, JobFacts>(jobs.map((j) => [j.id,
    { id: j.id, lead: j.technician_id, crew: j.crew_id, priceCents: Number(j.price_cents), laborLines: [], expenseCents: 0 }]));
  if (byId.size === 0) return [];

  const { rows: labor } = await ctx.db.query<{ job_id: string; minutes: string | number; hourly_rate_cents: string | number }>(
    `select a.job_id, round(extract(epoch from (a.clock_out_at - a.clock_in_at)) / 60)::int as minutes, u.hourly_rate_cents
     from job_assignment a
     join job j on j.tenant_id = a.tenant_id and j.id = a.job_id
     join app_user u on u.tenant_id = a.tenant_id and u.id = a.user_id
     where a.tenant_id = $1 and j.status in ${DONE} and j.date >= $2::date and j.date <= $3::date
       and a.clock_in_at is not null and a.clock_out_at is not null`,
    [ctx.tenantId, from, to],
  );
  for (const l of labor) byId.get(l.job_id)?.laborLines.push({ minutes: Number(l.minutes), hourlyRateCents: Number(l.hourly_rate_cents) });

  const { rows: exp } = await ctx.db.query<{ job_id: string; cents: string | number }>(
    `select e.refs ->> 'job_id' as job_id, sum(e.amount_cents) as cents from ledger_event e
     where e.tenant_id = $1 and e.kind = 'expense_logged' and e.refs ->> 'job_id' is not null
     group by 1`,
    [ctx.tenantId],
  );
  for (const e of exp) { const j = byId.get(e.job_id); if (j) j.expenseCents = Number(e.cents); }
  return [...byId.values()];
}

export async function techPerformance(ctx: CommandCtx, input: ReportRangeInput = {}): Promise<{ from: string; to: string; rows: TechPerformanceRow[] }> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { from, to } = resolveRange(ctx, input);
  const facts = await jobFacts(ctx, from, to);

  // Everyone who can hold a job — the owner IS the bench in a solo shop.
  const { rows: people } = await ctx.db.query<{ id: string; name: string; hourly_rate_cents: string | number; off_weekdays: string | number; minutes: string | number }>(
    `select u.id, u.name, u.hourly_rate_cents,
            coalesce((select sum((
               select count(*) from generate_series(greatest(o.start_date, $2::date), least(o.end_date, $3::date), interval '1 day') d
               where extract(dow from d) not in (0, 6)))
             from time_off o where o.tenant_id = u.tenant_id and o.user_id = u.id
               and o.end_date >= $2::date and o.start_date <= $3::date), 0) as off_weekdays,
            coalesce((select sum(round(extract(epoch from (a.clock_out_at - a.clock_in_at)) / 60))::int
             from job_assignment a join job j on j.tenant_id = a.tenant_id and j.id = a.job_id
             where a.tenant_id = u.tenant_id and a.user_id = u.id
               and a.clock_in_at is not null and a.clock_out_at is not null
               and j.date >= $2::date and j.date <= $3::date), 0) as minutes
     from app_user u where u.tenant_id = $1 and u.role in ('technician', 'owner', 'dispatcher')`,
    [ctx.tenantId, from, to],
  );

  const weekdays = weekdaysBetween(from, to);
  const rows: TechPerformanceRow[] = [];
  for (const p of people) {
    const led = facts.filter((f) => f.lead === p.id);
    if (led.length === 0 && Number(p.minutes) === 0) continue; // no story to tell
    const roll = rollupProfits(led.map((f) => jobProfit(f.priceCents, f.laborLines, f.expenseCents)));
    const capacityMin = Math.max(0, weekdays - Number(p.off_weekdays)) * 8 * 60;
    rows.push({
      technicianId: p.id, name: p.name, jobsDone: led.length,
      minutesClocked: Number(p.minutes),
      utilizationPct: capacityMin === 0 ? null : Math.round((Number(p.minutes) / capacityMin) * 100),
      unrated: Number(p.hourly_rate_cents) === 0 && Number(p.minutes) > 0,
      ...roll,
    });
  }
  rows.sort((a, b) => b.profitCents - a.profitCents);
  return { from, to, rows };
}

export async function crewUtilization(ctx: CommandCtx, input: ReportRangeInput = {}): Promise<{ from: string; to: string; rows: CrewUtilizationRow[] }> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { from, to } = resolveRange(ctx, input);
  const facts = await jobFacts(ctx, from, to);

  const { rows: crews } = await ctx.db.query<{ id: string; name: string; members: string | number; minutes: string | number; off_weekdays: string | number }>(
    `select c.id, c.name,
            (select count(*)::int from crew_member m where m.tenant_id = c.tenant_id and m.crew_id = c.id) as members,
            coalesce((select sum(round(extract(epoch from (a.clock_out_at - a.clock_in_at)) / 60))::int
             from job_assignment a
             join job j on j.tenant_id = a.tenant_id and j.id = a.job_id
             where a.tenant_id = c.tenant_id and j.crew_id = c.id
               and a.clock_in_at is not null and a.clock_out_at is not null
               and j.date >= $2::date and j.date <= $3::date), 0) as minutes,
            coalesce((select sum((
               select count(*) from generate_series(greatest(o.start_date, $2::date), least(o.end_date, $3::date), interval '1 day') d
               where extract(dow from d) not in (0, 6)))
             from time_off o join crew_member m2 on m2.tenant_id = o.tenant_id and m2.user_id = o.user_id and m2.crew_id = c.id
             where o.tenant_id = c.tenant_id and o.end_date >= $2::date and o.start_date <= $3::date), 0) as off_weekdays
     from crew c where c.tenant_id = $1 and c.active`,
    [ctx.tenantId, from, to],
  );

  const weekdays = weekdaysBetween(from, to);
  const rows: CrewUtilizationRow[] = crews.map((c) => {
    const done = facts.filter((f) => f.crew === c.id);
    const roll = rollupProfits(done.map((f) => jobProfit(f.priceCents, f.laborLines, f.expenseCents)));
    const capacityMin = Math.max(0, Number(c.members) * weekdays - Number(c.off_weekdays)) * 8 * 60;
    return {
      crewId: c.id, name: c.name, members: Number(c.members), jobsDone: done.length,
      minutesClocked: Number(c.minutes),
      utilizationPct: capacityMin === 0 ? null : Math.round((Number(c.minutes) / capacityMin) * 100),
      ...roll,
    };
  });
  rows.sort((a, b) => b.profitCents - a.profitCents);
  return { from, to, rows };
}
