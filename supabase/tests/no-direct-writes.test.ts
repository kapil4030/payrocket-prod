/**
 * 0028 (security round 4, P0): the app's PostgREST role can READ (RLS-scoped) but never WRITE.
 * Every write goes through the commands door. Before 0028, 0001/0002 granted insert/update on
 * money and identity tables to `authenticated`, and Supabase's default privileges grant ALL on
 * new tables — so a signed-in technician could PATCH their own role to owner, raise their hourly
 * rate, insert a payout, or mark an invoice paid, straight through /rest/v1 (proven live Sep 28 on
 * a test tenant). This test emulates Supabase's grants BEFORE the migrations run.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const M = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const UID = '00000000-0000-4000-8000-00000000000a';

let db: PGlite;
before(async () => {
  db = new PGlite();
  // Supabase's platform setup, before any migration of ours: the API roles exist and get ALL on
  // every table created in public from now on.
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  for (const m of M) await db.exec(m);
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    insert into tenant (id, name, slug) values ('t-a', 'Alpha HVAC', 'alpha');
    insert into app_user (id, tenant_id, role, name, phone, auth_user_id) values ('u-tech', 't-a', 'technician', 'Tia', '+15550001', '${UID}');
    insert into business_settings (tenant_id) values ('t-a');
    insert into customer (id, tenant_id, name, phone) values ('c-a', 't-a', 'Cust', '+15550101');
    insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status) values ('i-a', 't-a', 'c-a', 'Inv', '[]', 1000, 'sent');
  `);
});
after(async () => { await db.close(); });

async function asTech(sql: string) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${UID}', false), set_config('app.tenant_id', '', false);`);
  try { return await db.query(sql); } finally { await db.exec('reset role'); }
}
const refused = (sql: string) => assert.rejects(asTech(sql), /permission denied/, sql);

test('reads still work through RLS', async () => {
  const { rows } = await asTech(`select id, role from app_user`);
  assert.deepEqual(rows, [{ id: 'u-tech', role: 'technician' }]);
});

test('no privilege escalation or pay tampering through /rest/v1', async () => {
  await refused(`update app_user set role = 'owner' where id = 'u-tech'`);
  await refused(`update app_user set hourly_rate_cents = 999999 where id = 'u-tech'`);
  await refused(`insert into payout (id, tenant_id, technician_id, amount_cents, fee_cents, fee_paid_by, destination, speed, status) values ('p1', 't-a', 'u-tech', 100, 0, 'technician', 'bank', 'standard', 'requested')`);
  await refused(`update invoice set status = 'paid' where id = 'i-a'`);
  await refused(`update business_settings set tax_rate_bps = 999 where tenant_id = 't-a'`);
  await refused(`insert into domain_event_outbox (id, tenant_id, type, payload) values ('x', 't-a', 'invoice.paid', '{}')`);
  await refused(`delete from customer where id = 'c-a'`);
  await refused(`truncate customer`);
});

test('every public table: authenticated and anon hold SELECT at most', async () => {
  const { rows } = await db.query<{ grantee: string; table_name: string; privilege_type: string }>(
    `select grantee, table_name, privilege_type from information_schema.role_table_grants
     where table_schema = 'public' and grantee in ('authenticated', 'anon') and privilege_type <> 'SELECT'
     order by 1, 2, 3`);
  assert.deepEqual(rows, []);
});

test('tables created AFTER 0028 are born read-only for the API roles too', async () => {
  await db.exec(`create table later_table (id text primary key)`);
  const { rows } = await db.query<{ privilege_type: string }>(
    `select privilege_type from information_schema.role_table_grants where table_name = 'later_table' and grantee = 'authenticated' and privilege_type <> 'SELECT'`);
  assert.deepEqual(rows, []);
});

test('r5 (0033): server-only tables are unreadable over the API; technicians get no proposals and no money totals for jobs they are not on', async () => {
  await db.exec(`
    insert into command_execution (tenant_id, key, command, result) values ('t-a', 'k1', 'ledger.exportJournal', '{"csv":"secret"}');
    insert into domain_event_outbox (id, tenant_id, type, payload) values ('ob1', 't-a', 'share.created', '{"code":"secret"}');
    insert into sms_contact (tenant_id, phone10) values ('t-a', '5550101000');
  `);
  for (const t of ['command_execution', 'domain_event_outbox', 'sms_contact']) await refused(`select * from ${t}`);
  await db.exec(`insert into proposal (id, tenant_id, event, action, trust, rationale) values ('pr1', 't-a', '{}', '{"kind":"send_share_link","text":"secret link"}', 'draft', 'r')`);
  assert.equal((await db.query(`select id from proposal`)).rows.length, 1);
  assert.deepEqual((await asTech(`select id from proposal`)).rows, [], 'office-only');
  // invoice i-a has no job the tech is on: the definer helpers must not leak its totals
  assert.deepEqual((await asTech(`select * from invoice_money_totals()`)).rows, []);
  assert.equal(Number(((await asTech(`select invoice_paid_cents('i-a') as n`)).rows[0] as { n: number }).n), 0);
});
