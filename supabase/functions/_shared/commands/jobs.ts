// job + crew + scheduling commands — spine step 3.
//
// The docs/15 model, as decided Sep 1: a crew is the scheduling unit; the
// job's assignees are the instance truth (drop a member for the day, lend
// one from another crew); exactly one assignee is the lead (the DB enforces
// at-most-one; these commands guarantee exactly-one). job.technician_id is
// kept in sync as the denormalized lead for every legacy read path. Closing
// a crew job is LEAD-ONLY unless business_settings.any_member_can_close.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { assertSmsAllowed } from '../optout.ts';
import { CommandError, emitOutbox, logActivity, requireRole } from './context.ts';
import { createShareLink } from '../share.ts';
import { isOff } from './timeoff.ts';

export interface JobRow {
  id: string;
  customer_id: string;
  technician_id: string | null;
  crew_id: string | null;
  title: string;
  trade: string;
  status: 'unscheduled' | 'scheduled' | 'en_route' | 'in_progress' | 'completed' | 'invoiced' | 'paid';
  date: string | null;
}

const RETURNING = 'id, customer_id, technician_id, crew_id, title, trade, status, date';

// ---------------------------------------------------------------- crews

export interface CrewRow {
  id: string;
  name: string;
  color: string;
  lead_user_id: string;
  active: boolean;
}

export async function createCrew(ctx: CommandCtx, input: { name: string; memberIds: string[]; leadId: string; color?: string }): Promise<CrewRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  if (!name) throw new CommandError('invalid_crew', 'crew needs a name');
  if (!input.memberIds?.length) throw new CommandError('invalid_crew', 'crew needs at least one member');
  if (!input.memberIds.includes(input.leadId)) throw new CommandError('invalid_crew', 'the lead must be a member of the crew');

  const id = newId();
  const { rows } = await ctx.db.query<CrewRow>(
    `insert into crew (id, tenant_id, name, color, lead_user_id)
     values ($1, $2, $3, coalesce($4, '#2E8A8A'), $5)
     returning id, name, color, lead_user_id, active`,
    [id, ctx.tenantId, name, input.color ?? null, input.leadId],
  );
  for (let i = 0; i < input.memberIds.length; i++) {
    await ctx.db.query(
      `insert into crew_member (tenant_id, crew_id, user_id, position) values ($1, $2, $3, $4)`,
      [ctx.tenantId, id, input.memberIds[i], i],
    );
  }
  await logActivity(ctx, 'crew_created', 'crew', id, `Crew created: ${name} (${input.memberIds.length} members)`);
  return rows[0];
}

async function crewMembers(ctx: CommandCtx, crewId: string): Promise<{ user_id: string }[]> {
  const { rows } = await ctx.db.query<{ user_id: string }>(
    `select user_id from crew_member where tenant_id = $1 and crew_id = $2 order by position`,
    [ctx.tenantId, crewId],
  );
  return rows;
}

// ---------------------------------------------------------------- assignment

async function getJob(ctx: CommandCtx, jobId: string): Promise<JobRow> {
  const { rows } = await ctx.db.query<JobRow>(
    `select ${RETURNING} from job where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, jobId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such job in this tenant');
  return rows[0];
}

async function setAssignments(ctx: CommandCtx, jobId: string, userIds: string[], leadId: string): Promise<void> {
  await ctx.db.query(`delete from job_assignment where tenant_id = $1 and job_id = $2`, [ctx.tenantId, jobId]);
  for (const userId of userIds) {
    await ctx.db.query(
      `insert into job_assignment (tenant_id, job_id, user_id, role) values ($1, $2, $3, $4)`,
      [ctx.tenantId, jobId, userId, userId === leadId ? 'lead' : 'member'],
    );
  }
}

export interface AssignCrewInput {
  crewId: string;
  /** Who actually goes this visit; defaults to the crew's current members. */
  assigneeIds?: string[];
  /** Per-visit lead override; defaults to the crew lead when they're going, else the first assignee. */
  leadId?: string;
  date?: string; // YYYY-MM-DD; scheduling the visit at assign time
  startAt?: string;
  endAt?: string;
}

/** Assign a CREW to a job in one action (docs/15: "crew is the default"). */
export async function assignCrew(ctx: CommandCtx, jobId: string, input: AssignCrewInput): Promise<JobRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const job = await getJob(ctx, jobId);
  if (job.status === 'invoiced' || job.status === 'paid') throw new CommandError('closed', 'this job is already closed out');

  const { rows: crew } = await ctx.db.query<{ id: string; lead_user_id: string; active: boolean }>(
    `select id, lead_user_id, active from crew where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.crewId],
  );
  if (crew.length === 0 || !crew[0].active) throw new CommandError('not_found', 'no such active crew in this tenant');

  const members = (await crewMembers(ctx, input.crewId)).map((m) => m.user_id);
  const assignees = input.assigneeIds?.length ? input.assigneeIds : members;
  const unknown = assignees.filter((a) => !members.includes(a));
  if (unknown.length) throw new CommandError('invalid_assignees', 'day-lends join the crew first: every assignee must be a crew member');
  const leadId = input.leadId ?? (assignees.includes(crew[0].lead_user_id) ? crew[0].lead_user_id : assignees[0]);
  if (!assignees.includes(leadId)) throw new CommandError('invalid_lead', 'the visit lead must be going on the visit');

  await setAssignments(ctx, jobId, assignees, leadId);
  const { rows } = await ctx.db.query<JobRow>(
    `update job set crew_id = $3, technician_id = $4,
       status = case when status = 'unscheduled' and $5::date is not null then 'scheduled' else status end,
       date = coalesce($5, date), start_at = coalesce($6, start_at), end_at = coalesce($7, end_at), updated_at = now()
     where tenant_id = $1 and id = $2
     returning ${RETURNING}`,
    [ctx.tenantId, jobId, input.crewId, leadId, input.date ?? null, input.startAt ?? null, input.endAt ?? null],
  );
  await logActivity(ctx, 'job_assigned', 'job', jobId, `${job.title} assigned to crew (${assignees.length} going)`);
  return rows[0];
}

/** Solo assignment — one technician, who is the lead by definition. */
export async function assignTechnician(ctx: CommandCtx, jobId: string, technicianId: string, slot?: { date?: string; startAt?: string; endAt?: string }): Promise<JobRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const job = await getJob(ctx, jobId);
  if (job.status === 'invoiced' || job.status === 'paid') throw new CommandError('closed', 'this job is already closed out');
  // Any working member can be put on a job — in a 1-person shop the OWNER is
  // the technician (live-e2e finding, Sep 22): restricting to role='technician'
  // made solo businesses unable to run a job at all.
  const { rows: tech } = await ctx.db.query(
    `select id from app_user where tenant_id = $1 and id = $2 and role in ('technician', 'owner', 'dispatcher')`,
    [ctx.tenantId, technicianId],
  );
  if (tech.length === 0) throw new CommandError('not_found', 'no such team member in this tenant');
  assertValidSlot(slot);

  // Time off is honored where booking actually happens (0012): assigning
  // someone onto a day they're out is refused with the human reason.
  const targetDay = slot?.date ?? (job.date ? new Date(job.date as unknown as string).toISOString().slice(0, 10) : null);
  if (targetDay) {
    const off = await isOff(ctx.db, ctx.tenantId, technicianId, targetDay);
    if (off.off) {
      throw new CommandError('time_off', `they're off on ${targetDay}${off.reason ? ` (${off.reason})` : ''} — pick another day or teammate`);
    }
  }

  await setAssignments(ctx, jobId, [technicianId], technicianId);
  const { rows } = await ctx.db.query<JobRow>(
    `update job set crew_id = null, technician_id = $3,
       status = case when status = 'unscheduled' and $4::date is not null then 'scheduled' else status end,
       date = coalesce($4, date), start_at = coalesce($5, start_at), end_at = coalesce($6, end_at), updated_at = now()
     where tenant_id = $1 and id = $2
     returning ${RETURNING}`,
    [ctx.tenantId, jobId, technicianId, slot?.date ?? null, slot?.startAt ?? null, slot?.endAt ?? null],
  );
  await logActivity(ctx, 'job_assigned', 'job', jobId, `${job.title} assigned`);
  return rows[0];
}

// ---------------------------------------------------------------- status

const FORWARD: Record<string, string> = {
  scheduled: 'en_route',
  en_route: 'in_progress',
  in_progress: 'completed',
};

/**
 * Advance a job one step along scheduled → en_route → in_progress → completed.
 * Owners and dispatchers can always advance. A technician must be assigned to
 * the job, and the FINAL step (→ completed) belongs to the job's lead unless
 * business_settings.any_member_can_close (Sep-1 owner decision).
 */
export async function advanceJobStatus(ctx: CommandCtx, jobId: string): Promise<JobRow> {
  const job = await getJob(ctx, jobId);
  const next = FORWARD[job.status];
  if (!next) throw new CommandError('no_next', `a ${job.status} job has no next step here`);

  if (ctx.actorRole === 'technician') {
    const { rows: mine } = await ctx.db.query<{ role: 'lead' | 'member' }>(
      `select role from job_assignment where tenant_id = $1 and job_id = $2 and user_id = $3`,
      [ctx.tenantId, jobId, ctx.actorId],
    );
    if (mine.length === 0) throw new CommandError('forbidden', 'you are not on this job');
    if (next === 'completed' && mine[0].role !== 'lead') {
      const { rows: settings } = await ctx.db.query<{ any_member_can_close: boolean }>(
        `select any_member_can_close from business_settings where tenant_id = $1`,
        [ctx.tenantId],
      );
      if (!(settings[0]?.any_member_can_close ?? false)) {
        throw new CommandError('lead_only', 'only the job lead closes a crew job (business setting)');
      }
    }
  }

  const { rows } = await ctx.db.query<JobRow>(
    `update job set status = $3::job_status, updated_at = now() where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, jobId, next],
  );
  if (next === 'completed') {
    await emitOutbox(ctx, 'job.completed', { jobId, customerId: job.customer_id, title: job.title });
    await logActivity(ctx, 'job_completed', 'job', jobId, `${job.title} completed`);
    // After-visit summary (docs/15 P1.6): text the customer their link.
    // Best-effort — a missing phone or a rail hiccup never blocks completion.
    // Minted WITHOUT actorId so the shareLinkTexter policy isn't re-triggered.
    if (ctx.rails) {
      try {
        const { rows: cust } = await ctx.db.query<{ phone: string; name: string; tenant_name: string }>(
          `select c.phone, c.name, t.name as tenant_name from customer c
           join tenant t on t.id = c.tenant_id where c.tenant_id = $1 and c.id = $2`,
          [ctx.tenantId, job.customer_id],
        );
        if (cust[0]?.phone) {
          await assertSmsAllowed(ctx.db, ctx.tenantId, cust[0].phone);
          const link = await createShareLink(ctx.db, ctx.rails.shareSecret,
            { tenantId: ctx.tenantId, actorRole: ctx.actorRole }, 'visit', jobId);
          await ctx.rails.sendSms(cust[0].phone,
            `Hi ${cust[0].name.split(' ')[0]} — today's work on "${job.title}" is done. Your visit summary from ${cust[0].tenant_name}: ${ctx.rails.shareBaseUrl}${link.code}`, { db: ctx.db, tenantId: ctx.tenantId });
        }
      } catch { /* the summary text is a courtesy, not part of the state change */ }
    }
  }
  return rows[0];
}

export interface ChecklistItem {
  text: string;
  done: boolean;
}

/**
 * Item-level checklist edits (docs/17 #8). Two phones each sending the WHOLE
 * list races: the second write silently drops the first's added item. Ops are
 * applied to the CURRENT list inside the row lock, so concurrent adds and
 * toggles merge instead of clobbering. Items are keyed by their text (they
 * have no ids); a toggle/remove whose text is gone is a no-op — a teammate
 * removed it first, and the returned list tells the client the truth.
 */
export type ChecklistOp =
  | { op: 'add'; text: string }
  | { op: 'toggle'; text: string; done: boolean }
  | { op: 'remove'; text: string };

export interface UpdateJobDetailsInput {
  notes?: string;
  checklist?: ChecklistItem[];
  checklistOps?: ChecklistOp[];
}

/**
 * Notes + checklist — the job's working memory. Staff may always update; a
 * technician only on jobs they're assigned to (their day, their scope).
 * These are the schema's notes/checklist columns, finally on screen.
 */
export async function updateJobDetails(ctx: CommandCtx, jobId: string, patch: UpdateJobDetailsInput): Promise<{ notes: string; checklist: ChecklistItem[] }> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  if (patch.notes === undefined && patch.checklist === undefined && patch.checklistOps === undefined) {
    throw new CommandError('empty_patch', 'nothing to change');
  }
  if (patch.checklist !== undefined && patch.checklistOps !== undefined) {
    throw new CommandError('invalid_checklist', 'send checklist OR checklistOps, not both');
  }
  if (patch.checklistOps !== undefined && (!Array.isArray(patch.checklistOps) || patch.checklistOps.length > 50)) {
    throw new CommandError('invalid_checklist', 'checklistOps must be a list of at most 50 operations');
  }
  let checklist: ChecklistItem[] | null = null;
  if (patch.checklist !== undefined) {
    if (!Array.isArray(patch.checklist) || patch.checklist.length > 50) {
      throw new CommandError('invalid_checklist', 'checklist must be a list of at most 50 items');
    }
    checklist = patch.checklist.map((it) => {
      const text = typeof it?.text === 'string' ? it.text.trim() : '';
      if (!text) throw new CommandError('invalid_checklist', 'every checklist item needs text');
      return { text: text.slice(0, 200), done: it.done === true };
    });
  }

  const { rows: found } = await ctx.db.query<{ id: string }>(
    `select id from job where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, jobId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such job in this tenant');

  if (ctx.actorRole === 'technician') {
    const { rows: mine } = await ctx.db.query<{ user_id: string }>(
      `select user_id from job_assignment where tenant_id = $1 and job_id = $2 and user_id = $3`,
      [ctx.tenantId, jobId, ctx.actorId],
    );
    if (mine.length === 0) throw new CommandError('forbidden', 'only assignees update a job they are not staff on');
  }

  // Ops path: read the CURRENT list under the lock and apply item edits to it.
  if (patch.checklistOps !== undefined) {
    const { rows: cur } = await ctx.db.query<{ checklist: ChecklistItem[] }>(
      `select checklist from job where tenant_id = $1 and id = $2`,
      [ctx.tenantId, jobId],
    );
    const list: ChecklistItem[] = Array.isArray(cur[0]?.checklist) ? [...cur[0].checklist] : [];
    for (const raw of patch.checklistOps) {
      const text = typeof raw?.text === 'string' ? raw.text.trim().slice(0, 200) : '';
      if (!text) throw new CommandError('invalid_checklist', 'every operation needs item text');
      const i = list.findIndex((it) => it.text === text);
      if (raw.op === 'add') {
        if (i === -1) list.push({ text, done: false });
      } else if (raw.op === 'toggle') {
        if (i !== -1) list[i] = { text, done: raw.done === true };
      } else if (raw.op === 'remove') {
        if (i !== -1) list.splice(i, 1);
      } else {
        throw new CommandError('invalid_checklist', `unknown checklist op "${(raw as { op?: string })?.op}"`);
      }
    }
    if (list.length > 50) throw new CommandError('invalid_checklist', 'checklist must stay at 50 items or fewer');
    checklist = list;
  }

  const { rows } = await ctx.db.query<{ notes: string; checklist: ChecklistItem[] }>(
    `update job set
       notes = coalesce($3, notes),
       checklist = coalesce($4::jsonb, checklist),
       updated_at = now()
     where tenant_id = $1 and id = $2
     returning notes, checklist`,
    [ctx.tenantId, jobId, patch.notes ?? null, checklist ?? null],
  );
  const changed = [patch.notes !== undefined ? 'notes' : '', checklist !== null ? 'checklist' : ''].filter(Boolean).join(' + ');
  await logActivity(ctx, 'job_updated', 'job', jobId, `Updated ${changed || 'details'}`);
  return rows[0];
}

/** Move a job to another day/slot — what the week planner's Apply posts. */
/** startAt/endAt land in timestamptz columns; an unparseable value would crash
 * the driver mid-transaction as a 500. Reject it as a 4xx instead. */
function assertValidSlot(slot?: { date?: string; startAt?: string; endAt?: string }): void {
  if (!slot) return;
  for (const k of ['startAt', 'endAt'] as const) {
    const v = slot[k];
    if (v !== undefined && v !== null && Number.isNaN(new Date(v).getTime())) {
      throw new CommandError('invalid_slot', `${k} must be a full timestamp (got "${v}")`);
    }
  }
  if (slot.date !== undefined && slot.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(slot.date)) {
    throw new CommandError('invalid_slot', `date must be YYYY-MM-DD (got "${slot.date}")`);
  }
}

export async function rescheduleJob(ctx: CommandCtx, jobId: string, slot: { date: string; startAt?: string; endAt?: string }): Promise<JobRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  if (!slot?.date) throw new CommandError('invalid_slot', 'a reschedule needs a date');
  assertValidSlot(slot);
  const { rows } = await ctx.db.query<JobRow>(
    `update job set date = $3, start_at = $4, end_at = $5,
       -- a job that now has a slot IS scheduled; a dated 'unscheduled' job
       -- would be stuck (no next step in the status machine)
       status = case when status = 'unscheduled' then 'scheduled'::job_status else status end,
       updated_at = now()
     where tenant_id = $1 and id = $2 and status in ('unscheduled', 'scheduled')
     returning ${RETURNING}`,
    [ctx.tenantId, jobId, slot.date, slot.startAt ?? null, slot.endAt ?? null],
  );
  if (rows.length === 0) throw new CommandError('not_movable', 'only an unscheduled or scheduled job can be rescheduled');
  return rows[0];
}

// ---------------------------------------------------------------- crew management

export async function updateCrew(
  ctx: CommandCtx,
  crewId: string,
  patch: { name?: string; color?: string; leadId?: string; memberIds?: string[] },
): Promise<CrewRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows: found } = await ctx.db.query<CrewRow>(
    `select id, name, color, lead_user_id, active from crew where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, crewId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such crew in this tenant');
  if (patch.name !== undefined && !patch.name.trim()) throw new CommandError('invalid_crew', 'crew name cannot be blank');

  const currentMembers = (await crewMembers(ctx, crewId)).map((m) => m.user_id);
  const nextMembers = patch.memberIds ?? currentMembers;
  if (nextMembers.length === 0) throw new CommandError('invalid_crew', 'crew needs at least one member');
  const nextLead = patch.leadId ?? found[0].lead_user_id;
  if (!nextMembers.includes(nextLead)) throw new CommandError('invalid_crew', 'the lead must be a member of the crew');

  if (patch.memberIds) {
    await ctx.db.query(`delete from crew_member where tenant_id = $1 and crew_id = $2`, [ctx.tenantId, crewId]);
    for (let i = 0; i < nextMembers.length; i++) {
      await ctx.db.query(
        `insert into crew_member (tenant_id, crew_id, user_id, position) values ($1, $2, $3, $4)`,
        [ctx.tenantId, crewId, nextMembers[i], i],
      );
    }
  }
  const { rows } = await ctx.db.query<CrewRow>(
    `update crew set name = coalesce($3, name), color = coalesce($4, color), lead_user_id = $5
     where tenant_id = $1 and id = $2
     returning id, name, color, lead_user_id, active`,
    [ctx.tenantId, crewId, patch.name?.trim() ?? null, patch.color ?? null, nextLead],
  );
  return rows[0];
}

/** Retire a crew: it stops being assignable; existing jobs keep their history. */
export async function deactivateCrew(ctx: CommandCtx, crewId: string): Promise<void> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query(
    `update crew set active = false where tenant_id = $1 and id = $2 and active returning id`,
    [ctx.tenantId, crewId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no active crew with that id in this tenant');
}

// ---------------------------------------------------------------- timeclock
// Per-assignment clock times (0002): each person clocks their own work on the
// job. This is the record that later makes the by-hours commission split
// honest — until then it simply feeds hours worked.

export async function clockIn(ctx: CommandCtx, jobId: string): Promise<void> {
  requireRole(ctx, ['technician', 'owner', 'dispatcher']);
  const { rows } = await ctx.db.query<{ clock_in_at: string | null }>(
    `select clock_in_at from job_assignment where tenant_id = $1 and job_id = $2 and user_id = $3 for update`,
    [ctx.tenantId, jobId, ctx.actorId],
  );
  if (rows.length === 0) throw new CommandError('forbidden', 'you are not on this job');
  if (rows[0].clock_in_at) throw new CommandError('already_clocked_in', 'you are already clocked in on this job');
  await ctx.db.query(
    `update job_assignment set clock_in_at = $4 where tenant_id = $1 and job_id = $2 and user_id = $3`,
    [ctx.tenantId, jobId, ctx.actorId, ctx.now()],
  );
}

export async function clockOut(ctx: CommandCtx, jobId: string): Promise<{ minutes: number }> {
  requireRole(ctx, ['technician', 'owner', 'dispatcher']);
  const { rows } = await ctx.db.query<{ clock_in_at: string | null; clock_out_at: string | null }>(
    `select clock_in_at, clock_out_at from job_assignment where tenant_id = $1 and job_id = $2 and user_id = $3 for update`,
    [ctx.tenantId, jobId, ctx.actorId],
  );
  if (rows.length === 0) throw new CommandError('forbidden', 'you are not on this job');
  if (!rows[0].clock_in_at) throw new CommandError('not_clocked_in', 'clock in before clocking out');
  if (rows[0].clock_out_at) throw new CommandError('already_clocked_out', 'this visit is already clocked out');
  const { rows: updated } = await ctx.db.query<{ clock_in_at: string; clock_out_at: string }>(
    `update job_assignment set clock_out_at = $4 where tenant_id = $1 and job_id = $2 and user_id = $3
     returning clock_in_at, clock_out_at`,
    [ctx.tenantId, jobId, ctx.actorId, ctx.now()],
  );
  const mins = Math.round((new Date(updated[0].clock_out_at).getTime() - new Date(updated[0].clock_in_at).getTime()) / 60000);
  return { minutes: mins };
}
