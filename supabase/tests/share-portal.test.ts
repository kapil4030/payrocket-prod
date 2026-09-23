/**
 * Contract tests for the customer PORTAL — the persistent "my stuff with this
 * business" link. Creating a customer texts them their portal link (mock
 * rail); the portal lists their sent quotes/invoices and pending added-work,
 * each row carrying its own signed /s code; scoping is tenant+customer.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createCustomer, customerPortalLink } from '../functions/_shared/commands/customers.ts';
import { createEstimate, sendEstimate } from '../functions/_shared/commands/estimates.ts';
import { createInvoice, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { createShareLink, loadPortal, loadShare, verifyShare } from '../functions/_shared/share.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

import { readdirSync } from 'node:fs';
const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const NOW = '2026-09-01T12:00:00Z';
const SECRET = 'portal-secret';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => {
  rails = rails ?? mockMessaging({ shareSecret: SECRET, shareBaseUrl: 'https://app.test/s/' });
  return { db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails };
};

test('creating a customer texts them their portal link, and the portal opens', async () => {
  const cust = await inTx((q) => createCustomer(ctx(q), { name: 'Pallavi Singhal', phone: '+12125550001' }));
  const welcome = rails.sent.find((m) => m.to === '+12125550001');
  assert.ok(welcome, 'welcome SMS sent');
  assert.match(welcome.body, /Acme HVAC/);
  const code = /\/p\/(\S+)/.exec(welcome.body)?.[1];
  assert.ok(code, 'portal link in the text');

  const view = await inTx((q) => loadPortal(q, SECRET, code, Date.parse(NOW)));
  assert.equal(view.customerName, 'Pallavi Singhal');
  assert.equal(view.businessName, 'Acme HVAC');
  assert.deepEqual(view.docs, []); // nothing sent yet — empty, not an error

  // sent docs appear, drafts stay hidden, each row's code opens the right doc
  const est = await inTx((q) => createEstimate(ctx(q), { customerId: cust.id, title: 'Furnace tune-up', trade: 'HVAC', lineItems: [{ description: 'Tune-up', qty: 1, unitCents: 18_000 }] }));
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const draftInv = await inTx((q) => createInvoice(ctx(q), { customerId: cust.id, title: 'Draft only', lineItems: [{ description: 'x', qty: 1, unitCents: 100 }] }));
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: cust.id, title: 'Filter pack', lineItems: [{ description: 'Filters', qty: 2, unitCents: 2_500 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));

  const v2 = await inTx((q) => loadPortal(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v2.docs.length, 2, `draft hidden (got ${v2.docs.map((d) => d.title).join(', ')})`);
  assert.ok(!v2.docs.some((d) => d.id === draftInv.id));
  const estRow = v2.docs.find((d) => d.kind === 'estimate');
  assert.ok(estRow);
  const opened = await inTx((q) => loadShare(q, SECRET, estRow.code, Date.parse(NOW)));
  assert.equal(opened.id, est.id);
  assert.equal(opened.title, 'Furnace tune-up');
});

test('customer.portalLink mints the owner-side copyable link; scoping holds', async () => {
  const mine = await inTx((q) => createCustomer(ctx(q), { name: 'Only Mine', phone: '+12125550002' }));
  const out = await inTx((q) => customerPortalLink(ctx(q), mine.id));
  assert.match(out.url ?? '', /https:\/\/app\.test\/p\//);
  const claims = await verifyShare(SECRET, out.code, Date.parse(NOW));
  assert.equal(claims.st, 'portal');
  assert.equal(claims.sub, mine.id);

  // a portal code never opens as a document, and unknown customers 404
  await assert.rejects(inTx((q) => loadShare(q, SECRET, out.code, Date.parse(NOW))), (e: Error) => (e as CommandError).code === 'invalid_link');
  const orphan = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'portal', mine.id).then(async (l) => {
    await q.query(`delete from customer where id = $1`, [mine.id]);
    return l;
  }));
  // 0017: a deleted customer's link now dies at the freshness check —
  // invalid_link, not a lingering 404 shell (docs/18 #4).
  await assert.rejects(inTx((q) => loadPortal(q, SECRET, orphan.code, Date.parse(NOW))), (e: Error) => (e as CommandError).code === 'invalid_link');
});
