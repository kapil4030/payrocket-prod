/**
 * Job photos (0020, docs/19 #3): a signed-upload request, then attach makes
 * it real; a tech's photo defaults hidden from the customer, only owner/
 * dispatcher can flip it visible, and loadVisit's after-visit summary only
 * ever shows that customer-safe subset. Storage itself is a fake ctx.storage
 * object (same injection pattern as refunds.test.ts's ctx.vendor) — nothing
 * here touches the network or the storage.* schema.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { attachPhoto, removePhoto, requestPhotoUpload, setPhotoVisibility, listPhotos } from '../functions/_shared/commands/photos.ts';
import { loadVisit } from '../functions/_shared/share.ts';
import { signJwt } from '../functions/_shared/jwt.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const OTHER_TECH = newId();
const STRANGER = newId();
const CUST = newId();
const JOB = newId();
const SECRET = 'test-secret';
const NOW = '2026-09-25T12:00:00Z';

let db: PGlite;
const inTx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx =>
  ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over });

// A fake ctx.storage that behaves like the real signUpload/signReadUrls/remove
// contract without any network call — storage.ts's own HTTP plumbing is
// exercised only by hand against a real Supabase project (same boundary as
// vendorFromEnv's Stripe calls, per refunds.test.ts's precedent).
function fakeStorage() {
  const removed: string[] = [];
  return {
    removed,
    storage: {
      signUpload: async (path: string) => ({ uploadUrl: `https://storage.test/upload/${path}?token=fake` }),
      signReadUrls: async (paths: string[], _exp: number) =>
        Object.fromEntries(paths.map((path) => [path, `https://storage.test/signed/${path}?token=fake`])),
      remove: async (path: string) => { removed.push(path); },
    },
  };
}

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550002'),
      ('${OTHER_TECH}', '${T}', 'technician', 'Sam', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Dana', '+12125550001');
    insert into job (id, tenant_id, customer_id, title, trade, status, technician_id) values
      ('${JOB}', '${T}', '${CUST}', 'Furnace tune-up', 'hvac', 'completed', '${TECH}');
    insert into job_assignment (tenant_id, job_id, user_id) values ('${T}', '${JOB}', '${OTHER_TECH}');
    insert into app_user (id, tenant_id, role, name, phone) values ('${STRANGER}', '${T}', 'technician', 'Off-job', '+15550004');
  `);
});
after(async () => { await db.close(); });

test('requestUpload refuses honestly with no storage injected', async () => {
  await assert.rejects(
    inTx((q) => requestPhotoUpload(ctx(q), { jobId: JOB, contentType: 'image/jpeg' })),
    (e: Error) => (e as CommandError).code === 'storage_unavailable',
  );
});

test('requestUpload + attach: a tech photo defaults hidden from the customer', async () => {
  const { storage } = fakeStorage();
  const up = await inTx((q) => requestPhotoUpload(ctx(q, { actorId: TECH, actorRole: 'technician', storage }), { jobId: JOB, contentType: 'image/jpeg' }));
  assert.ok(up.path.startsWith(`${T}/${JOB}/`));
  assert.ok(up.path.endsWith('.jpg'));
  assert.equal(up.uploadUrl, `https://storage.test/upload/${up.path}?token=fake`);

  const photo = await inTx((q) => attachPhoto(ctx(q, { actorId: TECH, actorRole: 'technician', storage }),
    { jobId: JOB, path: up.path, caption: '  before  ', customerVisible: true }));
  // A technician's attempt to mark it visible is silently overridden (docs/17
  // P0-3 precedent: crew content never leaves the shop without owner/dispatcher say-so).
  assert.equal(photo.customerVisible, false);
  assert.equal(photo.caption, 'before');
  assert.equal(photo.url, `https://storage.test/signed/${up.path}?token=fake`, 'read URL is SIGNED — the bucket is private (docs/21 PH1)');

  const row = await db.query<{ customer_visible: boolean; created_by: string }>(
    `select customer_visible, created_by from job_photo where tenant_id = '${T}' and id = '${photo.id}'`);
  assert.equal(row.rows[0].customer_visible, false);
  assert.equal(row.rows[0].created_by, TECH);
});

test('attach refuses a path that does not belong to the job', async () => {
  const { storage } = fakeStorage();
  await assert.rejects(
    inTx((q) => attachPhoto(ctx(q, { storage }), { jobId: JOB, path: `${T}/some-other-job/x.jpg` })),
    (e: Error) => (e as CommandError).code === 'invalid_path',
  );
});

test('setVisibility: owner/dispatcher only, and it is what loadVisit shows the customer', async () => {
  const { storage } = fakeStorage();
  const up = await inTx((q) => requestPhotoUpload(ctx(q, { storage }), { jobId: JOB, contentType: 'image/png' }));
  const photo = await inTx((q) => attachPhoto(ctx(q, { storage }), { jobId: JOB, path: up.path, caption: 'after' }));
  assert.equal(photo.customerVisible, false, 'owner default is also hidden until explicitly shown');

  await assert.rejects(
    inTx((q) => setPhotoVisibility(ctx(q, { actorId: TECH, actorRole: 'technician' }), { photoId: photo.id, customerVisible: true })),
    (e: Error) => (e as CommandError).code === 'forbidden',
  );

  const shown = await inTx((q) => setPhotoVisibility(ctx(q), { photoId: photo.id, customerVisible: true }));
  assert.equal(shown.customerVisible, true);

  const code = await signJwt({ sub: JOB, tid: T, kind: 'share', st: 'visit', exp: Math.floor(Date.now() / 1000) + 86400, ep: 0 }, SECRET);
  const visit = await inTx((q) => loadVisit(q, SECRET, code, Date.now(), storage.signReadUrls));
  assert.deepEqual(visit.photos, [{ url: `https://storage.test/signed/${up.path}?token=fake`, caption: 'after' }]);

  // Hiding it again drops it from the summary immediately.
  await inTx((q) => setPhotoVisibility(ctx(q), { photoId: photo.id, customerVisible: false }));
  const visit2 = await inTx((q) => loadVisit(q, SECRET, code, Date.now(), storage.signReadUrls));
  assert.deepEqual(visit2.photos, []);
});

test('loadVisit with no signer injected shows an empty photos list, never a broken link', async () => {
  const code = await signJwt({ sub: JOB, tid: T, kind: 'share', st: 'visit', exp: Math.floor(Date.now() / 1000) + 86400, ep: 0 }, SECRET);
  const visit = await inTx((q) => loadVisit(q, SECRET, code));
  assert.deepEqual(visit.photos, []);
});

test('r5 M2: attach refuses traversal and anything but the minted <ULID>.<ext> shape', async () => {
  const { storage } = fakeStorage();
  for (const path of [`${T}/${JOB}/../other/${newId()}.jpg`, `${T}/${JOB}/x/../../${T}/J2/${newId()}.jpg`, `${T}/${JOB}/evil.jpg`, `${T}/${JOB}/${newId()}.svg`, `${T}/${JOB}/`]) {
    await assert.rejects(inTx((q) => attachPhoto(ctx(q, { storage }), { jobId: JOB, path })), (e: Error) => (e as CommandError).code === 'invalid_path', path);
  }
});

test('r5 M4: a technician who is not on the job can neither add nor list its photos', async () => {
  const { storage } = fakeStorage();
  const off = (q: Q) => ctx(q, { actorId: STRANGER, actorRole: 'technician', storage });
  await assert.rejects(inTx((q) => requestPhotoUpload(off(q), { jobId: JOB, contentType: 'image/jpeg' })), /not on this job/);
  await assert.rejects(inTx((q) => listPhotos(off(q), { jobId: JOB })), /not on this job/);
});

test('remove: a tech may remove only their own photo; the row and (best-effort) the object both go', async () => {
  const { storage, removed } = fakeStorage();
  const mine = await inTx((q) => attachPhoto(ctx(q, { actorId: TECH, actorRole: 'technician', storage }),
    { jobId: JOB, path: `${T}/${JOB}/${newId()}.jpg` }));
  const theirs = await inTx((q) => attachPhoto(ctx(q, { actorId: OTHER_TECH, actorRole: 'technician', storage }),
    { jobId: JOB, path: `${T}/${JOB}/${newId()}.jpg` }));

  await assert.rejects(
    inTx((q) => removePhoto(ctx(q, { actorId: TECH, actorRole: 'technician' }), { photoId: theirs.id })),
    (e: Error) => (e as CommandError).code === 'forbidden',
  );

  const out = await inTx((q) => removePhoto(ctx(q, { actorId: TECH, actorRole: 'technician', storage }), { photoId: mine.id }));
  assert.equal(out.id, mine.id);
  assert.deepEqual(removed, [mine.path]);

  const row = await db.query(`select 1 from job_photo where tenant_id = '${T}' and id = '${mine.id}'`);
  assert.equal(row.rows.length, 0);

  // A storage failure never blocks the delete — the DB row is the truth.
  const failing = { ...storage, remove: async () => { throw new Error('network down'); } };
  const out2 = await inTx((q) => removePhoto(ctx(q, { storage: failing }), { photoId: theirs.id }));
  assert.equal(out2.id, theirs.id);
});

test('photo.list returns the grid rows with fresh signed URLs', async () => {
  const { storage } = fakeStorage();
  const rows = await inTx((q) => listPhotos(ctx(q, { storage }), { jobId: JOB }));
  assert.ok(rows.length >= 2, 'both earlier photos are listed');
  for (const r of rows) {
    assert.equal(r.url, `https://storage.test/signed/${r.path}?token=fake`);
  }
  // A tech can list too (they take the photos), but a bad job refuses.
  await inTx((q) => listPhotos(ctx(q, { actorId: TECH, actorRole: 'technician', storage }), { jobId: JOB }));
  await assert.rejects(inTx((q) => listPhotos(ctx(q, { storage }), { jobId: 'nope' })),
    (e: Error) => (e as CommandError).code === 'not_found');
});
