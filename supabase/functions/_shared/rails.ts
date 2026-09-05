/**
 * Pure rail → ledger mapping. No I/O, no Deno APIs — importable by both the
 * Edge Functions (Deno) and the Node invariant/unit tests. This is the money
 * shape a settled rail payment must take before it ever touches Postgres, so
 * it is unit-tested independently of the database (which separately enforces
 * the same "postings sum to zero" invariant at commit).
 *
 * Amounts are integer CENTS here (Stripe/webhook amounts are already cents);
 * dollars never appear on this path.
 */
import type { PaymentMethod } from '@field-os/ledger';

export interface PlanPosting {
  account: string;
  deltaCents: number;
}

export interface LedgerEventPlan {
  kind: 'payment_received';
  amountCents: number;
  method: PaymentMethod;
  memo: string;
  postings: PlanPosting[];
}

/**
 * A customer payment that settled on a rail. Cash rises by the NET (amount −
 * processor fee), the receivable clears by the full amount, and the fee is
 * expensed — three postings that sum to zero. `method` records how it settled
 * (card/ach/financing are verified; check/cash weigh less in underwriting).
 */
export function paymentReceivedPlan(
  amountCents: number,
  feeCents: number,
  method: PaymentMethod,
  memo = 'Customer payment',
): LedgerEventPlan {
  if (!Number.isInteger(amountCents) || !Number.isInteger(feeCents)) {
    throw new Error('rails: amounts must be integer cents');
  }
  if (amountCents < 0 || feeCents < 0) throw new Error('rails: amounts must be >= 0');
  if (feeCents > amountCents) throw new Error('rails: fee cannot exceed the payment');

  const postings: PlanPosting[] = [
    { account: 'business:cash', deltaCents: amountCents - feeCents },
    { account: 'business:receivables', deltaCents: -amountCents },
  ];
  if (feeCents > 0) postings.push({ account: 'business:expenses', deltaCents: feeCents });

  const sum = postings.reduce((s, p) => s + p.deltaCents, 0);
  if (sum !== 0) throw new Error(`rails: unbalanced plan (${sum} cents)`);

  return { kind: 'payment_received', amountCents, method, memo, postings };
}

/** The subset of Stripe events this webhook acts on, normalized to an intent. */
export type StripeIntent =
  | { kind: 'payment_succeeded'; railRef: string; amountCents: number; feeCents: number }
  | { kind: 'payment_failed'; railRef: string; reason?: string }
  | { kind: 'transfer_paid'; railRef: string }
  | { kind: 'transfer_failed'; railRef: string }
  | { kind: 'ignored'; type: string };

/**
 * Classify a raw Stripe event into the intent the handler acts on. Pure and
 * total — every event resolves to exactly one branch (unknown → `ignored`, so
 * the webhook can 200 it). Fee is read from the charge's balance transaction
 * when Stripe expanded it, else 0 (reconciled later).
 */
export function classifyStripeEvent(event: {
  type: string;
  data?: { object?: Record<string, unknown> };
}): StripeIntent {
  const obj = (event.data?.object ?? {}) as Record<string, unknown>;
  switch (event.type) {
    case 'payment_intent.succeeded': {
      const amountCents = toInt(obj.amount_received ?? obj.amount);
      const feeCents = readStripeFee(obj);
      return { kind: 'payment_succeeded', railRef: String(obj.id ?? ''), amountCents, feeCents };
    }
    case 'payment_intent.payment_failed':
      return {
        kind: 'payment_failed', railRef: String(obj.id ?? ''),
        reason: String((obj.last_payment_error as { message?: string } | undefined)?.message ?? 'payment failed'),
      };
    case 'transfer.paid':
      return { kind: 'transfer_paid', railRef: String(obj.id ?? '') };
    case 'transfer.failed':
      return { kind: 'transfer_failed', railRef: String(obj.id ?? '') };
    default:
      return { kind: 'ignored', type: event.type };
  }
}

function toInt(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** Best-effort processor fee from an expanded charge/balance_transaction. */
function readStripeFee(pi: Record<string, unknown>): number {
  const charges = pi.charges as { data?: Array<Record<string, unknown>> } | undefined;
  const charge = charges?.data?.[0];
  const bt = charge?.balance_transaction as Record<string, unknown> | undefined;
  return toInt(bt?.fee ?? 0);
}
