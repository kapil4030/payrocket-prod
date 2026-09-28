/**
 * Offline-tolerant tech flow, v1 (docs/19 #16). OfflineQueueStore is plain
 * and storage-injected (same shape as session.test.ts's SessionStore
 * tests) — an in-memory QueueStorage and a fake command runner stand in for
 * AsyncStorage and FieldOSClient.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FieldOSError } from '@field-os/client';

import { describeQueueable, isQueueable, OfflineQueueStore } from '../src/lib/offline-queue.ts';
import type { QueueStorage } from '../src/lib/offline-queue.ts';

function memStorage(): QueueStorage & { raw: Record<string, string> } {
  const raw: Record<string, string> = {};
  return {
    raw,
    getItem: async (k) => raw[k] ?? null,
    setItem: async (k, v) => { raw[k] = v; },
  };
}

test('isQueueable / describeQueueable: only the v1 scope, with readable labels', () => {
  assert.equal(isQueueable('job.clockIn'), true);
  assert.equal(isQueueable('job.clockOut'), true);
  assert.equal(isQueueable('job.advance'), true);
  assert.equal(isQueueable('job.updateDetails'), true);
  assert.equal(isQueueable('invoice.refund'), false, 'money commands are never queued');
  assert.equal(isQueueable('photo.attach'), false, 'uploads are never queued (v1 scope)');

  assert.equal(describeQueueable('job.clockIn', {}), 'Clock in');
  assert.equal(describeQueueable('job.updateDetails', { patch: { checklistOps: [{ op: 'toggle' }] } }), 'Checklist update');
  assert.equal(describeQueueable('job.updateDetails', { patch: { notes: 'call ahead' } }), 'Job notes');
});

test('enqueue then flush: replays under the SAME idempotency key, removes on success', async () => {
  const store = new OfflineQueueStore(memStorage());
  await store.enqueue('idem-1', 'job.clockIn', { jobId: 'j1' }, 'Clock in');
  assert.equal((await store.list()).length, 1);

  const calls: { name: string; input: unknown; idemKey: string }[] = [];
  const outcome = await store.flush(async (name, input, idemKey) => {
    calls.push({ name, input, idemKey });
    return { ok: true };
  });

  assert.equal(outcome.synced, 1);
  assert.equal(outcome.failed.length, 0);
  assert.equal(calls[0].idemKey, 'idem-1', 'replay reuses the original key, never mints a new one');
  assert.equal((await store.list()).length, 0, 'synced entries are removed');
});

test('flush stops at the first network failure, in order, leaving the rest queued', async () => {
  const store = new OfflineQueueStore(memStorage());
  await store.enqueue('a', 'job.advance', { jobId: 'j1' }, 'Job status update');
  await store.enqueue('b', 'job.clockOut', { jobId: 'j1' }, 'Clock out');
  await store.enqueue('c', 'job.clockIn', { jobId: 'j2' }, 'Clock in');

  const attempted: string[] = [];
  const outcome = await store.flush(async (name, input, idemKey) => {
    attempted.push(idemKey);
    if (idemKey === 'b') throw new FieldOSError('network', 0, 'offline');
    return {};
  });

  assert.equal(outcome.synced, 1, 'only "a" landed');
  assert.deepEqual(attempted, ['a', 'b'], '"c" was never even attempted once "b" looked offline');
  const remaining = await store.list();
  assert.deepEqual(remaining.map((q) => q.id), ['b', 'c'], 'both undelivered entries stay queued, in order');
});

test('flush drops a real refusal (not a network error) and keeps going', async () => {
  const store = new OfflineQueueStore(memStorage());
  await store.enqueue('a', 'job.advance', { jobId: 'j1' }, 'Job status update');
  await store.enqueue('b', 'job.clockOut', { jobId: 'j1' }, 'Clock out');

  const outcome = await store.flush(async (name, input, idemKey) => {
    if (idemKey === 'a') throw new FieldOSError('lead_only', 403, 'only the crew lead can close this job');
    return {};
  });

  assert.equal(outcome.synced, 1, '"b" still landed even though "a" failed for real');
  assert.equal(outcome.failed.length, 1);
  assert.match(outcome.failed[0].message, /crew lead/);
  assert.equal((await store.list()).length, 0, 'the refused entry is dropped, not retried forever');
});

test('a double-tap that races the same failed request enqueues once, not twice', async () => {
  const store = new OfflineQueueStore(memStorage());
  await store.enqueue('idem-x', 'job.clockIn', { jobId: 'j1' }, 'Clock in');
  await store.enqueue('idem-x', 'job.clockIn', { jobId: 'j1' }, 'Clock in');
  assert.equal((await store.list()).length, 1);
});

test('a concurrent flush call is a no-op rather than racing the first one', async () => {
  const store = new OfflineQueueStore(memStorage());
  await store.enqueue('a', 'job.clockIn', { jobId: 'j1' }, 'Clock in');

  let resolveFirst!: () => void;
  const first = store.flush(() => new Promise((resolve) => { resolveFirst = () => resolve({}); }));
  const second = await store.flush(async () => ({}));
  assert.deepEqual(second, { synced: 0, failed: [] }, 'flush already running — this call does nothing');
  resolveFirst();
  const firstOutcome = await first;
  assert.equal(firstOutcome.synced, 1);
});
