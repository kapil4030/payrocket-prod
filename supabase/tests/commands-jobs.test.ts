/**
 * Contract tests for crews, assignment, and the job status machine — including
 * the Sep-1 owner decisions: exactly one lead per job, and lead-only close
 * unless business_settings.any_member_can_close.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { advanceJobStatus, assignCrew, assignTechnician, createCrew, rescheduleJob } from '../functions/_shared/commands/jobs.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId(); // crew lead
const DANA = newId();
const SAM = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;
let crewId: string;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002'),
      ('${DANA}', '${T}', 'technician', 'Dana', '+15550003'),
      ('${SAM}', '${T}', 'technician', 'Sam', '+15550004');
    insert into customer (id, tenant_id, name, phone, address) values ('${CUST}', '${T}', 'Jane Doe', '+15550100', '12 Oak St');
    insert into business_settings (tenant_id) values ('${T}');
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
async function newJob(title = 'AC repair'): Promise<string> {
  const id = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade) values ('${id}', '${T}', '${CUST}', '${title}', 'HVAC')`);
  return id;
}

test('crew.create requires the lead to be a member', async () => {
  await rejectsCommand(inTx((q) => createCrew(ctx(q), { name: 'Bad', memberIds: [DANA], leadId: MARCUS })), 'invalid_crew');
  const crew = await inTx((q) => createCrew(ctx(q), { name: 'Crew A', memberIds: [MARCUS, DANA, SAM], leadId: MARCUS }));
  crewId = crew.id;
  assert.equal(crew.lead_user_id, MARCUS);
});

test('crew assignment: full crew by default, crew lead becomes the job lead + technician_id', async () => {
  const jobId = await newJob();
  const job = await inTx((q) => assignCrew(ctx(q), jobId, { crewId, date: '2026-09-02' }));
  assert.equal(job.crew_id, crewId);
  assert.equal(job.technician_id, MARCUS); // denormalized lead
  assert.equal(job.status, 'scheduled');
  const { rows } = await db.query<{ user_id: string; role: string }>(
    `select user_id, role from job_assignment where job_id = '${jobId}' order by role`,
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.filter((r) => r.role === 'lead').map((r) => r.user_id), [MARCUS]);
});

test('day-drop: assigning a subset when the lead is off promotes a going member to visit lead', async () => {
  const jobId = await newJob('Ceiling fan install');
  const job = await inTx((q) => assignCrew(ctx(q), jobId, { crewId, assigneeIds: [DANA, SAM], date: '2026-09-03' }));
  assert.equal(job.technician_id, DANA); // first going member leads the visit
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from job_assignment where job_id = '${jobId}'`);
  assert.equal(rows[0].n, 2);
});

test('an outsider cannot be assigned as part of a crew visit', async () => {
  const jobId = await newJob();
  const outsider = newId();
  await db.exec(`insert into app_user (id, tenant_id, role, name, phone) values ('${outsider}', '${T}', 'technician', 'Stranger', '+15550005')`);
  await rejectsCommand(inTx((q) => assignCrew(ctx(q), jobId, { crewId, assigneeIds: [MARCUS, outsider] })), 'invalid_assignees');
});

test('solo assignment clears the crew and makes the tech the lead', async () => {
  const jobId = await newJob('Thermostat swap');
  const job = await inTx((q) => assignTechnician(ctx(q), jobId, DANA, { date: '2026-09-04' }));
  assert.equal(job.crew_id, null);
  assert.equal(job.technician_id, DANA);
  const { rows } = await db.query<{ role: string }>(`select role from job_assignment where job_id = '${jobId}'`);
  assert.deepEqual(rows.map((r) => r.role), ['lead']);
});

test('status machine: a crew MEMBER can advance to in_progress but only the LEAD closes', async () => {
  const jobId = await newJob('Furnace diagnostic');
  await inTx((q) => assignCrew(ctx(q), jobId, { crewId, date: '2026-09-02' }));
  // Dana (member) advances: scheduled → en_route → in_progress — fine.
  await inTx((q) => advanceJobStatus(ctx(q, { actorId: DANA, actorRole: 'technician' }), jobId));
  await inTx((q) => advanceJobStatus(ctx(q, { actorId: DANA, actorRole: 'technician' }), jobId));
  // Dana tries to CLOSE — refused: lead-only (Sep-1 decision).
  await rejectsCommand(inTx((q) => advanceJobStatus(ctx(q, { actorId: DANA, actorRole: 'technician' }), jobId)), 'lead_only');
  // Marcus (lead) closes; job.completed lands on the outbox.
  const done = await inTx((q) => advanceJobStatus(ctx(q, { actorId: MARCUS, actorRole: 'technician' }), jobId));
  assert.equal(done.status, 'completed');
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int n from domain_event_outbox where type = 'job.completed' and payload ->> 'jobId' = '${jobId}'`,
  );
  assert.equal(rows[0].n, 1);
});

test('flipping any_member_can_close lets a member close', async () => {
  await db.exec(`update business_settings set any_member_can_close = true where tenant_id = '${T}'`);
  const jobId = await newJob('Filter change');
  await inTx((q) => assignCrew(ctx(q), jobId, { crewId, date: '2026-09-02' }));
  for (let i = 0; i < 3; i++) await inTx((q) => advanceJobStatus(ctx(q, { actorId: SAM, actorRole: 'technician' }), jobId));
  const { rows } = await db.query<{ status: string }>(`select status from job where id = '${jobId}'`);
  assert.equal(rows[0].status, 'completed');
  await db.exec(`update business_settings set any_member_can_close = false where tenant_id = '${T}'`);
});

test('a tech not on the job cannot advance it; reschedule only moves open jobs', async () => {
  const jobId = await newJob('Sewer scope');
  await inTx((q) => assignTechnician(ctx(q), jobId, DANA, { date: '2026-09-05' }));
  await rejectsCommand(inTx((q) => advanceJobStatus(ctx(q, { actorId: SAM, actorRole: 'technician' }), jobId)), 'forbidden');
  const moved = await inTx((q) => rescheduleJob(ctx(q), jobId, { date: '2026-09-08' }));
  assert.equal(new Date(moved.date as string).toISOString().slice(0, 10), '2026-09-08');
  for (let i = 0; i < 3; i++) await inTx((q) => advanceJobStatus(ctx(q, { actorId: DANA, actorRole: 'technician' }), jobId));
  await rejectsCommand(inTx((q) => rescheduleJob(ctx(q), jobId, { date: '2026-09-09' })), 'not_movable');
});

test('the OWNER can be assigned to a job (solo shop — live-e2e finding Sep 22)', async () => {
  const jobId = await newJob('Solo owner job');
  const job = await inTx((q) => assignTechnician(ctx(q), jobId, OWNER, { date: '2026-09-03' }));
  assert.equal(job.technician_id, OWNER);
  assert.equal(job.status, 'scheduled');
});

test('an unparseable startAt is a 4xx invalid_slot, never a driver crash', async () => {
  const jobId = await newJob('Bad slot job');
  await rejectsCommand(
    inTx((q) => rescheduleJob(ctx(q), jobId, { date: '2026-09-03', startAt: '13:00' })),
    'invalid_slot',
  );
  await rejectsCommand(
    inTx((q) => assignTechnician(ctx(q), jobId, OWNER, { startAt: 'not-a-time' })),
    'invalid_slot',
  );
});
