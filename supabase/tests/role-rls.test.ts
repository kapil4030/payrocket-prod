/**
 * Role-aware RLS (0016, docs/17 P0-5 / docs/18 #6): the DATABASE — not the
 * UI — keeps a technician out of the money book, out of invoices for other
 * people's jobs, and out of threads that aren't theirs. Owner/dispatcher
 * reads are unchanged.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();
const TECH1 = newId();
const TECH2 = newId();
const JOB1 = newId(); // tech1's job (direct + assignment)
const JOB2 = newId(); // tech2's job
const INV1 = newId();
const INV2 = newId();
const DEP = newId(); // deposit invoice, job_id null

let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'),
      ('${TECH1}', '${T}', 'technician', 'Marco', '+15550002'),
      ('${TECH2}', '${T}', 'technician', 'Jo', '+15550003');
    insert into customer (id, tenant_id, name, phone) values ('cust-1', '${T}', 'Dana', '+12125550001');
    insert into job (id, tenant_id, customer_id, technician_id, title, trade, status, date) values
      ('${JOB1}', '${T}', 'cust-1', '${TECH1}', 'Furnace', 'HVAC', 'invoiced', '2026-09-01'),
      ('${JOB2}', '${T}', 'cust-1', '${TECH2}', 'AC swap', 'HVAC', 'invoiced', '2026-09-01');
    insert into job_assignment (tenant_id, job_id, user_id, role) values
      ('${T}', '${JOB1}', '${TECH1}', 'lead'), ('${T}', '${JOB2}', '${TECH2}', 'lead');
    insert into invoice (id, tenant_id, customer_id, job_id, title, line_items, amount_cents, status) values
      ('${INV1}', '${T}', 'cust-1', '${JOB1}', 'Furnace', '[]'::jsonb, 18000, 'sent'),
      ('${INV2}', '${T}', 'cust-1', '${JOB2}', 'AC swap', '[]'::jsonb, 90000, 'sent'),
      ('${DEP}',  '${T}', 'cust-1', null, 'Deposit', '[]'::jsonb, 20000, 'sent');
    insert into message (id, tenant_id, customer_id, tech_user_id, direction, channel, sender_id, body) values
      ('${newId()}', '${T}', 'cust-1', null, 'out', 'sms', '${OWNER}', 'On our way'),
      ('${newId()}', '${T}', null, '${TECH1}', 'out', 'app', '${OWNER}', 'Take the van'),
      ('${newId()}', '${T}', null, '${TECH2}', 'out', 'app', '${OWNER}', 'Lunch?');
  `);
  // A ledger row (balanced postings; the trigger insists).
  const ev = newId();
  await db.exec(`
    insert into ledger_event (id, tenant_id, idempotency_key, kind, at, amount_cents, method, memo, refs)
      values ('${ev}', '${T}', 'test:rls', 'payment_received', now(), 18000, 'check', 'test', '{}'::jsonb);
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values
      ('${newId()}', '${T}', '${ev}', 0, 'business:cash', 18000),
      ('${newId()}', '${T}', '${ev}', 1, 'business:receivables', -18000);
    insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, fee_cents, status, rail, rail_ref, ledger_event_id, verified)
      values ('${newId()}', '${T}', '${INV1}', 'cust-1', 'check', 18000, 0, 'succeeded', 'manual', 'chk-1', '${ev}', false);
  `);
  await db.exec(`create role app_rls nologin; grant usage on schema public to app_rls;
                 grant select on all tables in schema public to app_rls`);
});
after(async () => { await db.close(); });

async function as(role: string, actorId: string, fn: () => Promise<void>) {
  await db.exec(`set role app_rls`);
  await db.exec(`select set_config('app.tenant_id', '${T}', false),
                        set_config('app.actor_role', '${role}', false),
                        set_config('app.actor_id', '${actorId}', false)`);
  try { await fn(); } finally {
    await db.exec(`reset role`);
    await db.exec(`select set_config('app.actor_role', '', false), set_config('app.actor_id', '', false)`);
  }
}

test('a technician cannot read the money book at all', async () => {
  await as('technician', TECH1, async () => {
    for (const t of ['payment', 'ledger_event', 'ledger_posting', 'financing_advance']) {
      const r = await db.query(`select * from ${t}`);
      assert.equal(r.rows.length, 0, `${t} must be empty for a technician`);
    }
  });
});

test('payout (0024): a technician reads their OWN rows only — earned-wage cash-out needs that', async () => {
  await db.exec(`
    insert into payout (id, tenant_id, technician_id, amount_cents, destination, speed, status) values
      ('po-1', '${T}', '${TECH1}', 5000, 'bank', 'standard', 'requested'),
      ('po-2', '${T}', '${TECH2}', 7000, 'bank', 'standard', 'requested');
  `);
  await as('technician', TECH1, async () => {
    const r = await db.query<{ id: string }>(`select id from payout`);
    assert.deepEqual(r.rows.map((x) => x.id), ['po-1'], 'own payout visible, teammate\'s not');
  });
  await as('owner', OWNER, async () => {
    assert.equal((await db.query(`select id from payout`)).rows.length, 2, 'owner sees all');
  });
});

test('a technician sees only invoices for their own jobs — never deposits', async () => {
  await as('technician', TECH1, async () => {
    const r = await db.query<{ id: string }>(`select id from invoice order by id`);
    assert.deepEqual(r.rows.map((x) => x.id), [INV1], 'only the invoice of tech1 job');
  });
  await as('technician', TECH2, async () => {
    const r = await db.query<{ id: string }>(`select id from invoice`);
    assert.deepEqual(r.rows.map((x) => x.id), [INV2]);
  });
});

test('a technician reads only their own thread; customer threads stay office-side', async () => {
  await as('technician', TECH1, async () => {
    const r = await db.query<{ body: string }>(`select body from message`);
    assert.deepEqual(r.rows.map((x) => x.body), ['Take the van']);
  });
});

test('push_token (0026): everyone — even the owner — reads only their OWN device rows', async () => {
  await db.exec(`
    insert into push_token (id, tenant_id, user_id, expo_token, platform) values
      ('pt-1', '${T}', '${TECH1}', 'ExponentPushToken[tech1]', 'ios'),
      ('pt-2', '${T}', '${TECH2}', 'ExponentPushToken[tech2]', 'android'),
      ('pt-3', '${T}', '${OWNER}', 'ExponentPushToken[owner]', 'ios');
  `);
  await as('technician', TECH1, async () => {
    const r = await db.query<{ id: string }>(`select id from push_token`);
    assert.deepEqual(r.rows.map((x) => x.id), ['pt-1'], 'own token visible, teammates\' not');
  });
  await as('owner', OWNER, async () => {
    // Unlike payout, there is no office-wide read here — a device token is
    // useful to nobody but its own device and the server (service role).
    const r = await db.query<{ id: string }>(`select id from push_token`);
    assert.deepEqual(r.rows.map((x) => x.id), ['pt-3'], 'owner sees only their own device, not the whole team\'s');
  });
});

test('owner and dispatcher read everything in the tenant, unchanged', async () => {
  for (const role of ['owner', 'dispatcher']) {
    await as(role, OWNER, async () => {
      assert.equal((await db.query(`select id from invoice`)).rows.length, 3, `${role} sees all invoices`);
      assert.equal((await db.query(`select id from message`)).rows.length, 3, `${role} sees all threads`);
      assert.equal((await db.query(`select id from payment`)).rows.length, 1, `${role} sees payments`);
      assert.equal((await db.query(`select id from ledger_posting`)).rows.length, 2, `${role} sees the ledger`);
    });
  }
});
