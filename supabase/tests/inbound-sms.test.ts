/** Inbound SMS on the real schema: a stranger's text becomes a lead through
 * the real command (activity + outbox → the agent notifies the owner); a
 * follow-up text joins the open lead; a KNOWN customer's text lands in their
 * message thread (0011) and the agent triages it; the Twilio signature
 * scheme accepts genuine and refuses tampered. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { handleInboundSms, inboundAuthPolicy, resolveInboundTenant, twilioSignature, verifyTwilioSignature, verifyTwilioSignatureLenientScheme } from '../functions/_shared/inbound-sms.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

import { readdirSync } from 'node:fs';
const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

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

test('a stranger texts in: lead created, agent notified through the pipeline', async () => {
  const out = await db.transaction(async (tx) =>
    handleInboundSms(tx as unknown as Q, T, { from: '+15125550201', body: 'AC died, can someone come today?' }),
  );
  assert.equal(out.appended, false);

  const { rows: leads } = await db.query<{ name: string; source: string; status: string }>(
    `select name, source, status from lead where id = '${out.leadId}'`,
  );
  assert.equal(leads[0].source, 'text');
  assert.equal(leads[0].name, 'Text from (512) 555-0201');
  assert.equal(leads[0].status, 'new');

  const { rows: obx } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'lead.created'`,
  );
  assert.equal(obx.length, 1);
  const ev = await toDomainEvent(q, T, obx[0]);
  assert.ok(ev && ev.type === 'lead.created');
  const [p] = decide(ev, { now: new Date().toISOString() });
  assert.equal(p.action.kind, 'notify_owner');
});

test('a second text from the same number joins the open lead — one card, whole story', async () => {
  const again = await db.transaction(async (tx) =>
    handleInboundSms(tx as unknown as Q, T, { from: '+15125550201', body: 'Also the thermostat screen is blank.' }),
  );
  assert.equal(again.appended, true);
  const { rows } = await db.query<{ message: string }>(`select message from lead where id = '${again.leadId}'`);
  assert.match(rows[0].message, /AC died.*\n.*thermostat/s);
  const { rows: count } = await db.query<{ n: number }>(`select count(*)::int as n from lead where tenant_id = '${T}'`);
  assert.equal(count[0].n, 1, 'no duplicate lead');
});

test('a known customer texting in lands in their thread, and the agent triages it', async () => {
  const out = await db.transaction(async (tx) =>
    handleInboundSms(tx as unknown as Q, T, { from: '+15122201145', body: 'How much do I owe you?' }),
  );
  assert.ok(out.messageId, 'thread row, not a lead');
  assert.equal(out.leadId, undefined);

  const { rows } = await db.query<{ customer_id: string; direction: string; channel: string; body: string }>(
    `select customer_id, direction, channel, body from message where id = '${out.messageId}'`,
  );
  assert.equal(rows[0].customer_id, 'cust-linda');
  assert.equal(rows[0].direction, 'in');
  assert.equal(rows[0].channel, 'sms');

  // The outbox event enriches into the triage policy's input.
  const { rows: obx } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'message.received'`,
  );
  assert.equal(obx.length, 1);
  const ev = await toDomainEvent(q, T, obx[0]);
  assert.ok(ev && ev.type === 'message.received');
  assert.equal(ev.customerId, 'cust-linda');
  assert.match(ev.text, /owe/);
  const [p] = decide(ev, { now: new Date().toISOString() });
  assert.ok(p, 'triage produced a proposal');

  // No lead was created for a known customer.
  const { rows: leads } = await db.query<{ n: number }>(
    `select count(*)::int as n from lead where tenant_id = '${T}' and phone = '+15122201145'`,
  );
  assert.equal(leads[0].n, 0);
});

test('tenant routing: pinned env wins; a single tenant resolves; two tenants without a pin refuse', async () => {
  assert.equal(await resolveInboundTenant(q), T);
  assert.equal(await resolveInboundTenant(q, T), T);
  await assert.rejects(resolveInboundTenant(q, 'nope'), (e: unknown) => e instanceof CommandError && e.code === 'not_found');
  await db.query(`insert into tenant (id, name, slug) values ('${newId()}', 'Second Co', 'second')`);
  await assert.rejects(resolveInboundTenant(q), (e: unknown) => e instanceof CommandError && e.code === 'ambiguous_tenant');
});

test('Twilio signatures: genuine accepts; tampered body, wrong token, and reordered params behave', async () => {
  const url = 'https://example.supabase.co/functions/v1/inbound-sms';
  const params = { From: '+15125550201', To: '+15125559999', Body: 'AC died' };
  const sig = await twilioSignature('auth-token', url, params);

  assert.equal(await verifyTwilioSignature('auth-token', url, params, sig), true);
  // Param insertion order must not matter (Twilio sorts by key).
  assert.equal(await verifyTwilioSignature('auth-token', url, { Body: 'AC died', To: '+15125559999', From: '+15125550201' }, sig), true);
  assert.equal(await verifyTwilioSignature('auth-token', url, { ...params, Body: 'AC died!!!' }, sig), false);
  assert.equal(await verifyTwilioSignature('wrong-token', url, params, sig), false);
  assert.equal(await verifyTwilioSignature('auth-token', 'https://evil.example/hook', params, sig), false);
  assert.equal(await verifyTwilioSignature('auth-token', url, params, ''), false);
});

test('door policy (docs/18 P0-1): secret verifies whatever the rail; no secret refuses unless local', async () => {
  const env = (vars: Record<string, string>) => (k: string) => vars[k];
  // A configured secret ALWAYS verifies — even on the mock rail.
  assert.deepEqual(inboundAuthPolicy('tok', env({ FIELD_OS_RAILS: 'mock' })), { mode: 'verify' });
  assert.deepEqual(inboundAuthPolicy('tok', env({ FIELD_OS_RAILS: 'live' })), { mode: 'verify' });
  // No secret: only an explicit local env may skip; production refuses.
  assert.deepEqual(inboundAuthPolicy('', env({ FIELD_OS_ENV: 'local' })), { mode: 'skip' });
  assert.deepEqual(inboundAuthPolicy('', env({ FIELD_OS_RAILS: 'mock' })), { mode: 'refuse' });
  assert.deepEqual(inboundAuthPolicy('', env({})), { mode: 'refuse' });

  // Scheme-lenient verify: a proxy that hands the runtime http:// still
  // verifies a signature minted over https:// — and a bad one still fails.
  const url = 'https://example.supabase.co/functions/v1/inbound-sms';
  const params = { From: '+15125550201', Body: 'hi' };
  const sig = await twilioSignature('tok', url, params);
  assert.equal(await verifyTwilioSignatureLenientScheme('tok', url.replace('https:', 'http:'), params, sig), true);
  assert.equal(await verifyTwilioSignatureLenientScheme('tok', url, params, sig), true);
  // Supabase's gateway strips /functions/v1 AND flips the scheme (measured
  // live) — the signature over the public URL must still verify.
  assert.equal(await verifyTwilioSignatureLenientScheme('tok', 'http://example.supabase.co/inbound-sms', params, sig), true);
  assert.equal(await verifyTwilioSignatureLenientScheme('wrong', url.replace('https:', 'http:'), params, sig), false);
  assert.equal(await verifyTwilioSignatureLenientScheme('wrong', 'http://example.supabase.co/inbound-sms', params, sig), false);
});
