// Vendor money calls, built from env by the TRANSPORT and injected into
// CommandCtx.vendor — the command layer stays pure and PGlite-testable
// (same pattern as share/index.ts's createIntent). On the mock rail, or
// with no key, nothing is offered and the commands refuse honestly.

import type { CommandCtx } from './commands/context.ts';

export function vendorFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): CommandCtx['vendor'] {
  const mode = env('FIELD_OS_RAILS') ?? 'mock';
  const sk = env('STRIPE_SECRET_KEY') ?? '';
  if (mode === 'mock' || !sk) return undefined;
  // Key/rail mismatch refuses at the call site the same way share/index.ts
  // does at pay time; offering nothing here keeps the refusal honest.
  if (mode === 'sandbox' && !sk.startsWith('sk_test_')) return undefined;
  if (mode === 'live' && !sk.startsWith('sk_live_')) return undefined;
  return {
    stripeRefund: async (paymentIntentId, amountCents, metadata) => {
      const body = new URLSearchParams({
        payment_intent: paymentIntentId,
        amount: String(amountCents),
        ...Object.fromEntries(Object.entries(metadata).map(([k, v]) => [`metadata[${k}]`, v])),
      });
      const res = await fetchImpl('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${sk}`,
          'content-type': 'application/x-www-form-urlencoded',
          // One refund per invoice, ever — a retried command reuses the
          // SAME refund on Stripe's side.
          'Idempotency-Key': `refund-inv-${metadata.invoice_id}`,
        },
        body,
      });
      const r = await res.json();
      if (!res.ok || !r?.id) throw new Error(`stripe refund: ${r?.error?.message ?? res.status}`);
      return { id: r.id };
    },
  };
}
