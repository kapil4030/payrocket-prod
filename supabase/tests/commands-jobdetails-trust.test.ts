/** job.updateDetails (notes + checklist, assignee-gated) and settings.trust
 * (rule 7: the dial only tightens — the DATABASE refuses loosening, the
 * command turns that refusal into a clear 4xx). On the real schema. */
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
const SAM = newId();
const NOW = '2026-09-02T15:00:00Z';

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus', '+15550002'),
      ('${SAM}', '${T}', 'technician', 'Sam', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('c1', '${T}', 'Jane', '+15550100');
    insert into job (id, tenant_id, customer_id, title, trade, status, date) values
      ('j1', '${T}', 'c1', 'Igniter swap', 'HVAC', 'scheduled', '2026-09-02');
    insert into job_assignment (tenant_id, job_id, user_id, role) values ('${T}', 'j1', '${MARCUS}', 'lead');
  `);
});
after(async () => { await db.close(); });

async function run<R>(name: string, input: unknown, over: Partial<CommandCtx> = {}): Promise<R> {
  return db.transaction(async (tx) => {
    const ctx: CommandCtx = { db: tx as unknown as Q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over };
    return dispatch(name, ctx, input) as Promise<R>;
  });
}
const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof CommandError && e.code === code);

test('notes + checklist: the assigned tech works the list; outsiders are refused', async () => {
  const asMarcus = { actorId: MARCUS, actorRole: 'technician' as const };
  const out = await run<{ notes: string; checklist: { text: string; done: boolean }[] }>(
    'job.updateDetails',
    { jobId: 'j1', patch: { notes: 'Attic access through the garage.', checklist: [{ text: 'Check igniter', done: true }, { text: 'Test cycle', done: false }] } },
    asMarcus,
  );
  assert.equal(out.notes, 'Attic access through the garage.');
  assert.equal(out.checklist.filter((c) => c.done).length, 1);

  // Sam is not on this job.
  await rejects(
    run('job.updateDetails', { jobId: 'j1', patch: { notes: 'nope' } }, { actorId: SAM, actorRole: 'technician' }),
    'forbidden',
  );
  // Staff always may.
  const staff = await run<{ notes: string }>('job.updateDetails', { jobId: 'j1', patch: { notes: 'Owner note.' } });
  assert.equal(staff.notes, 'Owner note.');
  // Junk refuses.
  await rejects(run('job.updateDetails', { jobId: 'j1', patch: {} }), 'empty_patch');
  await rejects(run('job.updateDetails', { jobId: 'j1', patch: { checklist: [{ text: '', done: false }] } }), 'invalid_checklist');
  await rejects(run('job.updateDetails', { jobId: 'ghost', patch: { notes: 'x' } }), 'not_found');
});

test('the trust dial tightens — and the database refuses any loosening', async () => {
  const t1 = await run<{ trust_overrides: Record<string, string> }>('settings.trust', { overrides: { send_reminder: 'draft' } });
  assert.equal(t1.trust_overrides.send_reminder, 'draft');

  const t2 = await run<{ trust_overrides: Record<string, string> }>('settings.trust', { overrides: { send_reminder: 'human', assign_job: 'draft' } });
  assert.equal(t2.trust_overrides.send_reminder, 'human');
  assert.equal(t2.trust_overrides.assign_job, 'draft');

  // Loosening human → auto: invariant 11 says no, as a clear 4xx.
  await rejects(run('settings.trust', { overrides: { send_reminder: 'auto' } }), 'trust_only_tightens');
  // Unknown kinds and levels refuse too.
  await rejects(run('settings.trust', { overrides: { teleport_customer: 'human' } }), 'trust_only_tightens');
  await rejects(run('settings.trust', { overrides: { assign_job: 'sideways' } }), 'invalid_trust');
  await rejects(run('settings.trust', { overrides: {} }), 'empty_patch');
  // Owner-only.
  await rejects(
    run('settings.trust', { overrides: { assign_job: 'human' } }, { actorId: MARCUS, actorRole: 'technician' }),
    'forbidden',
  );

  // The tightened dial is on the trail.
  const { rows: log } = await db.query<{ description: string }>(
    `select description from activity_log where tenant_id = '${T}' and description like 'Assistant trust%' order by created_at`,
  );
  assert.equal(log.length, 2);
  assert.match(log[1].description, /send_reminder → human/);
});

test('checklist ops (docs/17 #8): concurrent adds and toggles MERGE instead of clobbering', async () => {
  type Out = { checklist: { text: string; done: boolean }[] };
  // Baseline list (whole-list write, the old path, still allowed).
  await run('job.updateDetails', { jobId: 'j1', patch: { checklist: [{ text: 'A', done: false }, { text: 'B', done: false }] } });

  // Phone 1 adds C while phone 2 toggles A — the second write no longer
  // erases the first's item, which is the exact docs/17 walkthrough loss.
  await run('job.updateDetails', { jobId: 'j1', patch: { checklistOps: [{ op: 'add', text: 'C' }] } });
  const merged = await run<Out>('job.updateDetails', { jobId: 'j1', patch: { checklistOps: [{ op: 'toggle', text: 'A', done: true }] } });
  assert.deepEqual(merged.checklist, [{ text: 'A', done: true }, { text: 'B', done: false }, { text: 'C', done: false }]);

  // remove; duplicate add is a no-op; toggling a vanished item is a no-op.
  const afterRemove = await run<Out>('job.updateDetails', { jobId: 'j1', patch: { checklistOps: [{ op: 'remove', text: 'B' }, { op: 'add', text: 'C' }, { op: 'toggle', text: 'B', done: true }] } });
  assert.deepEqual(afterRemove.checklist, [{ text: 'A', done: true }, { text: 'C', done: false }]);

  // Junk refuses: both shapes at once, unknown op, blank text.
  await rejects(run('job.updateDetails', { jobId: 'j1', patch: { checklist: [], checklistOps: [] } }), 'invalid_checklist');
  await rejects(run('job.updateDetails', { jobId: 'j1', patch: { checklistOps: [{ op: 'rename', text: 'A' }] } }), 'invalid_checklist');
  await rejects(run('job.updateDetails', { jobId: 'j1', patch: { checklistOps: [{ op: 'add', text: '  ' }] } }), 'invalid_checklist');
});
