// settings.update — the owner's operating rules (prototype's "Crew rules").
// One row per tenant, upserted; owner-only. Changing the commission split or
// the close policy is a business decision, so it lands in the activity log
// like any other action.

import { sameNumber } from '../messaging.ts';
import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface SettingsRow {
  tenant_id: string;
  commission_split: 'hours' | 'equal' | 'role';
  any_member_can_close: boolean;
  review_link?: string;
  inbound_number?: string;
  tax_rate_bps?: number;
  allow_partial_payments?: boolean;
}

export interface UpdateSettingsInput {
  commissionSplit?: 'hours' | 'equal' | 'role';
  anyMemberCanClose?: boolean;
  /** where happy customers leave a review (Google/Yelp URL); '' disables the paid-invoice review ask */
  reviewLink?: string;
  /** the shop's texting number (Twilio) — inbound SMS/voice on it route to this tenant (0005); '' releases it */
  inboundNumber?: string;
  /** default sales-tax rate in basis points (1025 = 10.25%); applied at quote/invoice creation (0023) */
  taxRateBps?: number;
  /** O16: customers may pay part of an invoice from their link (never a deposit); staff can always record a part payment */
  allowPartialPayments?: boolean;
}

export type TrustLevelName = 'auto' | 'draft' | 'human';

export interface TightenTrustInput {
  /** Action kind (assign_job, draft_invoice, send_reminder, …) → new trust level. */
  overrides: Record<string, TrustLevelName>;
}

export interface TrustDialRow {
  trust_overrides: Record<string, TrustLevelName>;
}

/**
 * The owner's trust dial — RULE 7: it only tightens. The database is the
 * enforcer (invariant 11: a per-kind override may go auto→draft→human, never
 * back, and never be removed); this command merges the request and turns the
 * trigger's refusal into a clear 4xx instead of a 500.
 */
export async function tightenTrust(ctx: CommandCtx, input: TightenTrustInput): Promise<TrustDialRow> {
  requireRole(ctx, ['owner']);
  const overrides = input?.overrides ?? {};
  const kinds = Object.keys(overrides);
  if (kinds.length === 0) throw new CommandError('empty_patch', 'nothing to change');
  for (const k of kinds) {
    if (!['auto', 'draft', 'human'].includes(overrides[k])) {
      throw new CommandError('invalid_trust', `trust level for ${k} must be auto, draft, or human`);
    }
  }
  try {
    const { rows } = await ctx.db.query<TrustDialRow>(
      `update tenant set trust_overrides = trust_overrides || $2::jsonb
       where id = $1 returning trust_overrides`,
      [ctx.tenantId, overrides],
    );
    await logActivity(
      ctx, 'settings_updated', 'tenant', ctx.tenantId,
      `Assistant trust tightened: ${kinds.map((k) => `${k} → ${overrides[k]}`).join(', ')}`,
    );
    return rows[0];
  } catch (e) {
    if (e instanceof CommandError) throw e;
    // Invariant 11 speaks in raise-exception; hand its words to the caller.
    const msg = e instanceof Error ? e.message : 'trust update refused';
    if (/trust_overrides/.test(msg)) throw new CommandError('trust_only_tightens', msg.replace(/^.*trust_overrides: /, ''));
    throw e;
  }
}

export async function updateSettings(ctx: CommandCtx, patch: UpdateSettingsInput): Promise<SettingsRow> {
  requireRole(ctx, ['owner']);
  if (patch.commissionSplit === undefined && patch.anyMemberCanClose === undefined && patch.reviewLink === undefined && patch.inboundNumber === undefined && patch.taxRateBps === undefined && patch.allowPartialPayments === undefined) {
    throw new CommandError('empty_patch', 'nothing to change');
  }
  if (patch.taxRateBps !== undefined && (!Number.isInteger(patch.taxRateBps) || patch.taxRateBps < 0 || patch.taxRateBps > 2000)) {
    throw new CommandError('invalid_settings', 'taxRateBps must be integer basis points 0–2000 (1025 = 10.25%)');
  }
  // Security review r5 (H2): a business could type in ANY number — another shop's, or one Payrocket bought but
  // hasn't assigned — and receive its texts and send "from" it. Dedicated numbers are assigned by Payrocket
  // (provisioning/ops, checked against our Twilio account), never self-declared. The central number stays refused.
  if (patch.inboundNumber !== undefined && sameNumber(patch.inboundNumber, ctx.rails?.centralNumber)) {
    throw new CommandError('number_taken', "that's Payrocket's shared texting number — it can't belong to one business");
  }
  if (patch.inboundNumber !== undefined) {
    throw new CommandError('forbidden', 'a dedicated texting number is set up by Payrocket support — contact us to add one');
  }
  if (patch.allowPartialPayments !== undefined && typeof patch.allowPartialPayments !== 'boolean') {
    throw new CommandError('invalid_settings', 'allowPartialPayments must be true or false');
  }
  if (patch.commissionSplit !== undefined && !['hours', 'equal', 'role'].includes(patch.commissionSplit)) {
    throw new CommandError('invalid_settings', 'commissionSplit must be hours, equal, or role');
  }
  if (patch.reviewLink !== undefined && patch.reviewLink.trim() !== '' && !/^https?:\/\//.test(patch.reviewLink.trim())) {
    throw new CommandError('invalid_settings', 'reviewLink must be an http(s) URL (or blank to turn review asks off)');
  }
  let rows: SettingsRow[];
  try {
    ({ rows } = await ctx.db.query<SettingsRow>(
      `insert into business_settings (tenant_id, commission_split, any_member_can_close, review_link, inbound_number, tax_rate_bps, allow_partial_payments, updated_at)
       values ($1, coalesce($2, 'hours'::commission_split), coalesce($3, false), coalesce($5, ''), coalesce($6, ''), coalesce($7, 0), coalesce($8, false), $4)
       on conflict (tenant_id) do update set
         commission_split     = coalesce($2, business_settings.commission_split),
         any_member_can_close = coalesce($3, business_settings.any_member_can_close),
         review_link          = coalesce($5, business_settings.review_link),
         inbound_number       = coalesce($6, business_settings.inbound_number),
         tax_rate_bps         = coalesce($7, business_settings.tax_rate_bps),
         allow_partial_payments = coalesce($8, business_settings.allow_partial_payments),
         updated_at           = $4
       returning tenant_id, commission_split, any_member_can_close, review_link, inbound_number, tax_rate_bps, allow_partial_payments`,
      [ctx.tenantId, patch.commissionSplit ?? null, patch.anyMemberCanClose ?? null, ctx.now(),
       patch.reviewLink === undefined ? null : patch.reviewLink.trim(),
       null, // inbound_number: provisioning-only since r5 (see above); coalesce keeps the assigned one
       patch.taxRateBps ?? null, patch.allowPartialPayments ?? null],
    ));
  } catch (e) {
    // 0005's unique index: one tenant per number.
    if (e instanceof Error && /business_settings_inbound_number_key/.test(e.message)) {
      throw new CommandError('number_taken', 'that texting number already belongs to another business');
    }
    throw e;
  }
  const s = rows[0];
  await logActivity(
    ctx, 'settings_updated', 'business_settings', ctx.tenantId,
    `Crew rules updated: commission split ${s.commission_split}, ${s.any_member_can_close ? 'any member' : 'lead only'} closes`,
  );
  return s;
}
