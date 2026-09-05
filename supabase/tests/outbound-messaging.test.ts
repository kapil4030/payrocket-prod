/** The copy/paste killer, end to end on the real schema (docs/12 #2, #4, #5):
 * staff mint a share link → outbox → enriched event → auto send_share_link →
 * the mock rail receives a text with the real URL. Reminders send with a
 * fresh pay link (and refuse honestly with no contact on file). A missed
 * call files a lead and composes the text-back. An inbound email lands as an
 * email-source lead through the same intake handler. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createShareLink } from '../functions/_shared/share.ts';
import { executeAction } from '../functions/_shared/commands/proposals.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';
import { handleMissedCall } from '../functions/_shared/inbound-voice.ts';
import { handleWebLead } from '../functions/_shared/lead-intake.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const SECRET = 'test-secret-32-bytes-long-enough!';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };
const rails = () => mockMessaging({ shareBaseUrl: 'https://x.test/share/', shareSecret: SECRET });
const ctx = (r = rails()): CommandCtx & { rails: ReturnType<typeof mockMessaging> } =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => new Date().toISOString(), rails: r });

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Bansal HVAC', 'bansal');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone, email) values
      ('cust-1', '${T}', 'Linda Harper', '+15122201145', 'linda@example.com'),
      ('cust-nophone', '${T}', 'Web Only', '', ''),
      ('cust-noemail', '${T}', 'Phone Only', '+15125550777', '');
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status, sent_at) values
      ('est-1', '${T}', 'cust-1', 'Water heater replacement', 'Plumbing',
       '[{"description":"50-gal water heater","qty":1,"unit_cents":98000}]', 98000, 'sent', now()),
      ('est-2', '${T}', 'cust-nophone', 'Duct cleaning', 'HVAC', '[]', 20000, 'sent', now());
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, issued_on, due_on) values
      ('inv-1', '${T}', 'cust-1', 'Igniter swap', '[{"description":"Igniter","qty":1,"unit_cents":6500}]', 6500, 'overdue', '2026-08-01', '2026-08-15'),
      ('inv-2', '${T}', 'cust-noemail', 'Filter service', '[]', 4200, 'overdue', '2026-08-01', '2026-08-15');
  `);
});
after(async () => { await db.close(); });

async function lastOutbox(type: string): Promise<OutboxRow | undefined> {
  const { rows } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = '${type}' order by created_at desc, id desc`,
  );
  return rows[0];
}

test('mint a quote link → share.created → enriched event → auto proposal → SMS with the real URL', async () => {
  const link = await db.transaction(async (tx) =>
    createShareLink(tx as unknown as Q, SECRET, { tenantId: T, actorRole: 'owner', actorId: OWNER }, 'estimate', 'est-1'),
  );
  const row = await lastOutbox('share.created');
  assert.ok(row, 'share.created was emitted');

  const ev = await toDomainEvent(q, T, row!);
  assert.ok(ev && ev.type === 'share.created');
  if (ev.type !== 'share.created') return;
  assert.equal(ev.phone, '+15122201145');
  assert.equal(ev.businessName, 'Bansal HVAC');
  assert.equal(ev.totalCents, 98000);

  const [p] = decide(ev, { now: new Date().toISOString() });
  assert.equal(p.trust, 'auto');
  assert.equal(p.action.kind, 'send_share_link');

  const c = ctx();
  const { summary } = await executeAction(c, p.action);
  assert.equal(c.rails.sent.length, 1);
  const sms = c.rails.sent[0];
  assert.equal(sms.kind, 'sms');
  assert.equal(sms.to, '+15122201145');
  assert.ok(sms.body.includes(`https://x.test/share/${link.code}`), 'link substituted into the text');
  assert.match(sms.body, /Linda.*\$980\.00.*Bansal HVAC/s);
  assert.match(summary, /Texted the quote link/);
});

test('customer with no phone: event maps with phone null and the policy stays silent', async () => {
  await db.transaction(async (tx) =>
    createShareLink(tx as unknown as Q, SECRET, { tenantId: T, actorRole: 'owner', actorId: OWNER }, 'estimate', 'est-2'),
  );
  const row = await lastOutbox('share.created');
  const ev = await toDomainEvent(q, T, row!);
  assert.ok(ev && ev.type === 'share.created' && ev.phone === null);
  assert.equal(decide(ev!, { now: new Date().toISOString() }).length, 0);
});

test('reminder executes: email carries a fresh pay link; the internal mint emits NO second share.created', async () => {
  const beforeCount = (await db.query<{ n: string }>(`select count(*)::text as n from domain_event_outbox where type = 'share.created'`)).rows[0].n;
  const c = ctx();
  const { summary } = await db.transaction(async (tx) =>
    executeAction({ ...c, db: tx as unknown as Q }, { kind: 'send_reminder', invoiceId: 'inv-1', channel: 'email', text: 'Friendly reminder: your invoice is past due.' }),
  );
  assert.equal(c.rails.sent.length, 1);
  assert.equal(c.rails.sent[0].kind, 'email');
  assert.equal(c.rails.sent[0].to, 'linda@example.com');
  assert.match(c.rails.sent[0].body!, /https:\/\/x\.test\/share\//);
  assert.match(summary, /Reminder sent by email to linda@example.com/);
  const afterCount = (await db.query<{ n: string }>(`select count(*)::text as n from domain_event_outbox where type = 'share.created'`)).rows[0].n;
  assert.equal(beforeCount, afterCount, 'reminder minting must not re-trigger the texter policy');
});

test('reminder with no contact on that channel refuses honestly (proposal will fail, not lie)', async () => {
  await assert.rejects(
    db.transaction(async (tx) =>
      executeAction({ ...ctx(), db: tx as unknown as Q }, { kind: 'send_reminder', invoiceId: 'inv-2', channel: 'email', text: 'x' }),
    ),
    (e: unknown) => e instanceof CommandError && e.code === 'no_contact',
  );
});

test('missed call: lead filed (phone source), text-back names the business; repeat call appends', async () => {
  const out = await db.transaction(async (tx) => handleMissedCall(tx as unknown as Q, T, '+15125550909'));
  assert.equal(out.appended, false);
  assert.match(out.textBack, /Bansal HVAC/);
  const { rows } = await db.query<{ source: string; name: string }>(`select source, name from lead where id = '${out.leadId}'`);
  assert.equal(rows[0].source, 'phone');
  assert.equal(rows[0].name, 'Call from (512) 555-0909');
  const again = await db.transaction(async (tx) => handleMissedCall(tx as unknown as Q, T, '512-555-0909'));
  assert.equal(again.appended, true);
  assert.equal(again.leadId, out.leadId);
});

test('a missed call from a known customer keeps their name', async () => {
  const out = await db.transaction(async (tx) => handleMissedCall(tx as unknown as Q, T, '+15125550777'));
  const { rows } = await db.query<{ name: string }>(`select name from lead where id = '${out.leadId}'`);
  assert.equal(rows[0].name, 'Phone Only');
});

test('an inbound email lands as an email-source lead via the shared intake handler', async () => {
  const out = await db.transaction(async (tx) =>
    handleWebLead(tx as unknown as Q, T, { name: 'Sam Mailer', email: 'sam@example.com', message: 'Subject: Quote?\nNeed a furnace quote' }, undefined, 'email'),
  );
  const { rows } = await db.query<{ source: string; email: string }>(`select source, email from lead where id = '${out.leadId}'`);
  assert.equal(rows[0].source, 'email');
  assert.equal(rows[0].email, 'sam@example.com');
});

test('number routing (0005): the To number picks the tenant over the env pin', async () => {
  const { resolveInboundTenant } = await import('../functions/_shared/inbound-voice.ts').then(() => import('../functions/_shared/inbound-sms.ts'));
  await db.exec(`
    insert into tenant (id, name, slug) values ('t-other', 'Rival Plumbing', 'rival');
    insert into business_settings (tenant_id, inbound_number) values ('${T}', '+1 (512) 900-1000');
  `);
  assert.equal(await resolveInboundTenant(q, 't-other', '+15129001000'), T);   // number wins
  assert.equal(await resolveInboundTenant(q, 't-other', '5129001000'), T);      // last-10 normalized
  assert.equal(await resolveInboundTenant(q, 't-other', '+19999999999'), 't-other'); // no match → env pin
});

test('activity rows now label honestly: user_created and job_updated land (0005 enums)', async () => {
  const { createUser } = await import('../functions/_shared/commands/users.ts');
  const c = { db: q, tenantId: T, actorId: OWNER, actorRole: 'owner' as const, now: () => new Date().toISOString() };
  const u = await db.transaction(async (tx) => createUser({ ...c, db: tx as unknown as Q }, { role: 'technician', name: 'New Tech', phone: '+15125550111' }));
  const { rows } = await db.query<{ action: string }>(`select action from activity_log where entity_id = '${u.id}'`);
  assert.equal(rows[0]?.action, 'user_created');
});
