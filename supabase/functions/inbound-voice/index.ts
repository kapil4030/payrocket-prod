// `inbound-voice` — Twilio's webhook for incoming calls to the business
// number. v1 treats every call this webhook sees as a missed call (point the
// number here directly, or as the no-answer fallback of a dial app): the
// caller becomes (or extends) a lead, gets a text-back that pulls them into
// the fully-automated SMS flow, and hears one honest sentence of TwiML.
// Logic in _shared/inbound-voice.ts, contract-tested on PGlite.
//
// Env: TWILIO_AUTH_TOKEN (signature; REQUIRED unless FIELD_OS_RAILS=mock),
// FIELD_OS_INBOUND_TENANT (tenant pin while single-tenant), Twilio sender
// config for the text-back (rails.ts).
import { sql } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { resolveInboundTenant, verifyTwilioSignature } from '../_shared/inbound-sms.ts';
import { TWIML_MISSED, handleMissedCall } from '../_shared/inbound-voice.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';

const xml = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/xml' } });
const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  const form = await req.formData().catch(() => null);
  if (!form) return new Response('bad request', { status: 400 });
  const params: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') params[k] = v;

  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
  const rails = messagingFromEnv((k) => Deno.env.get(k));
  if (rails.mode !== 'mock') {
    if (!authToken) return new Response('server missing TWILIO_AUTH_TOKEN', { status: 500 });
    const ok = await verifyTwilioSignature(authToken, req.url, params, req.headers.get('x-twilio-signature') ?? '');
    if (!ok) return new Response('bad signature', { status: 403 });
  }

  try {
    const { out, businessName } = await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined, params.To);
      const { rows } = await q.query<{ name: string }>(`select name from tenant where id = $1`, [tenantId]);
      return { out: await handleMissedCall(q, tenantId, params.From ?? ''), businessName: rows[0]?.name ?? 'us' };
    });
    // Text back AFTER the lead is committed — a failed send never loses the lead.
    try {
      await rails.sendSms(params.From ?? '', out.textBack);
    } catch (e) {
      console.error('inbound-voice text-back failed (lead saved):', e);
    }
    return xml(TWIML_MISSED(businessName));
  } catch (e) {
    if (e instanceof CommandError) {
      console.error('inbound-voice refused:', e.code, e.message);
      return xml(EMPTY); // 200 to Twilio — retries won't fix config
    }
    console.error('inbound-voice failed:', e);
    return new Response('error', { status: 500 }); // real bug: let Twilio retry
  }
});
