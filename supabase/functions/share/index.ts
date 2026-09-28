// `share` — the customer-facing door. No login: the signed code IS the
// authorization (mint via share.link, expiry built in). GET renders the quote
// or invoice; POST records the customer's decision through the real command.
// All logic lives in _shared/share.ts, contract-tested on PGlite.
import { sql } from '../_shared/db.ts';
import type { Tx } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { decideShare, loadPortal, loadShare, loadVisit, renderSharePage, verifyShare } from '../_shared/share.ts';
import { startSharePayment } from '../_shared/pay.ts';
import { loadPortalExtras, portalAction } from '../_shared/portal.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { ownJwtSecret } from '../_shared/jwt.ts';
import { afterResponse, captureException, logFailure, obsFromEnv, track } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));
import { storageFromEnv } from '../_shared/storage.ts';

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const oops = (msg: string, status: number) =>
  html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="font-family:sans-serif;background:#F6F3EC;padding:40px 16px;text-align:center"><h2 style="color:#16213A">${msg}</h2><p style="color:#5C6B7A">Ask the business to send you a fresh link.</p></body>`, status);

Deno.serve(async (req: Request): Promise<Response> => {
  const secret = ownJwtSecret((k) => Deno.env.get(k));
  if (!secret) return oops('This link is temporarily unavailable', 500);
  const code = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';

  const wantsJson = (req.headers.get('accept') ?? '').includes('application/json');
  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'accept, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' } as const;
  const asJson = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  try {
    if (req.method === 'GET') {
      // Portal codes render the customer's persistent page (JSON for the
      // app's /p screen); document codes keep the existing view.
      // O18: a forged/expired code is refused on the signature alone — no
      // database round trip (was a full pooled transaction per bad code).
      // Reads run without BEGIN/COMMIT: two fewer pooler round trips per view.
      const verified = await verifyShare(secret, code, Date.now()).then((c) => ({ c, e: null }), (e) => ({ c: null, e }));
      if (verified.e) throw verified.e;
      const claims = verified.c;
      const rq = asQ(sql as unknown as Tx);
      if (claims?.st === 'portal') {
        const portal = { ...(await loadPortal(rq, secret, code)), ...(await loadPortalExtras(rq, secret, code, Date.now(), storageFromEnv((k) => Deno.env.get(k))?.signReadUrls)) };
        return asJson({ ok: true, portal });
      }
      if (claims?.st === 'visit') {
        const visit = await loadVisit(rq, secret, code, Date.now(), storageFromEnv((k) => Deno.env.get(k))?.signReadUrls);
        return asJson({ ok: true, visit });
      }
      const view = await loadShare(rq, secret, code);
      // Supabase's shared domain forces text/plain + a sandbox CSP onto HTML
      // responses, so browsers can never render these pages from *.supabase.co
      // (Opus, Sep 22 review). The app's own /s/[code] screen is the customer
      // page now; it reads this JSON. HTML remains for a future custom domain.
      // cardPay tells the page whether online payment is real (docs/17 P0-1):
      // mock rail = no Pay button, honest check/cash copy instead.
      if (wantsJson) return asJson({ ok: true, view, cardPay: (Deno.env.get('FIELD_OS_RAILS') ?? 'mock') !== 'mock' });
      return html(renderSharePage(view));
    }
    if (req.method === 'POST') {
      // Portal codes take customer actions (message, service request,
      // reschedule request, access notes) — _shared/portal.ts. JSON only.
      const pc = await verifyShare(secret, code, Date.now()).catch(() => null);
      if (pc?.st === 'portal') {
        const body = await req.json().catch(() => ({}));
        const out = await sql.begin(async (tx) => {
          const q = asQ(tx);
          const r = await portalAction(q, secret, code, body ?? {}, undefined, messagingFromEnv((k) => Deno.env.get(k)));
          return { ...r, portal: { ...(await loadPortal(q, secret, code)), ...(await loadPortalExtras(q, secret, code, Date.now(), storageFromEnv((k) => Deno.env.get(k))?.signReadUrls)) } };
        });
        return asJson({ ok: true, ...out });
      }
      let decision: unknown; let note = '';
      // O16: an optional part payment, whole cents (the /s page sends it only where the shop allows partials).
      let payCents: number | undefined;
      const asCents = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
      if ((req.headers.get('content-type') ?? '').includes('application/json')) {
        const body = await req.json().catch(() => ({}));
        decision = body?.decision; note = typeof body?.note === 'string' ? body.note : '';
        payCents = asCents(body?.amountCents);
      } else {
        const form = await req.formData().catch(() => null);
        decision = form?.get('decision');
        note = typeof form?.get('note') === 'string' ? String(form.get('note')) : '';
        payCents = asCents(form?.get('amountCents'));
      }
      if (decision === 'pay') {
        // Customer self-pay — REAL rails only (docs/17 P0-1): on the mock
        // rail a "payment" would mark the invoice paid with no money moving,
        // and any link-holder could do it. Refuse honestly instead; the /s
        // page shows "online payment isn't on yet" and the check/cash path
        // (payment.record, owner-verified) remains the mock-mode truth.
        const railsMode = Deno.env.get('FIELD_OS_RAILS') ?? 'mock';
        const sk = Deno.env.get('STRIPE_SECRET_KEY') ?? '';
        if (railsMode === 'mock') {
          throw new CommandError('rails_unavailable', "online card payment isn't switched on yet — pay by check or cash with your technician");
        }
        // Config sanity (docs/11, CLAUDE.md): a rails/key mismatch must
        // refuse loudly BEFORE any vendor call — never charge live cards
        // from a sandbox config or vice versa.
        if (railsMode === 'sandbox' && sk && !sk.startsWith('sk_test_')) {
          throw new CommandError('rails_unavailable', 'config error: FIELD_OS_RAILS=sandbox requires an sk_test_ key');
        }
        if (railsMode === 'live' && sk && !sk.startsWith('sk_live_')) {
          throw new CommandError('rails_unavailable', 'config error: FIELD_OS_RAILS=live requires an sk_live_ key');
        }
        const { pay, view } = await sql.begin(async (tx) => {
          const q = asQ(tx);
          const pay = await startSharePayment(q, secret, code, {
            railsMode,
            amountCents: payCents,
            rails: messagingFromEnv((k) => Deno.env.get(k)),
            publishableKey: Deno.env.get('STRIPE_PUBLISHABLE_KEY') ?? undefined,
            createIntent: railsMode === 'mock' ? undefined : async (amountCents, metadata, idempotencyKey) => {
              const body = new URLSearchParams({
                amount: String(amountCents), currency: 'usd',
                'automatic_payment_methods[enabled]': 'true',
                ...Object.fromEntries(Object.entries(metadata).map(([k, v]) => [`metadata[${k}]`, v])),
              });
              const res = await fetch('https://api.stripe.com/v1/payment_intents', {
                method: 'POST',
                headers: {
                  authorization: `Bearer ${sk}`, 'content-type': 'application/x-www-form-urlencoded',
                  // One intent per piece (docs/17 P0-2, O16): a second Pay tap
                  // for the same amount at the same balance gets the SAME
                  // intent + client_secret back from Stripe.
                  'Idempotency-Key': idempotencyKey,
                },
                body,
              });
              const pi = await res.json();
              if (!res.ok || !pi?.id) throw new Error(`stripe: ${pi?.error?.message ?? res.status}`);
              return { id: pi.id, clientSecret: pi.client_secret };
            },
          });
          return { pay, view: await loadShare(q, secret, code) };
        });
        if (wantsJson) return asJson({ ok: true, pay, view, message: pay.mode === 'mock_settled' ? 'Paid — thank you! A receipt is on its way.' : undefined });
        return html(renderSharePage(view, { message: pay.mode === 'mock_settled' ? 'Paid — thank you!' : undefined }));
      }
      if (decision !== 'approve' && decision !== 'decline' && decision !== 'changes') return oops('That action is not available', 422);
      const { view, message, depositShareCode } = await sql.begin(async (tx) => {
        const q = asQ(tx);
        const out = await decideShare(q, secret, code, decision, note);
        if (out.approved) {
          const v = await loadShare(q, secret, code);
          // A customer isn't our user: the event is attributed to the tenant itself.
          afterResponse(track(obs, 'quote_approved', v.tenantId, v.tenantId, { total_cents: v.totalCents, via: 'customer_link' }));
        }
        return {
          view: await loadShare(q, secret, code),
          depositShareCode: out.depositShareCode,
          message: out.approved
            ? out.depositInvoiceId
              // Only claim a text when one really went out (live rails +
              // phone on file) — on mock, the button below is the truth.
              ? out.depositTexted
                ? 'Thank you! The work is approved — pay your deposit below (it was texted to you too) to lock in your spot.'
                : 'Thank you! The work is approved — pay your deposit below to lock in your spot.'
              : 'Thank you! The work is approved — they will be in touch to schedule.'
            : decision === 'changes'
              ? "Got it — they'll update the quote and send you a fresh one."
              : 'No problem — the business has been told.',
        };
      });
      if (wantsJson) return asJson({ ok: true, view, message, depositShareCode });
      return html(renderSharePage(view, { message }));
    }
    return oops('Method not allowed', 405);
  } catch (e) {
    if (e instanceof CommandError) {
      if (wantsJson) return asJson({ ok: false, error: e.code, message: e.message }, 422);
      return oops(e.code === 'invalid_link' ? 'This link is not valid or has expired' : e.message, 400);
    }
    logFailure('share failed:', e);
    afterResponse(captureException(obs, e, { fn: 'share', method: req.method }));
    if (wantsJson) return asJson({ ok: false, error: 'internal', message: 'Something went wrong' }, 500);
    return oops('Something went wrong', 500);
  }
});
