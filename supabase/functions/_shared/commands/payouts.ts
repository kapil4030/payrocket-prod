// EARNED-WAGE PAYOUTS (docs/19 #7) — the fintech wedge. A technician's
// clocked labor on PAID jobs is earned pay (packages/ledger earnedPayCents —
// the same per-line rule jobProfit costs labor with, so the business's cost
// and the tech's earnings can never disagree). They can cash out up to
// earned minus everything already requested or paid; the OWNER approves
// (maker ≠ checker for money leaving the account); on the mock rail the
// approval settles instantly through the balanced ledger payout event.
// Real Stripe Connect transfers arrive with the card flip: approve refuses
// `rails_unavailable` on a non-mock rail until ctx.vendor grows a transfer
// call (the refund pattern in vendor.ts).
//
// v1 scope: destination 'bank', speed 'standard', fee 0 on mock — never a
// fabricated vendor fee; the real fee comes from Stripe at the flip.

import { earnedPayCents, payout as payoutEvent } from '@field-os/ledger';
import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';
import { writeLedger } from './invoices.ts';
import { notifyTeam } from './notify.ts';

export interface PayoutRow {
  id: string;
  technician_id: string;
  amount_cents: string | number;
  fee_cents: string | number;
  destination: 'card' | 'bank';
  speed: 'instant' | 'standard';
  status: 'requested' | 'approved' | 'sent' | 'settled' | 'failed';
  created_at: string;
  settled_at: string | null;
}

const RETURNING = 'id, technician_id, amount_cents, fee_cents, destination, speed, status, created_at::text as created_at, settled_at::text as settled_at';

export interface PayoutAvailability {
  technicianId: string;
  /** Clocked labor on PAID jobs at the tech's hourly rate. */
  earnedCents: number;
  /** Everything already requested, in flight, or settled (failed excluded). */
  paidOutCents: number;
  availableCents: number;
}

/** Who is being asked about: a tech only ever themself; office staff anyone. */
function resolveTech(ctx: CommandCtx, technicianId?: string): string {
  const target = technicianId ?? ctx.actorId;
  if (ctx.actorRole === 'technician' && target !== ctx.actorId) {
    throw new CommandError('forbidden', 'a technician sees only their own pay');
  }
  return target;
}

export async function payoutAvailability(ctx: CommandCtx, technicianId?: string): Promise<PayoutAvailability> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const tech = resolveTech(ctx, technicianId);

  // Earned: clocked-out assignments on PAID jobs, at the tech's CURRENT rate
  // (rates change rarely; the day they do mid-flight, accrual events can
  // pin them — noted, not built).
  const { rows: lines } = await ctx.db.query<{ minutes: number; hourly_rate_cents: string | number }>(
    `select round(extract(epoch from (ja.clock_out_at - ja.clock_in_at)) / 60)::int as minutes,
            u.hourly_rate_cents
     from job_assignment ja
     join job j on j.tenant_id = ja.tenant_id and j.id = ja.job_id
     join app_user u on u.tenant_id = ja.tenant_id and u.id = ja.user_id
     where ja.tenant_id = $1 and ja.user_id = $2 and ja.clock_out_at is not null and j.status = 'paid'`,
    [ctx.tenantId, tech],
  );
  const earnedCents = earnedPayCents(lines.map((l) => ({ minutes: Number(l.minutes), hourlyRateCents: Number(l.hourly_rate_cents) })));

  const { rows: out } = await ctx.db.query<{ v: string }>(
    `select coalesce(sum(amount_cents + case when fee_paid_by = 'technician' then fee_cents else 0 end), 0)::text as v
     from payout where tenant_id = $1 and technician_id = $2 and status <> 'failed'`,
    [ctx.tenantId, tech],
  );
  const paidOutCents = Number(out[0].v);
  return { technicianId: tech, earnedCents, paidOutCents, availableCents: Math.max(0, earnedCents - paidOutCents) };
}

export async function requestPayout(ctx: CommandCtx, input: { amountCents: number; technicianId?: string }): Promise<PayoutRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const tech = resolveTech(ctx, input.technicianId);
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new CommandError('invalid_amount', 'amountCents must be positive integer cents');
  }
  // Serialize requests per tech (security r4): two taps or two phones must not
  // both pass the availability check before either row lands. The row lock is
  // held to the end of this transaction, so the second request sees the first.
  const { rows: who } = await ctx.db.query(
    `select id from app_user where tenant_id = $1 and id = $2 and role <> 'customer' for update`, [ctx.tenantId, tech]);
  if (who.length === 0) throw new CommandError('not_found', 'no such team member');
  const a = await payoutAvailability(ctx, tech);
  if (input.amountCents > a.availableCents) {
    throw new CommandError('exceeds_available',
      `that's more than the $${(a.availableCents / 100).toFixed(2)} earned and not yet paid out`);
  }

  const id = newId();
  const { rows } = await ctx.db.query<PayoutRow>(
    `insert into payout (id, tenant_id, technician_id, amount_cents, fee_cents, fee_paid_by, destination, speed, status)
     values ($1, $2, $3, $4, 0, 'technician', 'bank', 'standard', 'requested')
     returning ${RETURNING}`,
    [id, ctx.tenantId, tech, input.amountCents],
  );
  await logActivity(ctx, 'payout_requested', 'payout', id,
    `Cash-out requested: $${(input.amountCents / 100).toFixed(2)} of earned pay`);
  // The owner's phone buzzes through the same 0015 switchboard as payments.
  await notifyTeam(ctx, 'payments', `Cash-out request: $${(input.amountCents / 100).toFixed(2)} of earned pay — approve it in Money.`);
  return rows[0];
}

/**
 * Owner approves and — on the mock rail — the money moves NOW: the balanced
 * payout event (cash − net, external:bank + net) and the row settles, in
 * this one transaction. Real rails refuse until the Stripe Connect transfer
 * lands in ctx.vendor at the flip.
 */
export async function approvePayout(ctx: CommandCtx, payoutId: string): Promise<PayoutRow> {
  requireRole(ctx, ['owner']);
  const { rows: found } = await ctx.db.query<PayoutRow & { fee_paid_by: 'technician' | 'business' }>(
    `select ${RETURNING}, fee_paid_by from payout where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, payoutId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such payout in this tenant');
  const p = found[0];
  if (p.status !== 'requested') throw new CommandError('not_approvable', 'only a requested payout can be approved');

  // Re-check at approval (security r4): earnings can shrink between request and
  // approval (a rate corrected down). Availability already counts THIS request,
  // so a negative remainder means it no longer fits — refuse, move nothing.
  await ctx.db.query(`select id from app_user where tenant_id = $1 and id = $2 for update`, [ctx.tenantId, p.technician_id]);
  const a = await payoutAvailability(ctx, p.technician_id);
  if (a.earnedCents < a.paidOutCents) {
    throw new CommandError('exceeds_available',
      `this request is now more than the tech's earned pay ($${(a.earnedCents / 100).toFixed(2)} earned, $${(a.paidOutCents / 100).toFixed(2)} requested or paid) — ask them to re-request`);
  }

  const mock = !ctx.rails || String(ctx.rails.mode).startsWith('mock');
  if (!mock) {
    throw new CommandError('rails_unavailable',
      'real bank transfers arrive with the Stripe flip — until then, pay this out however you pay wages today and mark it there');
  }

  const amountCents = Number(p.amount_cents);
  const ev = payoutEvent(ctx.now(), p.technician_id, amountCents / 100, 'bank', 0, {
    payoutId, technicianId: p.technician_id,
  }, 'Earned-pay cash-out (mock rail)');
  const eventId = await writeLedger(ctx, ev, `payout:${payoutId}`);

  const { rows } = await ctx.db.query<PayoutRow>(
    `update payout set status = 'settled', approved_by = $3, ledger_event_id = $4, settled_at = $5
     where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, payoutId, ctx.actorId, eventId, ctx.now()],
  );
  await logActivity(ctx, 'payout_sent', 'payout', payoutId,
    `Cash-out approved and settled: $${(amountCents / 100).toFixed(2)} — ledger ${eventId}`);
  return rows[0];
}

export async function listPayouts(ctx: CommandCtx, technicianId?: string): Promise<PayoutRow[]> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const tech = ctx.actorRole === 'technician' ? ctx.actorId : technicianId;
  const { rows } = await ctx.db.query<PayoutRow>(
    tech
      ? `select ${RETURNING} from payout where tenant_id = $1 and technician_id = $2 order by created_at desc limit 100`
      : `select ${RETURNING} from payout where tenant_id = $1 order by created_at desc limit 100`,
    tech ? [ctx.tenantId, tech] : [ctx.tenantId],
  );
  return rows;
}
