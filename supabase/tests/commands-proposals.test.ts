/**
 * proposal.approve / proposal.dismiss + executeAction — the human half of the
 * trust loop, contract-tested on the real schema. Approving a draft executes
 * the SAME code path the worker's auto executions use; a rail that doesn't
 * exist refuses honestly and the transaction rolls back whole.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { dispatch } from '../functions/_shared/commands/registry.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const NOW = '2026-09-02T15:00:00Z';

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002');
    insert into business_settings (tenant_id) values ('${T}');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'James Brown', '+15550101');
    insert into job (id, tenant_id, customer_id, title, trade, status, line_items) values
      ('job-done', '${T}', 'cust-1', 'Igniter swap', 'HVAC', 'completed',
       '[{"description":"Igniter","qty":1,"unit_cents":6500},{"description":"Labor","qty":2,"unit_cents":12500}]'),
      ('job-new', '${T}', 'cust-1', 'Fan install', 'Electrical', 'unscheduled', '[]');
  `);
});
after(async () => { await db.close(); });

async function run<R>(name: string, input: unknown, over: Partial<CommandCtx> = {}): Promise<R> {
  return db.transaction(async (tx) => {
    const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over };
    return dispatch(name, ctx, input) as Promise<R>;
  });
}

async function seedProposal(action: object, trust = 'draft'): Promise<string> {
  const id = newId();
  await db.query(
    `insert into proposal (id, tenant_id, event, action, trust, rationale, status)
     values ($1, $2, '{"type":"test"}', $3, $4, 'because the policy said so', 'pending')`,
    [id, T, JSON.stringify(action), trust],
  );
  return id;
}

const rejects = async (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof CommandError && e.code === code);

test('approve a draft_invoice proposal: invoice drafted, proposal stamped, activity logged', async () => {
  const pid = await seedProposal({ kind: 'draft_invoice', jobId: 'job-done', amount: 315 });
  const out = await run<{ status: string; decided_by: string }>('proposal.approve', { proposalId: pid });
  assert.equal(out.status, 'approved');
  assert.equal(out.decided_by, OWNER);

  const { rows: inv } = await db.query<{ amount_cents: string | number; status: string }>(
    `select amount_cents, status from invoice where tenant_id = '${T}' and job_id = 'job-done'`,
  );
  assert.equal(inv.length, 1);
  assert.equal(Number(inv[0].amount_cents), 31500);
  assert.equal(inv[0].status, 'draft');

  const { rows: log } = await db.query<{ description: string }>(
    `select description from activity_log where tenant_id = '${T}' and action = 'agent_approved'`,
  );
  assert.equal(log.length, 1);
  assert.match(log[0].description, /Invoice drafted/);
});

test('approve an assign_job proposal: the tech lands on the job via the jobs command', async () => {
  const pid = await seedProposal({ kind: 'assign_job', jobId: 'job-new', technicianId: MARCUS, technicianName: 'Marcus', reason: 'closest free tech' });
  await run('proposal.approve', { proposalId: pid });
  const { rows } = await db.query<{ technician_id: string; status: string }>(
    `select technician_id, status from job where id = 'job-new'`,
  );
  assert.equal(rows[0].technician_id, MARCUS);
  // assignment row exists too (assignTechnician writes it)
  const { rows: asg } = await db.query(`select 1 from job_assignment where job_id = 'job-new' and user_id = '${MARCUS}'`);
  assert.equal(asg.length, 1);
});

test('a decided proposal cannot be decided again', async () => {
  const pid = await seedProposal({ kind: 'notify_owner', title: 'Hi', body: 'x' });
  await run('proposal.approve', { proposalId: pid });
  await rejects(run('proposal.approve', { proposalId: pid }), 'already_decided');
  await rejects(run('proposal.dismiss', { proposalId: pid }), 'already_decided');
});

test('dismiss: stamps the decision and has no side effects', async () => {
  const pid = await seedProposal({ kind: 'draft_invoice', jobId: 'job-done', amount: 315 });
  const out = await run<{ status: string }>('proposal.dismiss', { proposalId: pid });
  assert.equal(out.status, 'dismissed');
  const { rows } = await db.query(`select 1 from invoice where tenant_id = '${T}' and job_id = 'job-done'`);
  assert.equal(rows.length, 1, 'still only the invoice from the earlier approve');
});

test('an action with no rail yet refuses, and the whole approve rolls back', async () => {
  const pid = await seedProposal({ kind: 'send_reminder', invoiceId: 'inv-x', channel: 'sms', text: 'pay up' });
  await rejects(run('proposal.approve', { proposalId: pid }), 'unsupported_action');
  const { rows } = await db.query<{ status: string }>(`select status from proposal where id = '${pid}'`);
  assert.equal(rows[0].status, 'pending', 'refused approval leaves the proposal undecided');
});

test('technicians cannot decide proposals; unknown ids 404', async () => {
  const pid = await seedProposal({ kind: 'notify_owner', title: 'Hi', body: 'x' });
  await rejects(run('proposal.approve', { proposalId: pid }, { actorId: MARCUS, actorRole: 'technician' }), 'forbidden');
  await rejects(run('proposal.approve', { proposalId: 'nope' }), 'not_found');
});
