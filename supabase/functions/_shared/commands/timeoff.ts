// timeOff.add / remove / list — "I'm out those days" (0012). A technician
// manages their own blocks; owner/dispatcher manage anyone's. The blocks are
// honored where dispatch actually happens: assignTechnician refuses to book
// into one, suggestTechnicianFor skips over them, and planWeek drops days
// the whole bench is out.

import { newId } from '@field-os/types';

import type { CommandCtx, Q } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface TimeOffRow {
  id: string;
  user_id: string;
  user_name: string;
  start_date: string;
  end_date: string;
  reason: string;
}

const COLS = `t.id, t.user_id, u.name as user_name, t.start_date::text as start_date, t.end_date::text as end_date, t.reason`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface AddTimeOffInput {
  /** Whose time off; a technician may only pass (or omit for) themselves. */
  userId?: string;
  startDate: string;
  endDate?: string;
  reason?: string;
}

export async function addTimeOff(ctx: CommandCtx, input: AddTimeOffInput): Promise<TimeOffRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const userId = input.userId?.trim() || ctx.actorId;
  if (ctx.actorRole === 'technician' && userId !== ctx.actorId) {
    throw new CommandError('forbidden', 'technicians manage their own time off');
  }
  const startDate = input.startDate?.trim() ?? '';
  const endDate = input.endDate?.trim() || startDate;
  if (!DATE.test(startDate) || !DATE.test(endDate)) throw new CommandError('invalid_dates', 'dates are YYYY-MM-DD');
  if (endDate < startDate) throw new CommandError('invalid_dates', 'endDate is before startDate');

  const { rows: who } = await ctx.db.query<{ id: string }>(
    `select id from app_user where tenant_id = $1 and id = $2 and role <> 'customer'`,
    [ctx.tenantId, userId],
  );
  if (who.length === 0) throw new CommandError('not_found', 'no such team member');

  const id = newId();
  const { rows } = await ctx.db.query<TimeOffRow>(
    `with ins as (
       insert into time_off (tenant_id, id, user_id, start_date, end_date, reason, created_by)
       values ($1, $2, $3, $4::date, $5::date, $6, $7) returning *
     ) select ${COLS} from ins t join app_user u on u.tenant_id = $1 and u.id = t.user_id`,
    [ctx.tenantId, id, userId, startDate, endDate, input.reason?.trim() ?? '', ctx.actorId],
  );
  await logActivity(ctx, 'time_off_added', 'user', userId,
    `Time off: ${startDate}${endDate !== startDate ? ` → ${endDate}` : ''}${input.reason?.trim() ? ` (${input.reason.trim()})` : ''}`);
  return rows[0];
}

export async function removeTimeOff(ctx: CommandCtx, timeOffId: string): Promise<void> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows } = await ctx.db.query<{ user_id: string; start_date: string }>(
    `select user_id, start_date::text as start_date from time_off where tenant_id = $1 and id = $2`,
    [ctx.tenantId, timeOffId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such time off');
  if (ctx.actorRole === 'technician' && rows[0].user_id !== ctx.actorId) {
    throw new CommandError('forbidden', 'technicians manage their own time off');
  }
  await ctx.db.query(`delete from time_off where tenant_id = $1 and id = $2`, [ctx.tenantId, timeOffId]);
  await logActivity(ctx, 'time_off_removed', 'user', rows[0].user_id, `Time off starting ${rows[0].start_date} removed`);
}

export async function listTimeOff(ctx: CommandCtx, input: { from?: string; to?: string } = {}): Promise<TimeOffRow[]> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const from = input.from?.trim() || null;
  const to = input.to?.trim() || null;
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new CommandError('invalid_dates', 'dates are YYYY-MM-DD');
  const { rows } = await ctx.db.query<TimeOffRow>(
    `select ${COLS} from time_off t join app_user u on u.tenant_id = t.tenant_id and u.id = t.user_id
     where t.tenant_id = $1
       and ($2::text is null or t.user_id = $2)
       and ($3::date is null or t.end_date >= $3::date)
       and ($4::date is null or t.start_date <= $4::date)
     order by t.start_date, u.name`,
    [ctx.tenantId, ctx.actorRole === 'technician' ? ctx.actorId : null, from, to],
  );
  return rows;
}

/** Is this person off on this day? The one question dispatch asks. */
export async function isOff(db: Q, tenantId: string, userId: string, date: string): Promise<{ off: boolean; reason: string }> {
  const { rows } = await db.query<{ reason: string }>(
    `select reason from time_off where tenant_id = $1 and user_id = $2 and $3::date between start_date and end_date limit 1`,
    [tenantId, userId, date],
  );
  return rows.length > 0 ? { off: true, reason: rows[0].reason } : { off: false, reason: '' };
}
