/**
 * #25 — the sales-demo shop resets itself weekly, no migration: the demo LOGIN moves to a fresh,
 * seeded tenant; last week's tenant is archived (slug + name renamed, login released) and left
 * intact (the ledger is append-only — nothing is deleted). Same week = no-op.
 *
 * Follow-up (Kapil, Dec): the live demo looked like a zero state next to the prototype — the
 * weekly reseed was calling seedExamples(), the SAME thin "brand-new shop" seed every signup
 * gets (3 customers, 1 job). reseedDemo() now seeds the public demo with seedDemoStory() instead
 * — a full week of a real-looking business, built entirely from the real commands (estimate ->
 * job -> invoice -> payment) so the ledger and status machine stay consistent. The richness
 * assertions below are what actually catch a regression back to the thin seed.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

import type { Q } from '../functions/_shared/commands/context.ts';
import { DEMO_SLUG, isoWeek, reseedDemo } from '../functions/_shared/demo.ts';

const M = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const AUTH = '00000000-0000-4000-8000-0000000000d0';
let db: PGlite;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const loginTenant = async () => (await db.query<{ tenant_id: string }>(`select tenant_id from app_user where auth_user_id = '${AUTH}'`)).rows.map((r) => r.tenant_id);

before(async () => { db = new PGlite(); for (const m of M) await db.exec(m); });
after(async () => { await db.close(); });

test('isoWeek is stable inside a week and changes across Monday', () => {
  assert.equal(isoWeek('2026-09-28'), isoWeek('2026-10-04')); // Mon..Sun
  assert.notEqual(isoWeek('2026-10-04'), isoWeek('2026-10-05'));
});

test('first run: a fresh, seeded, published demo shop owned by the demo login — data-rich, not a zero state', async () => {
  const r = await inTx((q) => reseedDemo(q, { authUserId: AUTH, now: '2026-09-28T09:00:00Z' }));
  assert.equal(r.action, 'created');
  assert.deepEqual(await loginTenant(), [r.tenantId]);
  const { rows: t } = await db.query<{ slug: string; site_published: boolean; tax_rate_bps: number }>(
    `select t.slug, s.site_published, s.tax_rate_bps from tenant t join business_settings s on s.tenant_id = t.id where t.id = '${r.tenantId}'`);
  assert.deepEqual(t[0], { slug: DEMO_SLUG, site_published: true, tax_rate_bps: 1025 });

  // Richness, not just "un-blank" — this is what the thin seedExamples() never had.
  const { rows: c } = await db.query<{ n: number }>(`select count(*)::int as n from customer where tenant_id = '${r.tenantId}'`);
  assert.ok(c[0].n >= 8, `expected a full book of customers, got ${c[0].n}`);

  const { rows: staff } = await db.query<{ n: number }>(
    `select count(*)::int as n from app_user where tenant_id = '${r.tenantId}' and role in ('technician', 'dispatcher')`);
  assert.ok(staff[0].n >= 3, `expected a team beyond just the owner, got ${staff[0].n}`);

  const { rows: paid } = await db.query<{ n: number }>(
    `select count(*)::int as n from invoice where tenant_id = '${r.tenantId}' and status = 'paid'`);
  assert.ok(paid[0].n >= 1, 'expected at least one invoice actually paid through the ledger');

  const { rows: overdue } = await db.query<{ n: number }>(
    `select count(*)::int as n from invoice where tenant_id = '${r.tenantId}' and status in ('sent', 'overdue') and due_on < '2026-09-28'`);
  assert.ok(overdue[0].n >= 1, 'expected an overdue invoice for the agent to nag about');

  const { rows: upcoming } = await db.query<{ n: number }>(
    `select count(*)::int as n from job where tenant_id = '${r.tenantId}' and status = 'scheduled' and date > '2026-09-28'`);
  assert.ok(upcoming[0].n >= 1, 'expected a job on the calendar ahead of today');

  const { rows: plans } = await db.query<{ n: number }>(
    `select count(*)::int as n from service_plan where tenant_id = '${r.tenantId}' and status = 'active'`);
  assert.ok(plans[0].n >= 1, 'expected a maintenance-plan customer');

  const { rows: msgs } = await db.query<{ n: number }>(
    `select count(*)::int as n from message where tenant_id = '${r.tenantId}'`);
  assert.ok(msgs[0].n >= 1, 'expected message history on at least one thread');

  const { rows: leads } = await db.query<{ n: number }>(
    `select count(*)::int as n from lead where tenant_id = '${r.tenantId}' and status = 'new'`);
  assert.ok(leads[0].n >= 1, 'expected a fresh lead for the agent to draft a quote against');

  // Ledger actually balances — seedDemoStory never hand-rolls money math, it
  // only drives the real commands, so this should hold the same as any shop's.
  const { rows: unbalanced } = await db.query<{ event_id: string }>(
    `select event_id from ledger_posting where tenant_id = '${r.tenantId}' group by event_id having sum(delta_cents) <> 0`);
  assert.equal(unbalanced.length, 0, 'every ledger event for the demo tenant must balance to zero');
});

test('same week: no-op', async () => {
  const before = await loginTenant();
  const r = await inTx((q) => reseedDemo(q, { authUserId: AUTH, now: '2026-10-02T09:00:00Z' }));
  assert.equal(r.action, 'fresh');
  assert.deepEqual(await loginTenant(), before);
});

test('next week: login moves to a new, equally rich shop; the old one is archived, not deleted', async () => {
  const [old] = await loginTenant();
  // someone scribbled on the demo during the week
  await db.exec(`insert into customer (id, tenant_id, name, phone) values ('scribble', '${old}', 'Test Test', '+15550199')`);
  const r = await inTx((q) => reseedDemo(q, { authUserId: AUTH, now: '2026-10-05T09:00:00Z' }));
  assert.equal(r.action, 'reseeded');
  assert.equal(r.archivedTenantId, old);
  assert.deepEqual(await loginTenant(), [r.tenantId]);
  const { rows } = await db.query<{ id: string; slug: string; name: string }>(`select id, slug, name from tenant order by created_at`);
  const archived = rows.find((x) => x.id === old)!;
  assert.match(archived.slug, new RegExp(`^${DEMO_SLUG}-archived-`));
  assert.match(archived.name, /archived/);
  assert.equal(rows.find((x) => x.id === r.tenantId)!.slug, DEMO_SLUG);
  const { rows: s } = await db.query<{ n: number }>(`select count(*)::int as n from customer where id = 'scribble'`);
  assert.equal(s[0].n, 1, 'archived data kept');
  const { rows: fresh } = await db.query<{ n: number }>(`select count(*)::int as n from customer where tenant_id = '${r.tenantId}' and name = 'Test Test'`);
  assert.equal(fresh[0].n, 0, 'the new shop is spotless');
  const { rows: freshCustomers } = await db.query<{ n: number }>(`select count(*)::int as n from customer where tenant_id = '${r.tenantId}'`);
  assert.ok(freshCustomers[0].n >= 8, 'the new week is just as data-rich as the first');
});
