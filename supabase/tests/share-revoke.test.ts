/**
 * Link revocation (0017, docs/18 #4): customer.revokeLinks bumps the
 * customer's link_epoch — every previously minted share code (document,
 * visit, portal, even pre-0017 codes with no ep claim) refuses at load,
 * while codes minted afterwards work. Techs can't revoke.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { revokeCustomerLinks } from '../functions/_shared/commands/customers.ts';
import { createShareLink, loadPortal, loadShare } from '../functions/_shared/share.ts';
import { signJwt } from '../functions/_shared/jwt.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const EST = newId();
const NOW = '2026-09-01T12:00:00Z';
const SECRET = 'revoke-secret';

let db: PGlite;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over });

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
    insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status)
      values ('${EST}', '${T}', 'cust-1', 'Furnace quote', 'HVAC', '[{"description":"Tune","qty":1,"unit_cents":18000}]'::jsonb, 18000, 'sent');
  `);
});
after(async () => { await db.close(); });

const rejectsInvalid = (p: Promise<unknown>) =>
  assert.rejects(p, (e: Error) => (e as CommandError).code === 'invalid_link');

test('revoke kills outstanding links — new ones minted afterwards work', async () => {
  const link = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'estimate', EST, Date.parse(NOW)));
  const portal = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'portal', 'cust-1', Date.parse(NOW)));
  // A pre-0017 code: same doc, NO ep claim — counts as generation 0.
  const legacy = await signJwt({ sub: EST, tid: T, kind: 'share', st: 'estimate', exp: Math.floor(Date.parse(NOW) / 1000) + 86400 }, SECRET);

  assert.equal((await inTx((q) => loadShare(q, SECRET, link.code, Date.parse(NOW)))).title, 'Furnace quote');
  assert.equal((await inTx((q) => loadShare(q, SECRET, legacy, Date.parse(NOW)))).title, 'Furnace quote');
  assert.equal((await inTx((q) => loadPortal(q, SECRET, portal.code, Date.parse(NOW)))).customerName, 'Dana');

  const out = await inTx((q) => revokeCustomerLinks(ctx(q), 'cust-1'));
  assert.equal(out.linkEpoch, 1);

  await rejectsInvalid(inTx((q) => loadShare(q, SECRET, link.code, Date.parse(NOW))));
  await rejectsInvalid(inTx((q) => loadShare(q, SECRET, legacy, Date.parse(NOW))));
  await rejectsInvalid(inTx((q) => loadPortal(q, SECRET, portal.code, Date.parse(NOW))));

  // Fresh mint carries the new epoch and opens fine.
  const fresh = await inTx((q) => createShareLink(q, SECRET, { tenantId: T, actorRole: 'owner' }, 'estimate', EST, Date.parse(NOW)));
  assert.equal((await inTx((q) => loadShare(q, SECRET, fresh.code, Date.parse(NOW)))).title, 'Furnace quote');
});

test('only owner/dispatcher revoke; unknown customer refuses', async () => {
  await assert.rejects(
    inTx((q) => revokeCustomerLinks(ctx(q, { actorId: TECH, actorRole: 'technician' }), 'cust-1')),
    (e: Error) => (e as CommandError).code === 'forbidden',
  );
  await assert.rejects(
    inTx((q) => revokeCustomerLinks(ctx(q), 'ghost')),
    (e: Error) => (e as CommandError).code === 'not_found',
  );
});
