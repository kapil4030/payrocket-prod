import { safeEqual } from './secret-auth.ts';
/** Browser apps call the commands door cross-origin (app.payrocket.ai → the
 * functions host), so every JSON response carries CORS headers. Auth is the
 * bearer token, not cookies, so a wildcard origin is safe. */
export const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, idempotency-key',
  'access-control-allow-methods': 'POST, OPTIONS',
} as const;

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS_HEADERS } });

export const preflight = (): Response => new Response(null, { status: 204, headers: CORS_HEADERS });

/** Only the service role may call the internal writers (ADR-3). */
export function requireServiceRole(req: Request): boolean {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!key) return false;
  const auth = req.headers.get('authorization') ?? '';
  const apikey = req.headers.get('apikey') ?? '';
  // exact, constant-time match (r5: `includes` accepted any header that merely contained the key)
  return safeEqual(auth.replace(/^Bearer\s+/i, ''), key) || safeEqual(apikey, key);
}
