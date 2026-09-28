// Push token registration (docs/19 #4): the client asks for OS permission,
// gets an Expo push token back, and hands it here so notify.ts can reach the
// device. One row per (tenant, user, token) — re-registering the SAME token
// (every app boot) is a harmless upsert; a token ROTATION (reinstall, Expo
// occasionally rotating) just adds a new row, and the app's own listener
// re-registers when that happens, so stale rows accumulate slowly rather
// than instantly. Nothing here is money- or PII-sensitive enough to need
// more than "you may only touch your own rows" (see 0026's RLS).

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity } from './context.ts';

export interface RegisterPushTokenInput {
  expoToken: string;
  platform?: 'ios' | 'android' | 'web' | '';
}

export interface PushTokenRow {
  id: string;
}

export async function registerPushToken(ctx: CommandCtx, input: RegisterPushTokenInput): Promise<PushTokenRow> {
  const token = input?.expoToken?.trim() ?? '';
  if (!token) throw new CommandError('invalid_input', 'expoToken is required');
  const platform = input?.platform?.trim() ?? '';

  const { rows } = await ctx.db.query<PushTokenRow>(
    `insert into push_token (id, tenant_id, user_id, expo_token, platform)
     values ($1, $2, $3, $4, $5)
     on conflict (tenant_id, user_id, expo_token) do update set platform = excluded.platform
     returning id`,
    [newId(), ctx.tenantId, ctx.actorId, token, platform],
  );
  // Not customer-facing, and it fires on nearly every app boot — a plain
  // activity_log row per registration would drown the feed, so this is the
  // one write in the command layer that skips rule 4 on purpose (the row's
  // existence IS the record).
  return rows[0];
}

export async function unregisterPushToken(ctx: CommandCtx, input: { expoToken: string }): Promise<{ removed: boolean }> {
  const token = input?.expoToken?.trim() ?? '';
  if (!token) throw new CommandError('invalid_input', 'expoToken is required');
  const { rows } = await ctx.db.query<{ id: string }>(
    `delete from push_token where tenant_id = $1 and user_id = $2 and expo_token = $3 returning id`,
    [ctx.tenantId, ctx.actorId, token],
  );
  if (rows.length > 0) {
    await logActivity(ctx, 'user_updated', 'user', ctx.actorId, 'Removed a device from push notifications');
  }
  return { removed: rows.length > 0 };
}
