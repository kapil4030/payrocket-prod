// `stripe-webhook` — rail events into `payment` and the ledger. Verifies the
// Stripe signature before parsing anything, then maps the event with the pure
// classifier in _shared/rails.ts and books it in ONE transaction (payment +
// ledger + invoice + outbox). Idempotency: unique (rail, rail_ref) and the
// ledger key `stripe:{event.id}` — a replay is a no-op. Returns 400 on a bad
// signature; 200 on every handled or ignored event (Stripe retries non-2xx).
import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { insertLedgerEvent } from '../_shared/ledger-write.ts';
import { classifyStripeEvent, paymentReceivedPlan } from '../_shared/rails.ts';
import { verifyStripeSignature } from '../_shared/stripe-sig.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { notifyTeam } from '../_shared/commands/notify.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { markPaymentFailed } from '../_shared/rail-events.ts';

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
        const settled = await sql.begin(async (tx) => {
          const rows = await tx`
            select id, tenant_id, invoice_id, customer_id, method, status
            from payment where rail = 'stripe' and rail_ref = ${intent.railRef} limit 1`;
          if (!rows.length) return null; // payment intent we never recorded; ignore (200)
          const p = rows[0] as { id: string; tenant_id: string; invoice_id: string; method: string; status: string };
          if (p.status === 'succeeded') return null; // idempotent replay

          // Never book money onto an invoice that is already paid (docs/17
          // P0-2: a second intent, or card-after-check race). The stray
          // payment is stamped failed with the reason, not silently settled.
          const invRows = await tx`select status from invoice where tenant_id = ${p.tenant_id} and id = ${p.invoice_id}`;
          if ((invRows[0] as { status?: string } | undefined)?.status === 'paid') {
            await tx`update payment set status = 'failed' where id = ${p.id}`;
            return null;
          }

          const plan = paymentReceivedPlan(intent.amountCents, intent.feeCents, p.method as 'card');
          const { eventId } = await insertLedgerEvent(tx, {
            tenantId: p.tenant_id,
            idempotencyKey: `stripe:${event.id}`,
            kind: plan.kind,
            at: new Date().toISOString(),
            amountCents: plan.amountCents,
            method: plan.method,
            memo: plan.memo,
            refs: { invoiceId: p.invoice_id, paymentId: p.id },
            postings: plan.postings,
          });

          await tx`update payment set status = 'succeeded', ledger_event_id = ${eventId}, settled_at = now() where id = ${p.id}`;
          await tx`update invoice set status = 'paid', paid_via = ${p.method}, paid_at = now() where tenant_id = ${p.tenant_id} and id = ${p.invoice_id}`;
          await tx`
            insert into domain_event_outbox (id, tenant_id, type, payload)
            values (${crypto.randomUUID().replace(/-/g, '').slice(0, 26).toUpperCase()}, ${p.tenant_id}, 'invoice.paid',
                    ${tx.json({ invoice_id: p.invoice_id, amount_cents: intent.amountCents })})`;
          return { tenantId: p.tenant_id, amountCents: intent.amountCents };
        });
        // Staff ping (0015), after the books are committed — best-effort.
        if (settled) {
          try {
            const rails = messagingFromEnv((k) => Deno.env.get(k));
            await sql.begin(async (tx) =>
              notifyTeam({ db: asQ(tx), tenantId: settled.tenantId, actorId: '', actorRole: 'owner', now: () => new Date().toISOString(), rails },
                'payments', `Payment received online: $${(settled.amountCents / 100).toFixed(2)}.`));
          } catch (e) { console.warn('staff payment ping failed:', e); }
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
    console.error('stripe-webhook error', event.type, e);
    return json({ error: 'internal — retry' }, 500);
  }

  return json({ received: true, handled: intent.kind });
});
