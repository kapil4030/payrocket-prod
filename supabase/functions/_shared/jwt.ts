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

const b64urlToBytes = (s: string): Uint8Array => {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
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

/** Test/dev helper: mint an HS256 token. Never used by production code paths. */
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
