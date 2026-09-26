// `stripe-webhook` — rail events into `payment` and the ledger. Verifies the
// Stripe signature before parsing anything, then maps the event with the pure
// classifier in _shared/rails.ts and books it in ONE transaction (payment +
// ledger + invoice + outbox). Idempotency: unique (rail, rail_ref) and the
// ledger key `stripe:{event.id}` — a replay is a no-op. Returns 400 on a bad
// signature; 200 on every handled or ignored event (Stripe retries non-2xx).
import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { classifyStripeEvent } from '../_shared/rails.ts';
import { verifyStripeSignature } from '../_shared/stripe-sig.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { notifyTeam } from '../_shared/commands/notify.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { markPaymentFailed, settleStripePayment } from '../_shared/rail-events.ts';
import { afterResponse, captureException, logFailure, obsFromEnv } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const WEBHOOK_SECRET = Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? '';

/** Just the fields this handler reads off a Stripe event — no SDK dependency. */
interface StripeEvent {
  id: string;
  type: string;
  data?: { object?: Record<string, unknown> };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const sig = req.headers.get('stripe-signature');
  // Verify against the RAW bytes before parsing — re-serializing would change
  // the signed payload and break the HMAC. (_shared/stripe-sig.ts, tested.)
  const raw = await req.text();
  const verdict = await verifyStripeSignature(raw, sig, WEBHOOK_SECRET);
  if (!verdict.ok) {
    console.warn('stripe-webhook rejected signature:', verdict.reason);
    return json({ error: 'bad signature' }, 400);
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }

  const intent = classifyStripeEvent(event);

  try {
    switch (intent.kind) {
      case 'payment_succeeded': {
        // The whole settle lives in _shared/rail-events.ts (PGlite
        // contract-tested): replay no-op, paid-invoice guard, balanced
        // ledger event, payment/invoice/job flips, invoice.paid outbox.
        const settled = await sql.begin(async (tx) => settleStripePayment(asQ(tx), intent.railRef, intent.amountCents, intent.feeCents, event.id));
        // Staff ping (0015), after the books are committed — best-effort.
        if (settled) {
          try {
            const rails = messagingFromEnv((k) => Deno.env.get(k));
            await sql.begin(async (tx) =>
              notifyTeam({ db: asQ(tx), tenantId: settled.tenantId, actorId: '', actorRole: 'owner', now: () => new Date().toISOString(), rails },
                'payments', `Payment received online: $${(settled.amountCents / 100).toFixed(2)}.`));
          } catch (e) { logFailure('staff payment ping failed:', e); }
        }
        break;
      }
      case 'payment_failed': {
        // State flip + payment.failed outbox emit together (rail-events.ts):
        // the agent tells the customer and the owner; nothing fails silently.
        await sql.begin(async (tx) => markPaymentFailed(asQ(tx), 'stripe', intent.railRef, intent.reason ?? 'payment failed'));
        break;
      }
      case 'transfer_paid': {
        await sql`update payout set status = 'settled' where destination is not null and id in (select id from payout where id = ${intent.railRef})`;
        break;
      }
      case 'transfer_failed': {
        await sql`update payout set status = 'failed' where id = ${intent.railRef}`;
        break;
      }
      case 'ignored':
      default:
        break;
    }
  } catch (e) {
    // A real internal failure must 5xx so STRIPE RETRIES (docs/17 P0-2 —
    // returning 200 here meant a dropped settle was gone forever). Replays
    // are safe: per-event ledger idempotency + unique (rail, rail_ref) +
    // the paid-invoice guard above.
    logFailure(`stripe-webhook error ${event.type}`, e);
    afterResponse(captureException(obs, e, { fn: 'stripe-webhook', event_type: event.type }));
    return json({ error: 'internal — retry' }, 500);
  }

  return json({ received: true, handled: intent.kind });
});
