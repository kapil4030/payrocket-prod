/**
 * The ops snapshot (platform health) over the real schema: quiet system is
 * `ok`; a stuck outbox drain and a burst of failed automated actions flip it
 * to `degraded` with named problems.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { Q } from '../functions/_shared/commands/context.ts';
import { computeOpsSnapshot, DRAIN_LAG_DEGRADED_SECONDS, FAILED_PROPOSALS_DEGRADED } from '../functions/_shared/ops.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const NOW = '2026-09-05T12:00:00Z';

let db: PGlite;
const q = (): Q => db as unknown as Q;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme')`);
});
after(async () => { await db.close(); });

test('a quiet system reports ok with zeroed counters', async () => {
  const s = await computeOpsSnapshot(q(), NOW);
  assert.equal(s.status, 'ok');
  assert.deepEqual(s.problems, []);
  assert.equal(s.outbox.unpublished, 0);
  assert.equal(s.outbox.oldestWaitSeconds, null);
  assert.equal(s.proposals.failed24h, 0);
  assert.equal(s.payments.failed24h, 0);
});

test('a stuck drain degrades: the oldest unpublished event has waited too long', async () => {
  const stuckAt = new Date(new Date(NOW).getTime() - (DRAIN_LAG_DEGRADED_SECONDS + 60) * 1000).toISOString();
  await db.exec(`insert into domain_event_outbox (id, tenant_id, type, payload, created_at)
                 values ('${newId()}', '${T}', 'lead.created', '{}', '${stuckAt}')`);
  const s = await computeOpsSnapshot(q(), NOW);
  assert.equal(s.status, 'degraded');
  assert.equal(s.outbox.unpublished, 1);
  assert.ok((s.outbox.oldestWaitSeconds ?? 0) > DRAIN_LAG_DEGRADED_SECONDS);
  assert.match(s.problems.join(' '), /drain is stuck/);

  // Drained → healthy again.
  await db.exec(`update domain_event_outbox set published_at = now()`);
  const healed = await computeOpsSnapshot(q(), NOW);
  assert.equal(healed.status, 'ok');
});

test('a burst of failed automated actions degrades and is counted', async () => {
  for (let i = 0; i <= FAILED_PROPOSALS_DEGRADED; i++) {
    await db.exec(`insert into proposal (id, tenant_id, event, action, trust, rationale, status, created_at)
                   values ('${newId()}', '${T}', '{}', '{"kind":"send_share_link"}', 'auto', 'x', 'failed', '${NOW}')`);
  }
  const s = await computeOpsSnapshot(q(), NOW);
  assert.equal(s.status, 'degraded');
  assert.equal(s.proposals.failed24h, FAILED_PROPOSALS_DEGRADED + 1);
  assert.match(s.problems.join(' '), /check the partner rails/);

  // Old failures age out of the 24h window — yesterday's incident doesn't page forever.
  await db.exec(`update proposal set created_at = '${NOW}'::timestamptz - interval '25 hours'`);
  const later = await computeOpsSnapshot(q(), NOW);
  assert.equal(later.proposals.failed24h, 0);
  assert.equal(later.status, 'ok');
});

test('platform metrics: cross-tenant counts an operator can chart', async () => {
  const { computePlatformMetrics } = await import('../functions/_shared/ops.ts');
  const m = await computePlatformMetrics({ query: (t: string, p?: unknown[]) => db.query(t, p) } as unknown as Q, new Date().toISOString());
  assert.ok(m.tenants.total >= 1, 'sees the seeded tenant');
  assert.equal(typeof m.users.total, 'number');
  assert.equal(typeof m.money.gpvAllTimeCents, 'number');
  assert.equal(typeof m.money.outstandingCents, 'number');
  assert.ok(m.agent.pending >= 0);
});

test('tenant rows: the console book-of-business table', async () => {
  const { computeTenantRows } = await import('../functions/_shared/ops.ts');
  const rows = await computeTenantRows({ query: (t: string, p?: unknown[]) => db.query(t, p) } as unknown as Q);
  const acme = rows.find((r) => r.slug === 'acme');
  assert.ok(acme, 'seeded tenant listed');
  assert.equal(typeof acme!.gpvCents, 'number');
  assert.equal(typeof acme!.openJobs, 'number');
});

test('near-duplicate names are flagged toward the older tenant (docs/18 #9)', async () => {
  const { computeTenantRows } = await import('../functions/_shared/ops.ts');
  await db.exec(`
    insert into tenant (id, name, slug, created_at) values
      ('t-dupe-1', 'ACME  HVAC!', 'acme-hvac-2', now() + interval '1 hour'),
      ('t-honest', 'Bluebird Plumbing', 'bluebird-plumbing', now() + interval '1 hour');
  `);
  const rows = await computeTenantRows({ query: (t: string, p?: unknown[]) => db.query(t, p) } as unknown as Q);
  const dupe = rows.find((r) => r.id === 't-dupe-1');
  const honest = rows.find((r) => r.id === 't-honest');
  // 'ACME  HVAC!' normalizes to the seeded 'Acme HVAC' (slug 'acme').
  assert.equal(dupe!.similarTo?.slug, 'acme', 'same normalized name points at the original');
  assert.equal(honest!.similarTo, null, 'a unique name carries no flag');
});
