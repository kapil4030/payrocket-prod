/** Customer share links on the real schema: staff mint, the customer's
 * browser loads exactly their document, approving births the JOB through the
 * real command (with an honest activity line), and every kind of bad code
 * refuses. The rendered page is a pure string — asserted directly. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createShareLink, decideShare, loadShare, renderSharePage } from '../functions/_shared/share.ts';
import { signJwt } from '../functions/_shared/jwt.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const T2 = newId();
const OWNER = newId();
const SECRET = 'share-secret';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };
const asOwner = { tenantId: T, actorRole: 'owner' as const };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Bansal HVAC', 'bansal'), ('${T2}', 'Rival Co', 'rival');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into business_settings (tenant_id) values ('${T}');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Linda Harper', '+15550101');
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status, sent_at) values
      ('est-1', '${T}', 'cust-1', 'Water heater replacement', 'Plumbing',
       '[{"description":"50-gal water heater","qty":1,"unit_cents":98000},{"description":"Install labor","qty":3,"unit_cents":12500}]',
       135500, 'sent', now());
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, issued_on, due_on) values
      ('inv-1', '${T}', 'cust-1', 'Igniter swap', '[{"description":"Igniter","qty":1,"unit_cents":6500}]', 6500, 'sent', '2026-09-01', '2026-09-15');
  `);
});
after(async () => { await db.close(); });

const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof CommandError && e.code === code);

test('quote link: loads the customer view; the page renders lines, total, and the yes button', async () => {
  const link = await createShareLink(q, SECRET, asOwner, 'estimate', 'est-1');
  const view = await loadShare(q, SECRET, link.code);
  assert.equal(view.businessName, 'Bansal HVAC');
  assert.equal(view.customerName, 'Linda Harper');
  assert.equal(view.totalCents, 135500);
  assert.equal(view.decidable, true);

  const page = renderSharePage(view);
  assert.match(page, /Water heater replacement/);
  assert.match(page, /\$1,355\.00/);
  assert.match(page, /Approve this quote/);
  assert.match(page, /Prepared for Linda Harper/);
  assert.match(page, /Print \/ Save as PDF/, 'the page doubles as the PDF');
  assert.match(page, /@media print/, 'buttons vanish on paper');
});

test('the customer taps approve: the JOB is born and the trail says who decided', async () => {
  const link = await createShareLink(q, SECRET, asOwner, 'estimate', 'est-1');
  const out = await db.transaction(async (tx) => decideShare(tx as unknown as Q, SECRET, link.code, 'approve'));
  assert.equal(out.approved, true);
  assert.ok(out.jobId);

  const { rows: jobs } = await db.query<{ status: string; estimate_id: string }>(`select status, estimate_id from job where id = '${out.jobId}'`);
  assert.equal(jobs[0].estimate_id, 'est-1');
  const { rows: log } = await db.query<{ description: string }>(
    `select description from activity_log where tenant_id = '${T}' and description like '%share link%'`,
  );
  assert.equal(log.length, 1);
  assert.match(log[0].description, /Customer approved/);

  // The link still opens afterwards — now read-only, showing the thank-you state.
  const view = await loadShare(q, SECRET, link.code);
  assert.equal(view.status, 'approved');
  assert.equal(view.decidable, false);
  assert.match(renderSharePage(view), /Approved — thank you!/);
  // …and cannot be decided twice.
  await rejects(db.transaction(async (tx) => decideShare(tx as unknown as Q, SECRET, link.code, 'decline')), 'not_sent');
});

test('invoice link: read-only view with due date; XSS in titles stays inert', async () => {
  await db.query(`update invoice set title = '<script>alert(1)</script> Igniter swap' where id = 'inv-1'`);
  const link = await createShareLink(q, SECRET, asOwner, 'invoice', 'inv-1');
  const view = await loadShare(q, SECRET, link.code);
  assert.equal(view.decidable, false);
  assert.equal(view.dueOn, '2026-09-15');
  const page = renderSharePage(view);
  assert.ok(!page.includes('<script>alert'), 'title is escaped');
  assert.match(page, /&lt;script&gt;/);
  await rejects(db.transaction(async (tx) => decideShare(tx as unknown as Q, SECRET, link.code, 'approve')), 'invalid_link');
});

test('cross-tenant, forged, expired, and junk codes all refuse', async () => {
  await rejects(createShareLink(q, SECRET, { tenantId: T2, actorRole: 'owner' }, 'estimate', 'est-1'), 'not_found');
  const forged = await signJwt({ sub: 'est-1', tid: T, kind: 'share', st: 'estimate', exp: Math.floor(Date.now() / 1000) + 3600 }, 'wrong');
  await rejects(loadShare(q, SECRET, forged), 'invalid_link');
  const expired = await signJwt({ sub: 'est-1', tid: T, kind: 'share', st: 'estimate', exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
  await rejects(loadShare(q, SECRET, expired), 'invalid_link');
  await rejects(loadShare(q, SECRET, 'not-a-token'), 'invalid_link');
  // an INVITE code is not a share code
  const invite = await signJwt({ sub: 'est-1', tid: T, kind: 'invite', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
  await rejects(loadShare(q, SECRET, invite), 'invalid_link');
});
