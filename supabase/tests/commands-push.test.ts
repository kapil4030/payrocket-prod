/**
 * Push notifications (0026, docs/19 #4): a teammate registers their device's
 * Expo token, and notify.ts's notifyTeam() rings it alongside (or instead of)
 * the existing SMS channel, honoring the same 0015 prefs. RLS for push_token
 * itself is covered in role-rls.test.ts; this file is the command layer.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { registerPushToken, unregisterPushToken } from '../functions/_shared/commands/pushTokens.ts';
import { notifyTeam } from '../functions/_shared/commands/notify.ts';
import { mockPush } from '../functions/_shared/push.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const DISPATCH = newId();
const TECH = newId();
const NOW = '2026-09-28T12:00:00Z';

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
      ('${DISPATCH}', '${T}', 'dispatcher', 'Priya', '+15550002'),
      ('${TECH}', '${T}', 'technician', 'Marco', '+15550003');
  `);
});
after(async () => { await db.close(); });

test('register: first call inserts, re-registering the same token is a no-op upsert', async () => {
  const a = await inTx((q) => registerPushToken(ctx(q, { actorId: TECH, actorRole: 'technician' }), { expoToken: 'ExponentPushToken[abc]', platform: 'ios' }));
  const b = await inTx((q) => registerPushToken(ctx(q, { actorId: TECH, actorRole: 'technician' }), { expoToken: 'ExponentPushToken[abc]', platform: 'ios' }));
  assert.equal(a.id, b.id, 'same (tenant, user, token) — same row, not a duplicate');
  const { rows } = await db.query(`select count(*)::int as n from push_token where tenant_id = '${T}' and user_id = '${TECH}'`);
  assert.equal((rows[0] as { n: number }).n, 1);
});

test('register: a second, different token for the same person adds a second row (multi-device)', async () => {
  await inTx((q) => registerPushToken(ctx(q, { actorId: DISPATCH, actorRole: 'dispatcher' }), { expoToken: 'ExponentPushToken[phone]', platform: 'ios' }));
  await inTx((q) => registerPushToken(ctx(q, { actorId: DISPATCH, actorRole: 'dispatcher' }), { expoToken: 'ExponentPushToken[tablet]', platform: 'android' }));
  const { rows } = await db.query(`select expo_token from push_token where tenant_id = '${T}' and user_id = '${DISPATCH}' order by expo_token`);
  assert.equal(rows.length, 2);
});

test('register: blank token refused', async () => {
  await assert.rejects(
    inTx((q) => registerPushToken(ctx(q), { expoToken: '  ' })),
    (e: Error) => (e as CommandError).code === 'invalid_input',
  );
});

test('unregister: removes only the caller\'s own row for that token, tells you if nothing matched', async () => {
  await inTx((q) => registerPushToken(ctx(q, { actorId: TECH, actorRole: 'technician' }), { expoToken: 'ExponentPushToken[gone-soon]' }));
  const first = await inTx((q) => unregisterPushToken(ctx(q, { actorId: TECH, actorRole: 'technician' }), { expoToken: 'ExponentPushToken[gone-soon]' }));
  assert.equal(first.removed, true);
  const second = await inTx((q) => unregisterPushToken(ctx(q, { actorId: TECH, actorRole: 'technician' }), { expoToken: 'ExponentPushToken[gone-soon]' }));
  assert.equal(second.removed, false, 'already gone — not an error, just nothing to do');
});

test('notifyTeam: pushes to a registered device honoring the same 0015 prefs as SMS', async () => {
  const tenantId = newId();
  const owner = newId();
  await db.exec(`
    insert into tenant (id, name, slug) values ('${tenantId}', 'Push Co', 'push-co');
    insert into app_user (id, tenant_id, role, name, phone) values ('${owner}', '${tenantId}', 'owner', 'Sam', '+15559990001');
  `);
  await inTx((q) => registerPushToken({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW }, { expoToken: 'ExponentPushToken[owner-phone]', platform: 'ios' }));

  const push = mockPush();
  const sent = await inTx((q) => notifyTeam({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW, push }, 'leads', 'New lead: Dana Diaz'));
  assert.equal(sent, 1, 'owner is opted in to leads by role default');
  assert.equal(push.sent.length, 1);
  assert.equal(push.sent[0].expoToken, 'ExponentPushToken[owner-phone]');
  assert.equal(push.sent[0].title, 'New lead');
  assert.equal(push.sent[0].body, 'New lead: Dana Diaz');
});

test('notifyTeam: no push token on file → SMS still goes out; neither rail → 0, never throws', async () => {
  const tenantId = newId();
  const owner = newId();
  await db.exec(`insert into tenant (id, name, slug) values ('${tenantId}', 'SMS Only Co', 'sms-only-co');
                 insert into app_user (id, tenant_id, role, name, phone) values ('${owner}', '${tenantId}', 'owner', 'Sam', '+15559990002');`);
  const rails = mockMessaging();
  const sent = await inTx((q) => notifyTeam({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW, rails }, 'leads', 'New lead'));
  assert.equal(sent, 1);
  assert.equal(rails.sent.length, 1);

  const nothing = await inTx((q) => notifyTeam({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW }, 'leads', 'New lead'));
  assert.equal(nothing, 0, 'no rails at all — a quiet no-op, exactly like before push existed');
});

test('notifyTeam: a technician with a device but no phone on file still gets paged once opted in', async () => {
  const tenantId = newId();
  const tech = newId();
  await db.exec(`insert into tenant (id, name, slug) values ('${tenantId}', 'Tech Only Co', 'tech-only-co');
                 insert into app_user (id, tenant_id, role, name, phone, notify_prefs) values
                   ('${tech}', '${tenantId}', 'technician', 'Marco', '', '{"failures": true}'::jsonb);`);
  await inTx((q) => registerPushToken({ db: q, tenantId, actorId: tech, actorRole: 'technician', now: () => NOW }, { expoToken: 'ExponentPushToken[tech-only]' }));
  const push = mockPush();
  const sent = await inTx((q) => notifyTeam({ db: q, tenantId, actorId: tech, actorRole: 'technician', now: () => NOW, push }, 'failures', 'A job needs you'));
  assert.equal(sent, 1, 'push-only teammate (no phone) still counted once their device is reached');
  assert.equal(push.sent[0].title, 'Needs attention');
});

test('notifyTeam: a bad push send never blocks SMS for the same person', async () => {
  const tenantId = newId();
  const owner = newId();
  await db.exec(`insert into tenant (id, name, slug) values ('${tenantId}', 'Both Rails Co', 'both-rails-co');
                 insert into app_user (id, tenant_id, role, name, phone) values ('${owner}', '${tenantId}', 'owner', 'Sam', '+15559990003');`);
  await inTx((q) => registerPushToken({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW }, { expoToken: 'ExponentPushToken[flaky]' }));
  const rails = mockMessaging();
  const push = { sendPush: async () => { throw new Error('Expo is down'); } };
  const sent = await inTx((q) => notifyTeam({ db: q, tenantId, actorId: owner, actorRole: 'owner', now: () => NOW, rails, push }, 'leads', 'New lead'));
  assert.equal(sent, 1, 'SMS still landed even though push threw');
  assert.equal(rails.sent.length, 1);
});
