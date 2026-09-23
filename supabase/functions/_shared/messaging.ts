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

export interface Messaging {
  /** 'mock' | 'sandbox' | 'live' — surfaced in logs and summaries. */
  mode: string;
  /** Absolute base for customer share links, e.g. https://x.supabase.co/functions/v1/share/ */
  shareBaseUrl: string;
  /** Server secret for minting share tokens outside the HTTP door (reminders). */
  shareSecret: string;
  sendSms(to: string, body: string): Promise<{ id: string }>;
  sendEmail(to: string, subject: string, body: string): Promise<{ id: string }>;
}

/** Mock rail: records every send in memory; ids are deterministic per instance. */
export function mockMessaging(over: Partial<Pick<Messaging, 'shareBaseUrl' | 'shareSecret'>> = {}): Messaging & { sent: { kind: 'sms' | 'email'; to: string; subject?: string; body: string }[] } {
  const sent: { kind: 'sms' | 'email'; to: string; subject?: string; body: string }[] = [];
  let n = 0;
  return {
    mode: 'mock',
    shareBaseUrl: over.shareBaseUrl ?? 'https://share.invalid/',
    shareSecret: over.shareSecret ?? 'mock-secret',
    sent,
    // deno-lint-ignore require-await
    async sendSms(to, body) { sent.push({ kind: 'sms', to, body }); return { id: `mock-sms-${++n}` }; },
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
    async sendSms(to, body) {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${btoa(`${cfg.accountSid}:${cfg.authToken}`)}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: to, From: cfg.fromNumber, Body: body }).toString(),
      });
      const out = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) throw new Error(`twilio refused (${res.status}): ${out.message ?? 'unknown'}`);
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
  // TWILIO_FROM_NUMBER is the single-tenant/dev fallback. The decided
  // multi-tenant strategy (docs/16, docs/17 #6) is one number PER TENANT:
  // when messaging goes live with >1 tenant, resolve `from` from
  // business_settings.inbound_number for the sending tenant here.
  const sid = env('TWILIO_ACCOUNT_SID'), token = env('TWILIO_AUTH_TOKEN'), from = env('TWILIO_FROM_NUMBER');
  if (mode !== 'mock' && sid && token && from) {
    return twilioMessaging({ accountSid: sid, authToken: token, fromNumber: from }, base, fetchImpl);
  }
  return { ...mockMessaging({ shareBaseUrl, shareSecret }), mode: mode === 'mock' ? 'mock' : `mock (missing Twilio config for ${mode})` };
}
