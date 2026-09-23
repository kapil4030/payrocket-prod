// Customer self-pay from the share link — the /s/[code] invoice page's "Pay"
// button lands here. The share CODE is the authorization (signed, expiring);
// there is no signed-in actor. Two rails:
//
//   mock    — settles immediately through the SAME money shape the Stripe
//             webhook uses (paymentReceivedPlan → balanced event → payment
//             succeeded → invoice paid → job paid → invoice.paid outbox), so
//             the whole loop is provable with no vendor. Fee is 0 and the
//             memo says mock — no fabricated vendor numbers.
//   sandbox — creates a real Stripe test-mode PaymentIntent (vendor call is
//             INJECTED so this file stays pure and PGlite-testable; the share
//             function passes a fetch-based createIntent), records the
//             pending payment row keyed by rail_ref = the intent id, and
//             returns the client secret. stripe-webhook settles it exactly
//             like production.
import { paymentReceived } from '@field-os/ledger';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from './commands/context.ts';
import { CommandError } from './commands/context.ts';
import { writeLedger } from './commands/invoices.ts';
import { notifyTeam } from './commands/notify.ts';
import { assertLinkFresh, verifyShare } from './share.ts';
import type { Messaging } from './messaging.ts';

export interface PayStart {
  mode: 'mock_settled' | 'stripe';
  clientSecret?: string;
  publishableKey?: string;
}

export interface PayDeps {
  railsMode: string; // FIELD_OS_RAILS
  createIntent?: (amountCents: number, metadata: Record<string, string>) => Promise<{ id: string; clientSecret: string }>;
  publishableKey?: string;
  nowMs?: number;
  /** Messaging rails: a mock-settled payment pings opted-in staff (0015). */
  rails?: Messaging;
}

export async function startSharePayment(db: Q, secret: string, code: string, deps: PayDeps): Promise<PayStart> {
  const nowMs = deps.nowMs ?? Date.now();
  const claims = await verifyShare(secret, code, nowMs);
  await assertLinkFresh(db, claims);
  if (claims.st !== 'invoice') throw new CommandError('not_payable', 'only an invoice can be paid');

  const { rows } = await db.query<{
    id: string; tenant_id: string; customer_id: string; job_id: string | null; title: string;
    amount_cents: string | number; status: string;
  }>(
    `select id, tenant_id, customer_id, job_id, title, amount_cents, status
     from invoice where tenant_id = $1 and id = $2 for update`,
    [claims.tid, claims.sub],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'this invoice no longer exists');
  const inv = rows[0];
  if (inv.status === 'paid') throw new CommandError('already_paid', 'this invoice is already paid');
  if (inv.status !== 'sent' && inv.status !== 'overdue') {
    throw new CommandError('not_payable', 'this invoice is not open for payment');
  }
  const amountCents = Number(inv.amount_cents);
  const now = new Date(nowMs).toISOString();
  const paymentId = newId();

  if (deps.railsMode !== 'mock') {
    if (!deps.createIntent) throw new CommandError('rails_unavailable', 'card payment is not configured yet');
    const intent = await deps.createIntent(amountCents, {
      tenant_id: inv.tenant_id, invoice_id: inv.id, payment_id: paymentId,
    });
    // Repeat taps return the SAME intent (idempotency key per invoice), so
    // the pending row already exists on a retry — that's fine, not an error.
    await db.query(
      `insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, verified)
       values ($1, $2, $3, $4, 'card', $5, 0, 'pending', 'stripe', $6, true)
       on conflict (rail, rail_ref) do nothing`,
      [paymentId, inv.tenant_id, inv.id, inv.customer_id, amountCents, intent.id],
    );
    return { mode: 'stripe', clientSecret: intent.clientSecret, publishableKey: deps.publishableKey };
  }

  // Mock rail: settle now, through the webhook's money shape.
  const ctx: CommandCtx = { db, tenantId: inv.tenant_id, actorId: inv.customer_id, actorRole: 'owner', now: () => now };
  const ev = paymentReceived(now, amountCents / 100, 'card', {
    invoiceId: inv.id, jobId: inv.job_id ?? undefined, customerId: inv.customer_id, paymentId,
  }, `Customer paid online (mock rail): ${inv.title}`);
  const eventId = await writeLedger(ctx, ev, `payment_received:${inv.id}`);

  await db.query(
    `insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
     values ($1, $2, $3, $4, 'card', $5, 0, 'succeeded', 'stripe', $6, $7, true, $8)`,
    [paymentId, inv.tenant_id, inv.id, inv.customer_id, amountCents, `pi_mock_${paymentId}`, eventId, now],
  );
  await db.query(
    `update invoice set status = 'paid', paid_via = 'card', paid_at = $3 where tenant_id = $1 and id = $2`,
    [inv.tenant_id, inv.id, now],
  );
  if (inv.job_id) {
    await db.query(
      `update job set status = 'paid', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
      [inv.tenant_id, inv.job_id],
    );
  }
  await db.query(
    `insert into domain_event_outbox (id, tenant_id, type, payload) values ($1, $2, 'invoice.paid', $3)`,
    [newId(), inv.tenant_id, { invoiceId: inv.id, paymentId, amountCents, method: 'card', customerId: inv.customer_id }],
  );
  await db.query(
    `insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description)
     select $1, $2, u.id, u.role::text, 'payment_received', 'invoice', $3, $4
     from app_user u where u.tenant_id = $2 order by u.created_at limit 1`,
    [newId(), inv.tenant_id, inv.id, `Customer paid online (mock): ${inv.title}`],
  );
  // Staff ping (0015) — the customer's receipt goes via the invoice.paid
  // outbox; this is the owner's "money just landed" buzz.
  if (deps.rails) {
    await notifyTeam({ ...ctx, rails: deps.rails }, 'payments',
      `Payment received online: $${(amountCents / 100).toFixed(2)} for "${inv.title}".`);
  }
  return { mode: 'mock_settled' };
}
