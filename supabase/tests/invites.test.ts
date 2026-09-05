/** Invites on the real schema: mint → text it yourself → redeem → linked
 * login resolves. Wrong hands, reuse, expiry, and forgeries all refuse. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { acceptInvite, createInvite } from '../functions/_shared/invites.ts';
import { resolveActor } from '../functions/_shared/auth.ts';
import { signJwt } from '../functions/_shared/jwt.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const SAM = newId();
const SECRET = 'test-secret-please';
const UID_SAM = '00000000-0000-4000-8000-000000000031';
const UID_OWNER = '00000000-0000-4000-8000-000000000032';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };
const asOwner = { tenantId: T, actorRole: 'owner' as const };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone, auth_user_id) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001', '${UID_OWNER}'),
      ('${SAM}', '${T}', 'technician', 'Sam Whitaker', '+15550005', null);
  `);
});
after(async () => { await db.close(); });

const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof CommandError && e.code === code);

test('mint → redeem → the login resolves as the invited teammate', async () => {
  const inv = await createInvite(q, SECRET, asOwner, SAM);
  assert.equal(inv.name, 'Sam Whitaker');
  assert.ok(inv.code.split('.').length === 3, 'a signed code');

  const joined = await acceptInvite(q, SECRET, UID_SAM, inv.code);
  assert.equal(joined.userId, SAM);
  assert.equal(joined.role, 'technician');

  const actor = await resolveActor(q, UID_SAM);
  assert.equal(actor.actorId, SAM);
  assert.equal(actor.tenantId, T);
});

test('a used invite refuses; a linked teammate cannot be re-invited', async () => {
  const inv = await createInvite(q, SECRET, asOwner, SAM).catch((e) => e);
  assert.ok(inv instanceof CommandError && inv.code === 'already_linked', 'no fresh invite for a linked row');
  // A code minted before linking is dead after the row is linked.
  const stale = await signJwt({ sub: SAM, tid: T, kind: 'invite', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
  await rejects(acceptInvite(q, SECRET, '00000000-0000-4000-8000-000000000033', stale), 'already_linked');
});

test('technicians cannot invite; unknown teammates 404', async () => {
  await rejects(createInvite(q, SECRET, { tenantId: T, actorRole: 'technician' }, SAM), 'forbidden');
  await rejects(createInvite(q, SECRET, asOwner, 'nope'), 'not_found');
});

test('expired, forged, and non-invite codes refuse; a linked login cannot redeem again', async () => {
  const NEW = newId();
  await db.query(`insert into app_user (id, tenant_id, role, name, phone) values ($1, $2, 'technician', 'Dana', '+15550006')`, [NEW, T]);

  const expired = await signJwt({ sub: NEW, tid: T, kind: 'invite', exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
  await rejects(acceptInvite(q, SECRET, '00000000-0000-4000-8000-000000000034', expired), 'invalid_invite');

  const forged = await signJwt({ sub: NEW, tid: T, kind: 'invite', exp: Math.floor(Date.now() / 1000) + 3600 }, 'wrong-secret');
  await rejects(acceptInvite(q, SECRET, '00000000-0000-4000-8000-000000000034', forged), 'invalid_invite');

  const notInvite = await signJwt({ sub: NEW, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
  await rejects(acceptInvite(q, SECRET, '00000000-0000-4000-8000-000000000034', notInvite), 'invalid_invite');

  const good = (await createInvite(q, SECRET, asOwner, NEW)).code;
  await rejects(acceptInvite(q, SECRET, UID_SAM, good), 'already_registered');
});
