/** SMS number strategy (docs/16, Sep 26 2026): ONE central Payrocket number
 * sends for every business, branded "<Business> via Payrocket:"; a business
 * with the dedicated-number upgrade sends from its own number. Replies to the
 * central number route to the business that most recently dealt with the
 * sender; STOP there covers every business; nobody can claim the central
 * number. Plus a static guard: every sendSms call names its sender. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { brandSmsBody, composeTenantSms, mockMessaging, sameNumber } from '../functions/_shared/messaging.ts';
import { handleInboundSms, resolveInboundTenant, tenantsForSender } from '../functions/_shared/inbound-sms.ts';
import { isOptedOut } from '../functions/_shared/optout.ts';
import { updateSettings } from '../functions/_shared/commands/settings.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const CENTRAL = '+14256997300';
const A = newId(), B = newId(), C = newId();
const OWNER_A = newId(), OWNER_B = newId(), OWNER_C = newId();
const PHONE = '+15125550777';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${A}', 'Acme Plumbing', 'acme'), ('${B}', 'Bright Air', 'bright'), ('${C}', 'Coast Electric', 'coast');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER_A}', '${A}', 'owner', 'Ann', '+15550001'),
      ('${OWNER_B}', '${B}', 'owner', 'Ben', '+15550002'),
      ('${OWNER_C}', '${C}', 'owner', 'Cat', '+15550003');
    -- the same homeowner is a customer of A (long ago) and B (recently)
    insert into customer (id, tenant_id, name, phone, created_at) values
      ('cust-a', '${A}', 'Dana Ortiz', '${PHONE}', now() - interval '300 days'),
      ('cust-b', '${B}', 'Dana Ortiz', '(512) 555-0777', now() - interval '2 days');
    -- C bought the dedicated-number upgrade
    insert into business_settings (tenant_id, inbound_number) values ('${C}', '+12065550100');
  `);
});
after(async () => { await db.close(); });

test('brandSmsBody: central texts name the business, add the STOP line, never double-prefix', () => {
  assert.equal(brandSmsBody('Acme Plumbing', 'Your quote is ready: https://x/q/1', true),
    'Acme Plumbing via Payrocket: Your quote is ready: https://x/q/1 Reply STOP to opt out.');
  assert.equal(brandSmsBody('Acme Plumbing', 'Acme Plumbing via Payrocket: hi. Reply STOP to opt out.', true),
    'Acme Plumbing via Payrocket: hi. Reply STOP to opt out.');
  assert.equal(brandSmsBody('Coast Electric', 'On our way!', false), 'Coast Electric: On our way!');
  assert.equal(brandSmsBody('', 'Hi', true), 'Your service provider via Payrocket: Hi Reply STOP to opt out.');
});

test('composeTenantSms: no upgrade → central number; upgrade → own number; the central number is never "own"', async () => {
  assert.equal((await composeTenantSms({ db: q, tenantId: A }, CENTRAL, 'x')).from, CENTRAL);
  const c = await composeTenantSms({ db: q, tenantId: C }, CENTRAL, 'x');
  assert.equal(c.from, '+12065550100');
  assert.equal(c.viaCentral, false);
  await db.exec(`insert into business_settings (tenant_id, inbound_number) values ('${B}', '(425) 699-7300')`);
  assert.equal((await composeTenantSms({ db: q, tenantId: B }, CENTRAL, 'x')).from, CENTRAL, 'a stray claim on the central number is ignored');
  await db.exec(`delete from business_settings where tenant_id = '${B}'`);
});

test('mock rail records the branded body and the sending number', async () => {
  const rails = mockMessaging({ centralNumber: CENTRAL });
  await rails.sendSms(PHONE, 'Invoice #12 is due Friday.', { db: q, tenantId: A });
  assert.deepEqual(rails.sent[0], {
    kind: 'sms', to: PHONE, from: CENTRAL,
    body: 'Acme Plumbing via Payrocket: Invoice #12 is due Friday. Reply STOP to opt out.',
  });
});

test('a reply to the central number goes to the business that TEXTED the sender most recently', async () => {
  // r5 H1: having a customer row with this phone is not contact — nothing was sent yet, so nobody owns the reply.
  await db.exec(`delete from sms_contact`);
  assert.deepEqual(await tenantsForSender(q, PHONE), []);
  await db.exec(`insert into sms_contact (tenant_id, phone10, last_sent_at) values
    ('${A}', '5125550777', now() - interval '300 days'), ('${B}', '5125550777', now() - interval '2 days')`);
  assert.deepEqual(await tenantsForSender(q, PHONE), [B, A]);
  assert.equal(await resolveInboundTenant(q, undefined, CENTRAL, { from: PHONE, centralNumber: CENTRAL }), B);
  // A texts them today (any central send records the contact) → A is now the freshest sender.
  await mockMessaging({ centralNumber: CENTRAL }).sendSms(PHONE, 'Your invoice is ready', { db: q, tenantId: A });
  assert.equal(await resolveInboundTenant(q, undefined, CENTRAL, { from: PHONE, centralNumber: CENTRAL }), A);
});

test('r5 H1: a free signup that types in a stranger\'s number (customer or lead) does not capture their replies', async () => {
  const EVIL = newId();
  await db.exec(`
    insert into tenant (id, name, slug) values ('${EVIL}', 'Evil Co', 'evil');
    insert into customer (id, tenant_id, name, phone) values ('cust-evil', '${EVIL}', 'Dana', '${PHONE}');
    insert into lead (id, tenant_id, name, phone, source) values ('${newId()}', '${EVIL}', 'Dana', '${PHONE}', 'website');
  `);
  assert.ok(!(await tenantsForSender(q, PHONE)).includes(EVIL));
  assert.equal(await resolveInboundTenant(q, undefined, CENTRAL, { from: PHONE, centralNumber: CENTRAL }), A);
});

test('r5 H2: no business can self-assign a dedicated number; the same number in another format is still one number', async () => {
  const ctx: CommandCtx = { db: q, tenantId: A, actorId: OWNER_A, actorRole: 'owner', now: () => new Date().toISOString(), rails: mockMessaging({ centralNumber: CENTRAL }) };
  await assert.rejects(updateSettings(ctx, { inboundNumber: '(206) 555-0100' }), (e: unknown) => e instanceof CommandError && e.code === 'forbidden');
  await assert.rejects(db.exec(`insert into business_settings (tenant_id, inbound_number) values ('${A}', '(206) 555-0100')`), /unique|duplicate/i);
});

test('a dedicated number routes to its owner, whoever the sender is', async () => {
  assert.equal(await resolveInboundTenant(q, undefined, '+12065550100', { from: PHONE, centralNumber: CENTRAL }), C);
});

test('a stranger texting the central number is nobody\'s lead: unknown_sender', async () => {
  await assert.rejects(
    resolveInboundTenant(q, undefined, CENTRAL, { from: '+19995550000', centralNumber: CENTRAL }),
    (e: unknown) => e instanceof CommandError && e.code === 'unknown_sender',
  );
  // …and the env pin does NOT capture central-number strangers either.
  await assert.rejects(
    resolveInboundTenant(q, A, CENTRAL, { from: '+19995550000', centralNumber: CENTRAL }),
    (e: unknown) => e instanceof CommandError && e.code === 'unknown_sender',
  );
});

test('STOP on the central number opts the sender out of every business; START restores all', async () => {
  const tenant = await resolveInboundTenant(q, undefined, CENTRAL, { from: PHONE, centralNumber: CENTRAL });
  const out = await db.transaction(async (tx) =>
    handleInboundSms(tx as unknown as Q, tenant, { from: PHONE, body: 'STOP' }, undefined, undefined, { viaCentral: true }));
  assert.equal(out.keyword, 'stop');
  assert.equal(await isOptedOut(q, A, PHONE), true);
  assert.equal(await isOptedOut(q, B, PHONE), true);
  await db.transaction(async (tx) =>
    handleInboundSms(tx as unknown as Q, tenant, { from: PHONE, body: 'start' }, undefined, undefined, { viaCentral: true }));
  assert.equal(await isOptedOut(q, A, PHONE), false);
  assert.equal(await isOptedOut(q, B, PHONE), false);
});

test('no business can claim the central number in Settings', async () => {
  const ctx: CommandCtx = { db: q, tenantId: A, actorId: OWNER_A, actorRole: 'owner', now: () => new Date().toISOString(), rails: mockMessaging({ centralNumber: CENTRAL }) };
  await assert.rejects(updateSettings(ctx, { inboundNumber: '(425) 699-7300' }),
    (e: unknown) => e instanceof CommandError && e.code === 'number_taken');
  assert.equal(sameNumber('+1 (425) 699-7300', CENTRAL), true);
});

test('guard: every sendSms call in the functions names its sender (brand + number resolve per business)', () => {
  const root = fileURLToPath(new URL('../functions', import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!f.endsWith('.ts') || f === 'messaging.ts') continue;
      const src = readFileSync(p, 'utf8');
      let i = src.indexOf('.sendSms(');
      while (i >= 0) {
        let depth = 1, k = i + '.sendSms('.length, quote = '';
        const start = k;
        while (depth > 0 && k < src.length) {
          const ch = src[k];
          if (quote) { if (ch === '\\') k++; else if (ch === quote) quote = ''; }
          else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
          else if (ch === '(') depth++;
          else if (ch === ')') depth--;
          k++;
        }
        const args = src.slice(start, k - 1);
        if (!/tenantId/.test(args)) offenders.push(`${p.slice(root.length)}: sendSms(${args.slice(0, 60)}…)`);
        i = src.indexOf('.sendSms(', k);
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], 'pass { db, tenantId } so the text is branded and sent from the right number');
});

test('the public demo business never reaches Twilio, and its login is refused the megaphone commands', async () => {
  const { twilioMessaging } = await import('../functions/_shared/messaging.ts');
  const { assertDemoAllowed } = await import('../functions/_shared/demo-guard.ts');
  const DEMO = newId();
  await db.exec(`insert into tenant (id, name, slug) values ('${DEMO}', 'Bansal HVAC & Plumbing', 'payrocket-demo')`);
  let called = 0;
  const tw = twilioMessaging({ accountSid: 'AC', authToken: 't', fromNumber: CENTRAL }, { mode: 'live', shareBaseUrl: 'x', shareSecret: 's' },
    (async () => { called++; return new Response('{"sid":"SM1"}'); }) as typeof fetch);
  assert.equal((await tw.sendSms('+12065551234', 'hi', { db: q, tenantId: DEMO })).id, 'demo-suppressed');
  assert.equal(called, 0);
  await tw.sendSms('+12065551234', 'hi', { db: q, tenantId: A });
  assert.equal(called, 1, 'real tenants still send');
  assert.throws(() => assertDemoAllowed('demo-uid', 'demo-uid', 'site.update'), /shared demo/);
  assert.doesNotThrow(() => assertDemoAllowed('demo-uid', 'demo-uid', 'job.advance'));
  assert.doesNotThrow(() => assertDemoAllowed('real-uid', 'demo-uid', 'site.update'));
});
