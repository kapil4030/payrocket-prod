/** FieldOSClient against a mock fetch: the wire format is the contract the
 * Edge Function speaks (commands/index.ts), pinned here so a client change
 * that would break the server handshake fails in CI. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FieldOSClient, FieldOSError, newIdempotencyKey } from '../src/index.ts';

type Call = { url: string; init?: RequestInit };

function mock(status: number, body: unknown, calls: Call[] = []): { fetch: typeof fetch; calls: Call[] } {
  const f = (async (url: unknown, init?: unknown) => {
    calls.push({ url: String(url), init: init as RequestInit });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: f, calls };
}

const opts = { url: 'http://127.0.0.1:54321/', token: 'jwt-abc', anonKey: 'anon-key' };

test('command: posts to the one door with the JWT and unwraps { ok, result }', async () => {
  const { fetch: f, calls } = mock(200, { ok: true, result: { id: 'lead-1', name: 'Derek', status: 'new' } });
  const c = new FieldOSClient({ ...opts, fetch: f });
  const lead = await c.command('lead.create', { source: 'text', name: 'Derek', phone: '+15550200' });
  assert.equal(lead.id, 'lead-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:54321/functions/v1/commands/lead.create'); // trailing slash trimmed
  assert.equal(calls[0].init?.method, 'POST');
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer jwt-abc');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { source: 'text', name: 'Derek', phone: '+15550200' });
});

test('command: a refusal becomes a FieldOSError carrying the server code and status', async () => {
  const { fetch: f } = mock(403, { error: 'only the crew lead can close this job', code: 'lead_only' });
  const c = new FieldOSClient({ ...opts, fetch: f });
  await assert.rejects(c.command('job.advance', { jobId: 'j1' }), (e: unknown) => {
    assert.ok(e instanceof FieldOSError);
    assert.equal(e.code, 'lead_only');
    assert.equal(e.status, 403);
    assert.match(e.message, /crew lead/);
    return true;
  });
});

test('command: a non-JSON body (crashed function, proxy page) is a bad_response, not a parse crash', async () => {
  const { fetch: f } = mock(200, '<html>gateway timeout</html>');
  const c = new FieldOSClient({ ...opts, fetch: f });
  await assert.rejects(c.command('lead.archive', { leadId: 'l1' }), (e: unknown) => {
    assert.ok(e instanceof FieldOSError);
    assert.equal(e.code, 'bad_response');
    return true;
  });
});

test('command: an explicit idemKey is used verbatim (docs/19 #16 — the offline queue replays under the original key)', async () => {
  const { fetch: f, calls } = mock(200, { ok: true, result: { minutes: 30 } });
  const c = new FieldOSClient({ ...opts, fetch: f });
  const key = newIdempotencyKey();
  await c.command('job.clockOut', { jobId: 'j1' }, key);
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers['idempotency-key'], key);
});

test('select: reads a view through PostgREST with apikey + JWT and a verbatim query', async () => {
  const { fetch: f, calls } = mock(200, [{ status: 'new', n: 2 }]);
  const c = new FieldOSClient({ ...opts, fetch: f });
  const rows = await c.select<{ status: string; n: number }>('lead_inbox', 'order=status');
  assert.deepEqual(rows, [{ status: 'new', n: 2 }]);
  assert.equal(calls[0].url, 'http://127.0.0.1:54321/rest/v1/lead_inbox?order=status');
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.apikey, 'anon-key');
  assert.equal(headers.authorization, 'Bearer jwt-abc');
});

test('select: an RLS or auth failure surfaces as FieldOSError with the HTTP status', async () => {
  const { fetch: f } = mock(401, { message: 'JWT expired' });
  const c = new FieldOSClient({ ...opts, fetch: f });
  await assert.rejects(c.select('job_with_assignees'), (e: unknown) => {
    assert.ok(e instanceof FieldOSError);
    assert.equal(e.status, 401);
    return true;
  });
});

test('types: command names and inputs are checked at compile time', async () => {
  const { fetch: f } = mock(200, { ok: true, result: { minutes: 95 } });
  const c = new FieldOSClient({ ...opts, fetch: f });
  const out = await c.command('job.clockOut', { jobId: 'j1' });
  assert.equal(out.minutes, 95); // result type flows from the contract map
  // @ts-expect-error unknown command names do not compile
  void (() => c.command('job.teleport', {}));
  // @ts-expect-error wrong input shape does not compile
  void (() => c.command('lead.create', { leadId: 'x' }));
});
