/**
 * Applies 0001 + 0002 to an in-process Postgres (PGlite) and asserts the
 * operations-spine schema added Sep 1 (leads, crews, multi-assignee jobs,
 * business settings): its constraints, the one-lead-per-job invariant, RLS on
 * every new table, and the Sep-1 owner-decision defaults. `expectError`
 * asserts the DATABASE refuses the bad write, not the app.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const T2 = newId();
const OWNER = newId();
const TECH1 = newId();
const TECH2 = newId();
const CUST = newId();
const CREW = newId();
const JOB = newId();

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${T2}', 'Other Co', 'other');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${TECH1}', '${T}', 'technician', 'Marcus', '+15550002'),
      ('${TECH2}', '${T}', 'technician', 'Dana', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
    insert into job (id, tenant_id, customer_id, title, trade) values ('${JOB}', '${T}', '${CUST}', 'AC repair', 'HVAC');
  `);
});
after(async () => { await db.close(); });

async function expectError(sql: string, pattern: RegExp) {
  await assert.rejects(db.exec(sql), (e: Error) => pattern.test(e.message) || (() => { throw new Error(`wrong error: ${e.message}`); })());
  await db.exec('rollback').catch(() => {});
}

test('every new table carries the tenant_isolation RLS policy', async () => {
  const { rows } = await db.query<{ tablename: string }>(
    `select tablename from pg_policies where policyname = 'tenant_isolation'
       and tablename in ('lead','crew','crew_member','job_assignment','business_settings')`,
  );
  assert.deepEqual(rows.map((r) => r.tablename).sort(), ['business_settings', 'crew', 'crew_member', 'job_assignment', 'lead']);
});

test('lead must be contactable (phone or email)', async () => {
  await expectError(
    `insert into lead (id, tenant_id, source, name) values ('${newId()}', '${T}', 'website', 'No Contact')`,
    /lead_contactable/,
  );
  await db.exec(`insert into lead (id, tenant_id, source, name, phone, message)
                 values ('${newId()}', '${T}', 'text', 'Derek Nguyen', '+15550200', 'AC stopped blowing cold')`);
});

test('a lead cannot be marked converted without a customer link', async () => {
  const id = newId();
  await db.exec(`insert into lead (id, tenant_id, source, name, email) values ('${id}', '${T}', 'email', 'Sofia', 's@example.com')`);
  await expectError(`update lead set status = 'converted' where id = '${id}'`, /lead_converted_has_customer/);
  await db.exec(`update lead set status = 'converted', converted_customer_id = '${CUST}', decided_at = now() where id = '${id}'`);
});

test('crew membership: lead + members insert; crew hangs off the tenant', async () => {
  await db.exec(`insert into crew (id, tenant_id, name, lead_user_id) values ('${CREW}', '${T}', 'Crew A', '${TECH1}')`);
  await db.exec(`insert into crew_member (tenant_id, crew_id, user_id, position) values
    ('${T}', '${CREW}', '${TECH1}', 0), ('${T}', '${CREW}', '${TECH2}', 1)`);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from crew_member where crew_id = '${CREW}'`);
  assert.equal(rows[0].n, 2);
});

test('a job can be scheduled to a crew (job.crew_id FK)', async () => {
  await db.exec(`update job set crew_id = '${CREW}' where id = '${JOB}'`);
  await expectError(`update job set crew_id = '${newId()}' where id = '${JOB}'`, /foreign key/i);
});

test('at most ONE lead assignee per job — the database refuses a second', async () => {
  await db.exec(`insert into job_assignment (tenant_id, job_id, user_id, role) values
    ('${T}', '${JOB}', '${TECH1}', 'lead'), ('${T}', '${JOB}', '${TECH2}', 'member')`);
  await expectError(
    `update job_assignment set role = 'lead' where job_id = '${JOB}' and user_id = '${TECH2}'`,
    /job_assignment_one_lead/,
  );
});

test('assignment clock times must be ordered, and clock-out needs a clock-in', async () => {
  await expectError(
    `update job_assignment set clock_out_at = '2026-09-01T10:00:00Z' where job_id = '${JOB}' and user_id = '${TECH1}'`,
    /assignment_clock_order/,
  );
  await db.exec(`update job_assignment set clock_in_at = '2026-09-01T09:00:00Z', clock_out_at = '2026-09-01T11:30:00Z'
                 where job_id = '${JOB}' and user_id = '${TECH1}'`);
});

test('business_settings defaults are the Sep-1 owner decisions (by-hours, lead-only close)', async () => {
  await db.exec(`insert into business_settings (tenant_id) values ('${T}')`);
  const { rows } = await db.query<{ commission_split: string; any_member_can_close: boolean }>(
    `select commission_split, any_member_can_close from business_settings where tenant_id = '${T}'`,
  );
  assert.equal(rows[0].commission_split, 'hours');
  assert.equal(rows[0].any_member_can_close, false);
});

test('RLS isolates leads by tenant for non-owner roles', async () => {
  // A restricted role sees only its tenant's rows; postgres/superuser bypasses
  // RLS, so exercise the policy through a dedicated non-superuser role.
  await db.exec(`create role app_rls login; grant usage on schema public to app_rls;
                 grant select on lead to app_rls;`);
  await db.exec(`set role app_rls; set app.tenant_id = '${T2}'`);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from lead`);
  await db.exec('reset role');
  assert.equal(rows[0].n, 0); // tenant T's leads are invisible to tenant T2
});

test('the new enum values landed (usable after the migration transaction)', async () => {
  await db.exec(`insert into domain_event_outbox (id, tenant_id, type, payload)
                 values ('${newId()}', '${T}', 'lead.created', '{}')`);
  await db.exec(`insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description)
                 values ('${newId()}', '${T}', '${OWNER}', 'owner', 'lead_created', 'lead', 'x', 'Lead captured')`);
});
