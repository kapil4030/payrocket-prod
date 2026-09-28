/** docs/20 in the app: same scrubber as the functions (parity), routes never carry ids or codes,
 * nothing is built for customer pages / signed-out / unkeyed builds, and no PII fields exist. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crashEnvelope, isPublicPath, routePattern, screenViewBody, scrubText } from '../src/lib/telemetry.ts';
import { scrubText as serverScrub } from '../../../supabase/functions/_shared/observability.ts';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2ln';
const CORPUS = [
  `https://app.payrocket.ai/s/${JWT}`, `/p/${JWT}?x=1`, `/sign-in?mode=join&code=${JWT}`, `/reset-password#access_token=abc&type=recovery`,
  `/functions/v1/share/${JWT}`, `Bearer ${JWT}`, 'ann@acme.com', '+1 (512) 555-0100', 'Key (phone)=(+15125550100) already exists',
  'https://x.supabase.co/storage/v1/object/public/job-photos/01T/01J/01P.jpg', 'job 42 took 3 hours', 'TypeError: cannot read properties of undefined (reading "status")',
];
const U = { actorId: '01M3AYZZ7A78RY75CADN3MJ7N0', tenantId: '01M3AYZZ7AJYRGWJV4APDE60M4', role: 'owner' };

test('app scrubber === server scrubber on the shared corpus', () => {
  for (const s of CORPUS) assert.equal(scrubText(s), serverScrub(s), s);
});

test('routePattern strips ids and codes; public paths are recognized', () => {
  assert.equal(routePattern('/job/01M3AZ0H83TGRYD58J3PS8FZ0W'), '/job/:id');
  assert.equal(routePattern(`/s/${JWT}`), '/s/:id');
  assert.equal(routePattern('/search?q=Ann'), '/search');
  assert.equal(routePattern('/home'), '/home');
  for (const p of [`/s/${JWT}`, `/p/${JWT}`, '/site/acme', '/sign-in', '/reset-password']) assert.ok(isPublicPath(p), p);
  assert.ok(!isPublicPath('/customer/01M3AZ0H83TGRYD58J3PS8FZ0W'));
});

test('screen views: route pattern + internal ids only; nothing without key, user, or on public pages', () => {
  const b = JSON.parse(screenViewBody('/customer/01M3AZ0H83TGRYD58J3PS8FZ0W', 'phc_x', U)!);
  assert.equal(b.event, 'screen_viewed'); assert.equal(b.distinct_id, U.actorId);
  assert.equal(b.properties.route, '/customer/:id');
  assert.ok(!('$current_url' in b.properties) && !('$referrer' in b.properties));
  assert.equal(screenViewBody('/home', '', U), null);
  assert.equal(screenViewBody('/home', 'phc_x', null), null);
  assert.equal(screenViewBody(`/p/${JWT}`, 'phc_x', U), null);
});

test('crash envelope: scrubbed message, route pattern tag, user id only; gated like analytics', () => {
  const dsn = 'https://k1@o1.ingest.sentry.io/7';
  const env = crashEnvelope(new Error(`fetch /functions/v1/share/${JWT} failed for ann@acme.com`), '/job/01M3AZ0H83TGRYD58J3PS8FZ0W', dsn, U)!;
  assert.match(env.url, /^https:\/\/o1\.ingest\.sentry\.io\/api\/7\/envelope\/\?sentry_key=k1/);
  const ev = JSON.parse(env.body.trim().split('\n')[2]);
  assert.ok(!env.body.includes(JWT) && !env.body.includes('ann@acme.com'));
  assert.deepEqual(ev.user, { id: U.actorId });
  assert.equal(ev.tags.route, '/job/:id');
  assert.equal(crashEnvelope(new Error('x'), '/home', '', U), null);
  assert.equal(crashEnvelope(new Error('x'), '/home', dsn, null), null);
  assert.equal(crashEnvelope(new Error('x'), `/s/${JWT}`, dsn, U), null);
});
