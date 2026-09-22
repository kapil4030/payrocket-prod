/**
 * Contract tests for the customers + leads commands, run against the REAL
 * schema (0001 + 0002 on PGlite). Commands receive a handle already inside a
 * transaction — here each test runs in its own transaction we commit, matching
 * the Edge Function wrapper's sql.begin(...).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createCustomer, updateCustomer } from '../functions/_shared/commands/customers.ts';
import { archiveLead, convertLead, createLead } from '../functions/_shared/commands/leads.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const T2 = newId();
const OWNER = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${T2}', 'Other Co', 'other');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001');
  `);
});
after(async () => { await db.close(); });

/** Run a command inside a committed transaction, like the Edge wrapper does. */
async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}

const ctx = (q: Q, over: Partial<CommandCtx> = {}): CommandCtx => ({
  db: q,
  tenantId: T,
  actorId: OWNER,
  actorRole: 'owner',
  now: () => NOW,
  ...over,
});

async function rejectsCommand(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: Error) => {
    assert.ok(e instanceof CommandError, `expected CommandError, got ${e.name}: ${e.message}`);
    assert.equal((e as CommandError).code, code);
    return true;
  });
}

test('customer.create inserts the row and logs the activity', async () => {
  const c = await inTx((q) => createCustomer(ctx(q), { name: 'Jane Doe', phone: '+15550100', address: '12 Oak St' }));
  assert.equal(c.name, 'Jane Doe');
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int n from activity_log where tenant_id = '${T}' and action = 'customer_created' and entity_id = '${c.id}'`,
  );
  assert.equal(rows[0].n, 1);
});

test('customer.create refuses a technician actor and blank fields', async () => {
  await rejectsCommand(inTx((q) => createCustomer(ctx(q, { actorRole: 'technician' }), { name: 'X', phone: '1' })), 'forbidden');
  await rejectsCommand(inTx((q) => createCustomer(ctx(q), { name: '  ', phone: '+15550101' })), 'invalid_customer');
  await rejectsCommand(inTx((q) => createCustomer(ctx(q), { name: 'No Phone', phone: '' })), 'invalid_customer');
});

test('customer.update patches only what is sent, and can clear email', async () => {
  const c = await inTx((q) => createCustomer(ctx(q), { name: 'Pat Lee', phone: '+15550102', email: 'pat@example.com' }));
  const u1 = await inTx((q) => updateCustomer(ctx(q), c.id, { address: '77 Pine Ave' }));
  assert.equal(u1.address, '77 Pine Ave');
  assert.equal(u1.email, 'pat@example.com'); // untouched
  const u2 = await inTx((q) => updateCustomer(ctx(q), c.id, { email: null }));
  assert.equal(u2.email, null); // explicitly cleared
});

test('customer.update is tenant-scoped — another tenant cannot reach the row', async () => {
  const c = await inTx((q) => createCustomer(ctx(q), { name: 'Scoped', phone: '+15550103' }));
  await rejectsCommand(inTx((q) => updateCustomer(ctx(q, { tenantId: T2 }), c.id, { name: 'Stolen' })), 'not_found');
});

test('lead.create writes the lead, the outbox event, and the activity row together', async () => {
  const lead = await inTx((q) =>
    createLead(ctx(q), { source: 'text', name: 'Derek Nguyen', phone: '+15550200', trade: 'HVAC', message: 'AC died, 98° out' }),
  );
  assert.equal(lead.status, 'new');
  const { rows: outbox } = await db.query<{ payload: { leadId: string } }>(
    `select payload from domain_event_outbox where tenant_id = '${T}' and type = 'lead.created'`,
  );
  assert.equal(outbox.at(-1)!.payload.leadId, lead.id);
  const { rows: log } = await db.query<{ n: number }>(
    `select count(*)::int n from activity_log where action = 'lead_created' and entity_id = '${lead.id}'`,
  );
  assert.equal(log[0].n, 1);
});

test('lead.create refuses an uncontactable lead', async () => {
  await rejectsCommand(inTx((q) => createLead(ctx(q), { source: 'website', name: 'Ghost' })), 'invalid_lead');
});

test('lead.convert creates the customer + draft estimate atomically and stamps the links', async () => {
  const lead = await inTx((q) =>
    createLead(ctx(q), { source: 'email', name: 'Sofia Alvarez', email: 'sofia@example.com', trade: 'Plumbing' }),
  );
  const res = await inTx((q) =>
    convertLead(ctx(q), lead.id, {
      address: '9 River Rd',
      estimate: { title: 'Kitchen sink re-plumb', trade: 'Plumbing', lineItems: [{ description: 'Labor', qty: 3, unitCents: 12500 }] },
    }),
  );
  assert.equal(res.lead.status, 'converted');
  assert.equal(res.lead.converted_customer_id, res.customerId);
  assert.equal(res.lead.converted_estimate_id, res.estimateId);
  const { rows: est } = await db.query<{ total_cents: string | number; status: string; customer_id: string }>(
    `select total_cents, status, customer_id from estimate where id = '${res.estimateId}'`,
  );
  assert.equal(Number(est[0].total_cents), 37500);
  assert.equal(est[0].status, 'draft');
  assert.equal(est[0].customer_id, res.customerId);
});

test('lead.convert refuses a second conversion — and the failed transaction leaves no orphan customer', async () => {
  const lead = await inTx((q) => createLead(ctx(q), { source: 'phone', name: 'Repeat Caller', phone: '+15550201' }));
  await inTx((q) => convertLead(ctx(q), lead.id));
  const before = await db.query<{ n: number }>(`select count(*)::int n from customer where tenant_id = '${T}'`);
  await rejectsCommand(inTx((q) => convertLead(ctx(q), lead.id)), 'already_converted');
  const after_ = await db.query<{ n: number }>(`select count(*)::int n from customer where tenant_id = '${T}'`);
  assert.equal(after_.rows[0].n, before.rows[0].n); // the aborted tx rolled its customer insert back
});

test('lead.archive closes an open lead and refuses to touch a converted one', async () => {
  const lead = await inTx((q) => createLead(ctx(q), { source: 'referral', name: 'Not Now', phone: '+15550202' }));
  await inTx((q) => archiveLead(ctx(q), lead.id));
  const { rows } = await db.query<{ status: string }>(`select status from lead where id = '${lead.id}'`);
  assert.equal(rows[0].status, 'archived');
  const conv = await inTx((q) => createLead(ctx(q), { source: 'text', name: 'Won', phone: '+15550203' }));
  await inTx((q) => convertLead(ctx(q), conv.id));
  await rejectsCommand(inTx((q) => archiveLead(ctx(q), conv.id)), 'not_found');
});
