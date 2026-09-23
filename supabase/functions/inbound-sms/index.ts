// `inbound-sms` — Twilio's webhook for the business's number. Every text
// becomes (or extends) a lead; the agent hears lead.created and notifies the
// owner. Logic + signature verification live in _shared/inbound-sms.ts,
// contract-tested on PGlite; this file is transport.
//
// Env: TWILIO_AUTH_TOKEN (verify signatures; REQUIRED unless FIELD_OS_RAILS
// is 'mock'), FIELD_OS_INBOUND_TENANT (pin the tenant; optional while
// single-tenant). Point the Twilio number's "A message comes in" webhook at
// POST {project}/functions/v1/inbound-sms.
import { sql } from '../_shared/db.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { TWIML_EMPTY, handleInboundSms, resolveInboundTenant, verifyTwilioSignature } from '../_shared/inbound-sms.ts';

const twiml = (status = 200) => new Response(TWIML_EMPTY, { status, headers: { 'content-type': 'text/xml' } });

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  const form = await req.formData().catch(() => null);
  if (!form) return new Response('bad request', { status: 400 });
  const params: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') params[k] = v;

  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
  const mock = (Deno.env.get('FIELD_OS_RAILS') ?? 'mock') === 'mock';
  if (!mock) {
    if (!authToken) return new Response('server missing TWILIO_AUTH_TOKEN', { status: 500 });
    const ok = await verifyTwilioSignature(authToken, req.url, params, req.headers.get('x-twilio-signature') ?? '');
    if (!ok) return new Response('bad signature', { status: 403 });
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
