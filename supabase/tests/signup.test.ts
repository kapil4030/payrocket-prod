/** tenant.signup on the real schema: a fresh login creates its business
 * atomically; a linked login is refused; slugs never collide; the new owner
 * resolves through the same auth path every other request uses. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

import type { Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { signupTenant } from '../functions/_shared/commands/signup.ts';
import { resolveActor } from '../functions/_shared/auth.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const UID_1 = '00000000-0000-4000-8000-000000000021';
const UID_2 = '00000000-0000-4000-8000-000000000022';

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
});
after(async () => { await db.close(); });

test('a fresh login creates tenant + owner + default rules, and then resolves', async () => {
  const out = await signupTenant(q, UID_1, { businessName: 'Bansal HVAC & Plumbing', ownerName: 'Kapil Bansal', phone: '+15125550001', email: 'kapil@example.com' });
  assert.equal(out.slug, 'bansal-hvac-plumbing');

  const { rows: settings } = await db.query<{ commission_split: string; any_member_can_close: boolean }>(
    `select commission_split, any_member_can_close from business_settings where tenant_id = $1`, [out.tenantId],
  );
  assert.deepEqual(settings, [{ commission_split: 'hours', any_member_can_close: false }]);

  const actor = await resolveActor(q, UID_1);
  assert.equal(actor.actorId, out.actorId);
  assert.equal(actor.actorRole, 'owner');
  assert.equal(actor.tenantId, out.tenantId);
});

test('the same login cannot sign up twice', async () => {
  await assert.rejects(
    signupTenant(q, UID_1, { businessName: 'Another Biz', ownerName: 'K', phone: '+15125550002' }),
    (e: unknown) => e instanceof CommandError && e.code === 'already_registered',
  );
});

test('slug collisions get a numeric suffix; junk names are refused', async () => {
  const out = await signupTenant(q, UID_2, { businessName: 'Bansal HVAC & Plumbing!!', ownerName: 'Other Kapil', phone: '+15125550003' });
  assert.equal(out.slug, 'bansal-hvac-plumbing-2');

  const UID_3 = '00000000-0000-4000-8000-000000000023';
  await assert.rejects(
    signupTenant(q, UID_3, { businessName: '   ', ownerName: 'X', phone: '+1' }),
    (e: unknown) => e instanceof CommandError && e.code === 'invalid_signup',
  );
});

test('reserved names refuse (docs/18 #9): the brand, official-sounding words — but honest trade names pass', async () => {
  let uidN = 40;
  const claim = (name: string) => signupTenant(q, `00000000-0000-4000-8000-0000000000${uidN++}`, { businessName: name, ownerName: 'X', phone: '+15125550000' });
  for (const name of ['Payrocket', 'Payrocket Support', 'PayRocket HVAC', 'Admin', 'Support', 'Verified', 'Billing']) {
    await assert.rejects(claim(name), (e: unknown) => e instanceof CommandError && e.code === 'reserved_name', `"${name}" must refuse`);
  }
  // Real business names that merely CONTAIN a generic word are fine.
  const ok = await claim('Support Plumbing Co');
  assert.equal(ok.slug, 'support-plumbing-co');
});
