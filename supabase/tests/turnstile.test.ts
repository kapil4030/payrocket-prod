import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTurnstile } from '../functions/_shared/turnstile.ts';

const reply = (success: boolean, seen?: URLSearchParams[]) => (async (_u: unknown, init?: { body?: unknown }) => {
  seen?.push(init?.body as URLSearchParams);
  return new Response(JSON.stringify({ success }), { status: 200 });
}) as unknown as typeof fetch;
const boom = (async () => { throw new Error('network'); }) as unknown as typeof fetch;

test('no secret configured → skip (never calls Cloudflare)', async () => {
  assert.equal(await checkTurnstile(undefined, undefined, '1.2.3.4', boom), 'skip');
  assert.equal(await checkTurnstile('', 'tok', '1.2.3.4', boom), 'skip');
});

test('secret configured: token must verify; missing/garbage/failed/unreachable refuse', async () => {
  const seen: URLSearchParams[] = [];
  assert.equal(await checkTurnstile('sec', 'tok', '1.2.3.4', reply(true, seen)), 'ok');
  assert.equal(seen[0].get('secret'), 'sec');
  assert.equal(seen[0].get('response'), 'tok');
  assert.equal(seen[0].get('remoteip'), '1.2.3.4');
  assert.equal(await checkTurnstile('sec', 'tok', 'unknown', reply(false)), 'refuse');
  assert.equal(await checkTurnstile('sec', undefined, 'x', reply(true)), 'refuse');
  assert.equal(await checkTurnstile('sec', 42, 'x', reply(true)), 'refuse');
  assert.equal(await checkTurnstile('sec', 'x'.repeat(3000), 'x', reply(true)), 'refuse');
  assert.equal(await checkTurnstile('sec', 'tok', 'x', boom), 'refuse');
});
