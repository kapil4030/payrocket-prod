/**
 * docs/20 contract for function telemetry: bearer keys and customer data never
 * leave; analytics carry only allowlisted ids/enums/cents; no keys = no-op;
 * transport failures never throw.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureException, last4, obsFromEnv, parseDsn, posthogBody, safeError, scrubText, sentryEnvelope, spineEventFor, track,
} from '../functions/_shared/observability.ts';

const ENV = { sentryDsn: 'https://abc123@o1.ingest.sentry.io/42', posthogKey: 'phc_test', posthogHost: 'https://ph.test', environment: 'test' };
const T = '01M3AYZZ7AJYRGWJV4APDE60M4';
const U = '01M3AYZZ7A78RY75CADN3MJ7N0';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2ln';

test('scrubText removes share/portal codes, JWTs, tokens, emails, phones and PG row values', () => {
  const s = scrubText(`GET https://app.payrocket.ai/s/${JWT} and /p/${JWT}?x=1 /sign-in?mode=join&code=${JWT} ` +
    `/functions/v1/share/${JWT} #access_token=abc Bearer ${JWT} ann@acme.com +1 (512) 555-0100 ` +
    `Key (phone)=(+15125550100) already exists`);
  for (const bad of [JWT, 'ann@acme.com', '555-0100', '+15125550100', 'access_token=abc']) assert.ok(!s.includes(bad), `leaked ${bad}: ${s}`);
  assert.match(s, /\/s\/:code/); assert.match(s, /\/p\/:code/); assert.match(s, /code=:redacted/); assert.match(s, /Key \(phone\)=\(:value\)/);
  assert.equal(scrubText('GET https://x.supabase.co/storage/v1/object/public/job-photos/01T/01J/01P.jpg'), 'GET https://x.supabase.co/storage/v1/object/public/:object', 'photo paths (tenant/job/photo ids) never leave');
  assert.equal(scrubText('job 42 took 3 hours'), 'job 42 took 3 hours', 'small numbers survive');
  assert.equal(last4('+1 (512) 555-0100'), '…0100');
});

test('safeError keeps SQLSTATE + constraint, drops detail/where/parameters', () => {
  const pg = Object.assign(new Error('duplicate key value violates unique constraint "customer_phone"'), {
    code: '23505', constraint_name: 'customer_phone', detail: 'Key (phone)=(+15125550100) already exists.', where: 'SQL statement', parameters: ['+15125550100'],
  });
  const s = safeError(pg);
  assert.equal(s.code, '23505'); assert.equal(s.constraint, 'customer_phone');
  assert.ok(!JSON.stringify(s).includes('5125550100'));
  assert.ok(!('detail' in s) && !('parameters' in s));
});

test('Sentry envelope: parsed DSN, scrubbed value, no request/user/extra', () => {
  assert.deepEqual(parseDsn(ENV.sentryDsn), { protocol: 'https', key: 'abc123', host: 'o1.ingest.sentry.io', project: '42' });
  const e = new Error(`boom on /s/${JWT} for ann@acme.com`);
  const env = sentryEnvelope(ENV, e, { fn: 'commands', command: 'estimate.send' });
  assert.ok(env);
  assert.equal(env.url, 'https://o1.ingest.sentry.io/api/42/envelope/');
  assert.match(env.auth, /sentry_key=abc123/);
  const [, , item] = env.body.trim().split('\n');
  const ev = JSON.parse(item);
  assert.ok(!item.includes(JWT) && !item.includes('ann@acme.com'));
  assert.equal(ev.tags.command, 'estimate.send');
  assert.ok(!('request' in ev) && !('user' in ev) && !('extra' in ev));
  assert.ok(ev.exception.values[0].stacktrace.frames.length > 0);
  assert.equal(sentryEnvelope({ environment: 't' }, e, {}), null, 'no DSN → nothing built');
});

test('PostHog body: allowlisted props only, ids must be ULIDs, no key → null', () => {
  const b = JSON.parse(posthogBody(ENV, 'quote_sent', U, T, { total_cents: 18000, has_deposit: true, customer_name: 'Ann', phone: '+1512' })!);
  assert.equal(b.event, 'quote_sent'); assert.equal(b.distinct_id, U);
  assert.equal(b.properties.total_cents, 18000); assert.equal(b.properties.has_deposit, true);
  assert.ok(!('customer_name' in b.properties) && !('phone' in b.properties));
  assert.equal(b.properties.$geoip_disable, true);
  // free text can't sneak in through an allowed key
  const m = JSON.parse(posthogBody(ENV, 'invoice_paid', U, T, { method: 'paid by Ann Smith at 12 Elm' })!);
  assert.ok(!('method' in m.properties));
  assert.equal(posthogBody(ENV, 'quote_sent', 'ann@acme.com', T, {}), null, 'distinct id must be an internal id');
  assert.equal(posthogBody({ environment: 't' }, 'quote_sent', U, T, {}), null);
  assert.equal(posthogBody(ENV, 'made_up' as never, U, T, {}), null);
});

test('spineEventFor maps commands → events; search never carries the query', () => {
  assert.deepEqual(spineEventFor('estimate.send', { total_cents: '18000', deposit_cents: '5000' }, 'owner'), { event: 'quote_sent', props: { total_cents: 18000, has_deposit: true } });
  assert.equal(spineEventFor('job.advance', { status: 'in_progress' }, 'technician'), null);
  assert.deepEqual(spineEventFor('job.advance', { status: 'completed' }, 'technician'), { event: 'job_completed', props: { by_role: 'technician' } });
  assert.deepEqual(spineEventFor('search.query', { q: 'Ann Smith', hits: [{}, {}] }, 'owner'), { event: 'search_used', props: { result_count: 2 } });
  assert.equal(spineEventFor('customer.import', { dryRun: true, imported: 5 }, 'owner'), null);
  assert.equal(spineEventFor('customer.update', {}, 'owner'), null);
});

test('transport: no keys = no call; failures and timeouts never throw', async () => {
  let calls = 0;
  const ok = (async () => { calls++; return new Response('{}'); }) as unknown as typeof fetch;
  const boom = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
  assert.equal(await track({ environment: 't' }, 'quote_sent', U, T, {}, ok), false);
  assert.equal(await captureException({ environment: 't' }, new Error('x'), {}, ok), false);
  assert.equal(calls, 0);
  assert.equal(await track(ENV, 'quote_sent', U, T, {}, ok), true);
  assert.equal(await captureException(ENV, new Error('x'), {}, ok), true);
  assert.equal(await track(ENV, 'quote_sent', U, T, {}, boom), false);
  assert.equal(await captureException(ENV, new Error('x'), {}, boom), false);
});

test('obsFromEnv: unset keys stay undefined; host default; environment label', () => {
  const e = obsFromEnv((k) => ({ FIELD_OS_RAILS: 'mock' } as Record<string, string>)[k]);
  assert.equal(e.sentryDsn, undefined); assert.equal(e.posthogKey, undefined);
  assert.equal(e.posthogHost, 'https://us.i.posthog.com');
  assert.equal(e.environment, 'prod-mock-rails');
});
