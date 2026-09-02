// user.create — the owner (or dispatcher) adds a teammate. The row exists
// immediately for scheduling and crews; the LOGIN arrives later, when that
// person's auth account is linked to it (invite links are a follow-up —
// locally: update app_user set auth_user_id = ... ). Customers are not staff
// and are never created here.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, requireRole } from './context.ts';

export interface StaffRow {
  id: string;
  role: 'owner' | 'dispatcher' | 'technician';
  name: string;
  phone: string;
  email: string | null;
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
  // No activity row yet: the activity_action enum has no user_created value
  // and mislabeling would lie to the trail. Migration 0005 (ask Kapil) adds
  // 'user_created' and the logActivity call lands with it.
  return rows[0];
}
