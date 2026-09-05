/**
 * Platform layer around the commands: migration 0003 (auth linkage + read
 * views), JWT verification, login → actor resolution, the registry (dispatch
 * + error → HTTP status), the owner's settings command, crew management, and
 * the per-assignment timeclock.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { resolveActor } from '../functions/_shared/auth.ts';
import { signJwt, verifyJwt } from '../functions/_shared/jwt.ts';
import { COMMANDS, dispatch, statusFor } from '../functions/_shared/commands/registry.ts';
import { COMMAND_NAMES } from '../functions/_shared/commands/contracts.ts';
import { updateSettings } from '../functions/_shared/commands/settings.ts';
import { assignCrew, clockIn, clockOut, createCrew, deactivateCrew, updateCrew } from '../functions/_shared/commands/jobs.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const DANA = newId();
const CUST = newId();
const AUTH_OWNER = '00000000-0000-4000-8000-000000000001';
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
let crewId: string;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone, auth_user_id) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001', '${AUTH_OWNER}'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002', null),
      ('${DANA}', '${T}', 'technician', 'Dana', '+15550003', null);
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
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

// ---------------------------------------------------------------- jwt

test('jwt: a signed token verifies, a tampered one and an expired one do not', async () => {
  const secret = 'test-secret';
  const token = await signJwt({ sub: AUTH_OWNER, exp: Math.floor(Date.now() / 1000) + 3600 }, secret);
  const claims = await verifyJwt(token, secret);
  assert.equal(claims.sub, AUTH_OWNER);
  await assert.rejects(verifyJwt(token + 'x', secret), /bad signature|malformed/);
  await assert.rejects(verifyJwt(token, 'wrong-secret'), /bad signature/);
  const expired = await signJwt({ sub: AUTH_OWNER, exp: Math.floor(Date.now() / 1000) - 10 }, secret);
  await assert.rejects(verifyJwt(expired, secret), /expired/);
});

// ---------------------------------------------------------------- auth

test('auth: a linked login resolves to its actor; unknown and customer logins are refused', async () => {
  const actor = await inTx((q) => resolveActor(q, AUTH_OWNER));
  assert.deepEqual({ tenantId: actor.tenantId, actorId: actor.actorId, actorRole: actor.actorRole }, { tenantId: T, actorId: OWNER, actorRole: 'owner' });
  await rejectsCommand(inTx((q) => resolveActor(q, '00000000-0000-4000-8000-00000000dead')), 'unauthorized');

  const custUid = '00000000-0000-4000-8000-000000000002';
  await db.exec(`insert into app_user (id, tenant_id, role, name, phone, customer_id, auth_user_id)
                 values ('${newId()}', '${T}', 'customer', 'Jane Doe', '+15550100', '${CUST}', '${custUid}')`);
  await rejectsCommand(inTx((q) => resolveActor(q, custUid)), 'forbidden');
});

test('auth: the database refuses two users on one login (unique index)', async () => {
  await assert.rejects(
    db.exec(`insert into app_user (id, tenant_id, role, name, phone, auth_user_id)
             values ('${newId()}', '${T}', 'technician', 'Clone', '+15550009', '${AUTH_OWNER}')`),
    /app_user_auth_uid/,
  );
  await db.exec('rollback').catch(() => {});
});

// ---------------------------------------------------------------- registry

test('registry: dispatch runs a real command end-to-end and unknown names 404', async () => {
  const out = (await inTx((q) => dispatch('customer.create', ctx(q), { name: 'Via Registry', phone: '+15550300' }))) as { id: string; name: string };
  assert.equal(out.name, 'Via Registry');
  await rejectsCommand(inTx((q) => dispatch('nope.nothing', ctx(q), {})), 'unknown_command');
  assert.ok(Object.keys(COMMANDS).length >= 20, 'every spine command is registered');
});

test('me.get: the identity behind the login, with tenant rules defaulted when unset', async () => {
  const me = (await inTx((q) => dispatch('me.get', ctx(q), {}))) as {
    actorId: string; role: string; name: string; tenantName: string; settings: { commission_split: string; any_member_can_close: boolean };
  };
  assert.equal(me.actorId, OWNER);
  assert.equal(me.role, 'owner');
  assert.equal(me.name, 'Kapil');
  assert.equal(me.tenantName, 'Acme HVAC');
  assert.equal(me.settings.commission_split, 'hours');
  assert.equal(me.settings.any_member_can_close, false);
});

test('user.create: staff can add teammates; junk, duplicates, and bad roles are refused', async () => {
  const t = (await inTx((q) => dispatch('user.create', ctx(q), { role: 'technician', name: 'Sam Whitaker', phone: '+15550777' }))) as { id: string; role: string };
  assert.equal(t.role, 'technician');
  const { rows } = await db.query<{ auth_user_id: string | null }>(`select auth_user_id from app_user where id = '${t.id}'`);
  assert.equal(rows[0].auth_user_id, null, 'login links later');
  await rejectsCommand(inTx((q) => dispatch('user.create', ctx(q), { role: 'technician', name: 'Dup', phone: '+15550777' })), 'duplicate_phone');
  await rejectsCommand(inTx((q) => dispatch('user.create', ctx(q), { role: 'owner', name: 'Coup', phone: '+15550778' })), 'invalid_user');
  await rejectsCommand(
    inTx((q) => dispatch('user.create', ctx(q, { actorId: MARCUS, actorRole: 'technician' }), { role: 'technician', name: 'X', phone: '+15550779' })),
    'forbidden',
  );
});

test('contracts: the typed contract map names exactly the registered commands', () => {
  // The compiler holds COMMAND_NAMES equal to keyof CommandContracts; this
  // holds it equal to the runtime registry, closing the loop: a command
  // added to one side without the other fails here.
  assert.deepEqual([...COMMAND_NAMES].sort(), Object.keys(COMMANDS).sort());
});

test('registry: error codes map to sane HTTP statuses', () => {
  assert.equal(statusFor('unauthorized'), 401);
  assert.equal(statusFor('forbidden'), 403);
  assert.equal(statusFor('lead_only'), 403);
  assert.equal(statusFor('not_found'), 404);
  assert.equal(statusFor('unknown_command'), 404);
  assert.equal(statusFor('invalid_lead'), 422);
});

// ---------------------------------------------------------------- settings

test('settings.update is owner-only, upserts, and patches one field at a time', async () => {
  await rejectsCommand(inTx((q) => updateSettings(ctx(q, { actorRole: 'dispatcher' }), { anyMemberCanClose: true })), 'forbidden');
  await rejectsCommand(inTx((q) => updateSettings(ctx(q), {})), 'empty_patch');
  const s1 = await inTx((q) => updateSettings(ctx(q), { commissionSplit: 'role' }));
  assert.equal(s1.commission_split, 'role');
  assert.equal(s1.any_member_can_close, false); // untouched default
  const s2 = await inTx((q) => updateSettings(ctx(q), { anyMemberCanClose: true }));
  assert.equal(s2.commission_split, 'role'); // survived the second patch
  assert.equal(s2.any_member_can_close, true);
  await inTx((q) => updateSettings(ctx(q), { commissionSplit: 'hours', anyMemberCanClose: false }));
});

// ---------------------------------------------------------------- crew management

test('crew.update swaps members/lead with integrity; deactivate retires it from assignment', async () => {
  const crew = await inTx((q) => createCrew(ctx(q), { name: 'Crew A', memberIds: [MARCUS, DANA], leadId: MARCUS }));
  crewId = crew.id;
  await rejectsCommand(inTx((q) => updateCrew(ctx(q), crewId, { memberIds: [DANA], leadId: MARCUS })), 'invalid_crew');
  const updated = await inTx((q) => updateCrew(ctx(q), crewId, { leadId: DANA, name: 'Crew A+' }));
  assert.equal(updated.lead_user_id, DANA);
  assert.equal(updated.name, 'Crew A+');

  const jobId = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade) values ('${jobId}', '${T}', '${CUST}', 'Test', 'HVAC')`);
  await inTx((q) => deactivateCrew(ctx(q), crewId));
  await rejectsCommand(inTx((q) => assignCrew(ctx(q), jobId, { crewId })), 'not_found');
  await db.exec(`update crew set active = true where id = '${crewId}'`); // reactivate for later tests
});

// ---------------------------------------------------------------- timeclock

test('timeclock: assignees clock their own visit; double clock-in/out refused; minutes computed', async () => {
  const jobId = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade) values ('${jobId}', '${T}', '${CUST}', 'Clock job', 'HVAC')`);
  await inTx((q) => assignCrew(ctx(q), jobId, { crewId, date: '2026-09-02' }));

  const marcus = (q: Q) => ctx(q, { actorId: MARCUS, actorRole: 'technician' as const });
  await rejectsCommand(inTx((q) => clockOut(marcus(q), jobId)), 'not_clocked_in');
  await inTx((q) => clockIn(marcus(q), jobId));
  await rejectsCommand(inTx((q) => clockIn(marcus(q), jobId)), 'already_clocked_in');

  // Clock out 90 minutes later via an injected clock.
  const out = await inTx((q) => clockOut({ ...marcus(q), now: () => '2026-09-01T13:30:00Z' }, jobId));
  assert.equal(out.minutes, 90);
  await rejectsCommand(inTx((q) => clockOut(marcus(q), jobId)), 'already_clocked_out');

  // Someone not on the job can't clock at all.
  const outsider = newId();
  await db.exec(`insert into app_user (id, tenant_id, role, name, phone) values ('${outsider}', '${T}', 'technician', 'Notme', '+15550008')`);
  await rejectsCommand(inTx((q) => clockIn(ctx(q, { actorId: outsider, actorRole: 'technician' }), jobId)), 'forbidden');
});

// ---------------------------------------------------------------- 0003 views

test('job_with_assignees view rolls up the crew, lead first', async () => {
  const { rows } = await db.query<{ title: string; crew_name: string; assignees: { name: string; role: string }[] }>(
    `select title, crew_name, assignees from job_with_assignees where tenant_id = '${T}' and title = 'Clock job'`,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].crew_name, 'Crew A+');
  assert.equal(rows[0].assignees.length, 2);
  assert.equal(rows[0].assignees[0].role, 'lead'); // lead sorted first
});

test('lead_inbox view counts by status', async () => {
  await inTx((q) => dispatch('lead.create', ctx(q), { source: 'text', name: 'Counter', phone: '+15550400' }));
  const { rows } = await db.query<{ new_count: number; open_count: number }>(
    `select new_count::int, open_count::int from lead_inbox where tenant_id = '${T}'`,
  );
  assert.ok(rows[0].new_count >= 1);
  assert.ok(rows[0].open_count >= rows[0].new_count);
});
