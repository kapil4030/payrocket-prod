/**
 * Migration 0009's two features over the real schema:
 * 1 · expense.log — a balanced ledger event ref'd to the job; job.costing and
 *     the QBO export pick it up with zero extra wiring;
 * 2 · change orders — tech proposes added work (pending line inside
 *     job.line_items), customer approves/declines from a job_change share
 *     link, the invoice only ever bills what was OK'd.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { logExpense } from '../functions/_shared/commands/expenses.ts';
import { proposeChange } from '../functions/_shared/commands/changes.ts';
import { jobCosting } from '../functions/_shared/commands/costing.ts';
import { exportJournal } from '../functions/_shared/commands/export.ts';
import { createInvoiceFromJob } from '../functions/_shared/commands/invoices.ts';
import { draftFromWords } from '../functions/_shared/commands/pricebook.ts';
import { createShareLink, decideShare, loadShare } from '../functions/_shared/share.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const CUST = newId();
const JOB = newId();
const NOW = '2026-09-06T12:00:00Z';
const SECRET = 'test-secret-test-secret-test-secret!';

let db: PGlite;
const q = (): Q => db as unknown as Q;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus Webb', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Linda Harper', '+15550100');
    insert into job (id, tenant_id, customer_id, title, trade, status, technician_id, line_items) values
      ('${JOB}', '${T}', '${CUST}', 'AC replacement', 'HVAC', 'in_progress', '${MARCUS}',
       '[{"description":"Condenser","qty":1,"unit_cents":390000}]');
    insert into price_book_item (tenant_id, id, name, description, trade, unit, unit_price_cents, active) values
      ('${T}', 'pb-1', 'Water heater flush', '', 'plumbing', 'each', 18000, true),
      ('${T}', 'pb-2', 'Tankless water heater install', '', 'plumbing', 'each', 380000, true),
      ('${T}', 'pb-3', 'Drain snake', '', 'plumbing', 'each', 19500, true);
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (qq: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({
  db: qq, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, ...over,
});

test('expense.log: balanced ledger event on the job — costing and the journal export see it', async () => {
  const out = await inTx((tx) => logExpense(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), {
    jobId: JOB, amountCents: 4200, description: 'Fittings from the supply house',
  }));
  assert.equal(out.amountCents, 4200);

  // The postings balance and ref the job.
  const { rows: post } = await db.query<{ sum: string | number; n: number }>(
    `select coalesce(sum(delta_cents), 0) as sum, count(*)::int as n from ledger_posting where tenant_id = '${T}' and event_id = '${out.eventId}'`,
  );
  assert.equal(Number(post[0].sum), 0);
  assert.ok(post[0].n >= 2);

  // job.costing picks it up (owner sets no rates here — labor 0, expense 4200).
  const c = await inTx((tx) => jobCosting(ctx(tx), JOB));
  assert.equal(c.expenseCents, 4200);

  // The QBO export carries it under Job Expenses.
  const j = await inTx((tx) => exportJournal(ctx(tx)));
  assert.match(j.csv, /Fittings from the supply house/);
  assert.match(j.csv, /Job Expenses/);

  // Garbage is refused.
  await assert.rejects(inTx((tx) => logExpense(ctx(tx), { jobId: JOB, amountCents: 0, description: 'x' })),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'invalid_expense');
  await assert.rejects(inTx((tx) => logExpense(ctx(tx), { jobId: 'nope', amountCents: 100, description: 'x' })),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'not_found');
});

test('change order: propose → customer text → approve from the link → invoice bills it', async () => {
  // Tech proposes; the pending line lands inside job.line_items.
  const p = await inTx((tx) => proposeChange(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), {
    jobId: JOB, description: 'Expansion valve', qty: 1, unitCents: 8000,
  }));
  assert.equal(p.pendingCount, 1);

  // The owner hears about the proposal (auto), in dollars.
  const { rows: prop } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'job.change_proposed'`,
  );
  const evP = await toDomainEvent(q(), T, prop[0]);
  assert.ok(evP && evP.type === 'job.change_proposed');
  const noticeP = decide(evP, { now: NOW }).find((x) => x.action.kind === 'notify_owner');
  assert.ok(noticeP && noticeP.trust === 'auto');
  assert.match((noticeP.action as { body: string }).body, /Expansion valve.*\$80\.00/s);

  // Staff mint the customer link; the share.created event texts the OK request.
  const link = await inTx((tx) => createShareLink(tx, SECRET, { tenantId: T, actorRole: 'technician', actorId: MARCUS }, 'job_change', JOB));
  const { rows: shares } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'share.created'`,
  );
  const evS = await toDomainEvent(q(), T, shares[shares.length - 1]);
  assert.ok(evS && evS.type === 'share.created' && evS.shareKind === 'job_change');
  assert.equal(evS.totalCents, 8000); // only the pending work, not the whole job
  const text = decide(evS, { now: NOW }).find((x) => x.action.kind === 'send_share_link');
  assert.ok(text && text.trust === 'auto');
  assert.match((text.action as { text: string }).text, /quick OK needed.*\$80\.00/s);

  // The customer's page shows ONLY the added work.
  const view = await loadShare(q(), SECRET, link.code);
  assert.equal(view.lineItems.length, 1);
  assert.equal(view.totalCents, 8000);
  assert.ok(view.decidable);

  // Approve: the line flips, the owner is told, and the link goes quiet.
  const out = await inTx((tx) => decideShare(tx, SECRET, link.code, 'approve'));
  assert.equal(out.approved, true);
  const { rows: items } = await db.query<{ line_items: { approval?: string }[] }>(`select line_items from job where id = '${JOB}'`);
  assert.equal(items[0].line_items.filter((li) => li.approval === 'approved').length, 1);
  const { rows: dec } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'job.change_decided'`,
  );
  const evD = await toDomainEvent(q(), T, dec[0]);
  assert.ok(evD && evD.type === 'job.change_decided' && evD.approved === true);
  const after = await loadShare(q(), SECRET, link.code);
  assert.ok(!after.decidable);
  await assert.rejects(inTx((tx) => decideShare(tx, SECRET, link.code, 'approve')),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'nothing_pending');
});

test('declined added work never bills: the invoice carries only ordinary + approved lines', async () => {
  // A second proposal, declined this time.
  await inTx((tx) => proposeChange(ctx(tx), { jobId: JOB, description: 'Duct sealing upsell', qty: 1, unitCents: 60000 }));
  await inTx((tx) => (async () => {
    const { decideJobChange } = await import('../functions/_shared/commands/changes.ts');
    return decideJobChange(ctx(tx), JOB, false);
  })());

  await db.exec(`update job set status = 'completed' where id = '${JOB}'`);
  const inv = await inTx((tx) => createInvoiceFromJob(ctx(tx), JOB));
  // 390000 condenser + 8000 approved valve; the declined 60000 never appears.
  assert.equal(Number(inv.amount_cents), 398000);
  const { rows: stored } = await db.query<{ line_items: unknown }>(`select line_items from invoice where id = '${inv.id}'`);
  assert.ok(!JSON.stringify(stored[0].line_items).includes('Duct sealing'));
});

test('driveway estimating: plain words draft price-book lines; the tankless lookalike stays out', async () => {
  const out = await inTx((tx) => draftFromWords(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), {
    words: 'water heater is shot, needs a full flush, and run a drain snake on the slow shower', trade: 'plumbing',
  }));
  assert.deepEqual(out.matchedNames.sort(), ['Drain snake', 'Water heater flush']);
  assert.equal(out.lineItems.reduce((s, li) => s + li.qty * li.unitCents, 0), 37500);
  await assert.rejects(inTx((tx) => draftFromWords(ctx(tx), { words: '   ' })),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'invalid_words');
});

test('a billed job refuses new change orders', async () => {
  await assert.rejects(inTx((tx) => proposeChange(ctx(tx), { jobId: JOB, description: 'Late add', qty: 1, unitCents: 100 })),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'already_invoiced');
});

test('r5 M4: a technician cannot record the customer\'s yes, and cannot propose on a job they are not on', async () => {
  const { decideJobChange } = await import('../functions/_shared/commands/changes.ts');
  await inTx((tx) => proposeChange(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), { jobId: JOB, description: 'Extra line set', qty: 1, unitCents: 25000 })).catch(() => undefined);
  await assert.rejects(inTx((tx) => decideJobChange(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), JOB, true)),
    (e: Error) => (e as CommandError).code === 'forbidden');
  const OTHER = newId();
  await db.exec(`insert into app_user (id, tenant_id, role, name, phone) values ('${OTHER}', '${T}', 'technician', 'Off-job', '+15550009')`);
  await assert.rejects(inTx((tx) => proposeChange(ctx(tx, { actorId: OTHER, actorRole: 'technician' }), { jobId: JOB, description: 'x', qty: 1, unitCents: 100 })),
    /not on this job/);
});
