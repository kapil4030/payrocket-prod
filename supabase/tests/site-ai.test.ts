/**
 * Kapil, Oct 1: "give customers the ability to leverage AI to fill the website", and "there is no logo".
 * site.aiDraft drafts honest copy (model when configured, deterministic otherwise — labeled), and
 * site.update takes a real raster logo (0032).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { acceptDraft, draftSiteCopy, templateDraft } from '../functions/_shared/commands/site-ai.ts';
import { getSite, updateSite } from '../functions/_shared/commands/site.ts';
import { loadPublicSite } from '../functions/_shared/site-public.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const T = newId(); const OWNER = newId(); const TECH = newId();
let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug, trades) values ('${T}', 'Bansal HVAC & Plumbing', 'bansal', '{HVAC,Plumbing}');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'), ('${TECH}', '${T}', 'technician', 'Rosa', '+15550002');
    insert into business_settings (tenant_id, site_service_area, site_published) values ('${T}', 'Austin, TX', true);
  `);
});
after(async () => { await db.close(); });
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => '2026-10-01T12:00:00Z', ...over });

test('no model configured: a specific, claim-free draft from the business facts, labeled template', async () => {
  const d = await inTx((q) => draftSiteCopy(ctx(q), {}));
  assert.equal(d.source, 'template');
  assert.match(d.tagline, /Heating & cooling & plumbing done right across Austin, TX\./);
  assert.match(d.about, /^Bansal HVAC & Plumbing handles heating & cooling & plumbing across Austin, TX/);
  assert.doesNotMatch(d.tagline + d.about, /licensed|insured|since \d|best|#1|guarantee/i);
});

test('with a model: its draft is used when it stays honest; JSON-only, short', async () => {
  const ai = { complete: async () => '{"tagline":"Fast, honest HVAC & plumbing in Austin","about":"We fix what keeps your home running — AC, furnaces, leaks and water heaters — and we quote before we start."}' };
  const d = await inTx((q) => draftSiteCopy(ctx(q, { ai }), { notes: 'we do lots of water heaters' }));
  assert.equal(d.source, 'ai');
  assert.equal(d.tagline, 'Fast, honest HVAC & plumbing in Austin');
});

test('a model that invents a claim (license, years, "best") is rejected — unless the owner said it', () => {
  const invented = '{"tagline":"Austin\'s best plumbers","about":"Licensed and insured since 2009."}';
  assert.equal(acceptDraft(invented, ''), null);
  assert.ok(acceptDraft('{"tagline":"Licensed HVAC pros","about":"Family-owned since 2014, we install heat pumps."}', 'licensed, family-owned since 2014'));
  assert.equal(acceptDraft('not json at all', ''), null);
  assert.equal(acceptDraft(`{"tagline":"${'x'.repeat(120)}","about":"ok"}`, ''), null);
});

test('a model outage falls back to the template draft (never an error, never fake "ai")', async () => {
  const ai = { complete: async () => { throw new Error('ai: 529'); } };
  const d = await inTx((q) => draftSiteCopy(ctx(q, { ai }), {}));
  assert.equal(d.source, 'template');
  assert.deepEqual({ tagline: d.tagline, about: d.about }, templateDraft({ name: 'Bansal HVAC & Plumbing', trades: ['HVAC', 'Plumbing'], area: 'Austin, TX' }));
});

test('owner-only', async () => {
  await assert.rejects(inTx((q) => draftSiteCopy(ctx(q, { actorId: TECH, actorRole: 'technician' }), {})), (e: Error) => (e as CommandError).code === 'forbidden');
});

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
test('logo upload (0032): raster data URL in, shown on the public site; SVG and oversize refused; clearable', async () => {
  const out = await inTx((q) => updateSite(ctx(q), { logoImage: PNG }));
  assert.equal(out.site_logo_image, PNG);
  assert.equal((await inTx((q) => loadPublicSite(q, 'bansal')))?.logoImage, PNG);
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://evil.example/logo.png', `data:image/png;base64,${'A'.repeat(300_000)}`]) {
    await assert.rejects(inTx((q) => updateSite(ctx(q), { logoImage: bad })), (e: Error) => (e as CommandError).code === 'invalid_site', bad.slice(0, 30));
  }
  await assert.rejects(db.exec(`update business_settings set site_logo_image = 'data:image/svg+xml;base64,PHN2Zz4=' where tenant_id = '${T}'`), /site_logo_image_is_raster_data_url/);
  await inTx((q) => updateSite(ctx(q), { logoImage: '' }));
  assert.equal((await inTx((q) => getSite(ctx(q)))).site_logo_image, '');
});
