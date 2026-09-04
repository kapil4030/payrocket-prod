// Turns a Supabase login into the command layer's actor context.
//
// The commands Edge Function verifies the caller's JWT with the Supabase
// client (its job), then hands the auth uid here; this resolver is the
// testable part — one lookup, three refusals:
//   - unknown uid            → no app_user row linked      (unauthorized)
//   - customer role          → customers read their portal; they never post
//                              staff commands              (forbidden)
// The returned actor drives requireRole() inside every command.

import type { Q } from './commands/context.ts';
import { CommandError } from './commands/context.ts';

export interface Actor {
  tenantId: string;
  actorId: string;
  actorRole: 'owner' | 'dispatcher' | 'technician';
  name: string;
}

export async function resolveActor(db: Q, authUserId: string): Promise<Actor> {
  if (!authUserId) throw new CommandError('unauthorized', 'no authenticated user');
  const { rows } = await db.query<{ id: string; tenant_id: string; role: string; name: string }>(
    `select id, tenant_id, role, name from app_user where auth_user_id = $1`,
    [authUserId],
  );
  if (rows.length === 0) throw new CommandError('unauthorized', 'this login is not linked to a Payrocket user');
  const u = rows[0];
  if (u.role === 'customer') throw new CommandError('forbidden', 'customer logins use the portal, not staff commands');
  return { tenantId: u.tenant_id, actorId: u.id, actorRole: u.role as Actor['actorRole'], name: u.name };
}
