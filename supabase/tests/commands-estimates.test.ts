/**
 * Contract tests for the estimate lifecycle (draft → sent → approved|declined)
 * against the real schema on PGlite. Approval must create the job atomically.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { approveEstimate, createEstimate, declineEstimate, sendEstimate, updateEstimate } from '../functions/_shared/commands/estimates.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
    insert into customer (id, tenant_id, name, phone, address) values ('${CUST}', '${T}', 'Jane Doe', '+15550100', '12 Oak St');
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
const LI = [{ description: 'Blower motor', qty: 1, unitCents: 28000 }, { description: 'Labor', qty: 2, unitCents: 12500 }];

test('estimate.create computes total_cents from line items — never trusts the caller', async () => {
  const e = await inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'Furnace repair', trade: 'HVAC', lineItems: LI }));
  assert.equal(Number(e.total_cents), 53000);
  assert.equal(e.status, 'draft');
});

test('estimate.create refuses a foreign customer and bad line items', async () => {
  await rejectsCommand(inTx((q) => createEstimate(ctx(q), { customerId: newId(), title: 'X', trade: 'HVAC' })), 'not_found');
  await rejectsCommand(
    inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'X', trade: 'HVAC', lineItems: [{ description: 'Bad', qty: 1, unitCents: 10.5 }] })),
    'invalid_line_item',
  );
});

test('estimate.update edits drafts only and recomputes the total', async () => {
  const e = await inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'Tune-up', trade: 'HVAC', lineItems: LI }));
  const u = await inTx((q) => updateEstimate(ctx(q), e.id, { lineItems: [{ description: 'Labor', qty: 1, unitCents: 9900 }] }));
  assert.equal(Number(u.total_cents), 9900);
  await inTx((q) => sendEstimate(ctx(q), e.id));
  await rejectsCommand(inTx((q) => updateEstimate(ctx(q), e.id, { title: 'Late edit' })), 'not_draft');
});

test('lifecycle: draft → sent → approved creates the job atomically and links both ways', async () => {
  const e = await inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'AC replacement', trade: 'HVAC', lineItems: LI }));
  await rejectsCommand(inTx((q) => approveEstimate(ctx(q), e.id)), 'not_sent'); // can't approve a draft
  await inTx((q) => sendEstimate(ctx(q), e.id));
  const { jobId, estimate } = await inTx((q) => approveEstimate(ctx(q), e.id));
  assert.equal(estimate.status, 'approved');
  assert.equal(estimate.job_id, jobId);
  const { rows: job } = await db.query<{ estimate_id: string; status: string; address: string; customer_id: string }>(
    `select estimate_id, status, address, customer_id from job where id = '${jobId}'`,
  );
  assert.equal(job[0].estimate_id, e.id);
  assert.equal(job[0].status, 'unscheduled');
  assert.equal(job[0].address, '12 Oak St'); // inherited from the customer
  assert.equal(job[0].customer_id, CUST);
  const { rows: outbox } = await db.query<{ payload: { jobId: string } }>(
    `select payload from domain_event_outbox where type = 'estimate.approved' order by created_at desc limit 1`,
  );
  assert.equal(outbox[0].payload.jobId, jobId);
});

test('a decided estimate cannot be re-decided', async () => {
  const e = await inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'Duct cleaning', trade: 'HVAC', lineItems: LI }));
  await inTx((q) => sendEstimate(ctx(q), e.id));
  await inTx((q) => approveEstimate(ctx(q), e.id));
  await rejectsCommand(inTx((q) => approveEstimate(ctx(q), e.id)), 'already_decided');
  await rejectsCommand(inTx((q) => declineEstimate(ctx(q), e.id)), 'not_sent');
});

test('decline stamps the decision; a declined quote cannot be approved', async () => {
  const e = await inTx((q) => createEstimate(ctx(q), { customerId: CUST, title: 'Thermostat swap', trade: 'HVAC', lineItems: LI }));
  await inTx((q) => sendEstimate(ctx(q), e.id));
  const d = await inTx((q) => declineEstimate(ctx(q), e.id));
  assert.equal(d.status, 'declined');
  await rejectsCommand(inTx((q) => approveEstimate(ctx(q), e.id)), 'not_sent');
});
