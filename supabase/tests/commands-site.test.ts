/**
 * site.get / site.update — the owner's public website (business_settings'
 * site_* columns + tenant.name/trades doubling as business name/services).
 * Live request 2026-09-22: "every tenant should be able to build their
 * website." Covers: defaults for a tenant that never touched it, the full
 * patch round-trip (including the jsonb hours/social-links fields and the
 * tenant.name/trades side-writes), validation, and role gating.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { getSite, updateSite } from '../functions/_shared/commands/site.ts';

const M = [
  '0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql',
  '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql',
  '0008_customer_voice_and_costing.sql', '0009_expenses_and_change_orders.sql', '0010_business_website.sql',
].map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-22T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug, trades) values ('${T}', 'Ellison HVAC', 'ellison', array['HVAC']);
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Jordan Ellison', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marcus', '+15550002');
  `);
});
after(async () => { await db.close(); });

async function inTx<R>(fn: (q: Q) => Promise<R>): Promise<R> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({
  db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over,
});
async function rejectsCommand(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `expected CommandError, got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    return true;
  });
}

test('a tenant that never touched its site gets sane defaults, seeded from tenant.name/trades', async () => {
  const site = await inTx((q) => getSite(ctx(q)));
  assert.equal(site.business_name, 'Ellison HVAC');
  assert.deepEqual(site.trades, ['HVAC']);
  assert.equal(site.slug, 'ellison');
  assert.equal(site.site_published, false);
  assert.equal(site.site_brand_color, '#16213A');
  assert.equal(site.site_accent_color, '#D9631E');
  assert.deepEqual(site.site_hours, {});
  assert.deepEqual(site.site_social_links, []);
});

test('the owner publishes a full site: content lands, colors validated, hours/social round-trip as JSON, tenant.name/trades sync', async () => {
  const site = await inTx((q) =>
    updateSite(ctx(q), {
      businessName: 'Ellison HVAC & Plumbing',
      services: ['HVAC', 'Plumbing', 'HVAC'], // dedupes
      tagline: 'Keeping Austin comfortable since 2015',
      about: 'Family-owned, licensed and insured.',
      phone: '(512) 555-0100',
      serviceArea: 'Austin, TX and surrounding areas',
      logo: '🔧',
      brandColor: '#1F5A8A',
      accentColor: '#E0A500',
      businessHours: { 1: { open: '8:00 AM', close: '5:00 PM' }, 0: { open: '', close: '', closed: true } },
      socialLinks: [{ platform: 'Instagram', url: 'https://instagram.com/ellisonhvac' }],
      published: true,
    }),
  );
  assert.equal(site.business_name, 'Ellison HVAC & Plumbing');
  assert.deepEqual(site.trades, ['HVAC', 'Plumbing']);
  assert.equal(site.site_tagline, 'Keeping Austin comfortable since 2015');
  assert.equal(site.site_phone, '(512) 555-0100');
  assert.equal(site.site_brand_color, '#1F5A8A');
  assert.equal(site.site_accent_color, '#E0A500');
  assert.equal(site.site_published, true);
  assert.deepEqual(site.site_hours['1'], { open: '8:00 AM', close: '5:00 PM', closed: false });
  assert.deepEqual(site.site_hours['0'], { open: '', close: '', closed: true });
  assert.deepEqual(site.site_social_links, [{ platform: 'Instagram', url: 'https://instagram.com/ellisonhvac' }]);

  // A second, narrower patch leaves untouched fields alone (coalesce, not overwrite).
  const after2 = await inTx((q) => updateSite(ctx(q), { tagline: 'New tagline' }));
  assert.equal(after2.site_tagline, 'New tagline');
  assert.equal(after2.business_name, 'Ellison HVAC & Plumbing');
  assert.equal(after2.site_published, true);
  assert.deepEqual(after2.site_social_links, [{ platform: 'Instagram', url: 'https://instagram.com/ellisonhvac' }]);
});

test('rejects an empty patch, bad hex colors, a non-http social link, and out-of-range hours keys', async () => {
  await rejectsCommand(inTx((q) => updateSite(ctx(q), {})), 'empty_patch');
  await rejectsCommand(inTx((q) => updateSite(ctx(q), { brandColor: 'navy' })), 'invalid_site');
  await rejectsCommand(inTx((q) => updateSite(ctx(q), { accentColor: '#zzz' })), 'invalid_site');
  await rejectsCommand(
    inTx((q) => updateSite(ctx(q), { socialLinks: [{ platform: 'Instagram', url: 'javascript:alert(1)' }] })),
    'invalid_site',
  );
  await rejectsCommand(inTx((q) => updateSite(ctx(q), { businessHours: { 9: { open: '9', close: '5' } } })), 'invalid_site');
  await rejectsCommand(inTx((q) => updateSite(ctx(q), { businessName: '   ' })), 'invalid_site');
});

test('a technician may read the site draft but not edit it', async () => {
  const site = await inTx((q) => getSite(ctx(q, { actorId: TECH, actorRole: 'technician' })));
  assert.equal(site.slug, 'ellison');
  await rejectsCommand(
    inTx((q) => updateSite(ctx(q, { actorId: TECH, actorRole: 'technician' }), { tagline: 'nope' })),
    'forbidden',
  );
});
