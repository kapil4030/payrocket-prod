// user.create — the owner (or dispatcher) adds a teammate. The row exists
// immediately for scheduling and crews; the LOGIN arrives later, when that
// person's auth account is linked to it (invite links are a follow-up —
// locally: update app_user set auth_user_id = ... ). Customers are not staff
// and are never created here.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface StaffRow {
  id: string;
  role: 'owner' | 'dispatcher' | 'technician';
  name: string;
  phone: string;
  email: string | null;
  hourly_rate_cents?: string | number;
}

export interface CreateUserInput {
  role: 'dispatcher' | 'technician';
  name: string;
  phone: string;
  email?: string;
}

export async function createUser(ctx: CommandCtx, input: CreateUserInput): Promise<StaffRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  const phone = input.phone?.trim();
  if (!name) throw new CommandError('invalid_user', 'the teammate needs a name');
  if (!phone) throw new CommandError('invalid_user', 'a phone number is required');
  if (input.role !== 'dispatcher' && input.role !== 'technician') {
    throw new CommandError('invalid_user', 'role must be dispatcher or technician (owners sign up; customers are not staff)');
  }

  const { rows: dup } = await ctx.db.query<{ id: string }>(
    `select id from app_user where tenant_id = $1 and phone = $2`,
    [ctx.tenantId, phone],
  );
  if (dup.length > 0) throw new CommandError('duplicate_phone', 'a teammate with this phone already exists');

  const id = newId();
  const { rows } = await ctx.db.query<StaffRow>(
    `insert into app_user (id, tenant_id, role, name, phone, email)
     values ($1, $2, $3, $4, $5, $6)
     returning id, role, name, phone, email`,
    [id, ctx.tenantId, input.role, name, phone, input.email?.trim() || null],
  );
  await logActivity(ctx, 'user_created', 'user', id, `Added ${input.role} ${name} to the team`);
  return rows[0];
}

/** What an hour of this person's time costs the business — the job-costing
 * input. Owner-only; every change lands on the activity trail. */
export async function setUserRate(ctx: CommandCtx, userId: string, hourlyRateCents: number): Promise<StaffRow> {
  requireRole(ctx, ['owner']);
  if (!Number.isInteger(hourlyRateCents) || hourlyRateCents < 0) {
    throw new CommandError('invalid_rate', 'hourlyRateCents must be non-negative integer cents');
  }
  const { rows } = await ctx.db.query<StaffRow>(
    `update app_user set hourly_rate_cents = $3 where tenant_id = $1 and id = $2
     returning id, role, name, phone, email, hourly_rate_cents`,
    [ctx.tenantId, userId, hourlyRateCents],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such person in this tenant');
  await logActivity(ctx, 'settings_updated', 'user', userId,
    `${rows[0].name}'s hourly cost set to $${(hourlyRateCents / 100).toFixed(2)}`);
  return rows[0];
}
