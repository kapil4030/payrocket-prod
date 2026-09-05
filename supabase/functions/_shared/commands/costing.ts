// job.costing — what one job actually made. Reads are assembled here; the
// ARITHMETIC lives in @field-os/ledger (jobProfit — rule 3: no money math
// outside the ledger). Inputs: the job's line items (price), every
// assignee's clocked minutes × their hourly cost (migration 0008), and any
// expense_logged ledger events ref'ing the job.
import { jobProfit } from '@field-os/ledger';
import type { JobProfit } from '@field-os/ledger';

import type { CommandCtx } from './context.ts';
import { CommandError, requireRole } from './context.ts';

export interface JobCostingResult extends JobProfit {
  jobId: string;
  laborMinutes: number;
  /** techs who clocked time but have no hourly cost set — the number is soft until these are filled */
  unratedTechs: string[];
}

export async function jobCosting(ctx: CommandCtx, jobId: string): Promise<JobCostingResult> {
  requireRole(ctx, ['owner', 'dispatcher']);

  const { rows: jobs } = await ctx.db.query<{ price_cents: string | number }>(
    `select coalesce((select sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int)
                      from jsonb_array_elements(j.line_items) li), 0) as price_cents
     from job j where j.tenant_id = $1 and j.id = $2`,
    [ctx.tenantId, jobId],
  );
  if (jobs.length === 0) throw new CommandError('not_found', 'no such job in this tenant');

  const { rows: labor } = await ctx.db.query<{ name: string; minutes: string | number; hourly_rate_cents: string | number }>(
    `select u.name,
            round(extract(epoch from (a.clock_out_at - a.clock_in_at)) / 60)::int as minutes,
            u.hourly_rate_cents
     from job_assignment a
     join app_user u on u.tenant_id = a.tenant_id and u.id = a.user_id
     where a.tenant_id = $1 and a.job_id = $2 and a.clock_in_at is not null and a.clock_out_at is not null`,
    [ctx.tenantId, jobId],
  );

  const { rows: exp } = await ctx.db.query<{ cents: string | number }>(
    `select coalesce(sum(amount_cents), 0) as cents from ledger_event
     where tenant_id = $1 and kind = 'expense_logged' and refs ->> 'job_id' = $2`,
    [ctx.tenantId, jobId],
  );

  const lines = labor.map((l) => ({ minutes: Number(l.minutes), hourlyRateCents: Number(l.hourly_rate_cents) }));
  const profit = jobProfit(Number(jobs[0].price_cents), lines, Number(exp[0].cents));
  return {
    jobId,
    ...profit,
    laborMinutes: lines.reduce((s, l) => s + l.minutes, 0),
    unratedTechs: labor.filter((l) => Number(l.hourly_rate_cents) === 0 && Number(l.minutes) > 0).map((l) => l.name),
  };
}
