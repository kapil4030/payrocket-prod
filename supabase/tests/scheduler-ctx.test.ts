/** The worker's scheduling eyes on the real schema: crew members outrank
 * outsiders, the lightest day wins, reasons read like a dispatcher wrote
 * them, and the estimate.approved policy now names a real tech. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { Q } from '../functions/_shared/commands/context.ts';
import { suggestTechnicianFor } from '../functions/_shared/scheduler-ctx.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();

let db: PGlite;
const q: Q = { query: (text, params) => db.query(text, params) as Promise<{ rows: never[] }> };

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('owner', '${T}', 'owner', 'Kapil', '+15550001'),
      ('marcus', '${T}', 'technician', 'Marcus Reed', '+15550002'),
      ('dana', '${T}', 'technician', 'Dana Ortiz', '+15550003'),
      ('sam', '${T}', 'technician', 'Sam Whitaker', '+15550004');
    insert into customer (id, tenant_id, name, phone) values ('c1', '${T}', 'Jane', '+15550100');
    insert into crew (id, tenant_id, name, lead_user_id) values ('crew-a', '${T}', 'Crew A', 'marcus');
    insert into crew_member (tenant_id, crew_id, user_id, position) values
      ('${T}', 'crew-a', 'marcus', 0), ('${T}', 'crew-a', 'dana', 1);

    -- Tuesday: Marcus is buried, Dana has one, Sam is free (but not in the crew).
    insert into job (id, tenant_id, customer_id, title, trade, status, date, crew_id) values
      ('busy1', '${T}', 'c1', 'Job 1', 'HVAC', 'scheduled', '2026-09-08', null),
      ('busy2', '${T}', 'c1', 'Job 2', 'HVAC', 'scheduled', '2026-09-08', null),
      ('busy3', '${T}', 'c1', 'Job 3', 'HVAC', 'scheduled', '2026-09-08', null),
      ('target', '${T}', 'c1', 'New crew job', 'HVAC', 'scheduled', '2026-09-08', 'crew-a'),
      ('loose',  '${T}', 'c1', 'No-crew job', 'HVAC', 'unscheduled', null, null);
    insert into job_assignment (tenant_id, job_id, user_id, role) values
      ('${T}', 'busy1', 'marcus', 'lead'), ('${T}', 'busy2', 'marcus', 'lead'),
      ('${T}', 'busy3', 'dana', 'lead');
  `);
});
after(async () => { await db.close(); });

test('crew membership outranks raw availability; load breaks the crew tie', async () => {
  // Sam is totally free but NOT on Crew A — Dana (crew, 1 job) beats him and
  // beats buried Marcus (crew, 2 jobs).
  const s = await suggestTechnicianFor(q, T, 'target');
  assert.ok(s);
  assert.equal(s.technicianId, 'dana');
  assert.match(s.reason, /Dana Ortiz/);
  assert.match(s.reason, /crew/);
  assert.match(s.reason, /2026-09-08/);
});

test('a crewless, dateless job goes to the overall lightest tech', async () => {
  const s = await suggestTechnicianFor(q, T, 'loose');
  assert.ok(s);
  assert.equal(s.technicianId, 'sam', 'Sam has zero active assignments');
  assert.match(s.reason, /Sam Whitaker is/);
});

test('no technicians → null → the policy routes to a person', async () => {
  const T2 = newId();
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T2}', 'Solo Co', 'solo');
    insert into app_user (id, tenant_id, role, name, phone) values ('${newId()}', '${T2}', 'owner', 'Solo', '+15559999');
    insert into customer (id, tenant_id, name, phone) values ('c2', '${T2}', 'X', '+15559998');
    insert into job (id, tenant_id, customer_id, title, trade, status) values ('j2', '${T2}', 'c2', 'Lonely job', 'HVAC', 'unscheduled');
  `);
  assert.equal(await suggestTechnicianFor(q, T2, 'j2'), null);
  const ps = decide(
    { type: 'estimate.approved', at: '2026-09-02T12:00:00Z', estimateId: 'e', jobId: 'j2', customerId: 'c2', totalCents: 50000 },
    { now: '2026-09-02T12:00:00Z' },
  );
  assert.equal(ps[0].trust, 'human');
});

test('the whole point: estimate.approved now drafts a NAMED assignment', async () => {
  const s = await suggestTechnicianFor(q, T, 'target');
  const ps = decide(
    { type: 'estimate.approved', at: '2026-09-02T12:00:00Z', estimateId: 'e', jobId: 'target', customerId: 'c1', totalCents: 340000 },
    { now: '2026-09-02T12:00:00Z', suggestTechnician: () => s },
  );
  assert.equal(ps[0].action.kind, 'assign_job');
  assert.equal(ps[0].trust, 'draft');
  assert.match(ps[0].rationale, /Dana Ortiz/);
});
