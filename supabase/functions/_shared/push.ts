// Expo push (docs/19 #4) — the phone-reaches-a-phone channel notify.ts was
// missing (SMS on a mock rail never reaches a device). Built from env by the
// TRANSPORT and injected into CommandCtx.push, same pattern as storage.ts and
// vendor.ts: the command layer stays pure and PGlite-testable, and a missing
// push sender means notifyTeam simply skips the push half rather than
// throwing into a caller's transaction.
//
// Best-effort on purpose, like SMS (messaging.ts): a bad/expired token, a
// down Expo endpoint, or a network error never blocks or rolls back the
// command that triggered the notification.

export interface PushSender {
  /** Never throws — a failed send resolves { ok: false } instead. */
  sendPush(expoToken: string, title: string, body: string, data?: Record<string, unknown>): Promise<{ ok: boolean }>;
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/** Real rail: a plain fetch to Expo's push API. EXPO_ACCESS_TOKEN is optional
 * (Expo's enhanced security feature) — absent, sends go out unauthenticated
 * exactly as Expo's own docs describe for v1. */
export function pushFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): PushSender {
  const accessToken = env('EXPO_ACCESS_TOKEN');
  return {
    async sendPush(expoToken, title, body, data) {
      try {
        const res = await fetchImpl(EXPO_PUSH_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          },
          body: JSON.stringify({ to: expoToken, title, body, data, sound: 'default' }),
        });
        return { ok: res.ok };
      } catch {
        return { ok: false };
      }
    },
  };
}

/** Mock rail: records every send in memory (docs/06 — every rail mockable). */
export function mockPush(): PushSender & { sent: { expoToken: string; title: string; body: string; data?: Record<string, unknown> }[] } {
  const sent: { expoToken: string; title: string; body: string; data?: Record<string, unknown> }[] = [];
  return {
    sent,
    async sendPush(expoToken, title, body, data) {
      sent.push({ expoToken, title, body, data });
      return { ok: true };
    },
  };
}
