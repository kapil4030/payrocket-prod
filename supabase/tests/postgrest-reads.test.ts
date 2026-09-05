/**
 * Migration 0004: the app's read path. With no server-side GUC, RLS resolves
 * the tenant from the AUTHENTICATED USER (auth.uid() → app_user). Proven on
 * the real schema with a non-superuser role, a Supabase-like auth.uid(), and
 * two tenants side by side.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const M = ['0001_init.sql', '0002_operations_spine.sql', '0003_auth_and_views.sql', '0004_postgrest_reads.sql', '0005_messaging_and_routing.sql', '0006_price_book.sql', '0007_reliability.sql', '0008_customer_voice_and_costing.sql']
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const UID_A = '00000000-0000-4000-8000-00000000000a';
const UID_B = '00000000-0000-4000-8000-00000000000b';
const UID_STRANGER = '00000000-0000-4000-8000-0000000000ff';

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of M) await db.exec(m);

  // Mimic Supabase: auth.uid() reads the verified JWT's sub. Here: a GUC the
  // test sets per "request". (0004 only created a stub because none existed.)
  await db.exec(`
    create or replace function auth.uid() returns uuid
      language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  `);

  await db.exec(`
    insert into tenant (id, name, slug) values ('t-a', 'Alpha HVAC', 'alpha'), ('t-b', 'Beta Plumbing', 'beta');
    insert into app_user (id, tenant_id, role, name, phone, auth_user_id) values
      ('u-a', 't-a', 'owner', 'Ann', '+15550001', '${UID_A}'),
      ('u-b', 't-b', 'owner', 'Bob', '+15550002', '${UID_B}');
    insert into customer (id, tenant_id, name, phone) values
      ('c-a', 't-a', 'Alpha Customer', '+15550101'),
      ('c-b', 't-b', 'Beta Customer', '+15550102');
    insert into lead (id, tenant_id, source, name, phone) values
      ('l-a', 't-a', 'text', 'Alpha Lead', '+15550201'),
      ('l-b', 't-b', 'text', 'Beta Lead', '+15550202');

    -- The PostgREST-like role: no superuser powers, plain grants, RLS applies.
    create role app_reader nologin;
    grant usage on schema public to app_reader;
    grant select on all tables in schema public to app_reader;
  `);
});
after(async () => { await db.close(); });

async function asUser(uid: string | null, sql: string): Promise<Record<string, unknown>[]> {
  await db.exec(`set role app_reader; select set_config('test.uid', '${uid ?? ''}', false), set_config('app.tenant_id', '', false);`);
  try {
    const { rows } = await db.query<Record<string, unknown>>(sql);
    return rows;
  } finally {
    await db.exec('reset role');
  }
}

test('a signed-in user reads exactly their own tenant — no GUC anywhere', async () => {
  const leads = await asUser(UID_A, `select id from lead order by id`);
  assert.deepEqual(leads, [{ id: 'l-a' }]);
  const customers = await asUser(UID_B, `select id from customer order by id`);
  assert.deepEqual(customers, [{ id: 'c-b' }]);
});

test('the 0003 views inherit the same scope (security_invoker)', async () => {
  const inbox = await asUser(UID_A, `select tenant_id, new_count::int as new_count from lead_inbox`);
  assert.deepEqual(inbox, [{ tenant_id: 't-a', new_count: 1 }]);
});

test('a login with no app_user sees nothing; so does an anonymous request', async () => {
  assert.deepEqual(await asUser(UID_STRANGER, `select id from lead`), []);
  assert.deepEqual(await asUser(null, `select id from lead`), []);
});

test('the server-side GUC still wins when our own code sets it', async () => {
  await db.exec(`set role app_reader; select set_config('test.uid', '${UID_A}', false), set_config('app.tenant_id', 't-b', false);`);
  try {
    const { rows } = await db.query<{ id: string }>(`select id from lead`);
    assert.deepEqual(rows, [{ id: 'l-b' }], 'explicit GUC overrides the login-derived tenant');
  } finally {
    await db.exec('reset role');
  }
});
