// INBOUND SMS → LEAD. "Inbound texts are captured as leads automatically —
// no one has to be at the phone" (the Leads screen's promise) becomes real:
// Twilio POSTs every text to functions/inbound-sms; the sender lands in the
// lead inbox, the outbox tells the agent, the owner gets notified.
//
// Pure logic here (Q + WebCrypto), Deno glue in functions/inbound-sms.
// Signature scheme is Twilio's: Base64(HMAC-SHA1(url + params sorted by key,
// each appended as name+value)) in the X-Twilio-Signature header.

import type { CommandCtx, Q } from './commands/context.ts';
import { sameNumber } from './messaging.ts';
import type { Messaging } from './messaging.ts';
import { CommandError } from './commands/context.ts';
import { createLead } from './commands/leads.ts';
import { recordInboundCustomerMessage } from './commands/messages.ts';
import { classifySmsKeyword, clearOptOut, recordOptOut } from './optout.ts';

// ---------------------------------------------------------------- signature

export async function twilioSignature(authToken: string, url: string, params: Record<string, string>): Promise<string> {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...sig));
}

export async function verifyTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string): Promise<boolean> {
  const expected = await twilioSignature(authToken, url, params);
  if (expected.length !== signature.length) return false;
  // Constant-time compare.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------- door policy

export type InboundAuthVerdict = { mode: 'verify' } | { mode: 'skip' } | { mode: 'refuse' };

/**
 * Whether a webhook door verifies, skips, or refuses (docs/18 P0-1).
 * Verification is decoupled from the RAIL: production ran on the mock rail
 * with the doors wide open — anyone who guessed a shop's number could POST a
 * fake customer text into its Messages and trigger the agent. Now: a
 * configured secret always verifies; no secret refuses (403) unless
 * FIELD_OS_ENV=local says this is a laptop.
 */
export function inboundAuthPolicy(secret: string, env: (k: string) => string | undefined): InboundAuthVerdict {
  if (secret) return { mode: 'verify' };
  if ((env('FIELD_OS_ENV') ?? '') === 'local') return { mode: 'skip' };
  return { mode: 'refuse' };
}

/**
 * Twilio signs the EXACT configured URL, but Supabase's gateway hands the
 * runtime a rewritten one — measured live: `http://{ref}.supabase.co/inbound-sms`
 * for a request signed over `https://{ref}.supabase.co/functions/v1/inbound-sms`
 * (scheme flipped AND the /functions/v1 prefix stripped). Verify against the
 * URL as seen plus its public reconstructions — each candidate is still a
 * full HMAC over the whole URL + sorted params, never looser.
 */
export async function verifyTwilioSignatureLenientScheme(authToken: string, url: string, params: Record<string, string>, signature: string): Promise<boolean> {
  const candidates = [url];
  const httpsUrl = url.replace(/^http:/, 'https:');
  if (httpsUrl !== url) candidates.push(httpsUrl);
  try {
    const u = new URL(httpsUrl);
    if (!u.pathname.startsWith('/functions/v1/')) {
      candidates.push(`${u.origin}/functions/v1${u.pathname}${u.search}`);
    }
  } catch { /* unparseable — the plain candidates stand */ }
  for (const c of candidates) {
    if (await verifyTwilioSignature(authToken, c, params, signature)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- routing

/**
 * Which business does this text/call belong to? (docs/16 SMS number strategy)
 * 1. It arrived on a business's DEDICATED number (business_settings.inbound_number,
 *    the paid upgrade) → that business.
 * 2. It arrived on Payrocket's CENTRAL number (TWILIO_FROM_NUMBER, shared by
 *    every tenant) → the business that most recently dealt with the SENDER
 *    (customer thread, job, quote, invoice, or lead). Nobody known → throws
 *    `unknown_sender`; the door answers with a courtesy auto-reply.
 * 3. Otherwise the explicit env pin (single-tenant launch case); then, if
 *    exactly one tenant exists, it's theirs.
 */
export async function resolveInboundTenant(
  db: Q,
  envTenantId?: string,
  toNumber?: string,
  opts: { from?: string; centralNumber?: string } = {},
): Promise<string> {
  if (toNumber) {
    const digits = toNumber.replace(/\D/g, '');
    if (digits && !sameNumber(toNumber, opts.centralNumber)) {
      const { rows } = await db.query<{ tenant_id: string }>(
        `select tenant_id from business_settings
         where inbound_number <> '' and right(regexp_replace(inbound_number, '\\D', '', 'g'), 10) = right($1, 10)`,
        [digits],
      );
      if (rows.length > 0) return rows[0].tenant_id;
    }
  }
  if (opts.centralNumber && sameNumber(toNumber, opts.centralNumber)) {
    const tenants = await tenantsForSender(db, opts.from ?? '');
    if (tenants.length > 0) return tenants[0];
    throw new CommandError('unknown_sender', 'this number is not a customer of any business on Payrocket');
  }
  if (envTenantId) {
    const { rows } = await db.query<{ id: string }>(`select id from tenant where id = $1`, [envTenantId]);
    if (rows.length === 0) throw new CommandError('not_found', 'inbound routing points at a business that does not exist');
    return rows[0].id;
  }
  const { rows } = await db.query<{ id: string }>(`select id from tenant limit 2`);
  if (rows.length === 1) return rows[0].id;
  throw new CommandError('ambiguous_tenant', 'we could not tell which business this was for — please call instead');
}

/** The businesses that actually TEXTED this phone from the central number, most recent first: the sms_contact
 * record every central send writes (0033), or a real message in that business's customer thread. Merely having a
 * customer or lead row with this phone is NOT evidence — any free signup can type in a stranger's number
 * (security review r5, H1). Residual risk, by design of one shared number: a business that texts someone becomes
 * their most recent sender; per-business numbers remove it (docs/29). */
export async function tenantsForSender(db: Q, from: string): Promise<string[]> {
  const digits = from.replace(/\D/g, '').slice(-10);
  if (digits.length < 7) return [];
  const { rows } = await db.query<{ tenant_id: string }>(
    `select tenant_id from (
       select sc.tenant_id, sc.last_sent_at as ts from sms_contact sc where sc.phone10 = $1
       union all
       select m.tenant_id, m.created_at from message m
         join customer c on c.tenant_id = m.tenant_id and c.id = m.customer_id
       where m.channel = 'sms' and right(regexp_replace(c.phone, '\\D', '', 'g'), 10) = $1
     ) x group by tenant_id order by max(ts) desc`,
    [digits],
  );
  return rows.map((r) => r.tenant_id);
}

/** Every business that has this phone at all (texted it, or holds it as a customer or lead). Used ONLY to widen
 * a STOP/START on the central number — opting someone out of too many senders is the safe direction; routing a
 * reply never uses this list. */
export async function tenantsKnowingPhone(db: Q, from: string): Promise<string[]> {
  const digits = from.replace(/\D/g, '').slice(-10);
  if (digits.length < 7) return [];
  const { rows } = await db.query<{ tenant_id: string }>(
    `select tenant_id from sms_contact where phone10 = $1
     union select tenant_id from customer where right(regexp_replace(phone, '\\D', '', 'g'), 10) = $1
     union select tenant_id from lead where right(regexp_replace(phone, '\\D', '', 'g'), 10) = $1`,
    [digits],
  );
  return rows.map((r) => r.tenant_id);
}

/** Courtesy reply when someone texts the central number and no business
 * knows them — nobody is expected to text it cold. */
export const CENTRAL_UNKNOWN_REPLY =
  "Payrocket: this number sends updates for local service businesses and isn't monitored. Please contact your service provider directly. Reply STOP to opt out.";

// ---------------------------------------------------------------- the lead

const prettyPhone = (p: string): string => {
  const m = p.replace(/\D/g, '').match(/^1?(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};

export interface InboundResult {
  /** Set when the text became (or extended) a lead — the sender was unknown. */
  leadId?: string;
  /** Set when the sender is a KNOWN customer: the text landed in their message thread (0011). */
  messageId?: string;
  /** true when the text joined an already-open lead instead of creating a duplicate. */
  appended: boolean;
  /** Set when the text was a carrier keyword (STOP/START/HELP) and was
   * handled as bookkeeping (0018) — no lead, no thread row. */
  keyword?: 'stop' | 'start' | 'help';
}

/**
 * A KNOWN customer's text lands in their two-way message thread — the
 * `message.received` outbox event puts the agent's inboundTriage policy on it
 * (auto-answer lookups, draft replies, page on emergencies). Anyone else
 * becomes (or extends) a lead: a second text from the same number while their
 * request is still open appends to it — one caller, one card in the inbox.
 * New numbers go through the REAL lead.create command (activity row +
 * lead.created outbox → the agent notifies the owner).
 */
export async function handleInboundSms(
  db: Q,
  tenantId: string,
  msg: { from: string; body: string },
  now: () => string = () => new Date().toISOString(),
  rails?: Messaging,
  opts: { viaCentral?: boolean } = {},
): Promise<InboundResult> {
  const from = msg.from.trim();
  const body = msg.body.trim();
  if (!from) throw new CommandError('invalid_sms', 'no sender number');

  // Carrier keywords FIRST (docs/17 #6): STOP is bookkeeping, never a lead —
  // texting a STOP-sender again is a carrier/TCPA violation, so the row in
  // sms_opt_out (0018) gates every later send. START clears it. HELP is
  // answered by Twilio's own service reply; we just don't make it a lead.
  const kw = classifySmsKeyword(body);
  // On the CENTRAL number one STOP covers every business texting through it
  // (Twilio blocks the number-pair anyway) — record it for all of them so no
  // app screen offers a send that the carrier would refuse.
  const keywordTenants = async (): Promise<string[]> =>
    opts.viaCentral ? [...new Set([tenantId, ...(await tenantsKnowingPhone(db, from))])] : [tenantId];
  if (kw === 'stop') {
    for (const t of await keywordTenants()) await recordOptOut(db, t, from);
    return { appended: false, keyword: 'stop' };
  }
  if (kw === 'start') {
    for (const t of await keywordTenants()) await clearOptOut(db, t, from);
    return { appended: false, keyword: 'start' };
  }
  if (kw === 'help') {
    return { appended: false, keyword: 'help' };
  }

  const systemActor = async (): Promise<CommandCtx> => {
    const { rows: actors } = await db.query<{ id: string; role: 'owner' | 'dispatcher' | 'technician' }>(
      `select id, role from app_user where tenant_id = $1 and role <> 'customer' order by (role = 'owner') desc, created_at limit 1`,
      [tenantId],
    );
    if (actors.length === 0) throw new CommandError('not_found', 'this company has no staff to receive messages');
    return { db, tenantId, actorId: actors[0].id, actorRole: actors[0].role, now, rails };
  };

  // Known customer? Their text is a REPLY, not a lead.
  const { rows: known } = await db.query<{ id: string }>(
    `select id from customer where tenant_id = $1 and regexp_replace(phone, '\\D', '', 'g') = regexp_replace($2, '\\D', '', 'g') limit 1`,
    [tenantId, from],
  );
  if (known.length > 0) {
    const row = await recordInboundCustomerMessage(await systemActor(), known[0].id, body);
    return { messageId: row.id, appended: false };
  }

  const { rows: open } = await db.query<{ id: string; message: string }>(
    `select id, message from lead where tenant_id = $1 and phone = $2 and status in ('new', 'contacted')
     order by created_at desc limit 1`,
    [tenantId, from],
  );
  if (open.length > 0) {
    await db.query(
      `update lead set message = case when message = '' then $3 else message || E'\n' || $3 end where tenant_id = $1 and id = $2`,
      [tenantId, open[0].id, body],
    );
    return { leadId: open[0].id, appended: true };
  }

  const ctx = await systemActor();
  const lead = await createLead(ctx, { source: 'text', name: `Text from ${prettyPhone(from)}`, phone: from, message: body || '(no message)' });
  return { leadId: lead.id, appended: false };
}

export const TWIML_EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
