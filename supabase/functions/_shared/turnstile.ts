// Cloudflare Turnstile verification for the public /site form (docs/18 #7).
// Policy: no TURNSTILE_SECRET_KEY configured → 'skip' (honeypot + rate limits
// still apply); configured → the token MUST verify, or the request is refused.
// fetch is injected so the contract test never calls Cloudflare.

export type TurnstileVerdict = 'skip' | 'ok' | 'refuse';

export async function checkTurnstile(
  secret: string | undefined,
  token: unknown,
  ip: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<TurnstileVerdict> {
  if (!secret) return 'skip';
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return 'refuse';
  const form = new URLSearchParams({ secret, response: token });
  if (ip && ip !== 'unknown') form.set('remoteip', ip);
  try {
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const body = await res.json().catch(() => null) as { success?: boolean } | null;
    return body?.success === true ? 'ok' : 'refuse';
  } catch {
    // Cloudflare unreachable: fail closed — a configured captcha that silently
    // passes everything is worse than a visible "try again / call us".
    return 'refuse';
  }
}
