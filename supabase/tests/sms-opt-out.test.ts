/**
 * STOP means stop (0018, docs/17 #6 / docs/18 #8): the inbound door records
 * carrier keywords as bookkeeping (no lead, no thread row), every
 * customer-facing send checks the table first, START restores texting, and
 * staff pings are exempt.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { handleInboundSms } from '../functions/_shared/inbound-sms.ts';
import { sendMessage } from '../functions/_shared/commands/messages.ts';
import { classifySmsKeyword, isOptedOut } from '../functions/_shared/optout.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const NOW = '2026-09-01T12:00:00Z';
const DANA = '+12125550001';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: 's', shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '${DANA}');
  `);
});
after(async () => { await db.close(); });

test('keyword classification: whole-word only — a sentence is a message', () => {
  assert.equal(classifySmsKeyword(' STOP '), 'stop');
  assert.equal(classifySmsKeyword('Unsubscribe'), 'stop');
  assert.equal(classifySmsKeyword('START'), 'start');
  assert.equal(classifySmsKeyword('help'), 'help');
  assert.equal(classifySmsKeyword('please stop by tomorrow'), null);
  assert.equal(classifySmsKeyword('can you help me with my furnace'), null);
});

test('STOP: bookkeeping only — no lead, no thread row; later sends refuse; START restores', async () => {
  const out = await inTx((q) => handleInboundSms(q, T, { from: DANA, body: 'STOP' }, () => NOW, rails));
  assert.equal(out.keyword, 'stop');
  assert.equal(out.leadId, undefined);
  assert.equal(out.messageId, undefined);
  assert.equal(await inTx((q) => isOptedOut(q, T, DANA)), true);
  const msgs = await db.query(`select id from message where tenant_id = '${T}'`);
  assert.equal(msgs.rows.length, 0, 'STOP never lands in the thread');

  // The office's deliberate send refuses visibly, and the row rolls back.
  await assert.rejects(
    inTx((q) => sendMessage(ctx(q), { customerId: 'cust-1', body: 'One more thing…' })),
    (e: Error) => (e as CommandError).code === 'opted_out',
  );
  assert.equal((await db.query(`select id from message where tenant_id = '${T}'`)).rows.length, 0);
  assert.equal(rails.sent.filter((m) => m.to === DANA).length, 0, 'nothing was texted');

  // START clears the block; a normal reply from Dana threads again and the
  // office can text back.
  const back = await inTx((q) => handleInboundSms(q, T, { from: DANA, body: 'START' }, () => NOW, rails));
  assert.equal(back.keyword, 'start');
  assert.equal(await inTx((q) => isOptedOut(q, T, DANA)), false);
  const sent = await inTx((q) => sendMessage(ctx(q), { customerId: 'cust-1', body: 'Welcome back!' }));
  assert.ok(sent.id);
  assert.equal(rails.sent.filter((m) => m.to === DANA).length, 1);
});

test('HELP: no lead born, nothing stored — the carrier auto-reply handles it', async () => {
  const out = await inTx((q) => handleInboundSms(q, T, { from: '+15125559999', body: 'HELP' }, () => NOW, rails));
  assert.equal(out.keyword, 'help');
  const leads = await db.query(`select id from lead where tenant_id = '${T}'`);
  assert.equal(leads.rows.length, 0);
});
