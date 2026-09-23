/** Website form → lead on the real schema: a request becomes a lead through
 * the real command (activity + outbox → the agent notifies the owner); a
 * repeat request from the same number joins the open lead — even one that
 * started as a TEXT (channels converge on one card); known customers keep
 * their name; the honeypot drops bots silently; junk is refused. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { handleInboundSms } from '../functions/_shared/inbound-sms.ts';
import { handleWebLead } from '../functions/_shared/lead-intake.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Bansal HVAC', 'bansal');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-linda', '${T}', 'Linda Harper', '+15122201145');
  `);
});
after(async () => { await db.close(); });

test('a stranger submits the form: website lead created, agent notified through the pipeline', async () => {
  const out = await inTx((q2) =>
    handleWebLead(q2, T, {
      name: 'Jane Smith', phone: '(512) 555-0300', trade: 'HVAC',
      address: '123 Main St, Austin, TX', message: 'AC blowing warm air',
    }),
  );
  assert.equal(out.appended, false);

  const { rows: leads } = await db.query<{ name: string; source: string; message: string; trade: string }>(
    `select name, source, message, trade from lead where id = '${out.leadId}'`,
  );
  assert.equal(leads[0].source, 'website');
  assert.equal(leads[0].name, 'Jane Smith');
  assert.equal(leads[0].trade, 'HVAC');
  assert.ok(leads[0].message.includes('Address: 123 Main St'));

  const { rows: obx } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'lead.created'`,
  );
  assert.equal(obx.length, 1);
  const ev = await toDomainEvent(q, T, obx[0]);
  assert.ok(ev && ev.type === 'lead.created');
  const [p] = decide(ev, { now: new Date().toISOString() });
  assert.equal(p.action.kind, 'notify_owner');
});

test('same number again while open: appends to the one card — no duplicate lead', async () => {
  const out = await inTx((q2) => handleWebLead(q2, T, { phone: '512-555-0300', message: 'Also the thermostat screen is blank' }));
  assert.equal(out.appended, true);
  const { rows } = await db.query<{ n: string }>(`select count(*)::text as n from lead where tenant_id = '${T}'`);
  assert.equal(rows[0].n, '1');
});

test('channels converge: a TEXT first, then the form — one card, not two', async () => {
  await inTx((q2) => handleInboundSms(q2, T, { from: '+15125550400', body: 'water heater leaking' }));
  const out = await inTx((q2) => handleWebLead(q2, T, { name: 'Bob', phone: '+1 (512) 555-0400', message: 'submitted on your site too' }));
  assert.equal(out.appended, true);
});

test('a known customer keeps their name over what the form says', async () => {
  const out = await inTx((q2) => handleWebLead(q2, T, { name: 'L. Harper?', phone: '512 220 1145', message: 'furnace tune-up' }));
  const { rows } = await db.query<{ name: string }>(`select name from lead where id = '${out.leadId}'`);
  assert.equal(rows[0].name, 'Linda Harper');
});

test('honeypot filled: dropped silently, nothing written', async () => {
  const before2 = await db.query<{ n: string }>(`select count(*)::text as n from lead where tenant_id = '${T}'`);
  const out = await inTx((q2) => handleWebLead(q2, T, { name: 'Bot', phone: '999', message: 'spam', company: 'SpamCo' }));
  assert.equal(out.dropped, true);
  const after2 = await db.query<{ n: string }>(`select count(*)::text as n from lead where tenant_id = '${T}'`);
  assert.equal(before2.rows[0].n, after2.rows[0].n);
});

test('no way to reach the visitor back: refused with a human-readable reason', async () => {
  await assert.rejects(
    inTx((q2) => handleWebLead(q2, T, { name: 'Ghost', message: 'call me maybe' })),
    (e: unknown) => e instanceof CommandError && e.code === 'invalid_lead',
  );
});

test('email-only is enough — the shop can still reply', async () => {
  const out = await inTx((q2) => handleWebLead(q2, T, { email: 'jane@example.com', message: 'quote for a mini-split?' }));
  const { rows } = await db.query<{ name: string; email: string }>(`select name, email from lead where id = '${out.leadId}'`);
  assert.equal(rows[0].email, 'jane@example.com');
  assert.equal(rows[0].name, 'jane@example.com');
});

test('spam brake (docs/18 #7): the 31st new card in an hour is refused; appends still land', async () => {
  // Fill the hour's budget with distinct numbers (each makes a NEW card).
  // Some cards already exist from the tests above — top up to the cap.
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from lead where tenant_id = '${T}' and source in ('website','email') and created_at > now() - interval '1 hour'`);
  for (let i = (rows[0] as { n: number }).n; i < 30; i++) {
    await inTx((q2) => handleWebLead(q2, T, { name: `Caller ${i}`, phone: `+1512777${String(1000 + i)}`, message: 'help' }));
  }
  await assert.rejects(
    inTx((q2) => handleWebLead(q2, T, { name: 'One more', phone: '+15127779999', message: 'help' })),
    (e: Error) => (e as CommandError).code === 'rate_limited',
  );
  // A repeat from a number with an OPEN card appends — no new card, no refusal.
  // (Jane's card from the first test is still open.)
  const again = await inTx((q2) => handleWebLead(q2, T, { phone: '+15125550300', message: 'still waiting' }));
  assert.equal(again.appended, true);
});

test('append flood cannot balloon one card past the cap', async () => {
  const { rows } = await db.query<{ id: string; message: string }>(
    `select id, message from lead where tenant_id = '${T}' and right(regexp_replace(phone, '\\D', '', 'g'), 10) = '5125550300'`);
  const lead = rows[0] as { id: string };
  const big = 'x'.repeat(1900);
  for (let i = 0; i < 8; i++) {
    await inTx((q2) => handleWebLead(q2, T, { phone: '+15125550300', message: big }));
  }
  const after8 = await db.query<{ len: number }>(`select length(message)::int as len from lead where tenant_id = '${T}' and id = '${lead.id}'`);
  assert.ok((after8.rows[0] as { len: number }).len <= 8000, `card stopped at the cap (got ${(after8.rows[0] as { len: number }).len})`);
});
