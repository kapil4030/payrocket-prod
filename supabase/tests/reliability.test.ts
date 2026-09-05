/**
 * Reliability (migration 0007) against the REAL schema on PGlite:
 * 1 · exact-once commands — a duplicate Idempotency-Key replays the committed
 *     result instead of executing twice, and a key can't be reused for a
 *     different command;
 * 2 · loud failures — a failed auto proposal queues a pending notify_owner
 *     so partner-side errors (Twilio, Stripe, email) never pass silently;
 * 3 · payment.failed — a rail failure flips the payment row AND emits the
 *     event; the policy drafts the customer's retry text.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createLead } from '../functions/_shared/commands/leads.ts';
import { claimIdempotencyKey, isUniqueViolation, readIdempotentReplay, storeIdempotentResult } from '../functions/_shared/commands/idempotency.ts';
import { recordProposalFailure } from '../functions/_shared/commands/proposals.ts';
import { markPaymentFailed } from '../functions/_shared/rail-events.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const CUST = newId();
const NOW = '2026-09-05T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW });

/** The wrapper's exact-once flow, as commands/index.ts runs it. */
async function runOnce<T>(key: string, command: string, fn: (q: Q) => Promise<T>): Promise<{ result: unknown; replayed: boolean }> {
  try {
    const result = await inTx(async (q) => {
      await claimIdempotencyKey(q, T, key, command);
      const r = await fn(q);
      await storeIdempotentResult(q, T, key, r ?? null);
      return r;
    });
    return { result, replayed: false };
  } catch (e) {
    if (isUniqueViolation(e)) {
      const replay = await inTx((q) => readIdempotentReplay(q, T, key, command));
      if (replay) return { result: replay.result, replayed: true };
    }
    throw e;
  }
}

test('exact-once: the same key replays the committed result — one lead, not two', async () => {
  const key = newId();
  const make = (q: Q) => createLead(ctx(q), { source: 'text', name: 'Rita Ortiz', phone: '+15550401', trade: 'HVAC', message: 'no heat' });

  const first = await runOnce(key, 'lead.create', make);
  assert.equal(first.replayed, false);
  const second = await runOnce(key, 'lead.create', make);
  assert.equal(second.replayed, true);
  assert.equal((second.result as { id: string }).id, (first.result as { id: string }).id, 'the replay returns the original row');

  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from lead where tenant_id = '${T}' and name = 'Rita Ortiz'`);
  assert.equal(rows[0].n, 1, 'the duplicate executed nothing');
});

test('exact-once: a failed command stores nothing — the retry really retries', async () => {
  const key = newId();
  await assert.rejects(
    runOnce(key, 'lead.create', (q) => createLead(ctx(q), { source: 'text', name: '', trade: 'HVAC' } as never)),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'invalid_lead',
  );
  // The whole transaction rolled back, key row included — a corrected retry works.
  const ok = await runOnce(key, 'lead.create', (q) => createLead(ctx(q), { source: 'text', name: 'Rita Ortiz II', phone: '+15550402', trade: 'HVAC' }));
  assert.equal(ok.replayed, false);
});

test('exact-once: reusing a key for a DIFFERENT command is refused', async () => {
  const key = newId();
  await runOnce(key, 'lead.create', (q) => createLead(ctx(q), { source: 'text', name: 'Kay Woo', phone: '+15550403', trade: 'HVAC' }));
  await assert.rejects(
    runOnce(key, 'customer.create', async () => ({})),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'idempotency_key_reused',
  );
});

test('loud failures: a failed auto proposal queues a pending heads-up for a person', async () => {
  const pid = newId();
  const event = { type: 'share.created', at: NOW };
  const action = { kind: 'send_share_link', shareKind: 'invoice', id: 'inv-9', code: 'c0de', phone: '+15550100', text: 'link: {link}' };
  await db.exec(`insert into proposal (id, tenant_id, event, action, trust, rationale, status)
                 values ('${pid}', '${T}', '${JSON.stringify(event)}', '${JSON.stringify(action)}', 'auto', 'texts itself', 'pending')`);

  await inTx((q) => recordProposalFailure(q, T, { id: pid, event: event as never, action: action as never }, 'twilio refused (429): rate limited'));

  const { rows: failed } = await db.query<{ status: string }>(`select status from proposal where id = '${pid}'`);
  assert.equal(failed[0].status, 'failed');
  const { rows: notices } = await db.query<{ action: { title?: string; body?: string }; trust: string; status: string }>(
    `select action, trust, status from proposal where tenant_id = '${T}' and action ->> 'kind' = 'notify_owner' and status = 'pending'`,
  );
  assert.equal(notices.length, 1, 'exactly one heads-up queued');
  assert.equal(notices[0].trust, 'human');
  assert.match(String(notices[0].action.body), /twilio refused/);
  assert.match(String(notices[0].action.body), /Nothing was done/);
});

test('payment.failed: the rail flip emits the event; the policy drafts the retry text', async () => {
  const invId = newId();
  const payId = newId();
  await db.exec(`
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, issued_on, due_on)
      values ('${invId}', '${T}', '${CUST}', 'Furnace repair', '[]', 31500, 'sent', '2026-09-01', '2026-09-15');
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified)
      values ('${payId}', '${T}', '${invId}', '${CUST}', 'card', 31500, 'pending', 'stripe', 'pi_test_1', true);
  `);

  const info = await inTx((q) => markPaymentFailed(q, 'stripe', 'pi_test_1', 'Your card was declined.'));
  assert.ok(info);
  assert.equal(info.invoiceId, invId);

  // Replay (Stripe retries webhooks): the payment is no longer pending → no second event.
  const again = await inTx((q) => markPaymentFailed(q, 'stripe', 'pi_test_1', 'Your card was declined.'));
  assert.equal(again, null);
  const { rows: outbox } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'payment.failed'`,
  );
  assert.equal(outbox.length, 1, 'one event per failure, replays inert');

  const ev = await toDomainEvent(db as unknown as Q, T, outbox[0]);
  assert.ok(ev && ev.type === 'payment.failed');
  assert.equal(ev.amount, 315);
  const ps = decide(ev, { now: NOW });
  const draft = ps.find((p) => p.action.kind === 'send_reminder');
  assert.ok(draft, 'a retry text is drafted');
  assert.equal(draft.trust, 'draft', 'money-failed messages are never auto-sent');
  assert.match((draft.action as { text: string }).text, /didn't go through/);
  assert.match((draft.action as { text: string }).text, /not charged/);
});
