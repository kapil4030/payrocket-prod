// Staff notifications (0015): the shop's phone buzzes when its life happens.
// notifyTeam() reaches every teammate whose preferences (or role defaults)
// say yes for that category — best-effort, capped, never inside the blast
// radius of the calling command (a failed send never rolls back a lead).
// Two channels share the same 0015 prefs (docs/19 #4): SMS on ctx.rails (the
// only one that existed until now) and Expo push on ctx.push, added below —
// either, both, or neither may be configured; notifyTeam degrades quietly.
//
// Role defaults, deliberately boring: the OWNER hears everything, a
// dispatcher hears new work, a technician hears nothing until they opt in.

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export type NotifyKey = 'leads' | 'payments' | 'failures';

export interface NotifyPrefs {
  leads?: boolean;
  payments?: boolean;
  failures?: boolean;
}

const ROLE_DEFAULTS: Record<string, Record<NotifyKey, boolean>> = {
  owner: { leads: true, payments: true, failures: true },
  dispatcher: { leads: true, payments: false, failures: false },
  technician: { leads: false, payments: false, failures: false },
};

export function prefEnabled(prefs: NotifyPrefs | null | undefined, role: string, key: NotifyKey): boolean {
  const explicit = prefs?.[key];
  if (typeof explicit === 'boolean') return explicit;
  return ROLE_DEFAULTS[role]?.[key] ?? false;
}

const MAX_RECIPIENTS = 5;

const PUSH_TITLES: Record<NotifyKey, string> = {
  leads: 'New lead',
  payments: 'Payment',
  failures: 'Needs attention',
};

/**
 * Reach every opted-in teammate over whichever channels are configured (SMS
 * via ctx.rails, push via ctx.push). Call OUTSIDE anything that must not
 * fail: each send is try/caught individually and the whole thing is a no-op
 * with neither rail. Returns how many teammates got AT LEAST one channel
 * (for tests) — a person with both a phone and a device isn't double-counted.
 */
export async function notifyTeam(ctx: CommandCtx, key: NotifyKey, message: string): Promise<number> {
  if (!ctx.rails && !ctx.push) return 0;
  // No `phone <> ''` filter here anymore: a push-only teammate (no phone on
  // file yet) still deserves their push, so filtering happens per-channel
  // below instead of at the query.
  const { rows } = await ctx.db.query<{ id: string; role: string; phone: string; notify_prefs: NotifyPrefs | null }>(
    `select id, role::text as role, phone, notify_prefs from app_user
     where tenant_id = $1 and role <> 'customer'`,
    [ctx.tenantId],
  );
  let sent = 0;
  for (const u of rows) {
    if (sent >= MAX_RECIPIENTS) break;
    if (!prefEnabled(u.notify_prefs, u.role, key)) continue;
    let delivered = false;
    if (ctx.rails && u.phone) {
      try {
        await ctx.rails.sendSms(u.phone, message, { db: ctx.db, tenantId: ctx.tenantId });
        delivered = true;
      } catch { /* one bad number never blocks the rest */ }
    }
    if (ctx.push) {
      try {
        const { rows: tokens } = await ctx.db.query<{ expo_token: string }>(
          `select expo_token from push_token where tenant_id = $1 and user_id = $2`,
          [ctx.tenantId, u.id],
        );
        for (const t of tokens) {
          const { ok } = await ctx.push.sendPush(t.expo_token, PUSH_TITLES[key], message);
          if (ok) delivered = true;
        }
      } catch { /* a push-lookup failure never blocks SMS or the rest */ }
    }
    if (delivered) sent++;
  }
  return sent;
}

/** A teammate flips their own switches; the office can flip anyone's. */
export async function setNotifyPrefs(
  ctx: CommandCtx,
  input: { userId?: string; prefs?: NotifyPrefs },
): Promise<{ userId: string; prefs: NotifyPrefs }> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const userId = input.userId?.trim() || ctx.actorId;
  if (ctx.actorRole === 'technician' && userId !== ctx.actorId) {
    throw new CommandError('forbidden', 'technicians set their own notifications');
  }
  const p = input.prefs ?? {};
  const clean: NotifyPrefs = {};
  for (const k of ['leads', 'payments', 'failures'] as const) {
    if (typeof p[k] === 'boolean') clean[k] = p[k];
  }
  const { rows } = await ctx.db.query<{ id: string; notify_prefs: NotifyPrefs }>(
    `update app_user set notify_prefs = notify_prefs || $3
     where tenant_id = $1 and id = $2 and role <> 'customer' returning id, notify_prefs`,
    [ctx.tenantId, userId, clean],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such teammate');
  await logActivity(ctx, 'user_updated', 'user', userId, 'Notification preferences updated');
  return { userId: rows[0].id, prefs: rows[0].notify_prefs };
}
