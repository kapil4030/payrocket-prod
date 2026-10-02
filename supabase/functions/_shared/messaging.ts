// MESSAGING RAILS (SMS/email) — the one place outbound messages happen.
// (Money rails live in rails.ts; this file is words, not dollars.) Behind an
// interface so `FIELD_OS_RAILS=mock` runs the whole loop with no vendor and
// no secrets (docs/06: keep every rail mockable); the Twilio implementation
// is pure fetch with injected transport for tests.
//
// Design note: sends happen inside the caller's DB transaction (the executor
// runs in a savepoint), so a later rollback cannot unsend a message. v1
// accepts this — the executor sends LAST, after all writes — and a dedicated
// send-outbox is queued behind real volume, not built speculatively.

import type { Q } from './commands/context.ts';

/** Who a customer-facing text is FROM (the sending business). Every
 * sendSms call site passes it: the text is branded with the business name and
 * goes out on that business's dedicated number if it bought the upgrade,
 * otherwise on Payrocket's one central number (TWILIO_FROM_NUMBER) —
 * docs/16 "SMS number strategy" (Sep 26, 2026). */
export interface SmsSender { db: Q; tenantId: string }

/** Last-10-digit equality — the normalization every phone matcher here uses. */
export const sameNumber = (a?: string | null, b?: string | null): boolean => {
  const da = (a ?? '').replace(/\D/g, '').slice(-10);
  const db = (b ?? '').replace(/\D/g, '').slice(-10);
  return da.length >= 7 && da === db;
};

/** Brand a body for its sender. Central number: "<Business> via Payrocket: …"
 * plus the opt-out line carriers expect (one shared number, one STOP for all).
 * Dedicated number: "<Business>: …". Never double-prefixes. */
export function brandSmsBody(businessName: string, body: string, viaCentral: boolean): string {
  const name = businessName.trim() || 'Your service provider';
  const prefix = viaCentral ? `${name} via Payrocket:` : `${name}:`;
  let out = body.trim();
  if (!out.toLowerCase().startsWith(prefix.toLowerCase())) out = `${prefix} ${out}`;
  if (viaCentral && !/\bSTOP\b/.test(out)) out = `${out} Reply STOP to opt out.`;
  return out;
}

/** Resolve the sending number + branded body for a tenant. A tenant's
 * business_settings.inbound_number is its DEDICATED number (the upgrade) —
 * unless it equals the central number, which no tenant may own. */
export async function composeTenantSms(sender: SmsSender, centralNumber: string, body: string): Promise<{ from: string; body: string; viaCentral: boolean; demo?: boolean }> {
  const { rows } = await sender.db.query<{ name: string; slug: string; inbound_number: string | null }>(
    `select t.name, t.slug, bs.inbound_number from tenant t left join business_settings bs on bs.tenant_id = t.id where t.id = $1`,
    [sender.tenantId],
  );
  // The public demo business never texts real phones (anyone can sign into it from /sign-in).
  const demo = (rows[0]?.slug ?? '') === 'payrocket-demo';
  const name = rows[0]?.name ?? '';
  const own = (rows[0]?.inbound_number ?? '').trim();
  const dedicated = own !== '' && !sameNumber(own, centralNumber) ? own : '';
  const viaCentral = dedicated === '';
  return { from: dedicated || centralNumber, body: brandSmsBody(name, body, viaCentral), viaCentral, demo };
}

/** Remember that this business texted this phone from the CENTRAL number. A reply to the central number routes
 * on this record only (inbound-sms tenantsForSender) — security review r5: routing on "a customer row with this
 * phone exists" let any free signup capture a stranger's replies just by typing their number in. */
export async function recordCentralContact(sender: SmsSender, to: string, nowIso?: string): Promise<void> {
  const phone10 = to.replace(/\D/g, '').slice(-10);
  if (phone10.length < 7) return;
  await sender.db.query(
    `insert into sms_contact (tenant_id, phone10, last_sent_at) values ($1, $2, coalesce($3::timestamptz, now()))
     on conflict (tenant_id, phone10) do update set last_sent_at = excluded.last_sent_at`,
    [sender.tenantId, phone10, nowIso ?? null],
  );
}

export interface Messaging {
  /** 'mock' | 'sandbox' | 'live' — surfaced in logs and summaries. */
  mode: string;
  /** Absolute base for customer share links, e.g. https://x.supabase.co/functions/v1/share/ */
  shareBaseUrl: string;
  /** Server secret for minting share tokens outside the HTTP door (reminders). */
  shareSecret: string;
  /** Payrocket's central number (TWILIO_FROM_NUMBER) — shared, never ownable. */
  centralNumber?: string;
  /** `sender` = the business the text is from (see SmsSender). Omit only for
   * non-tenant system texts. */
  sendSms(to: string, body: string, sender?: SmsSender): Promise<{ id: string }>;
  sendEmail(to: string, subject: string, body: string): Promise<{ id: string }>;
}

/** Mock rail: records every send in memory; ids are deterministic per instance. */
export function mockMessaging(over: Partial<Pick<Messaging, 'shareBaseUrl' | 'shareSecret'>> & { centralNumber?: string } = {}): Messaging & { sent: { kind: 'sms' | 'email'; to: string; from?: string; subject?: string; body: string }[] } {
  const sent: { kind: 'sms' | 'email'; to: string; from?: string; subject?: string; body: string }[] = [];
  const central = over.centralNumber ?? '+15550000000';
  let n = 0;
  return {
    mode: 'mock',
    shareBaseUrl: over.shareBaseUrl ?? 'https://share.invalid/',
    shareSecret: over.shareSecret ?? 'mock-secret',
    centralNumber: central,
    sent,
    async sendSms(to, body, sender) {
      if (sender) {
        const c = await composeTenantSms(sender, central, body);
        sent.push({ kind: 'sms', to, from: c.from, body: c.body });
        if (c.viaCentral) await recordCentralContact(sender, to);
      } else {
        sent.push({ kind: 'sms', to, body });
      }
      return { id: `mock-sms-${++n}` };
    },
    // deno-lint-ignore require-await
    async sendEmail(to, subject, body) { sent.push({ kind: 'email', to, subject, body }); return { id: `mock-email-${++n}` }; },
  };
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

/** Real SMS via Twilio's Messages API. Email has no vendor yet (doc 06 says
 * Resend) — it refuses honestly instead of pretending, so an email reminder
 * in sandbox mode fails its proposal rather than silently vanishing. */
export function twilioMessaging(
  cfg: TwilioConfig,
  base: { mode: string; shareBaseUrl: string; shareSecret: string },
  fetchImpl: typeof fetch = fetch,
): Messaging {
  return {
    ...base,
    centralNumber: cfg.fromNumber,
    async sendSms(to, rawBody, sender) {
      const { from, body, viaCentral, demo } = sender
        ? await composeTenantSms(sender, cfg.fromNumber, rawBody)
        : { from: cfg.fromNumber, body: rawBody, viaCentral: false, demo: false };
      if (demo) return { id: 'demo-suppressed' };
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${btoa(`${cfg.accountSid}:${cfg.authToken}`)}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: to, From: from, Body: body }).toString(),
      });
      const out = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) throw new Error(`twilio refused (${res.status}): ${out.message ?? 'unknown'}`);
      if (sender && viaCentral) await recordCentralContact(sender, to);
      return { id: out.sid ?? 'unknown' };
    },
    // deno-lint-ignore require-await
    async sendEmail() { throw new Error('no email rail configured yet (doc 06: Resend) — email sends are mock-only'); },
  };
}

/** Build messaging from the environment: mock unless FIELD_OS_RAILS says
 * otherwise AND Twilio credentials exist. Missing config falls back to mock
 * LOUDLY via mode, never half-configured sends. */
export function messagingFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): Messaging {
  const mode = env('FIELD_OS_RAILS') ?? 'mock';
  const shareBaseUrl = env('FIELD_OS_SHARE_BASE_URL')
    ?? `${(env('SUPABASE_URL') ?? 'http://127.0.0.1:54321').replace(/\/+$/, '')}/functions/v1/share/`;
  const shareSecret = env('FIELD_OS_JWT_SECRET') ?? env('SUPABASE_JWT_SECRET') ?? '';
  const base = { mode, shareBaseUrl, shareSecret };
  // TWILIO_FROM_NUMBER is Payrocket's CENTRAL number, shared by every
  // tenant (docs/16 SMS number strategy). A tenant with the dedicated-number
  // upgrade sends from its own number — resolved per send in composeTenantSms.
  const sid = env('TWILIO_ACCOUNT_SID'), token = env('TWILIO_AUTH_TOKEN'), from = env('TWILIO_FROM_NUMBER');
  if (mode !== 'mock' && sid && token && from) {
    return twilioMessaging({ accountSid: sid, authToken: token, fromNumber: from }, base, fetchImpl);
  }
  return { ...mockMessaging({ shareBaseUrl, shareSecret, centralNumber: from }), mode: mode === 'mock' ? 'mock' : `mock (missing Twilio config for ${mode})` };
}
