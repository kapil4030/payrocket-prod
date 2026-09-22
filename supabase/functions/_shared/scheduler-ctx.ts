// The worker's scheduling eyes. Policies degrade to "ask a person" when no
// suggestTechnician is wired — this wires a REAL one: for a job's day, the
// least-loaded active technician, with a same-crew preference and a plain-
// English reason (rationales are the product). Pure over Q; PGlite-tested.

import type { Q } from './commands/context.ts';

export interface TechSuggestion {
  technicianId: string;
  technicianName?: string;
  reason: string;
}

/**
 * Suggest who should take an unassigned job. Ranking: members of the job's
 * crew first, then everyone else; within a group, fewest assignments that day
 * wins; stable tiebreak by name. Returns null when the tenant has no
 * technicians — the policy then routes to a human, as designed.
 */
export async function suggestTechnicianFor(db: Q, tenantId: string, jobId: string): Promise<TechSuggestion | null> {
  const { rows: jobs } = await db.query<{ date: string | Date | null; crew_id: string | null; trade: string }>(
    `select date, crew_id, trade from job where tenant_id = $1 and id = $2`,
    [tenantId, jobId],
  );
  if (jobs.length === 0) return null;
  const job = jobs[0];
  const day = job.date ? new Date(job.date as string).toISOString().slice(0, 10) : null;

  const { rows: techs } = await db.query<{ id: string; name: string; in_crew: boolean; load: number }>(
    `select u.id, u.name,
            exists(select 1 from crew_member cm where cm.tenant_id = u.tenant_id and cm.user_id = u.id and cm.crew_id = $2) as in_crew,
            (select count(*)::int from job_assignment ja
               join job j2 on j2.tenant_id = ja.tenant_id and j2.id = ja.job_id
             where ja.tenant_id = u.tenant_id and ja.user_id = u.id
               and ($3::date is null or j2.date = $3::date)
               and j2.status in ('scheduled', 'en_route', 'in_progress')) as load
     from app_user u
     where u.tenant_id = $1 and u.role = 'technician'
       -- Time off (0012): never suggest someone who's out that day.
       and ($3::date is null or not exists (
         select 1 from time_off o where o.tenant_id = u.tenant_id and o.user_id = u.id
           and $3::date between o.start_date and o.end_date))
     order by in_crew desc, load asc, u.name asc
     limit 1`,
    [tenantId, job.crew_id, day],
  );
  if (techs.length === 0) return null;
  const t = techs[0];

  const loadPart = Number(t.load) === 0
    ? (day ? `free on ${day}` : 'lightest schedule')
    : `lightest load ${day ? `on ${day}` : 'right now'} (${t.load} job${Number(t.load) === 1 ? '' : 's'})`;
  const crewPart = t.in_crew ? "on this job's crew and " : '';
  return {
    technicianId: t.id,
    technicianName: t.name,
    reason: `${t.name} is ${crewPart}${loadPart}`,
  };
}
