// `inbound-voice` — Twilio's webhook for incoming calls to the business
// number. v1 treats every call this webhook sees as a missed call (point the
// number here directly, or as the no-answer fallback of a dial app): the
// caller becomes (or extends) a lead, gets a text-back that pulls them into
// the fully-automated SMS flow, and hears one honest sentence of TwiML.
// Logic in _shared/inbound-voice.ts, contract-tested on PGlite.
//
// Env: TWILIO_AUTH_TOKEN (signature; REQUIRED except FIELD_OS_ENV=local),
// FIELD_OS_INBOUND_TENANT (tenant pin while single-tenant), Twilio sender
// config for the text-back (rails.ts).
import { sql } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { inboundAuthPolicy, resolveInboundTenant, verifyTwilioSignatureLenientScheme } from '../_shared/inbound-sms.ts';
import { isOptedOut } from '../_shared/optout.ts';
import { TWIML_CENTRAL, TWIML_MISSED, handleMissedCall } from '../_shared/inbound-voice.ts';
import { messagingFromEnv, sameNumber } from '../_shared/messaging.ts';
import { afterResponse, captureException, last4, logFailure, obsFromEnv, scrubText } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const xml = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/xml' } });
const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  const form = await req.formData().catch(() => null);
  if (!form) return new Response('bad request', { status: 400 });
  const params: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') params[k] = v;

  // Signature policy is rail-INDEPENDENT (docs/18 P0-1): a set token always
  // verifies; a missing one refuses unless FIELD_OS_ENV=local.
  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
  const rails = messagingFromEnv((k) => Deno.env.get(k));
  const auth = inboundAuthPolicy(authToken, (k) => Deno.env.get(k));
  if (auth.mode === 'refuse') {
    console.warn('inbound-voice refused: no TWILIO_AUTH_TOKEN configured and not local');
    return new Response('forbidden', { status: 403 });
  }
  if (auth.mode === 'verify') {
    const ok = await verifyTwilioSignatureLenientScheme(authToken, req.url, params, req.headers.get('x-twilio-signature') ?? '');
    if (!ok) {
      console.warn('inbound-voice rejected bad signature (From', last4(params.From), ')');
      return new Response('bad signature', { status: 403 });
    }
  }

  // The central number is shared by every business and takes no calls.
  const central = Deno.env.get('TWILIO_FROM_NUMBER') ?? '';
  if (sameNumber(params.To, central)) return xml(TWIML_CENTRAL);

  try {
    const { out, businessName, tenantId } = await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined, params.To);
      const { rows } = await q.query<{ name: string }>(`select name from tenant where id = $1`, [tenantId]);
      return { out: await handleMissedCall(q, tenantId, params.From ?? ''), businessName: rows[0]?.name ?? 'us', tenantId };
    });
    // Text back AFTER the lead is committed — a failed send never loses the
    // lead. STOP means stop (0018): an opted-out caller gets no text-back.
    try {
      const optedOut = await sql.begin(async (tx) => isOptedOut(asQ(tx), tenantId, params.From ?? ''));
      if (!optedOut) await sql.begin(async (tx) => rails.sendSms(params.From ?? '', out.textBack, { db: asQ(tx), tenantId }));
    } catch (e) {
      logFailure('inbound-voice text-back failed (lead saved):', e);
    }
    return xml(TWIML_MISSED(businessName));
  } catch (e) {
    if (e instanceof CommandError) {
      console.error('inbound-voice refused:', e.code, scrubText(e.message));
      return xml(EMPTY); // 200 to Twilio — retries won't fix config
    }
    logFailure('inbound-voice failed:', e);
    afterResponse(captureException(obs, e, { fn: 'inbound-voice' }));
    return new Response('error', { status: 500 }); // real bug: let Twilio retry
  }
});
