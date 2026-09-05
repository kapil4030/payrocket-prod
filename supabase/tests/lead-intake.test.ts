/** Website form → lead on the real schema: a request becomes a lead through
 * the real command (activity + outbox → the agent notifies the owner); a
 * repeat request from the same number joins the open lead — even one that
 * started as a TEXT (channels converge on one card); known customers keep
 * their name; the honeypot drops bots silently; junk is refused. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { handleInboundSms } from '../functions/_shared/inbound-sms.ts';
import { handleWebLead } from '../functions/_shared/lead-intake.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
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
