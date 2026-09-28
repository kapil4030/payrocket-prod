// me.get — who am I? The app's first call after sign-in: the JWT proves the
// login, this returns the Payrocket identity behind it (role, name, tenant)
// plus the tenant's operating rules, so the UI can gate itself before any
// other request. Read-only; no activity row.

import type { CommandCtx } from './context.ts';

export interface MeResult {
  actorId: string;
  role: 'owner' | 'dispatcher' | 'technician';
  name: string;
  tenantId: string;
  tenantName: string;
  settings: {
    commission_split: 'hours' | 'equal' | 'role'; any_member_can_close: boolean; review_link: string;
    tax_rate_bps: number;
    /** O16: whether a customer may pay less than the balance from their /s link. */
    allow_partial_payments: boolean;
  };
}

export async function getMe(ctx: CommandCtx): Promise<MeResult> {
  const { rows } = await ctx.db.query<{
    name: string; tenant_name: string; commission_split: MeResult['settings']['commission_split'] | null;
    any_member_can_close: boolean | null; review_link: string | null; tax_rate_bps: number | null;
    allow_partial_payments: boolean | null;
  }>(
    `select u.name, t.name as tenant_name, s.commission_split, s.any_member_can_close, s.review_link, s.tax_rate_bps, s.allow_partial_payments
     from app_user u
     join tenant t on t.id = u.tenant_id
     left join business_settings s on s.tenant_id = u.tenant_id
     where u.tenant_id = $1 and u.id = $2`,
    [ctx.tenantId, ctx.actorId],
  );
  const r = rows[0];
  return {
    actorId: ctx.actorId,
    role: ctx.actorRole,
    name: r?.name ?? '',
    tenantId: ctx.tenantId,
    tenantName: r?.tenant_name ?? '',
    settings: {
      commission_split: r?.commission_split ?? 'hours',
      any_member_can_close: r?.any_member_can_close ?? false,
      review_link: r?.review_link ?? '',
      tax_rate_bps: r?.tax_rate_bps ?? 0,
      allow_partial_payments: r?.allow_partial_payments ?? false,
    },
  };
}
