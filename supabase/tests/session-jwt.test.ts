// verifySessionJwt: ES256 tokens (Supabase JWT signing keys) verify against a
// JWKS; HS256 still routes through the shared-secret path. Keys are generated
// in-test and injected via opts.jwks — no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySessionJwt, signJwt, type Jwk } from '../functions/_shared/jwt.ts';

const b64url = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function mintEs256(claims: Record<string, unknown>, kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Jwk;
  pub.kid = kid;
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const signing = `${enc({ alg: 'ES256', typ: 'JWT', kid })}.${enc(claims)}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(signing));
  return { token: `${signing}.${b64url(sig)}`, jwk: pub };
}

test('ES256 session token verifies against the matching JWKS key', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const { token, jwk } = await mintEs256({ sub: 'auth-user-1', exp, role: 'authenticated' }, 'kid-a');
  const claims = await verifySessionJwt(token, { jwks: [jwk] });
  assert.equal(claims.sub, 'auth-user-1');
});

test('ES256 rejects a wrong key, a tampered payload, and expiry', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const { token } = await mintEs256({ sub: 'u', exp }, 'kid-a');
  const { jwk: otherKey } = await mintEs256({ sub: 'x', exp }, 'kid-a');
  await assert.rejects(verifySessionJwt(token, { jwks: [otherKey] }), /bad signature/);

  const { token: t2, jwk } = await mintEs256({ sub: 'u', exp }, 'kid-b');
  const [h, p, s] = t2.split('.');
  const forged = `${h}.${btoa(JSON.stringify({ sub: 'attacker', exp })).replace(/=+$/, '')}.${s}`;
  await assert.rejects(verifySessionJwt(forged, { jwks: [jwk] }), /bad signature/);

  const { token: t3, jwk: j3 } = await mintEs256({ sub: 'u', exp: Math.floor(Date.now() / 1000) - 10 }, 'kid-c');
  await assert.rejects(verifySessionJwt(t3, { jwks: [j3] }), /expired/);
});

test('HS256 session token routes through the shared secret', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = await signJwt({ sub: 'legacy-user', exp }, 's3cret');
  const claims = await verifySessionJwt(token, { secret: 's3cret' });
  assert.equal(claims.sub, 'legacy-user');
  await assert.rejects(verifySessionJwt(token, { secret: 'wrong' }), /bad signature/);
  await assert.rejects(verifySessionJwt(token, {}), /no HS256 secret/);
});

test('r5 M1: our own share/invite codes never pass as a login, and session tokens must expire', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const share = await signJwt({ sub: 'est-1', tid: 't', kind: 'share', st: 'estimate', exp, ep: 0 }, 's3cret');
  await assert.rejects(verifySessionJwt(share, { secret: 's3cret' }), /not a session token/);
  const invite = await signJwt({ sub: 'user-1', tid: 't', kind: 'invite', exp }, 's3cret');
  await assert.rejects(verifySessionJwt(invite, { secret: 's3cret' }), /not a session token/);
  const forever = await signJwt({ sub: 'u' }, 's3cret');
  await assert.rejects(verifySessionJwt(forever, { secret: 's3cret' }), /no expiry/);
  const service = await signJwt({ sub: 'u', exp, role: 'service_role' }, 's3cret');
  await assert.rejects(verifySessionJwt(service, { secret: 's3cret' }), /not a user session/);
  const { token, jwk } = await mintEs256({ sub: 'u', exp, aud: 'other-app' }, 'kid-x');
  await assert.rejects(verifySessionJwt(token, { jwks: [jwk] }), /wrong audience/);
});
