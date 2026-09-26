/**
 * O13 on the real schema: detectStaleQuotes → outbox → toDomainEvent → quoteFollowup policy →
 * executor. Fires at day N (not N-1), never twice for the same quote, goes quiet on a customer
 * reply / approve / decline / expire, and the executor re-checks at send time.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { detectStaleQuotes } from '../functions/_shared/detectors.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';
import { executeAction } from '../functions/_shared/commands/proposals.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };
const outbox = async () => (await db.query<{ id: string }>(`select id from domain_event_outbox where type = 'estimate.stale' order by id`)).rows.map((r) => r.id);

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values
      ('c-quiet', '${T}', 'Pallavi Singhal', '+12125550001'),
      ('c-reply', '${T}', 'Rosa Diaz', '+12125550002'),
      ('c-nophone', '${T}', 'No Phone', '');
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status, sent_at) values
      ('e-quiet',    '${T}', 'c-quiet',   'Furnace replacement', 'HVAC', '[]', 489000, 'sent',     '2026-09-20T15:00:00Z'),
      ('e-young',    '${T}', 'c-quiet',   'Duct clean',          'HVAC', '[]',  42000, 'sent',     '2026-09-22T15:00:00Z'),
      ('e-replied',  '${T}', 'c-reply',   'AC tune-up',          'HVAC', '[]',  18000, 'sent',     '2026-09-20T15:00:00Z'),
      ('e-approved', '${T}', 'c-quiet',   'Thermostat',          'HVAC', '[]',  25000, 'approved', '2026-09-10T15:00:00Z'),
      ('e-declined', '${T}', 'c-quiet',   'Humidifier',          'HVAC', '[]',  61000, 'declined', '2026-09-10T15:00:00Z'),
      ('e-expired',  '${T}', 'c-quiet',   'Old quote',           'HVAC', '[]',  10000, 'expired',  '2026-08-01T15:00:00Z'),
      ('e-nophone',  '${T}', 'c-nophone', 'Water heater',        'Plumbing', '[]', 135500, 'sent', '2026-09-20T15:00:00Z');
    insert into message (tenant_id, id, customer_id, direction, channel, body, created_at) values
      ('${T}', 'm-before', 'c-quiet', 'in', 'sms', 'hi (before the quote)', '2026-09-19T10:00:00Z'),
      ('${T}', 'm-after',  'c-reply', 'in', 'sms', 'can you do Friday?',     '2026-09-21T10:00:00Z');
  `);
});
after(async () => { await db.close(); });

test('fires at day N (3), not N-1; only quiet sent quotes', async () => {
  await detectStaleQuotes(q, '2026-09-22');          // e-quiet is 2 days old
  assert.deepEqual(await outbox(), []);
  const r = await detectStaleQuotes(q, '2026-09-23'); // 3 days
  assert.deepEqual(await outbox(), ['qfu:e-nophone:2026-09-20', 'qfu:e-quiet:2026-09-20'], 'a message from BEFORE the quote does not count as a reply');
  assert.equal(r.emitted, 2);
});

test('never twice: same day, next day, next week', async () => {
  await detectStaleQuotes(q, '2026-09-23');
  await detectStaleQuotes(q, '2026-09-24');
  await detectStaleQuotes(q, '2026-09-30');
  // e-young turns 3 on the 25th and fires once then; nothing else repeats
  assert.deepEqual(await outbox(), ['qfu:e-nophone:2026-09-20', 'qfu:e-quiet:2026-09-20', 'qfu:e-young:2026-09-22']);
});

test('mapper + policy: a drafted nudge for e-quiet; the owner gets a call note for no-phone', async () => {
  const { rows } = await db.query<OutboxRow>(`select id, tenant_id, type, payload, created_at::text as created_at from domain_event_outbox where id in ('qfu:e-quiet:2026-09-20', 'qfu:e-nophone:2026-09-20') order by id`);
  const [nophone, quiet] = await Promise.all(rows.map((r) => toDomainEvent(q, T, r)));
  assert.ok(quiet && quiet.type === 'estimate.stale');
  assert.equal(quiet.customerName, 'Pallavi Singhal');
  assert.equal(quiet.businessName, 'Acme HVAC');
  const [p] = decide(quiet, { now: '2026-09-23T12:00:00Z' });
  assert.equal(p.action.kind, 'send_quote_followup');
  assert.equal(p.trust, 'draft');
  const [n] = decide(nophone!, { now: '2026-09-23T12:00:00Z' });
  assert.equal(n.action.kind, 'notify_owner');
});

test('quiet at drain time: a quote approved (or replied to) after the event maps to nothing', async () => {
  await db.exec(`update estimate set status = 'approved' where id = 'e-young'`);
  const { rows } = await db.query<OutboxRow>(`select id, tenant_id, type, payload, created_at::text as created_at from domain_event_outbox where id = 'qfu:e-young:2026-09-22'`);
  assert.equal(await toDomainEvent(q, T, rows[0]), null);
});

test('executor: sends with a fresh quote link; refuses once the customer answered', async () => {
  const rails = mockMessaging({ shareSecret: 'sec', shareBaseUrl: 'https://app.test/s/' });
  const ctx: CommandCtx = { db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => '2026-09-23T12:00:00Z', rails };
  const text = 'Hi Pallavi — checking in on "Furnace replacement". Approve here: {link}';
  const out = await executeAction(ctx, { kind: 'send_quote_followup', estimateId: 'e-quiet', phone: '+12125550001', text });
  assert.match(out.summary, /Quote follow-up texted/);
  const sent = rails.sent.at(-1)!;
  assert.equal(sent.to, '+12125550001');
  assert.match(sent.body, /https:\/\/app\.test\/s\/\S+/);
  assert.ok(!sent.body.includes('{link}'));

  await db.exec(`insert into message (tenant_id, id, customer_id, direction, channel, body, created_at) values ('${T}', 'm-late', 'c-quiet', 'in', 'sms', 'yes please!', '2026-09-23T13:00:00Z')`);
  await assert.rejects(
    executeAction(ctx, { kind: 'send_quote_followup', estimateId: 'e-quiet', phone: '+12125550001', text }),
    (e: Error) => e instanceof CommandError && e.code === 'no_longer_needed',
  );
  await assert.rejects(
    executeAction(ctx, { kind: 'send_quote_followup', estimateId: 'e-approved', phone: '+12125550001', text }),
    (e: Error) => e instanceof CommandError && e.code === 'no_longer_needed',
  );
});

test('the trust dial knows the new kind (0027) and still only tightens', async () => {
  await db.exec(`update tenant set trust_overrides = '{"send_quote_followup":"human"}' where id = '${T}'`);
  await assert.rejects(db.exec(`update tenant set trust_overrides = '{"send_quote_followup":"draft"}' where id = '${T}'`), /only tighten/);
});
