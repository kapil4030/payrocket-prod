/**
 * O23 (Kapil priority, Sep 28): the tenant business site and the customer
 * portal reach full feature on the backend.
 *   Site (0030): reviews / license / financing flag through site.get,
 *   site.update (validated) and the public read (publish-gated).
 *   Portal: open quotes with fresh /s codes to approve; invoice history with
 *   per-invoice balance (part payments and write-offs come off) and a /s code
 *   to pay; customer-visible photos per past visit, signed per render.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { getSite, updateSite } from '../functions/_shared/commands/site.ts';
import { createCustomer, customerPortalLink } from '../functions/_shared/commands/customers.ts';
import { createEstimate, sendEstimate } from '../functions/_shared/commands/estimates.ts';
import { createInvoice, sendInvoice, recordPayment } from '../functions/_shared/commands/invoices.ts';
import { adjustInvoice } from '../functions/_shared/commands/adjustments.ts';
import { listPublishedSites, loadPublicSite } from '../functions/_shared/site-public.ts';
import { loadPortalExtras } from '../functions/_shared/portal.ts';
import { loadShare } from '../functions/_shared/share.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const NOW = '2026-09-28T12:00:00Z';
const NOW_MS = Date.parse(NOW);
const SECRET = 'o23-secret';
const rails = mockMessaging({ shareSecret: SECRET, shareBaseUrl: 'https://app.test/s/' });

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug, trades) values ('${T}', 'Summit Heating', 'summit', '{HVAC}');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
  `);
});
after(async () => { await db.close(); });

const inTx = <R>(fn: (q: Q) => Promise<R>): Promise<R> => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });
async function rejectsCode(p: Promise<unknown>, code: string, msg?: RegExp) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, e.message);
    assert.equal((e as CommandError).code, code);
    if (msg) assert.match(e.message, msg);
    return true;
  });
}

const REVIEWS = [
  { name: 'Linda H.', stars: 5, text: 'Furnace died on a Sunday; they were here in two hours.', city: 'Bellevue' },
  { name: 'Marcus T.', stars: 4, text: 'Fair price, clean install.' },
];

test('site: reviews, license and financing round-trip through site.update/get and the published public read', async () => {
  const out = await inTx((q) => updateSite(ctx(q), { published: true, reviews: REVIEWS, license: '  WA Lic. SUMMIHA812KQ ', financingEnabled: true }));
  assert.deepEqual(out.site_reviews, REVIEWS);
  assert.equal(out.site_license, 'WA Lic. SUMMIHA812KQ');
  assert.equal(out.site_financing_enabled, true);
  assert.deepEqual((await inTx((q) => getSite(ctx(q)))).site_reviews, REVIEWS);

  const pub = await inTx((q) => loadPublicSite(q, 'summit'));
  assert.ok(pub);
  assert.deepEqual(pub.reviews, REVIEWS);
  assert.equal(pub.license, 'WA Lic. SUMMIHA812KQ');
  assert.equal(pub.financingEnabled, true);
  assert.deepEqual(pub.services, ['HVAC']);

  await inTx((q) => updateSite(ctx(q), { published: false }));
  assert.equal(await inTx((q) => loadPublicSite(q, 'summit')), null, 'unpublished = not found');
  await inTx((q) => updateSite(ctx(q), { published: true }));
});

test('site: review validation — ≤10, stars 1–5 whole, text ≤400, name + words required', async () => {
  const r = (over: object) => ({ name: 'A', stars: 5, text: 'Great', ...over });
  await rejectsCode(inTx((q) => updateSite(ctx(q), { reviews: Array.from({ length: 11 }, () => r({})) })), 'invalid_site', /at most 10/);
  await rejectsCode(inTx((q) => updateSite(ctx(q), { reviews: [r({ stars: 6 })] })), 'invalid_site', /stars/);
  await rejectsCode(inTx((q) => updateSite(ctx(q), { reviews: [r({ stars: 4.5 })] })), 'invalid_site', /stars/);
  await rejectsCode(inTx((q) => updateSite(ctx(q), { reviews: [r({ text: 'x'.repeat(401) })] })), 'invalid_site', /400/);
  await rejectsCode(inTx((q) => updateSite(ctx(q), { reviews: [r({ name: ' ' })] })), 'invalid_site', /name/);
  await rejectsCode(inTx((q) => updateSite(ctx(q), { license: 'x'.repeat(121) })), 'invalid_site', /license/);
  // a hand-edited bad row never renders on the public page
  await db.exec(`update business_settings set site_reviews = '[{"name":"ok","stars":5,"text":"fine"},{"name":"bad","stars":9,"text":"x"}]' where tenant_id = '${T}'`);
  const pub = await inTx((q) => loadPublicSite(q, 'summit'));
  assert.deepEqual(pub?.reviews.map((x) => x.name), ['ok']);
});

test('portal: open quotes to approve, invoice history with balances and pay codes, photos per past visit', async () => {
  const cust = await inTx((q) => createCustomer(ctx(q), { name: 'Linda Harper', phone: '+12125550188', address: '4 Lake Rd' }));
  const { code } = await inTx((q) => customerPortalLink(ctx(q), cust.id));

  const est = await inTx((q) => createEstimate(ctx(q), { customerId: cust.id, title: 'Heat pump install', trade: 'HVAC',
    lineItems: [{ description: 'Heat pump', qty: 1, unitCents: 850_000 }], depositCents: 200_000 }));
  await inTx((q) => sendEstimate(ctx(q), est.id));
  const draftEst = await inTx((q) => createEstimate(ctx(q), { customerId: cust.id, title: 'Draft', trade: 'HVAC', lineItems: [{ description: 'x', qty: 1, unitCents: 100 }] }));

  const mk = async (cents: number) => {
    const i = await inTx((q) => createInvoice(ctx(q), { customerId: cust.id, title: `Job ${cents}`, lineItems: [{ description: 'x', qty: 1, unitCents: cents }] }));
    await inTx((q) => sendInvoice(ctx(q), i.id));
    return i.id;
  };
  const open = await mk(40_000);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: open, method: 'check', amountCents: 15_000 }));
  await inTx((q) => adjustInvoice(ctx(q), { invoiceId: open, amountCents: 5_000, reason: 'loyalty' }));
  const paid = await mk(9_900);
  await inTx((q) => recordPayment(ctx(q), { invoiceId: paid, method: 'cash' }));

  const pastJob = newId();
  await db.query(`insert into job (id, tenant_id, customer_id, title, trade, status, start_at, end_at)
    values ($1, $2, $3, 'Tune-up', 'HVAC', 'paid', '2026-09-10T16:00:00Z', '2026-09-10T17:00:00Z')`, [pastJob, T, cust.id]);
  await db.query(`insert into job_photo (tenant_id, id, job_id, storage_path, caption, customer_visible, created_by) values
    ($1, $2, $3, 'T/j/visible.jpg', 'New filter', true, $5), ($1, $4, $3, 'T/j/internal.jpg', 'gate code', false, $5)`,
    [T, newId(), pastJob, newId(), OWNER]);
  const signed: string[][] = [];
  const signReadUrls = async (paths: string[]) => { signed.push(paths); return Object.fromEntries(paths.map((p) => [p, `https://signed.test/${p}?t=1`])); };

  const x = await inTx((q) => loadPortalExtras(q, SECRET, code, NOW_MS, signReadUrls));

  // open quotes: only sent ones, each with a code that opens a decidable /s page
  assert.deepEqual(x.openQuotes.map((qq) => qq.id), [est.id]);
  assert.ok(!x.openQuotes.some((qq) => qq.id === draftEst.id));
  assert.equal(x.openQuotes[0].depositCents, 200_000);
  const qv = await inTx((q) => loadShare(q, SECRET, x.openQuotes[0].code, NOW_MS));
  assert.equal(qv.decidable, true);

  // invoices: open first, balance net of the part payment and the write-off
  assert.equal(x.invoices[0].id, open);
  assert.deepEqual([x.invoices[0].totalCents, x.invoices[0].paidCents, x.invoices[0].balanceCents], [40_000, 15_000, 20_000]);
  const paidRow = x.invoices.find((i) => i.id === paid)!;
  assert.equal(paidRow.balanceCents, 0);
  assert.equal(x.balanceDueCents, 20_000);
  const iv = await inTx((q) => loadShare(q, SECRET, x.invoices[0].code, NOW_MS));
  assert.equal(iv.balanceCents, 20_000, 'the pay code opens the same balance on /s');

  // photos: customer-visible only, signed, never the internal one
  const visit = x.visits.past.find((v) => v.id === pastJob)!;
  assert.deepEqual(visit.photos, [{ url: 'https://signed.test/T/j/visible.jpg?t=1', caption: 'New filter' }]);
  assert.ok(!signed.flat().includes('T/j/internal.jpg'), 'internal photos are never even signed');
  // without a storage signer (mock env) the portal still loads, just without photos
  const y = await inTx((q) => loadPortalExtras(q, SECRET, code, NOW_MS));
  assert.deepEqual(y.visits.past.find((v) => v.id === pastJob)?.photos, []);
});

test('O27 sitemap list: published business sites only; our own demo shop and its archives stay out', async () => {
  await db.exec(`
    insert into tenant (id, name, slug) values ('t-demo', 'Demo', 'payrocket-demo'), ('t-arch', 'Old demo', 'payrocket-demo-archived-2026-w39-x'), ('t-off', 'Draft Co', 'draft-co'),
      ('t-e2e', 'Gate shop', 'e2e-site-202609281137'), ('t-spine', 'Gate shop 2', 'spine-1790687848405');
    insert into business_settings (tenant_id, site_published) values ('t-demo', true), ('t-arch', true), ('t-off', false), ('t-e2e', true), ('t-spine', true);
  `);
  await inTx((q) => updateSite(ctx(q), { published: true }));
  const slugs = (await inTx((q) => listPublishedSites(q))).map((s) => s.slug);
  assert.ok(slugs.includes('summit'));
  for (const hidden of ['payrocket-demo', 'payrocket-demo-archived-2026-w39-x', 'draft-co', 'e2e-site-202609281137', 'spine-1790687848405']) assert.ok(!slugs.includes(hidden), hidden);
});
