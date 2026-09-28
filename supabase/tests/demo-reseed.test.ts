/**
 * #25 — the sales-demo shop resets itself weekly, no migration: the demo LOGIN moves to a fresh,
 * seeded tenant; last week's tenant is archived (slug + name renamed, login released) and left
 * intact (the ledger is append-only — nothing is deleted). Same week = no-op.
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

test('first run: a fresh, seeded, published demo shop owned by the demo login', async () => {
  const r = await inTx((q) => reseedDemo(q, { authUserId: AUTH, now: '2026-09-28T09:00:00Z' }));
  assert.equal(r.action, 'created');
  assert.deepEqual(await loginTenant(), [r.tenantId]);
  const { rows: t } = await db.query<{ slug: string; site_published: boolean; tax_rate_bps: number }>(
    `select t.slug, s.site_published, s.tax_rate_bps from tenant t join business_settings s on s.tenant_id = t.id where t.id = '${r.tenantId}'`);
  assert.deepEqual(t[0], { slug: DEMO_SLUG, site_published: true, tax_rate_bps: 1025 });
  const { rows: c } = await db.query<{ n: number }>(`select count(*)::int as n from customer where tenant_id = '${r.tenantId}'`);
  assert.ok(c[0].n >= 3, 'example customers seeded');
});

test('same week: no-op', async () => {
  const before = await loginTenant();
  const r = await inTx((q) => reseedDemo(q, { authUserId: AUTH, now: '2026-10-02T09:00:00Z' }));
  assert.equal(r.action, 'fresh');
  assert.deepEqual(await loginTenant(), before);
});

test('next week: login moves to a new shop; the old one is archived, not deleted', async () => {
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
});
