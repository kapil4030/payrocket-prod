/**
 * Detectors on the real schema: time passes, invoices go overdue, estimates
 * expire — idempotently. Then the full chain: detector's outbox row → the
 * worker's mapper → the escalation policy proposes the right reminder.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { detectExpiredEstimates, detectOverdueInvoices } from '../functions/_shared/detectors.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const TODAY = '2026-09-02';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${newId()}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'James Brown', '+15550101');
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, issued_on, due_on) values
      ('inv-late',  '${T}', 'cust-1', 'Igniter swap', '[]', 31500, 'sent', '2026-08-10', '2026-08-24'),
      ('inv-ok',    '${T}', 'cust-1', 'Fan install',  '[]', 17500, 'sent', '2026-08-30', '2026-09-13'),
      ('inv-draft', '${T}', 'cust-1', 'Tune-up',      '[]', 14500, 'draft', null, null);
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status, sent_at) values
      ('est-stale', '${T}', 'cust-1', 'Water heater', 'Plumbing', '[]', 135500, 'sent', '2026-07-20'),
      ('est-fresh', '${T}', 'cust-1', 'Duct clean',   'HVAC',     '[]',  42000, 'sent', '2026-08-28'),
      ('est-draft', '${T}', 'cust-1', 'Attic fan',    'HVAC',     '[]',  30000, 'draft', null);
  `);
});
after(async () => { await db.close(); });

test('overdue: only past-due SENT invoices flip; one event per invoice per day', async () => {
  const first = await detectOverdueInvoices(q, TODAY);
  assert.equal(first.flipped, 1);
  assert.equal(first.emitted, 1);

  const { rows: st } = await db.query<{ id: string; status: string }>(
    `select id, status from invoice where tenant_id = '${T}' order by id`,
  );
  assert.deepEqual(st, [
    { id: 'inv-draft', status: 'draft' },
    { id: 'inv-late', status: 'overdue' },
    { id: 'inv-ok', status: 'sent' },
  ]);

  // Same day again: nothing new — deterministic id 'ovd:inv-late:<day>'.
  const again = await detectOverdueInvoices(q, TODAY);
  assert.equal(again.flipped, 0);
  assert.equal(again.emitted, 0);

  // Next day: the fact "still overdue" is stated once more.
  const nextDay = await detectOverdueInvoices(q, '2026-09-03');
  assert.equal(nextDay.emitted, 1);
});

test('overdue chain: outbox row → mapper → first reminder proposed automatically', async () => {
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where id = 'ovd:inv-late:${TODAY}'`,
  );
  const ev = await toDomainEvent(q, T, rows[0]);
  assert.ok(ev && ev.type === 'invoice.overdue');
  assert.equal(ev.amount, 315);
  assert.equal(ev.daysOverdue, 9);
  assert.equal(ev.remindersSent, 0);

  const ps = decide(ev, { now: `${TODAY}T09:00:00Z` });
  assert.equal(ps[0].action.kind, 'send_reminder');
  assert.equal(ps[0].trust, 'auto');
  assert.match((ps[0].action as { text: string }).text, /\$315\.00/);
});

test('overdue enrichment: an executed reminder shows up in the next day\'s event', async () => {
  await db.query(
    `insert into proposal (id, tenant_id, event, action, trust, rationale, status, executed_at)
     values ($1, $2, '{"type":"invoice.overdue"}',
             '{"kind":"send_reminder","invoiceId":"inv-late","channel":"email","text":"x"}',
             'auto', 'first reminder', 'executed', '2026-09-02T10:00:00Z')`,
    [newId(), T],
  );
  await detectOverdueInvoices(q, '2026-09-04');
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where id = 'ovd:inv-late:2026-09-04'`,
  );
  const ev = await toDomainEvent(q, T, rows[0]);
  assert.ok(ev && ev.type === 'invoice.overdue');
  assert.equal(ev.remindersSent, 1);
  assert.equal(ev.daysSinceLastReminder, 2);

  // Policy pacing: reminder 2 waits 3 days after reminder 1 — so today, silence.
  assert.equal(decide(ev, { now: '2026-09-04T09:00:00Z' }).length, 0);
});

test('estimates: only stale SENT quotes expire, and the sweep is idempotent', async () => {
  const first = await detectExpiredEstimates(q, TODAY);
  assert.equal(first.flipped, 1);
  const { rows } = await db.query<{ id: string; status: string }>(
    `select id, status from estimate where tenant_id = '${T}' order by id`,
  );
  assert.deepEqual(rows, [
    { id: 'est-draft', status: 'draft' },
    { id: 'est-fresh', status: 'sent' },
    { id: 'est-stale', status: 'expired' },
  ]);
  assert.equal((await detectExpiredEstimates(q, TODAY)).flipped, 0);
});
