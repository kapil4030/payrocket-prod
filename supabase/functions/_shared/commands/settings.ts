// settings.update — the owner's operating rules (prototype's "Crew rules").
// One row per tenant, upserted; owner-only. Changing the commission split or
// the close policy is a business decision, so it lands in the activity log
// like any other action.

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface SettingsRow {
  tenant_id: string;
  commission_split: 'hours' | 'equal' | 'role';
  any_member_can_close: boolean;
}

export interface UpdateSettingsInput {
  commissionSplit?: 'hours' | 'equal' | 'role';
  anyMemberCanClose?: boolean;
}

export async function updateSettings(ctx: CommandCtx, patch: UpdateSettingsInput): Promise<SettingsRow> {
  requireRole(ctx, ['owner']);
  if (patch.commissionSplit === undefined && patch.anyMemberCanClose === undefined) {
    throw new CommandError('empty_patch', 'nothing to change');
  }
  if (patch.commissionSplit !== undefined && !['hours', 'equal', 'role'].includes(patch.commissionSplit)) {
    throw new CommandError('invalid_settings', 'commissionSplit must be hours, equal, or role');
  }
  const { rows } = await ctx.db.query<SettingsRow>(
    `insert into business_settings (tenant_id, commission_split, any_member_can_close, updated_at)
     values ($1, coalesce($2, 'hours'::commission_split), coalesce($3, false), $4)
     on conflict (tenant_id) do update set
       commission_split     = coalesce($2, business_settings.commission_split),
       any_member_can_close = coalesce($3, business_settings.any_member_can_close),
       updated_at           = $4
     returning tenant_id, commission_split, any_member_can_close`,
    [ctx.tenantId, patch.commissionSplit ?? null, patch.anyMemberCanClose ?? null, ctx.now()],
  );
  const s = rows[0];
  await logActivity(
    ctx, 'settings_updated', 'business_settings', ctx.tenantId,
    `Crew rules updated: commission split ${s.commission_split}, ${s.any_member_can_close ? 'any member' : 'lead only'} closes`,
  );
  return s;
}
