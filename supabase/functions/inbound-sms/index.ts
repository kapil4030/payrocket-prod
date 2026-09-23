// `inbound-sms` — Twilio's webhook for the business's number. Every text
// becomes (or extends) a lead; the agent hears lead.created and notifies the
// owner. Logic + signature verification live in _shared/inbound-sms.ts,
// contract-tested on PGlite; this file is transport.
//
// Env: TWILIO_AUTH_TOKEN (verify signatures; REQUIRED everywhere except
// FIELD_OS_ENV=local — docs/18 P0-1), FIELD_OS_INBOUND_TENANT (pin the
// tenant; optional while single-tenant). Point the Twilio number's "A message
// comes in" webhook at POST {project}/functions/v1/inbound-sms.
import { sql } from '../_shared/db.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { TWIML_EMPTY, handleInboundSms, inboundAuthPolicy, resolveInboundTenant, verifyTwilioSignatureLenientScheme } from '../_shared/inbound-sms.ts';

const twiml = (status = 200) => new Response(TWIML_EMPTY, { status, headers: { 'content-type': 'text/xml' } });

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  const form = await req.formData().catch(() => null);
  if (!form) return new Response('bad request', { status: 400 });
  const params: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') params[k] = v;

  // Signature policy is rail-INDEPENDENT (docs/18 P0-1): a set token always
  // verifies; a missing one refuses unless FIELD_OS_ENV=local.
  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
  const auth = inboundAuthPolicy(authToken, (k) => Deno.env.get(k));
  if (auth.mode === 'refuse') {
    console.warn('inbound-sms refused: no TWILIO_AUTH_TOKEN configured and not local');
    return new Response('forbidden', { status: 403 });
  }
  if (auth.mode === 'verify') {
    const ok = await verifyTwilioSignatureLenientScheme(authToken, req.url, params, req.headers.get('x-twilio-signature') ?? '');
    if (!ok) {
      console.warn('inbound-sms rejected bad signature (From:', params.From ?? '?', ', url as seen:', req.url, ')');
      return new Response('bad signature', { status: 403 });
    }
  }

  try {
    await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined, params.To);
      return handleInboundSms(q, tenantId, { from: params.From ?? '', body: params.Body ?? '' }, undefined, messagingFromEnv((k) => Deno.env.get(k)));
    });
    return twiml();
  } catch (e) {
    if (e instanceof CommandError) {
      console.error('inbound-sms refused:', e.code, e.message);
      return twiml(); // 200 to Twilio either way — retries won't fix config
    }
    console.error('inbound-sms failed:', e);
    return new Response('error', { status: 500 }); // real bug: let Twilio retry
  }
});
