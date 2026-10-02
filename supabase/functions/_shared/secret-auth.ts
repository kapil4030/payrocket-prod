// Shared-secret checks for the non-JWT doors (cron ticks, ops, internal writers, inbound email).
// Security review r5: every one of these compared with `===`/`includes` and two of them failed OPEN when the
// secret env var was missing. Rule now, same as the inbound webhooks (docs/18 P0-1): a set secret is always
// verified in constant time; an unset secret is refused unless FIELD_OS_ENV=local.

/** Constant-time string equality (length leaks, content doesn't). */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Fail-closed shared-secret check. */
export function secretMatches(given: string, secret: string, env: (k: string) => string | undefined): boolean {
  if (!secret) return (env('FIELD_OS_ENV') ?? '') === 'local';
  return given !== '' && safeEqual(given, secret);
}
