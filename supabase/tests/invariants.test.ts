/**
 * Runs supabase/migrations/0001_init.sql on an in-process Postgres (PGlite, no daemon)
 * and asserts the 12 invariants from docs/03-data-model-and-events.md.
 *
 * One database for the file, built in `before`; tests run in order and build on
 * each other's rows. `expectError` asserts the database, not the app, is what
 * refuses the write.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

const MIGRATION = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
const T = newId(); // tenant under test
const T2 = newId(); // a second tenant, for isolation checks
const OWNER = newId();
const TECH = newId();
const CUST = newId();
const NOW = '2026-09-01T12:00:00Z';

let db: PGlite;

before(async () => {
  db = new PGlite();
  await db.exec(MIGRATION);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme'), ('${T2}', 'Other Co', 'other');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kapil', '+15550001'),
      ('${TECH}', '${T}', 'technician', 'Marcus', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane Doe', '+15550100');
  `);
});
after(async () => { await db.close(); });

async function expectError(sql: string, pattern: RegExp) {
  await assert.rejects(db.exec(sql), (e: Error) => pattern.test(e.message) || (() => { throw new Error(`wrong error: ${e.message}`); })());
  await db.exec('rollback').catch(() => {}); // clear an aborted transaction if the failure was inside one
}

/** Insert a balanced (or not) ledger event in one transaction. */
function eventSql(id: string, kind: string, amount: number, postings: Array<[string, number]>, opts: { tenant?: string; method?: string; refs?: object } = {}) {
  const tenant = opts.tenant ?? T;
  const method = opts.method ? `'${opts.method}'` : 'null';
  const refs = JSON.stringify(opts.refs ?? {});
  const rows = postings.map(([acct, d], i) => `('${newId()}', '${tenant}', '${id}', '${acct}', ${d}, ${i})`).join(',');
  return `
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, method, refs, idempotency_key)
      values ('${id}', '${tenant}', '${kind}', '${NOW}', ${amount}, ${method}, '${refs}', 'idem-${id}');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values ${rows};`;
}
const tx = (sql: string) => `begin; ${sql} commit;`;

async function cash(tenant = T): Promise<number> {
  const r = await db.query<{ balance_cents: string | number }>(
    `select balance_cents from balances where tenant_id = $1 and account = 'business:cash'`, [tenant]);
  return Number(r.rows[0]?.balance_cents ?? 0);
}

test('migration applies: every docs/03 table exists with RLS enabled', async () => {
  const tables = ['tenant', 'app_user', 'customer', 'job', 'estimate', 'invoice', 'payment', 'payout', 'financing_advance',
    'ledger_event', 'ledger_posting', 'proposal', 'activity_log', 'domain_event_outbox'];
  const r = await db.query<{ relname: string; relrowsecurity: boolean }>(
    `select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`);
  for (const t of tables) {
    const row = r.rows.find((x) => x.relname === t);
    assert.ok(row, `table ${t} missing`);
    assert.equal(row.relrowsecurity, true, `RLS off on ${t}`);
  }
  const policies = await db.query<{ n: number }>(`select count(*)::int as n from pg_policies where schemaname = 'public'`);
  assert.equal(policies.rows[0].n, tables.length, 'one policy per table');
});

test('invariant 1: postings must sum to zero at commit (deferred constraint trigger)', async () => {
  const ok = newId();
  await db.exec(tx(eventSql(ok, 'opening_balance', 100_000, [['business:cash', 100_000], ['external:bank', -100_000]])));
  assert.equal(await cash(), 100_000);
  await expectError(tx(eventSql(newId(), 'invoice_issued', 500, [['business:receivables', 500], ['business:revenue', -400]])), /sum to 100 cents/);
  await expectError(tx(eventSql(newId(), 'invoice_issued', 500, [['business:receivables', 500]])), /at least two postings/);
  // an event with no postings at all is refused too
  await expectError(tx(`insert into ledger_event (id, tenant_id, kind, at, amount_cents, idempotency_key) values ('${newId()}', '${T}', 'invoice_issued', '${NOW}', 5, 'k-none');`), /at least two postings/);
  assert.equal(await cash(), 100_000, 'failed events left no trace');
});

test('invariant 2: ledger_event, ledger_posting, activity_log reject UPDATE and DELETE; payment rejects DELETE', async () => {
  const ev = (await db.query<{ id: string }>(`select id from ledger_event limit 1`)).rows[0].id;
  await expectError(`update ledger_event set memo = 'x' where id = '${ev}'`, /append-only/);
  await expectError(`delete from ledger_event where id = '${ev}'`, /append-only/);
  await expectError(`update ledger_posting set delta_cents = 0 where event_id = '${ev}'`, /append-only/);
  await expectError(`delete from ledger_posting where event_id = '${ev}'`, /append-only/);
  const prop = newId();
  await db.exec(`
    insert into proposal (id, tenant_id, event, action, trust, rationale, status, executed_at)
      values ('${prop}', '${T}', '{"type":"cashflow.negative"}', '{"kind":"explain_cashflow"}', 'auto', 'informational', 'executed', now());
    insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, proposal_id)
      values ('${newId()}', '${T}', '${OWNER}', 'system', 'agent_acted', 'proposal', '${prop}', 'explained cash flow', '${prop}');`);
  await expectError(`update activity_log set description = 'edited' where proposal_id = '${prop}'`, /append-only/);
  await expectError(`delete from activity_log where proposal_id = '${prop}'`, /append-only/);
  await expectError(`insert into proposal (id, tenant_id, event, action, trust, rationale) values ('${newId()}', '${T}', '{}', '{}', 'auto', '  ')`, /rationale/);
});

test('invariant 3: amount_cents >= 0 everywhere', async () => {
  await expectError(tx(eventSql(newId(), 'invoice_issued', -1, [['business:receivables', 1], ['business:revenue', -1]])), /amount_nonneg/);
  await expectError(`insert into invoice (id, tenant_id, customer_id, title, amount_cents) values ('${newId()}', '${T}', '${CUST}', 'x', -5)`, /amount_nonneg/);
  await expectError(`insert into estimate (id, tenant_id, customer_id, title, trade, total_cents) values ('${newId()}', '${T}', '${CUST}', 'x', 'HVAC', -5)`, /total_nonneg/);
  await expectError(`insert into payout (id, tenant_id, technician_id, amount_cents, destination, speed) values ('${newId()}', '${T}', '${TECH}', -5, 'card', 'instant')`, /amount_nonneg/);
  await expectError(`insert into financing_advance (id, tenant_id, amount_cents, fee_cents, factor_rate, remittance_rate) values ('${newId()}', '${T}', -5, 0, 1.1, 0.12)`, /amount_nonneg/);
});

/** The happy path: invoice sent -> payment succeeded, with the ledger written first. Returns ids. */
async function paidInvoice(amount: number, railRef: string) {
  const inv = newId(); const issued = newId(); const received = newId(); const pay = newId();
  await db.exec(tx(`
    insert into invoice (id, tenant_id, customer_id, title, amount_cents, status, issued_on, due_on)
      values ('${inv}', '${T}', '${CUST}', 'Blower motor', ${amount}, 'sent', '2026-09-01', '2026-09-15');
    ${eventSql(issued, 'invoice_issued', amount, [['business:receivables', amount], ['business:revenue', -amount]], { refs: { invoice_id: inv } })}
  `));
  // cash +(c-f) · receivables -c · expenses +f — three legs sum to zero (docs/03 lists a fourth
  // external:processor -f leg, which does not balance; the fee expense already is the processor's cut).
  const fee = Math.round(amount * 0.029) + 30;
  await db.exec(tx(`
    ${eventSql(received, 'payment_received', amount, [
      ['business:cash', amount - fee], ['business:receivables', -amount], ['business:expenses', fee],
    ], { method: 'card', refs: { invoice_id: inv, payment_id: pay } })}
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, ledger_event_id, verified, settled_at)
      values ('${pay}', '${T}', '${inv}', '${CUST}', 'card', ${amount}, ${fee}, 'succeeded', 'stripe', '${railRef}', '${received}', true, now());
    update invoice set status = 'paid', paid_via = 'card', paid_at = now() where id = '${inv}';
  `));
  return { inv, pay, received };
}

test('invariant 4: an invoice cannot be paid twice, nor for more than its amount', async () => {
  const { inv } = await paidInvoice(34_000, 'pi_first');
  const ev = newId();
  await expectError(tx(`
    ${eventSql(ev, 'payment_received', 34_000, [['business:cash', 34_000], ['business:receivables', -34_000]], { method: 'ach' })}
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${inv}', '${CUST}', 'ach', 34000, 'succeeded', 'stripe', 'pi_second', '${ev}', true);
  `), /payment_one_success_per_invoice/);
  // a second attempt may exist as pending/failed (that is what a retry is), just never a second success
  await db.exec(`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified)
    values ('${newId()}', '${T}', '${inv}', '${CUST}', 'card', 34000, 'failed', 'stripe', 'pi_retry', true)`);
  const inv2 = newId();
  await db.exec(`insert into invoice (id, tenant_id, customer_id, title, amount_cents, status) values ('${inv2}', '${T}', '${CUST}', 'small', 1000, 'sent')`);
  const ev2 = newId();
  await expectError(tx(`
    ${eventSql(ev2, 'payment_received', 5000, [['business:cash', 5000], ['business:receivables', -5000]], { method: 'card' })}
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${inv2}', '${CUST}', 'card', 5000, 'succeeded', 'stripe', 'pi_over', '${ev2}', true);
  `), /exceeds invoice/);
});

test('invariant 5: a paid invoice cannot be voided; a void invoice cannot be paid', async () => {
  const { inv } = await paidInvoice(12_000, 'pi_paid_then_void');
  await expectError(`update invoice set status = 'void' where id = '${inv}'`, /terminal|cannot be voided/);
  const voided = newId();
  await db.exec(`insert into invoice (id, tenant_id, customer_id, title, amount_cents, status) values ('${voided}', '${T}', '${CUST}', 'v', 900, 'sent');
                 update invoice set status = 'void' where id = '${voided}'`);
  const ev = newId();
  await expectError(tx(`
    ${eventSql(ev, 'payment_received', 900, [['business:cash', 900], ['business:receivables', -900]], { method: 'cash' })}
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${voided}', '${CUST}', 'cash', 900, 'succeeded', 'manual', 'cash-1', '${ev}', false);
  `), /void and cannot be paid/);
  // and a sent invoice with a succeeded payment cannot be voided even if the app forgot to mark it paid
  const sent = newId(); const ev2 = newId();
  await db.exec(tx(`
    insert into invoice (id, tenant_id, customer_id, title, amount_cents, status) values ('${sent}', '${T}', '${CUST}', 's', 700, 'sent');
    ${eventSql(ev2, 'payment_received', 700, [['business:cash', 700], ['business:receivables', -700]], { method: 'check' })}
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${sent}', '${CUST}', 'check', 700, 'succeeded', 'manual', 'chk-1', '${ev2}', false);
  `));
  await expectError(`update invoice set status = 'void' where id = '${sent}'`, /succeeded payment and cannot be voided/);
});

test('invariant 6: terminal statuses are terminal (invoice, payment, payout, advance)', async () => {
  const inv = newId();
  await db.exec(`insert into invoice (id, tenant_id, customer_id, title, amount_cents, status) values ('${inv}', '${T}', '${CUST}', 't', 100, 'sent');
                 update invoice set status = 'void' where id = '${inv}'`);
  await expectError(`update invoice set status = 'sent' where id = '${inv}'`, /void is terminal/);
  const pay = newId();
  await db.exec(`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified)
    values ('${pay}', '${T}', '${inv}', '${CUST}', 'card', 100, 'failed', 'stripe', 'pi_term', true)`);
  await expectError(`update payment set status = 'pending' where id = '${pay}'`, /failed is terminal/);
  await expectError(`update payment set amount_cents = 1 where id = '${pay}'`, /only status, ledger_event_id and settled_at/);
  const po = newId();
  await db.exec(`insert into payout (id, tenant_id, technician_id, amount_cents, destination, speed, status) values ('${po}', '${T}', '${TECH}', 100, 'card', 'instant', 'failed')`);
  await expectError(`update payout set status = 'requested' where id = '${po}'`, /payout: failed is terminal/);
  const adv = newId();
  await db.exec(`insert into financing_advance (id, tenant_id, amount_cents, fee_cents, factor_rate, remittance_rate, status) values ('${adv}', '${T}', 5000, 350, 1.07, 0.12, 'repaid')`);
  await expectError(`update financing_advance set status = 'funded' where id = '${adv}'`, /financing_advance: repaid is terminal/);
});

test('invariant 7: a posting cannot belong to a different tenant than its event; refs resolve inside the tenant', async () => {
  const ev = newId();
  await expectError(tx(`
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, idempotency_key) values ('${ev}', '${T}', 'invoice_issued', '${NOW}', 5, 'k-${ev}');
    insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
      ('${newId()}', '${T2}', '${ev}', 'business:receivables', 5, 0), ('${newId()}', '${T}', '${ev}', 'business:revenue', -5, 1);
  `), /foreign key/);
  // a job in tenant T cannot point at a customer of tenant T2
  const c2 = newId();
  await db.exec(`insert into customer (id, tenant_id, name, phone) values ('${c2}', '${T2}', 'Other', '+15559999')`);
  await expectError(`insert into job (id, tenant_id, customer_id, title, trade) values ('${newId()}', '${T}', '${c2}', 'x', 'HVAC')`, /foreign key/);
});

test('invariant 8: rail webhooks and ledger writes are idempotent', async () => {
  const inv = newId();
  await db.exec(`insert into invoice (id, tenant_id, customer_id, title, amount_cents, status) values ('${inv}', '${T}', '${CUST}', 'i', 100, 'sent')`);
  await db.exec(`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified)
    values ('${newId()}', '${T}', '${inv}', '${CUST}', 'card', 100, 'pending', 'stripe', 'pi_dup', true)`);
  await expectError(`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified)
    values ('${newId()}', '${T}', '${inv}', '${CUST}', 'card', 100, 'pending', 'stripe', 'pi_dup', true)`, /payment_rail_rail_ref_key/);
  const a = newId();
  await db.exec(tx(eventSql(a, 'bill_paid', 10, [['business:cash', -10], ['business:expenses', 10]])));
  await expectError(tx(`
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, idempotency_key) values ('${newId()}', '${T}', 'bill_paid', '${NOW}', 10, 'idem-${a}');
  `), /idempotency_key/);
});

test('invariant 9: a payout never overdraws business:cash', async () => {
  const have = await cash();
  assert.ok(have > 0);
  const over = have + 1;
  await expectError(tx(eventSql(newId(), 'payout', over, [['business:cash', -over], [`tech:${TECH}:card`, over]])), /would overdraw business:cash by 1 cents/);
  assert.equal(await cash(), have);
  await db.exec(tx(eventSql(newId(), 'payout', have, [['business:cash', -have], [`tech:${TECH}:card`, have]])));
  assert.equal(await cash(), 0);
  assert.equal(await cash(T2), 0, 'other tenant untouched');
});

test('invariant 10: balances view = sum of postings; GPV is derivable from payment_received only', async () => {
  const r = await db.query<{ account: string; balance_cents: string | number }>(`select account, balance_cents from balances where tenant_id = $1`, [T]);
  const total = r.rows.reduce((s, x) => s + Number(x.balance_cents), 0);
  assert.equal(total, 0, 'money never leaks: all accounts sum to zero');
  const g = await db.query<{ gpv: string | number; n: string | number }>(
    `select coalesce(sum(amount_cents), 0) as gpv, count(*) as n from ledger_event where tenant_id = $1 and kind = 'payment_received'`, [T]);
  assert.equal(Number(g.rows[0].gpv), 34_000 + 12_000 + 700);
  assert.equal(Number(g.rows[0].n), 3);
});

test('invariant 11: trust_overrides may only tighten', async () => {
  await db.exec(`update tenant set trust_overrides = '{"send_reminder":"draft"}' where id = '${T}'`);
  await db.exec(`update tenant set trust_overrides = '{"send_reminder":"human","reply_customer":"draft"}' where id = '${T}'`);
  await expectError(`update tenant set trust_overrides = '{"send_reminder":"auto","reply_customer":"draft"}' where id = '${T}'`, /may only tighten/);
  await expectError(`update tenant set trust_overrides = '{"reply_customer":"draft"}' where id = '${T}'`, /removing send_reminder would loosen/);
  await expectError(`update tenant set trust_overrides = '{"send_reminder":"human","reply_customer":"draft","hack":"auto"}' where id = '${T}'`, /unknown action kind/);
  await expectError(`update tenant set trust_overrides = '{"send_reminder":"yolo","reply_customer":"draft"}' where id = '${T}'`, /unknown trust level/);
});

test('invariant 12: every executed|approved proposal has exactly one activity_log row (query, not constraint)', async () => {
  const orphan = newId();
  await db.exec(`insert into proposal (id, tenant_id, event, action, trust, rationale, status, decided_by)
    values ('${orphan}', '${T}', '{"type":"job.completed"}', '{"kind":"draft_invoice"}', 'draft', 'needs a human', 'approved', '${OWNER}')`);
  const audit = `select p.id, count(a.id)::int as n from proposal p left join activity_log a on a.proposal_id = p.id
                 where p.status in ('executed', 'approved') group by p.id having count(a.id) <> 1`;
  let bad = await db.query<{ id: string; n: number }>(audit);
  assert.deepEqual(bad.rows, [{ id: orphan, n: 0 }], 'the audit query finds the unlogged approval');
  await db.exec(`insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description, proposal_id)
    values ('${newId()}', '${T}', '${OWNER}', 'owner', 'agent_approved', 'proposal', '${orphan}', 'approved draft invoice', '${orphan}')`);
  bad = await db.query(audit);
  assert.equal(bad.rows.length, 0);
});

test('outbox + proposal idempotency: one proposal per (outbox event, action kind)', async () => {
  const ob = newId();
  await db.exec(`insert into domain_event_outbox (id, tenant_id, type, payload) values ('${ob}', '${T}', 'invoice.overdue', '{"type":"invoice.overdue","invoiceId":"x"}')`);
  await db.exec(`insert into proposal (id, tenant_id, event, action, trust, rationale, outbox_id) values ('${newId()}', '${T}', '{}', '{"kind":"send_reminder"}', 'auto', 'first nudge', '${ob}')`);
  await expectError(`insert into proposal (id, tenant_id, event, action, trust, rationale, outbox_id) values ('${newId()}', '${T}', '{}', '{"kind":"send_reminder"}', 'auto', 'replayed', '${ob}')`, /proposal_one_per_event_action/);
  const pending = await db.query<{ n: number }>(`select count(*)::int as n from domain_event_outbox where published_at is null`);
  assert.equal(pending.rows[0].n, 1);
});

test('RLS: a non-superuser sees and writes only its own tenant via app.tenant_id', async () => {
  await db.exec(`create role app_tenant nologin; grant usage on schema public to app_tenant;
                 grant select, insert, update on all tables in schema public to app_tenant`);
  await db.exec(`set role app_tenant`);
  try {
    const none = await db.query(`select id from customer`);
    assert.equal(none.rows.length, 0, 'no tenant set -> no rows');
    await db.exec(`select set_config('app.tenant_id', '${T}', false)`);
    const mine = await db.query<{ tenant_id: string }>(`select tenant_id from customer`);
    assert.ok(mine.rows.length >= 1);
    assert.ok(mine.rows.every((r) => r.tenant_id === T));
    const tenants = await db.query<{ id: string }>(`select id from tenant`);
    assert.deepEqual(tenants.rows.map((r) => r.id), [T]);
    const bal = await db.query<{ tenant_id: string }>(`select distinct tenant_id from balances`);
    assert.deepEqual(bal.rows.map((r) => r.tenant_id), [T], 'the balances view respects RLS (security_invoker)');
    await expectError(`insert into customer (id, tenant_id, name, phone) values ('${newId()}', '${T2}', 'Sneaky', '+15550000')`, /row-level security/);
    const leak = await db.query(`select id from customer where tenant_id = '${T2}'`);
    assert.equal(leak.rows.length, 0);
  } finally {
    await db.exec(`reset role`);
  }
});

test('migration numbers are unique — three lanes, one sequence (the Sep 25 collision guard)', async () => {
  const { readdirSync } = await import('node:fs');
  const nums = readdirSync(new URL('../migrations', import.meta.url))
    .filter((f: string) => f.endsWith('.sql'))
    .map((f: string) => f.slice(0, 4));
  const dupes = nums.filter((n: string, i: number) => nums.indexOf(n) !== i);
  if (dupes.length) throw new Error(`duplicate migration number(s): ${[...new Set(dupes)].join(', ')} — claim the next number in HANDOFF before authoring`);
});
