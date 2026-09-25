/**
 * Contract tests for the customer portal's second half (_shared/portal.ts):
 * visits, plans, balance, business phone, the message thread, and the four
 * customer actions. Every action is a customer→office 'app' message that
 * emits message.received (agent triage) — except access notes, which write
 * customer.property_notes. Scoping is tenant + customer + link epoch.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createCustomer, customerPortalLink, revokeCustomerLinks } from '../functions/_shared/commands/customers.ts';
import { createInvoice, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { createPlan } from '../functions/_shared/commands/plans.ts';
import { sendMessage } from '../functions/_shared/commands/messages.ts';
import { loadPortalExtras, portalAction, PORTAL_HOURLY_LIMIT } from '../functions/_shared/portal.ts';
import { loadVisit } from '../functions/_shared/share.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OTHER_T = newId();
const OWNER = newId();
const TECH = newId();
const NOW = '2026-09-01T12:00:00Z';
const NOW_MS = Date.parse(NOW);
const SECRET = 'portal-extras-secret';

let db: PGlite;
const rails = mockMessaging({ shareSecret: SECRET, shareBaseUrl: 'https://app.test/s/' });

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${OTHER_T}', 'Other Co', 'other');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}',  '${T}', 'technician', 'Rosa Diaz', '+15550002');
    insert into business_settings (tenant_id, site_phone, site_published) values ('${T}', '(555) 010-2000', true);
  `);
});
after(async () => { await db.close(); });

const inTx = <R>(fn: (q: Q) => Promise<R>): Promise<R> => db.transaction(async (tx) => fn(tx as unknown as Q));
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });
const isCode = (code: string) => (e: Error) => (e as CommandError).code === code;

async function setup() {
  const cust = await inTx((q) => createCustomer(ctx(q), { name: 'Pallavi Singhal', phone: `+1212555${Math.floor(1000 + Math.random() * 8999)}`, address: '12 Elm St' }));
  const { code } = await inTx((q) => customerPortalLink(ctx(q), cust.id));
  const upJob = newId();
  const doneJob = newId();
  await db.query(
    `insert into job (id, tenant_id, customer_id, title, trade, status, start_at, end_at) values
       ($1, $3, $4, 'AC repair', 'HVAC', 'scheduled', '2026-09-03T16:00:00Z', '2026-09-03T18:00:00Z'),
       ($2, $3, $4, 'Furnace tune-up', 'HVAC', 'completed', '2026-08-20T16:00:00Z', '2026-08-20T17:00:00Z')`,
    [upJob, doneJob, T, cust.id],
  );
  await db.query(`insert into job_assignment (tenant_id, job_id, user_id, role) values ($1, $2, $3, 'lead')`, [T, upJob, TECH]);
  return { cust, code, upJob, doneJob };
}

test('portal extras: visits with crew, past visit summary, plans, balance, phone, thread', async () => {
  const { cust, code, upJob, doneJob } = await setup();
  const inv = await inTx((q) => createInvoice(ctx(q), { customerId: cust.id, title: 'Filters', lineItems: [{ description: 'Filters', qty: 2, unitCents: 2_500 }] }));
  await inTx((q) => sendInvoice(ctx(q), inv.id));
  await inTx((q) => createInvoice(ctx(q), { customerId: cust.id, title: 'Draft only', lineItems: [{ description: 'x', qty: 1, unitCents: 9_900 }] }));
  await inTx((q) => createPlan(ctx(q), { customerId: cust.id, name: 'Comfort Club', cadenceMonths: 6, lineItems: [{ description: 'Tune-up', qty: 1, unitCents: 14_900 }], firstVisitOn: '2027-03-01' }));
  await inTx((q) => sendMessage(ctx(q), { customerId: cust.id, body: 'See you Wednesday!' }));

  const x = await inTx((q) => loadPortalExtras(q, SECRET, code, NOW_MS));
  assert.equal(x.business.phone, '(555) 010-2000');
  assert.equal(x.business.siteSlug, 'acme');
  assert.equal(x.customer.address, '12 Elm St');
  assert.equal(x.balanceDueCents, 5_000, 'sent invoice counts, draft does not');

  assert.deepEqual(x.visits.upcoming.map((v) => v.id), [upJob]);
  assert.deepEqual(x.visits.upcoming[0].techs, ['Rosa Diaz']);
  assert.equal(x.visits.upcoming[0].address, '12 Elm St', 'falls back to the customer address');
  assert.equal(x.visits.upcoming[0].summaryCode, null);
  assert.deepEqual(x.visits.past.map((v) => v.id), [doneJob]);
  const summary = await inTx((q) => loadVisit(q, SECRET, x.visits.past[0].summaryCode!, NOW_MS));
  assert.equal(summary.title, 'Furnace tune-up');

  assert.equal(x.plans.length, 1);
  assert.equal(x.plans[0].name, 'Comfort Club');
  assert.equal(x.plans[0].nextVisitOn, '2027-03-01');

  assert.ok(x.messages.some((m) => m.from === 'business' && m.body === 'See you Wednesday!'));
});

test('portal actions: message, crew note, service request, reschedule → app messages + triage events', async () => {
  const { cust, code, upJob, doneJob } = await setup();
  const act = (body: Record<string, unknown>) => inTx((q) => portalAction(q, SECRET, code, body, () => NOW));

  await act({ action: 'message', body: 'Is 4pm still ok?' });
  await act({ action: 'message', body: 'Dog is friendly', jobId: upJob });
  await act({ action: 'request', what: 'Water heater leaking', since: 'yesterday' });
  const r = await act({ action: 'reschedule', jobId: upJob, when: 'Friday morning' });
  assert.match(r.message, /stays as is until we confirm/);

  const { rows } = await db.query<{ body: string; channel: string; direction: string }>(
    `select body, channel, direction from message where tenant_id = $1 and customer_id = $2 order by created_at, id`, [T, cust.id]);
  const bodies = rows.map((m) => m.body);
  assert.ok(rows.every((m) => m.channel === 'app' && m.direction === 'in'));
  assert.ok(bodies.includes('Is 4pm still ok?'));
  assert.ok(bodies.some((b) => /^Note for the crew — AC repair \(2026-09-03\): Dog is friendly$/.test(b)));
  assert.ok(bodies.some((b) => b === 'New service request: Water heater leaking (started: yesterday)'));
  assert.ok(bodies.some((b) => /^Reschedule request — AC repair .*Friday morning$/.test(b)));

  const { rows: ev } = await db.query<{ n: number }>(
    `select count(*)::int as n from domain_event_outbox where tenant_id = $1 and type = 'message.received' and payload->>'customerId' = $2`, [T, cust.id]);
  assert.equal(ev[0].n, 4, 'each action is triaged like a texted reply');

  // the job must be this customer's AND open: completed visits can't be rescheduled
  await assert.rejects(act({ action: 'reschedule', jobId: doneJob, when: 'Monday' }), isCode('not_found'));
  await assert.rejects(act({ action: 'message', body: '   ' }), isCode('invalid_input'));
  await assert.rejects(act({ action: 'pay' }), isCode('invalid_input'));
});

test('access notes write property_notes and show back; long text is clipped', async () => {
  const { cust, code } = await setup();
  await inTx((q) => portalAction(q, SECRET, code, { action: 'access', notes: 'Gate 4412#, dog in yard' }, () => NOW));
  const x = await inTx((q) => loadPortalExtras(q, SECRET, code, NOW_MS));
  assert.equal(x.customer.accessNotes, 'Gate 4412#, dog in yard');
  await inTx((q) => portalAction(q, SECRET, code, { action: 'access', notes: 'x'.repeat(5000) }, () => NOW));
  const { rows } = await db.query<{ n: number }>(`select length(property_notes)::int as n from customer where id = $1`, [cust.id]);
  assert.equal(rows[0].n, 1000);
});

test('abuse: hourly cap, another customer\'s job, revoked link', async () => {
  const a = await setup();
  const b = await setup();
  // A cannot touch B's visit
  await assert.rejects(inTx((q) => portalAction(q, SECRET, a.code, { action: 'reschedule', jobId: b.upJob, when: 'x' }, () => NOW)), isCode('not_found'));

  for (let i = 0; i < PORTAL_HOURLY_LIMIT; i++) {
    await inTx((q) => portalAction(q, SECRET, a.code, { action: 'message', body: `m${i}` }, () => NOW));
  }
  await assert.rejects(inTx((q) => portalAction(q, SECRET, a.code, { action: 'message', body: 'one more' }, () => NOW)), isCode('rate_limited'));
  // an hour later it opens again
  await inTx((q) => portalAction(q, SECRET, a.code, { action: 'message', body: 'later' }, () => '2026-09-01T13:30:00Z'));

  await inTx((q) => revokeCustomerLinks(ctx(q), b.cust.id));
  await assert.rejects(inTx((q) => loadPortalExtras(q, SECRET, b.code, NOW_MS)), isCode('invalid_link'));
  await assert.rejects(inTx((q) => portalAction(q, SECRET, b.code, { action: 'message', body: 'hi' }, () => NOW)), isCode('invalid_link'));
});
