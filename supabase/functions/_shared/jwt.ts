// Minimal Supabase JWT verification (HS256 via WebCrypto) — no new
// dependencies (playbook: ask before adding one; none needed). Verifies the
// signature against SUPABASE_JWT_SECRET, checks exp, and returns the claims.
// Works identically under Deno (Edge) and Node ≥20 (tests) — both ship
// globalThis.crypto.subtle.

export interface JwtClaims {
  sub: string;
  exp?: number;
  role?: string;
  [k: string]: unknown;
}

const b64urlToBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  // Explicit ArrayBuffer backing keeps this assignable to BufferSource under
  // both the node and dom TS libs (the app workspace typechecks this file).
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function verifyJwt(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<JwtClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, sig] = parts;

  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h))) as { alg?: string };
  if (header.alg !== 'HS256') throw new Error(`unsupported alg: ${header.alg}`);

  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('HMAC', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');

  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(p))) as JwtClaims;
  if (typeof claims.exp === 'number' && claims.exp <= nowSec) throw new Error('token expired');
  if (!claims.sub) throw new Error('token has no subject');
  return claims;
}

// --- Supabase session tokens (asymmetric signing keys) ---------------------
// New Supabase projects sign auth session tokens with ES256 (JWT signing
// keys), verified against the project's JWKS — there is no shared secret to
// hold. Our own invite/share codes stay HS256 with FIELD_OS_JWT_SECRET.

export interface Jwk {
  kty: string;
  kid?: string;
  crv?: string;
  x?: string;
  y?: string;
  [k: string]: unknown;
}

let jwksCache: { url: string; keys: Jwk[]; at: number } | null = null;
const JWKS_TTL_MS = 10 * 60 * 1000;
const FORCED_REFETCH_MIN_MS = 60 * 1000;
let lastForcedRefetch = 0;

/**
 * Session-token rules on top of the signature (security review r5, M1): our own share/invite codes are HS256
 * tokens signed with FIELD_OS_JWT_SECRET — the same secret the legacy HS256 session path verifies with — so a
 * customer's /s code must never pass as a login. Session tokens: no `kind` claim, an expiry, and (when present)
 * the Supabase audience/role.
 */
function sessionClaims(claims: JwtClaims): JwtClaims {
  if (claims.kind !== undefined || claims.st !== undefined) throw new Error('not a session token');
  if (typeof claims.exp !== 'number') throw new Error('token has no expiry');
  if (claims.aud !== undefined && claims.aud !== 'authenticated' && !(Array.isArray(claims.aud) && claims.aud.includes('authenticated'))) {
    throw new Error('wrong audience');
  }
  if (claims.role !== undefined && claims.role !== 'authenticated') throw new Error('not a user session');
  return claims;
}

async function fetchJwks(url: string): Promise<Jwk[]> {
  if (jwksCache && jwksCache.url === url && Date.now() - jwksCache.at < JWKS_TTL_MS) return jwksCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`jwks fetch failed: ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { url, keys: keys ?? [], at: Date.now() };
  return jwksCache.keys;
}

/**
 * Verify a Supabase session token. ES256 tokens verify against the JWKS
 * (opts.jwks for tests, opts.jwksUrl in production — with one cache-busting
 * refetch on an unknown kid, so key rotation doesn't strand users for the
 * cache TTL); HS256 tokens verify against opts.secret (legacy projects, and
 * our HS256 unit tests). Returns the claims; throws on anything invalid.
 */
export async function verifySessionJwt(
  token: string,
  opts: { secret?: string; jwksUrl?: string; jwks?: Jwk[] },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<JwtClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, sig] = parts;
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h))) as { alg?: string; kid?: string };

  if (header.alg === 'HS256') {
    if (!opts.secret) throw new Error('no HS256 secret configured');
    return sessionClaims(await verifyJwt(token, opts.secret, nowSec));
  }
  if (header.alg !== 'ES256') throw new Error(`unsupported alg: ${header.alg}`);

  let keys = opts.jwks ?? (opts.jwksUrl ? await fetchJwks(opts.jwksUrl) : []);
  let jwk = keys.find((k) => k.kty === 'EC' && (!header.kid || k.kid === header.kid));
  if (!jwk && opts.jwksUrl && !opts.jwks && Date.now() - lastForcedRefetch > FORCED_REFETCH_MIN_MS) {
    // unknown kid: the keys may have rotated — refetch once, but at most once a minute, so a stream of
    // junk kids can't turn every request into a JWKS fetch (security review r5, L3)
    lastForcedRefetch = Date.now();
    jwksCache = null;
    keys = await fetchJwks(opts.jwksUrl);
    jwk = keys.find((k) => k.kty === 'EC' && (!header.kid || k.kid === header.kid));
  }
  if (!jwk) throw new Error('no matching signing key');

  // The node TS lib set lacks the 'jwk' importKey overload (JsonWebKey is a
  // dom type); the runtime supports it in both Deno and Node ≥20.
  const importJwk = crypto.subtle.importKey.bind(crypto.subtle) as (
    format: 'jwk', keyData: Jwk, alg: { name: string; namedCurve: string }, extractable: boolean, usages: string[],
  ) => Promise<Parameters<typeof crypto.subtle.verify>[1]>;
  const key = await importJwk('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    b64urlToBytes(sig),
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new Error('bad signature');

  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(p))) as JwtClaims;
  if (typeof claims.exp === 'number' && claims.exp <= nowSec) throw new Error('token expired');
  if (!claims.sub) throw new Error('token has no subject');
  return sessionClaims(claims);
}

/** The secret for OUR OWN HS256 codes (invites, share links) — independent of
 * Supabase's auth signing keys. FIELD_OS_JWT_SECRET is set as a function
 * secret; SUPABASE_JWT_SECRET remains as a fallback for legacy projects. */
export function ownJwtSecret(env: (k: string) => string | undefined): string {
  return env('FIELD_OS_JWT_SECRET') ?? env('SUPABASE_JWT_SECRET') ?? '';
}

/** Mint an HS256 token — used by tests/dev logins and by invite/share codes
 * (_shared/invites.ts, _shared/share.ts), never for auth session tokens. */
export async function signJwt(claims: JwtClaims, secret: string): Promise<string> {
  const enc = (o: unknown) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const h = enc({ alg: 'HS256', typ: 'JWT' });
  const p = enc(claims);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${h}.${p}`)));
  const s = btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${h}.${p}.${s}`;
}
