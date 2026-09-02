// TEAMMATE INVITES — no email service required. The owner taps Invite, gets a
// signed code, and TEXTS it themselves (how a two-truck shop actually works).
// The new person creates a login and redeems the code; their auth uid links to
// the waiting app_user row. Tokens are HS256 over the server secret (jwt.ts —
// pure WebCrypto, tested in Node), so no schema change and nothing to store:
// a code is valid until it expires or the row gets a login, whichever first.

import type { Q } from './commands/context.ts';
import { CommandError } from './commands/context.ts';
import { signJwt, verifyJwt } from './jwt.ts';

export const INVITE_DAYS = 7;

export interface InviteResult {
  /** The signed code the owner sends to their teammate. */
  code: string;
  userId: string;
  name: string;
  expiresAt: string;
}

/** Owner/dispatcher mints an invite for a teammate who has no login yet. */
export async function createInvite(
  db: Q,
  secret: string,
  actor: { tenantId: string; actorRole: 'owner' | 'dispatcher' | 'technician' },
  userId: string,
  nowMs = Date.now(),
): Promise<InviteResult> {
  if (actor.actorRole !== 'owner' && actor.actorRole !== 'dispatcher') {
    throw new CommandError('forbidden', `${actor.actorRole} may not invite teammates`);
  }
  const { rows } = await db.query<{ id: string; name: string; auth_user_id: string | null; role: string }>(
    `select id, name, auth_user_id, role from app_user where tenant_id = $1 and id = $2`,
    [actor.tenantId, userId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such teammate in this company');
  if (rows[0].auth_user_id) throw new CommandError('already_linked', `${rows[0].name} already has a login`);
  if (rows[0].role === 'customer') throw new CommandError('forbidden', 'customers are not invited here');

  const exp = Math.floor(nowMs / 1000) + INVITE_DAYS * 86400;
  const code = await signJwt({ sub: userId, tid: actor.tenantId, kind: 'invite', exp }, secret);
  return { code, userId, name: rows[0].name, expiresAt: new Date(exp * 1000).toISOString() };
}

export interface AcceptResult {
  userId: string;
  tenantId: string;
  name: string;
  role: string;
}

/** A fresh login redeems the code: their auth uid links to the invited row. */
export async function acceptInvite(db: Q, secret: string, authUserId: string, code: string, nowMs = Date.now()): Promise<AcceptResult> {
  let claims: { sub: string; tid?: unknown; kind?: unknown };
  try {
    claims = await verifyJwt(code.trim(), secret, Math.floor(nowMs / 1000));
  } catch (e) {
    throw new CommandError('invalid_invite', e instanceof Error && e.message === 'token expired'
      ? 'this invite code has expired — ask for a fresh one'
      : 'that invite code is not valid');
  }
  if (claims.kind !== 'invite' || typeof claims.tid !== 'string') {
    throw new CommandError('invalid_invite', 'that code is not an invite');
  }

  const { rows: mine } = await db.query<{ id: string }>(`select id from app_user where auth_user_id = $1`, [authUserId]);
  if (mine.length > 0) throw new CommandError('already_registered', 'this login already belongs to a company');

  const { rows } = await db.query<AcceptResult & { auth_user_id: string | null }>(
    `select id as "userId", tenant_id as "tenantId", name, role, auth_user_id from app_user where tenant_id = $1 and id = $2`,
    [claims.tid, claims.sub],
  );
  if (rows.length === 0) throw new CommandError('invalid_invite', 'this invite no longer exists');
  if (rows[0].auth_user_id) throw new CommandError('already_linked', 'this invite was already used');

  await db.query(`update app_user set auth_user_id = $3 where tenant_id = $1 and id = $2`, [claims.tid, claims.sub, authUserId]);
  return { userId: rows[0].userId, tenantId: rows[0].tenantId, name: rows[0].name, role: rows[0].role };
}
