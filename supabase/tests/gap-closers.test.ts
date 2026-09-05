/**
 * The Jobber-gap closers (migration 0008) on the real schema:
 * 1 · changes_requested — customer asks from the share link, owner is told in
 *     the customer's words, quote unlocks, edit + re-send works;
 * 2 · job costing — price − clocked labor − expenses, rates owner-set;
 * 3 · journal export — QBO-shaped CSV, balanced per journal entry;
 * 4 · review ask — paid invoice + configured link → auto thank-you text;
 * 5 · the 0005/0008 dial fix — tightening send_share_link now works.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';
import { decide } from '@field-os/agent';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { createEstimate, sendEstimate, updateEstimate } from '../functions/_shared/commands/estimates.ts';
import { decideShare } from '../functions/_shared/share.ts';
import { createShareLink } from '../functions/_shared/share.ts';
import { jobCosting } from '../functions/_shared/commands/costing.ts';
import { setUserRate } from '../functions/_shared/commands/users.ts';
import { exportJournal } from '../functions/_shared/commands/export.ts';
import { updateSettings, tightenTrust } from '../functions/_shared/commands/settings.ts';
import { toDomainEvent } from '../functions/_shared/domain-events.ts';
import type { OutboxRow } from '../functions/_shared/domain-events.ts';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const MARCUS = newId();
const CUST = newId();
const NOW = '2026-09-05T12:00:00Z';
const SECRET = 'test-secret-test-secret-test-secret!';

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${MARCUS}', '${T}', 'technician', 'Marcus Webb', '+15550002');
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
const q = (): Q => db as unknown as Q;

test('changes requested: link → note → unlocked quote → edited → re-sent', async () => {
  const est = await inTx((tx) => createEstimate(ctx(tx), {
    customerId: CUST, title: 'Water heater swap', trade: 'plumbing',
    lineItems: [{ description: 'Heater', qty: 1, unitCents: 185000 }],
  }));
  await inTx((tx) => sendEstimate(ctx(tx), est.id));
  const link = await inTx((tx) => createShareLink(tx, SECRET, { tenantId: T, actorRole: 'owner' }, 'estimate', est.id));

  // The customer speaks, through the link.
  const out = await inTx((tx) => decideShare(tx, SECRET, link.code, 'changes', 'Can you do it Saturday, and is there a cheaper 40-gal option?'));
  assert.equal(out.approved, false);
  const { rows: st } = await db.query<{ status: string }>(`select status from estimate where id = '${est.id}'`);
  assert.equal(st[0].status, 'changes_requested');

  // The owner hears it verbatim, immediately (auto notify).
  const { rows: outbox } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'estimate.changes_requested'`,
  );
  const ev = await toDomainEvent(q(), T, outbox[0]);
  assert.ok(ev && ev.type === 'estimate.changes_requested');
  assert.match(ev.note, /Saturday/);
  const ps = decide(ev, { now: NOW });
  const notice = ps.find((p) => p.action.kind === 'notify_owner');
  assert.ok(notice && notice.trust === 'auto');
  assert.match((notice.action as { body: string }).body, /cheaper 40-gal/);

  // Unlocked: edit, then re-send goes back to 'sent'. Approving from 'changes_requested' is refused.
  await assert.rejects(inTx((tx) => decideShare(tx, SECRET, link.code, 'approve')), (e: Error) => /only a sent|not_sent|sent/i.test(e.message) || e instanceof CommandError);
  await inTx((tx) => updateEstimate(ctx(tx), est.id, { lineItems: [{ description: '40-gal heater', qty: 1, unitCents: 155000 }] }));
  const resent = await inTx((tx) => sendEstimate(ctx(tx), est.id));
  assert.equal(resent.status, 'sent');
  assert.equal(Number(resent.total_cents), 155000);
});

test('job costing: price − clocked labor − expenses, with unrated techs flagged', async () => {
  const jobId = newId();
  await db.exec(`
    insert into job (id, tenant_id, customer_id, title, trade, status, line_items) values
      ('${jobId}', '${T}', '${CUST}', 'AC replacement', 'HVAC', 'completed',
       '[{"description":"Condenser","qty":1,"unit_cents":390000},{"description":"Labor","qty":4,"unit_cents":15000}]');
    insert into job_assignment (tenant_id, job_id, user_id, role, clock_in_at, clock_out_at) values
      ('${T}', '${jobId}', '${MARCUS}', 'lead', '2026-09-05T08:00:00Z', '2026-09-05T12:00:00Z');
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values
      ('le-exp1', '${T}', 'expense_logged', '${NOW}', 4200, 'Fittings', '{"job_id":"${jobId}"}', 'exp1');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T}', 'le-exp1', 'tech:${MARCUS}:card', -4200, 0),
      ('${newId()}', '${T}', 'le-exp1', 'business:expenses', 4200, 1);
  `);

  // No rate yet → labor costs zero and the tech is flagged, not silently free.
  const soft = await inTx((tx) => jobCosting(ctx(tx), jobId));
  assert.equal(soft.laborCostCents, 0);
  assert.deepEqual(soft.unratedTechs, ['Marcus Webb']);

  // Owner sets $52/h → 4h = $208. Price 450000 − 20800 − 4200 = 425000.
  await inTx((tx) => setUserRate(ctx(tx), MARCUS, 5200));
  const c = await inTx((tx) => jobCosting(ctx(tx), jobId));
  assert.equal(c.priceCents, 450000);
  assert.equal(c.laborMinutes, 240);
  assert.equal(c.laborCostCents, 20800);
  assert.equal(c.expenseCents, 4200);
  assert.equal(c.profitCents, 425000);
  assert.equal(c.marginPct, 94);
  assert.deepEqual(c.unratedTechs, []);

  // Technicians see no money math.
  await assert.rejects(inTx((tx) => jobCosting(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), jobId)),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'forbidden');
  await assert.rejects(inTx((tx) => setUserRate(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }), MARCUS, 1)),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'forbidden');
});

test('journal export: QBO columns, every journal entry balances, owner-only', async () => {
  const out = await inTx((tx) => exportJournal(ctx(tx)));
  const lines = out.csv.trim().split('\n');
  assert.equal(lines[0], 'JournalNo,JournalDate,Memo,Account,Debit,Credit');
  assert.ok(out.events >= 1);
  // Every journal entry's debits equal its credits.
  const sums = new Map<string, { d: number; c: number }>();
  for (const line of lines.slice(1)) {
    const cells = line.match(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)!.map((x) => x.replace(/^,/, '').replace(/^"|"$/g, '').replaceAll('""', '"'));
    const cur = sums.get(cells[0]) ?? { d: 0, c: 0 };
    cur.d += Math.round(Number(cells[4] || 0) * 100);
    cur.c += Math.round(Number(cells[5] || 0) * 100);
    sums.set(cells[0], cur);
  }
  for (const [no, s] of sums) assert.equal(s.d, s.c, `journal ${no} out of balance`);
  assert.match(out.csv, /Job Expenses/);
  await assert.rejects(inTx((tx) => exportJournal(ctx(tx, { actorId: MARCUS, actorRole: 'technician' }))),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'forbidden');
});

test('review ask: paid invoice + configured link → auto thank-you text; silent without either', async () => {
  await inTx((tx) => updateSettings(ctx(tx), { reviewLink: 'https://g.page/r/acme-hvac/review' }));
  const invId = newId();
  await db.exec(`
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status, issued_on, due_on, paid_via, paid_at)
      values ('${invId}', '${T}', '${CUST}', 'AC replacement', '[]', 450000, 'paid', '2026-09-05', '2026-09-19', 'card', '${NOW}');
    insert into domain_event_outbox (id, tenant_id, type, payload)
      values ('${newId()}', '${T}', 'invoice.paid', '{"invoice_id":"${invId}","amount_cents":450000}');
  `);
  const { rows: outbox } = await db.query<OutboxRow>(
    `select id, tenant_id, type, payload, created_at from domain_event_outbox where tenant_id = '${T}' and type = 'invoice.paid'`,
  );
  const ev = await toDomainEvent(q(), T, outbox[0]);
  assert.ok(ev && ev.type === 'invoice.paid');
  assert.equal(ev.reviewLink, 'https://g.page/r/acme-hvac/review');
  const ask = decide(ev, { now: NOW }).find((p) => p.action.kind === 'send_review_ask');
  assert.ok(ask, 'review ask proposed');
  assert.equal(ask.trust, 'auto');
  assert.match((ask.action as { text: string }).text, /Jane!.*review/s);

  // Blank link turns it off.
  await inTx((tx) => updateSettings(ctx(tx), { reviewLink: '' }));
  const ev2 = await toDomainEvent(q(), T, outbox[0]);
  assert.ok(ev2 && ev2.type === 'invoice.paid');
  assert.ok(!decide(ev2, { now: NOW }).some((p) => p.action.kind === 'send_review_ask'));
  await assert.rejects(inTx((tx) => updateSettings(ctx(tx), { reviewLink: 'not-a-url' })),
    (e: Error) => e instanceof CommandError && (e as CommandError).code === 'invalid_settings');
});

test('the dial can finally tighten send_share_link (0005 bug fixed in 0008), and knows send_review_ask', async () => {
  const out = await inTx((tx) => tightenTrust(ctx(tx), { overrides: { send_share_link: 'draft', send_review_ask: 'draft' } }));
  assert.equal(out.trust_overrides.send_share_link, 'draft');
  assert.equal(out.trust_overrides.send_review_ask, 'draft');
});
