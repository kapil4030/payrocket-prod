/**
 * The after-visit summary (docs/15 P1.6): completing a job texts the
 * customer a 'visit' link; the visit view carries crew, checklist, notes,
 * receipts, and a pay-me code for the invoice; visit codes never open as
 * documents and vice versa.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { advanceJobStatus } from '../functions/_shared/commands/jobs.ts';
import { logExpense } from '../functions/_shared/commands/expenses.ts';
import { createInvoiceFromJob, sendInvoice } from '../functions/_shared/commands/invoices.ts';
import { loadShare, loadVisit } from '../functions/_shared/share.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH = newId();
const JOB = newId();
const NOW = '2026-09-01T12:00:00Z';
const SECRET = 'visit-secret';

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging({ shareSecret: SECRET, shareBaseUrl: 'https://app.test/s/' });
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH}',  '${T}', 'technician', 'Marco Reyes', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('cust-dana', '${T}', 'Dana Fox', '+12125550001');
    insert into job (id, tenant_id, customer_id, technician_id, title, trade, status, date, notes, checklist, line_items)
      values ('${JOB}', '${T}', 'cust-dana', '${TECH}', 'Furnace tune-up', 'HVAC', 'in_progress', '2026-09-01',
              'Heat exchanger fine; filter was clogged.',
              '[{"text":"Inspect heat exchanger","done":true},{"text":"Replace filter","done":true},{"text":"Test thermostat","done":false}]'::jsonb,
              '[{"description":"Tune-up","qty":1,"unit_cents":18000}]'::jsonb);
    insert into job_assignment (tenant_id, job_id, user_id, role) values ('${T}', '${JOB}', '${TECH}', 'lead');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => NOW, rails });

test('completing the job texts the visit summary; the view carries the whole story', async () => {
  await inTx((q) => logExpense(ctx(q), { jobId: JOB, description: 'New filter (16x25)', amountCents: 2_400 }));
  await inTx((q) => advanceJobStatus(ctx(q), JOB)); // in_progress → completed

  const sms = rails.sent.find((m) => m.to === '+12125550001' && /visit summary/i.test(m.body));
  assert.ok(sms, 'customer got the summary text');
  const code = /\/s\/(\S+)/.exec(sms.body)?.[1];
  assert.ok(code, 'link in the text');

  const v = await inTx((q) => loadVisit(q, SECRET, code, Date.parse(NOW)));
  assert.equal(v.businessName, 'Acme HVAC');
  assert.equal(v.customerName, 'Dana Fox');
  assert.equal(v.title, 'Furnace tune-up');
  assert.deepEqual(v.techs, ['Marco Reyes']);
  // Customer-safe (docs/17 P0-3): DONE steps only; crew notes and owner
  // expenses never reach the customer, however they were logged.
  assert.deepEqual(v.checklist.map((c) => c.text).sort(), ['Inspect heat exchanger', 'Replace filter']);
  assert.ok(!('notes' in v), 'crew notes stay internal');
  assert.ok(!('expenses' in v), 'owner expenses stay internal');
  assert.equal(v.invoice, null, 'no invoice yet — nothing to pay');

  // A visit code is not a document, and vice versa.
  await assert.rejects(inTx((q) => loadShare(q, SECRET, code, Date.parse(NOW))),
    (e: Error) => (e as CommandError).code === 'invalid_link');
});

test('once the invoice exists, the summary links straight to paying it', async () => {
  const inv = await inTx((q) => createInvoiceFromJob(ctx(q), JOB));
  await inTx((q) => sendInvoice(ctx(q), inv.id));

  const sms = rails.sent.find((m) => /visit summary/i.test(m.body));
  const code = /\/s\/(\S+)/.exec(sms!.body)![1];
  const v = await inTx((q) => loadVisit(q, SECRET, code, Date.parse(NOW)));
  assert.ok(v.invoice, 'invoice attached');
  assert.equal(v.invoice!.status, 'sent');

  const opened = await inTx((q) => loadShare(q, SECRET, v.invoice!.code, Date.parse(NOW)));
  assert.equal(opened.kind, 'invoice');
  assert.equal(opened.id, inv.id);
});
