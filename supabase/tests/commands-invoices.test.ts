/**
 * Contract tests for invoicing — the current END of the spine (Sep-1: money
 * flows deferred; invoices are created and sent, never collected here). The
 * important claims: amounts come from line items, sending books the balanced
 * invoice_issued event exactly once (idempotent), the job flips to invoiced,
 * the DB's one-live-invoice-per-job index holds, and voiding reverses the
 * books and reopens the job.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createInvoice, createInvoiceFromJob, sendInvoice, voidInvoice } from '../functions/_shared/commands/invoices.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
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
async function completedJob(title: string, withItems = true): Promise<string> {
  const id = newId();
  const items = withItems ? `[{"description":"Labor","qty":2,"unit_cents":12500},{"description":"Parts","qty":1,"unit_cents":8000}]` : '[]';
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade, status, line_items)
                 values ('${id}', '${T}', '${CUST}', '${title}', 'HVAC', 'completed', '${items}')`);
  return id;
}
async function receivables(): Promise<number> {
  const { rows } = await db.query<{ sum: string | null }>(
    `select sum(delta_cents)::text sum from ledger_posting where tenant_id = '${T}' and account = 'business:receivables'`,
  );
  return Number(rows[0].sum ?? 0);
}

test('invoice.createFromJob needs a completed job with line items, and computes the amount', async () => {
  const open = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, title, trade, status) values ('${open}', '${T}', '${CUST}', 'WIP', 'HVAC', 'scheduled')`);
  await rejectsCommand(inTx((q) => createInvoiceFromJob(ctx(q), open)), 'not_completed');
  const empty = await completedJob('No items', false);
  await rejectsCommand(inTx((q) => createInvoiceFromJob(ctx(q), empty)), 'no_line_items');

  const jobId = await completedJob('Blower repair');
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  assert.equal(Number(inv.amount_cents), 33000);
  assert.equal(inv.status, 'draft');
  assert.equal(inv.job_id, jobId);
});

test('invoice.send books invoice_issued (receivables +, revenue −), stamps dates, flips the job', async () => {
  const before_ = await receivables();
  const jobId = await completedJob('AC replacement');
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  const sent = await inTx((q) => sendInvoice(ctx(q), inv.id));
  assert.equal(sent.status, 'sent');
  assert.equal(sent.issued_on && new Date(sent.issued_on as string).toISOString().slice(0, 10), '2026-09-01');
  assert.equal(sent.due_on && new Date(sent.due_on as string).toISOString().slice(0, 10), '2026-09-15'); // net 14

  assert.equal(await receivables(), before_ + 33000);
  const { rows: rev } = await db.query<{ delta_cents: string }>(
    `select p.delta_cents from ledger_posting p join ledger_event e on e.id = p.event_id
     where e.refs ->> 'invoice_id' = '${inv.id}' and p.account = 'business:revenue'`,
  );
  assert.equal(Number(rev[0].delta_cents), -33000); // balanced against the receivable
  const { rows: job } = await db.query<{ status: string }>(`select status from job where id = '${jobId}'`);
  assert.equal(job[0].status, 'invoiced');
});

test('sending twice is refused, and the ledger write is idempotent regardless', async () => {
  const jobId = await completedJob('Duct sealing');
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await rejectsCommand(inTx((q) => sendInvoice(ctx(q), inv.id)), 'not_draft');
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int n from ledger_event where tenant_id = '${T}' and idempotency_key = 'invoice_issued:${inv.id}'`,
  );
  assert.equal(rows[0].n, 1);
});

test('the DB refuses a second live invoice on the same job', async () => {
  const jobId = await completedJob('Heat pump tune-up');
  await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  await assert.rejects(
    db.exec(`insert into invoice (id, tenant_id, customer_id, job_id, title, amount_cents)
             values ('${newId()}', '${T}', '${CUST}', '${jobId}', 'dup', 100)`),
    /invoice_one_per_job/,
  );
  await db.exec('rollback').catch(() => {});
});

test('void reverses the books and reopens the job; the reversal nets receivables to zero for that invoice', async () => {
  const jobId = await completedJob('Compressor swap');
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  const before_ = await receivables();
  const voided = await inTx((q) => voidInvoice(ctx(q), inv.id));
  assert.equal(voided.status, 'void');
  assert.equal(await receivables(), before_ - 33000);
  const { rows: job } = await db.query<{ status: string }>(`select status from job where id = '${jobId}'`);
  assert.equal(job[0].status, 'completed'); // back to invoiceable
  // and now a fresh invoice on the job is allowed (the void freed the partial index)
  const again = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  assert.equal(Number(again.amount_cents), 33000);
});

test("lineage: an estimate-born invoice's ledger event carries estimate_id in refs", async () => {
  const estId = newId();
  await db.exec(`insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status)
                 values ('${estId}', '${T}', '${CUST}', 'From quote', 'HVAC', '[]', 33000, 'approved')`);
  const jobId = newId();
  await db.exec(`insert into job (id, tenant_id, customer_id, estimate_id, title, trade, status, line_items)
                 values ('${jobId}', '${T}', '${CUST}', '${estId}', 'Quoted work', 'HVAC', 'completed',
                 '[{"description":"Labor","qty":2,"unit_cents":12500},{"description":"Parts","qty":1,"unit_cents":8000}]')`);
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), jobId));
  assert.equal(inv.estimate_id, estId, 'the invoice row inherits the estimate');
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  const { rows } = await db.query<{ estimate_id: string | null }>(
    `select refs ->> 'estimate_id' as estimate_id from ledger_event where tenant_id = '${T}' and refs ->> 'invoice_id' = '${inv.id}'`,
  );
  assert.equal(rows[0].estimate_id, estId, 'money lineage reaches back to the quote');
});

test('a standalone invoice works without a job; voiding a DRAFT touches no ledger', async () => {
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: CUST, title: 'Filter delivery', lineItems: [{ description: 'Filters', qty: 4, unitCents: 1500 }] }));
  assert.equal(Number(inv.amount_cents), 6000);
  const before_ = await receivables();
  await inTx((q) => voidInvoice(ctx(q), inv.id));
  assert.equal(await receivables(), before_); // no invoice_issued was ever booked
});
