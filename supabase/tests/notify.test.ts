/**
 * Notification routing (0015): role defaults (owner hears everything, a
 * dispatcher hears new work, a tech hears nothing), explicit prefs override,
 * a new lead pings opted-in staff, a recorded payment pings the owner, and
 * a teammate can only flip their own switches.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { prefEnabled, setNotifyPrefs } from '../functions/_shared/commands/notify.ts';
import { createLead } from '../functions/_shared/commands/leads.ts';
import { createInvoice, recordPayment, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const DISPATCH = newId();
const TECH = newId();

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
      ('${DISPATCH}', '${T}', 'dispatcher', 'Rae', '+15550002'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana Fox', '+12125550001');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, actorId = OWNER, actorRole: CommandCtx['actorRole'] = 'owner'): CommandCtx =>
  ({ db: q, tenantId: T, actorId, actorRole, now: () => new Date().toISOString(), rails });

test('role defaults and explicit overrides', () => {
  assert.equal(prefEnabled(undefined, 'owner', 'payments'), true);
  assert.equal(prefEnabled(undefined, 'dispatcher', 'leads'), true);
  assert.equal(prefEnabled(undefined, 'dispatcher', 'payments'), false);
  assert.equal(prefEnabled(undefined, 'technician', 'leads'), false);
  assert.equal(prefEnabled({ leads: false }, 'owner', 'leads'), false, 'an owner can opt out');
  assert.equal(prefEnabled({ leads: true }, 'technician', 'leads'), true, 'a tech can opt in');
});

test('a new lead texts the owner AND the dispatcher; the tech stays quiet', async () => {
  await inTx((q) => createLead(ctx(q), { source: 'phone', name: 'New Caller', phone: '+15125550202', message: 'water heater out' }));
  const to = rails.sent.filter((m) => /New lead/.test(m.body)).map((m) => m.to).sort();
  assert.deepEqual(to, ['+15550001', '+15550002']);
});

test('a recorded payment texts only the owner by default', async () => {
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: 'cust-1', title: 'Filter pack', lineItems: [{ description: 'Filters', qty: 1, unitCents: 5_000 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await inTx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'cash' }));
  const pays = rails.sent.filter((m) => /Payment received/.test(m.body));
  assert.deepEqual(pays.map((m) => m.to), ['+15550001']);
  assert.match(pays[0].body, /\$50\.00.*Filter pack/);
});

test('prefs flip behavior; a tech can only touch their own', async () => {
  await inTx((q) => setNotifyPrefs(ctx(q), { userId: OWNER, prefs: { leads: false } }));
  const before_ = rails.sent.length;
  await inTx((q) => createLead(ctx(q), { source: 'phone', name: 'Second Caller', phone: '+15125550203', message: 'ac out' }));
  const newTexts = rails.sent.slice(before_).filter((m) => /New lead/.test(m.body));
  assert.deepEqual(newTexts.map((m) => m.to), ['+15550002'], 'owner opted out — only the dispatcher hears');

  await assert.rejects(inTx((q) => setNotifyPrefs(ctx(q, TECH, 'technician'), { userId: OWNER, prefs: { leads: true } })),
    (e: Error) => (e as CommandError).code === 'forbidden');
  const mine = await inTx((q) => setNotifyPrefs(ctx(q, TECH, 'technician'), { prefs: { leads: true } }));
  assert.equal(mine.prefs.leads, true);
});
