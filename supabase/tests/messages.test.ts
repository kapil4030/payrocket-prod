/**
 * Two-way messaging (0011) on the real schema: office ↔ customer threads are
 * SMS-backed both ways; office ↔ tech threads are in-app; a technician stays
 * inside their own thread; unread is counted from the reader's seat; and the
 * agent's reply_customer executor writes the row it texts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { listMessages, markThreadRead, sendMessage } from '../functions/_shared/commands/messages.ts';
import { executeAction } from '../functions/_shared/commands/proposals.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging();
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}',  '${T}', 'technician', 'Marco', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('cust-dana', '${T}', 'Dana Fox', '+12125550001');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const as = (q: Q, actorId: string, actorRole: CommandCtx['actorRole']): CommandCtx =>
  ({ db: q, tenantId: T, actorId, actorRole, now: () => NOW, rails });

test('office texts a customer: SMS goes out and the row lands in the thread', async () => {
  const row = await inTx((q) => sendMessage(as(q, OWNER, 'owner'), { customerId: 'cust-dana', body: 'On our way!' }));
  assert.equal(row.direction, 'out');
  assert.equal(row.channel, 'sms');
  const sms = rails.sent.find((m) => m.to === '+12125550001');
  assert.ok(sms && /On our way/.test(sms.body), 'customer got the SMS');

  // Blank bodies and unknown customers refuse.
  await assert.rejects(inTx((q) => sendMessage(as(q, OWNER, 'owner'), { customerId: 'cust-dana', body: '  ' })),
    (e: Error) => (e as CommandError).code === 'invalid_message');
  await assert.rejects(inTx((q) => sendMessage(as(q, OWNER, 'owner'), { customerId: newId(), body: 'hi' })),
    (e: Error) => (e as CommandError).code === 'not_found');
});

test('tech thread: both seats write, no SMS, and a tech cannot leave their thread', async () => {
  await inTx((q) => sendMessage(as(q, OWNER, 'owner'), { techUserId: TECH, body: 'Take the Fox job?' }));
  const reply = await inTx((q) => sendMessage(as(q, TECH, 'technician'), { techUserId: TECH, body: 'On it.' }));
  assert.equal(reply.direction, 'in', "the tech's message arrives AT the office");
  assert.equal(reply.channel, 'app');
  assert.equal(rails.sent.filter((m) => m.to === '+15550002').length, 0, 'tech threads never SMS');

  await assert.rejects(inTx((q) => sendMessage(as(q, TECH, 'technician'), { customerId: 'cust-dana', body: 'hey' })),
    (e: Error) => (e as CommandError).code === 'forbidden');
  await assert.rejects(inTx((q) => sendMessage(as(q, TECH, 'technician'), { techUserId: OWNER, body: 'hey' })),
    (e: Error) => (e as CommandError).code === 'forbidden');

  const thread = await inTx((q) => listMessages(as(q, TECH, 'technician'), { techUserId: TECH }));
  assert.deepEqual(thread.map((m) => m.body), ['Take the Fox job?', 'On it.']);
});

test('unread is counted from the reader\'s seat', async () => {
  // The office's unread on the tech thread is the tech's 'in' row.
  const staff = await inTx((q) => markThreadRead(as(q, OWNER, 'owner'), { techUserId: TECH }));
  assert.equal(staff.marked, 1);
  // The tech's unread is the office's 'out' row.
  const tech = await inTx((q) => markThreadRead(as(q, TECH, 'technician'), { techUserId: TECH }));
  assert.equal(tech.marked, 1);
  // Nothing left unread on that thread.
  const again = await inTx((q) => markThreadRead(as(q, OWNER, 'owner'), { techUserId: TECH }));
  assert.equal(again.marked, 0);
});

test('reply_customer executor: writes the outbound row, then sends it', async () => {
  const before_ = rails.sent.length;
  const { summary } = await inTx((q) => executeAction(as(q, OWNER, 'owner'),
    { kind: 'reply_customer', threadId: 'cust-dana', text: 'Your balance is $0 — all paid up.' }));
  assert.match(summary, /Replied/);
  assert.equal(rails.sent.length, before_ + 1);

  const { rows } = await db.query<{ direction: string; sender_id: string; body: string }>(
    `select direction, sender_id, body from message
     where tenant_id = '${T}' and customer_id = 'cust-dana' order by created_at desc, id desc limit 1`,
  );
  assert.equal(rows[0].direction, 'out');
  assert.equal(rows[0].sender_id, '', 'the assistant, not a person');
  assert.match(rows[0].body, /all paid up/);

  await assert.rejects(inTx((q) => executeAction(as(q, OWNER, 'owner'),
    { kind: 'reply_customer', threadId: newId(), text: 'hi' })),
    (e: Error) => (e as CommandError).code === 'not_found');
});
