/**
 * Evening digest (docs/19 #13): one summary event per tenant per day, and the
 * full chain — detector's outbox row → the mapper → the policy → an 'auto'
 * notify_owner proposal, same shape proven for the other detectors in
 * detectors.test.ts. A separate file/fixture on purpose: this detector reads
 * across activity_log + the ledger + estimate + proposal in one sweep, and
 * that's easiest to set up cleanly on its own rather than layered onto the
 * shared overdue/expiry fixture.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { detectEveningDigest } from '../functions/_shared/detectors.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TODAY = '2026-09-25';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

async function completeJobOn(day: string) {
  const id = newId();
  await db.query(
    `insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, created_at)
     values ($1, $2, $3, 'owner', 'job_completed', 'job', $1, 'x', $4::timestamptz)`,
    [id, T, OWNER, `${day}T15:00:00Z`],
  );
}

async function settleOn(day: string, cents: number) {
  // Both inserts MUST share one transaction: the "needs at least two
  // postings" constraint trigger is deferred to commit, and two separate
  // top-level db.query() calls each commit on their own in PGlite, so the
  // event row alone would trip it before the postings ever land.
  const ev = newId(); const p0 = newId(); const p1 = newId();
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into ledger_event (id, tenant_id, idempotency_key, kind, at, amount_cents, method, memo, refs)
         values ($1, $2, $1, 'payment_received', $3::timestamptz, $4, 'cash', 'test', '{}'::jsonb)`,
      [ev, T, `${day}T12:00:00Z`, cents],
    );
    await tx.query(
      `insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
         ($1, $3, $2, 0, 'business:cash', $4), ($5, $3, $2, 1, 'business:receivables', $6)`,
      [p0, ev, T, cents, p1, -cents],
    );
  });
}

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status) values
      ('est-sent-1', '${T}', 'cust-1', 'Water heater', 'plumbing', '[]', 135500, 'sent'),
      ('est-sent-2', '${T}', 'cust-1', 'Duct clean', 'hvac', '[]', 42000, 'sent'),
      ('est-draft',  '${T}', 'cust-1', 'Attic fan', 'hvac', '[]', 30000, 'draft');
    insert into proposal (id, tenant_id, event, action, trust, rationale, status) values
      ('${newId()}', '${T}', '{"type":"invoice.overdue"}', '{"kind":"notify_owner","title":"x","body":"y"}', 'human', 'r', 'pending');
  `);
  await completeJobOn(TODAY);
  await completeJobOn(TODAY);
  await settleOn(TODAY, 45_000);
});
after(async () => { await db.close(); });

test('one digest row per tenant per day, with the right numbers, and idempotent', async () => {
  const first = await detectEveningDigest(q, TODAY);
  assert.equal(first.emitted, 1);

  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where id = 'digest:${T}:${TODAY}'`,
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].payload, { date: TODAY, jobsCompleted: 2, collectedCents: 45_000, quotesOut: 2, needsAttention: 1 });

  // Same day again: no duplicate (deterministic id).
  const again = await detectEveningDigest(q, TODAY);
  assert.equal(again.emitted, 0);
});

test('chain: outbox row → mapper → an auto notify_owner proposal, phrased for a person', async () => {
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where id = 'digest:${T}:${TODAY}'`,
  );
  const ev = await toDomainEvent(q, T, rows[0]);
  assert.ok(ev && ev.type === 'digest.evening');
  assert.equal(ev.jobsCompleted, 2);
  assert.equal(ev.collected, 450); // cents → dollars, same convention as every other money field here
  assert.equal(ev.quotesOut, 2);
  assert.equal(ev.needsAttention, 1);

  const [p] = decide(ev, { now: `${TODAY}T20:00:00Z` });
  assert.equal(p.trust, 'auto');
  assert.equal(p.action.kind, 'notify_owner');
  if (p.action.kind === 'notify_owner') {
    assert.equal(p.action.title, 'Today: 2 jobs done, $450.00 collected, 2 quotes out, 1 thing needs you');
  }
});

test('a tenant with nothing going on still gets a (quiet) digest', async () => {
  const quietTenant = newId();
  await db.exec(`insert into tenant (id, name, slug) values ('${quietTenant}', 'Quiet Co', 'quiet-co');`);
  await detectEveningDigest(q, TODAY);
  const { rows } = await db.query<{ payload: Record<string, unknown> }>(
    `select payload from domain_event_outbox where id = 'digest:${quietTenant}:${TODAY}'`,
  );
  assert.deepEqual(rows[0].payload, { date: TODAY, jobsCompleted: 0, collectedCents: 0, quotesOut: 0, needsAttention: 0 });
});
