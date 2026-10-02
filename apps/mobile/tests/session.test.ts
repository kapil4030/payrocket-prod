/** SessionStore against a mock backend: the auth wire format (Supabase
 * /auth/v1/token), the me.get round-trip, persistence, hydration, refresh,
 * and honest failure states. Pure Node — fetch and storage are injected. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../src/lib/session.ts';
import type { SessionDeps } from '../src/lib/session.ts';

type Route = (url: string, init?: RequestInit) => { status: number; body: unknown } | null;

function memStorage() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
    removeItem: async (k: string) => void m.delete(k),
  };
}

function deps(route: Route, storage = memStorage()): SessionDeps & { storageMap: Map<string, string>; calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: unknown, init?: unknown) => {
    calls.push(String(url));
    const hit = route(String(url), init as RequestInit);
    if (!hit) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { url: 'http://stack.local', anonKey: 'anon', fetch: f, storage, now: () => 1_000_000, storageMap: storage.m, calls };
}

const ME = { actorId: 'user-owner', role: 'owner', name: 'Kapil', tenantId: 'tenant-demo', tenantName: 'Bansal HVAC', settings: { commission_split: 'hours', any_member_can_close: false } };

const happyRoute: Route = (url) => {
  if (url.includes('/auth/v1/token?grant_type=password')) {
    return { status: 200, body: { access_token: 'jwt-live', refresh_token: 'refresh-1', expires_in: 3600 } };
  }
  if (url.includes('/functions/v1/commands/me.get')) return { status: 200, body: { ok: true, result: ME } };
  return null;
};

test('sign-in: password grant → me.get → signed_in with the actor, persisted', async () => {
  const d = deps(happyRoute);
  const s = new SessionStore(d);
  const ok = await s.signIn('kapil@example.com', 'pw');
  assert.equal(ok, true);
  const st = s.getState();
  assert.equal(st.status, 'signed_in');
  assert.equal(st.actor?.name, 'Kapil');
  assert.equal(st.token, 'jwt-live');
  assert.ok(d.storageMap.get('field-os-session-v1')?.includes('jwt-live'), 'session persisted');
});

test('bad password: honest error, no session persisted', async () => {
  const d = deps((url) =>
    url.includes('grant_type=password') ? { status: 400, body: { error_description: 'Invalid login credentials' } } : null,
  );
  const s = new SessionStore(d);
  assert.equal(await s.signIn('kapil@example.com', 'wrong'), false);
  assert.equal(s.getState().status, 'loading'); // untouched — still pre-hydration state
  assert.equal(s.getState().error, 'Invalid login credentials');
  assert.equal(d.storageMap.size, 0);
});

test('a login with no Payrocket user signs OUT with the server message', async () => {
  const d = deps((url) => {
    if (url.includes('grant_type=password')) return { status: 200, body: { access_token: 'jwt-x', refresh_token: 'r', expires_in: 3600 } };
    if (url.includes('me.get')) return { status: 401, body: { error: 'no app user for this login', code: 'unauthorized' } };
    return null;
  });
  const s = new SessionStore(d);
  assert.equal(await s.signIn('stranger@example.com', 'pw'), false);
  assert.equal(s.getState().status, 'signed_out');
  assert.match(s.getState().error ?? '', /no app user/);
});

test('hydrate: a fresh persisted session restores without any network call', async () => {
  const storage = memStorage();
  storage.m.set('field-os-session-v1', JSON.stringify({ token: 'jwt-saved', refreshToken: 'r', expiresAt: 2_000_000, actor: ME }));
  const d = deps(happyRoute, storage);
  const s = new SessionStore(d);
  await s.hydrate();
  assert.equal(s.getState().status, 'signed_in');
  assert.equal(s.getState().token, 'jwt-saved');
  assert.equal(d.calls.length, 0);
});

test('hydrate: an expired session refreshes through the refresh grant', async () => {
  const storage = memStorage();
  storage.m.set('field-os-session-v1', JSON.stringify({ token: 'jwt-old', refreshToken: 'refresh-9', expiresAt: 900_000, actor: ME }));
  const d = deps((url) => {
    if (url.includes('grant_type=refresh_token')) return { status: 200, body: { access_token: 'jwt-new', refresh_token: 'refresh-10', expires_in: 3600 } };
    if (url.includes('me.get')) return { status: 200, body: { ok: true, result: ME } };
    return null;
  }, storage);
  const s = new SessionStore(d);
  await s.hydrate();
  assert.equal(s.getState().status, 'signed_in');
  assert.equal(s.getState().token, 'jwt-new');
  assert.equal(s.getState().refreshToken, 'refresh-10');
});

test('signup: auth account → tenant.signup → signed in as the new owner', async () => {
  const calls: string[] = [];
  const d = deps((url) => {
    calls.push(url);
    if (url.includes('/auth/v1/signup')) return { status: 200, body: { access_token: 'jwt-new', refresh_token: 'r1', expires_in: 3600 } };
    if (url.includes('/functions/v1/commands/tenant.signup')) return { status: 200, body: { ok: true, result: { tenantId: 't-new', actorId: 'u-new', slug: 'bansal-hvac' } } };
    if (url.includes('me.get')) return { status: 200, body: { ok: true, result: ME } };
    return null;
  });
  const s = new SessionStore(d);
  const ok = await s.signUpNewBusiness('kapil@example.com', 'pw12345', { businessName: 'Bansal HVAC', ownerName: 'Kapil', phone: '+15125550001' });
  assert.equal(ok, true);
  assert.equal(s.getState().status, 'signed_in');
  assert.ok(calls.some((u) => u.includes('tenant.signup')), 'the business was created');
});

test('signup with email confirmation on: "check your email", and the business details ride along in the login metadata', async () => {
  let body: { data?: { pending_business?: Record<string, string> } } = {};
  let signupUrl = '';
  const d = deps((url, init) => {
    if (url.includes('/auth/v1/signup')) { signupUrl = url; body = JSON.parse(String(init?.body)); return { status: 200, body: { id: 'auth-1', email: 'x@example.com' } }; } // no session
    return null;
  });
  const s = new SessionStore(d);
  assert.equal(await s.signUpNewBusiness('x@example.com', 'pw123456', { businessName: 'B', ownerName: 'X', phone: '+1', trade: 'HVAC' }, { redirectTo: 'https://app.payrocket.ai/sign-in' }), false);
  assert.equal(s.getState().awaitingConfirmation, 'x@example.com');
  assert.equal(s.getState().error, null, 'waiting for the email is not an error');
  assert.deepEqual(body.data?.pending_business, { businessName: 'B', ownerName: 'X', phone: '+1', trade: 'HVAC' });
  assert.ok(signupUrl.endsWith('?redirect_to=' + encodeURIComponent('https://app.payrocket.ai/sign-in')));
});

test('first sign-in after confirming (any device): the business is created from the saved details, trade becomes a service', async () => {
  const calls: string[] = [];
  let linked = false;
  const d = deps((url) => {
    calls.push(url);
    if (url.includes('grant_type=password')) return { status: 200, body: { access_token: 'jwt-c', refresh_token: 'r', expires_in: 3600 } };
    if (url.endsWith('/auth/v1/user')) return { status: 200, body: { email: 'x@example.com', user_metadata: { pending_business: { businessName: 'Bansal HVAC', ownerName: 'Kapil', phone: '+15125550001', trade: 'HVAC' } } } };
    if (url.includes('tenant.signup')) { linked = true; return { status: 200, body: { ok: true, result: { tenantId: 't', actorId: 'u', slug: 'bansal-hvac' } } }; }
    if (url.includes('site.update')) return { status: 200, body: { ok: true, result: {} } };
    if (url.includes('me.get')) return linked ? { status: 200, body: { ok: true, result: ME } } : { status: 401, body: { error: 'this login is not linked to a Payrocket user', code: 'unauthorized' } };
    return null;
  });
  const s = new SessionStore(d);
  assert.equal(await s.signIn('x@example.com', 'pw123456'), true);
  assert.equal(s.getState().status, 'signed_in');
  assert.ok(calls.some((u) => u.includes('site.update')), 'wizard trade applied');
});

test('confirmation link fragment signs in; a non-auth fragment is ignored', async () => {
  const d = deps((url) => (url.includes('me.get') ? { status: 200, body: { ok: true, result: ME } } : null));
  const s = new SessionStore(d);
  assert.equal(await s.completeFromRedirect('#foo=bar'), false);
  assert.equal(await s.completeFromRedirect('#access_token=jwt-x&refresh_token=r-x&expires_in=3600&token_type=bearer&type=signup'), true);
  assert.equal(s.getState().token, 'jwt-x');
});

test('sign out clears state and storage; dev token path resolves the actor', async () => {
  const d = deps(happyRoute);
  const s = new SessionStore(d);
  assert.equal(await s.signInWithToken('jwt-dev'), true);
  assert.equal(s.getState().actor?.tenantName, 'Bansal HVAC');
  await s.signOut();
  assert.ok(d.calls.some((u) => u.endsWith('/auth/v1/logout?scope=local')), 'r5 M2: sign-out revokes the session server-side');
  assert.equal(s.getState().status, 'signed_out');
  assert.equal(s.getState().token, '');
  assert.equal(d.storageMap.size, 0);
});
