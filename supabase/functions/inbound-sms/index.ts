// `inbound-sms` — Twilio's webhook for Payrocket's central number and every
// dedicated business number. A known customer's text threads; an unknown
// sender on a dedicated number becomes (or extends) a lead; an unknown sender
// on the central number gets one courtesy auto-reply (docs/16). Logic + signature verification live in _shared/inbound-sms.ts,
// contract-tested on PGlite; this file is transport.
//
// Env: TWILIO_AUTH_TOKEN (verify signatures; REQUIRED everywhere except
// FIELD_OS_ENV=local — docs/18 P0-1), FIELD_OS_INBOUND_TENANT (pin the
// tenant; optional while single-tenant). Point the Twilio number's "A message
// comes in" webhook at POST {project}/functions/v1/inbound-sms.
import { sql } from '../_shared/db.ts';
import { messagingFromEnv, sameNumber } from '../_shared/messaging.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { CENTRAL_UNKNOWN_REPLY, TWIML_EMPTY, handleInboundSms, inboundAuthPolicy, resolveInboundTenant, verifyTwilioSignatureLenientScheme } from '../_shared/inbound-sms.ts';
import { classifySmsKeyword } from '../_shared/optout.ts';
import { afterResponse, captureException, last4, logFailure, obsFromEnv, scrubText } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const twiml = (status = 200) => new Response(TWIML_EMPTY, { status, headers: { 'content-type': 'text/xml' } });
const twimlMessage = (text: string) => new Response(
  `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${text.replace(/[<>&]/g, '')}</Message></Response>`,
  { status: 200, headers: { 'content-type': 'text/xml' } });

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
      // Last 4 only (docs/20): a caller's number is personal data, and the URL scheme is all that helps debug.
      console.warn('inbound-sms rejected bad signature (From', last4(params.From), ', scheme', new URL(req.url).protocol, ')');
      return new Response('bad signature', { status: 403 });
    }
  }

  try {
    const central = Deno.env.get('TWILIO_FROM_NUMBER') ?? '';
    await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined, params.To,
        { from: params.From ?? '', centralNumber: central });
      return handleInboundSms(q, tenantId, { from: params.From ?? '', body: params.Body ?? '' }, undefined,
        messagingFromEnv((k) => Deno.env.get(k)), { viaCentral: sameNumber(params.To, central) });
    });
    return twiml();
  } catch (e) {
    if (e instanceof CommandError && e.code === 'unknown_sender') {
      // Nobody on Payrocket knows this sender: one courtesy reply, never for
      // carrier keywords (Twilio answers STOP/HELP itself).
      return classifySmsKeyword(params.Body ?? '') ? twiml() : twimlMessage(CENTRAL_UNKNOWN_REPLY);
    }
    if (e instanceof CommandError) {
      console.error('inbound-sms refused:', e.code, scrubText(e.message));
      return twiml(); // 200 to Twilio either way — retries won't fix config
    }
    logFailure('inbound-sms failed:', e);
    afterResponse(captureException(obs, e, { fn: 'inbound-sms' }));
    return new Response('error', { status: 500 }); // real bug: let Twilio retry
  }
});
