/**
 * search.query — one box finds anything, tenant-scoped: name/title/address
 * fragments, digit-matching for phones, void invoices and closed leads
 * excluded, per-type caps, and never another tenant's rows.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { searchQuery } from '../functions/_shared/commands/search.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const T2 = newId();
const OWNER = newId();

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${T2}', 'Rival Co', 'rival');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone, address) values
      ('c1', '${T}', 'Dana Fox', '+15122201145', '482 Maple Grove Dr'),
      ('c2', '${T2}', 'Dana Foxx-Rival', '+19995550000', 'elsewhere');
    insert into lead (id, tenant_id, source, name, phone, message) values
      ('l1', '${T}', 'text', 'Text from (512) 555-0201', '+15125550201', 'furnace making noise');
    insert into estimate (id, tenant_id, customer_id, title, trade, total_cents, line_items) values
      ('e1', '${T}', 'c1', 'Furnace swap', 'HVAC', 100000, '[]'::jsonb);
    insert into job (id, tenant_id, customer_id, title, trade, status, address, line_items) values
      ('j1', '${T}', 'c1', 'Furnace swap install', 'HVAC', 'scheduled', '482 Maple Grove Dr', '[]'::jsonb);
    insert into invoice (id, tenant_id, customer_id, title, amount_cents, status, line_items) values
      ('i1', '${T}', 'c1', 'Furnace swap final', 45000, 'sent', '[]'::jsonb),
      ('i2', '${T}', 'c1', 'Furnace voided', 100, 'void', '[]'::jsonb);
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => new Date().toISOString() });

test('a word finds every entity type it appears in; void rows stay out', async () => {
  const out = await inTx((q) => searchQuery(ctx(q), { q: 'furnace' }));
  const types = out.hits.map((h) => `${h.type}:${h.id}`).sort();
  assert.deepEqual(types, ['estimate:e1', 'invoice:i1', 'job:j1', 'lead:l1']);
  const inv = out.hits.find((h) => h.type === 'invoice');
  assert.match(inv!.subtitle, /Dana Fox.*\$450\.00/);
});

test('phone digits find the customer whatever the formatting; tenants never leak', async () => {
  const out = await inTx((q) => searchQuery(ctx(q), { q: '(512) 220-11' }));
  assert.ok(out.hits.some((h) => h.type === 'customer' && h.id === 'c1'));
  const dana = await inTx((q) => searchQuery(ctx(q), { q: 'Dana' }));
  assert.ok(dana.hits.some((h) => h.id === 'c1'));
  assert.ok(!dana.hits.some((h) => h.id === 'c2'), "the rival tenant's Dana stays invisible");
});

test('short queries refuse', async () => {
  await assert.rejects(inTx((q) => searchQuery(ctx(q), { q: 'x' })),
    (e: Error) => (e as CommandError).code === 'invalid_query');
});
