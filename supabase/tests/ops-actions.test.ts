/**
 * 0020 ops_action — maker/checker for operator actions, enforced by the
 * database: no self-approval, decide once, requests immutable, append-only,
 * invisible to tenant roles.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

let db: PGlite;
before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`insert into tenant (id, name, slug) values ('t1', 'Acme', 'acme')`);
});
after(async () => { await db.close(); });

const request = (id: string, by = 'a@ops.test', reason = 'impersonates Acme HVAC') =>
  db.query(`insert into ops_action (id, tenant_id, kind, reason, requested_by) values ($1, 't1', 'site.unpublish', $2, $3)`, [id, reason, by]);
const rejects = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));

test('a different operator decides; the maker cannot (case-insensitive)', async () => {
  await request('r1');
  await rejects(db.query(`update ops_action set status = 'applied', decided_by = 'A@ops.test', decided_at = now() where id = 'r1'`), /four_eyes/);
  await db.query(`update ops_action set status = 'applied', decided_by = 'b@ops.test', decided_at = now(), result = 'site unpublished' where id = 'r1'`);
  const { rows } = await db.query<{ status: string }>(`select status from ops_action where id = 'r1'`);
  assert.equal(rows[0].status, 'applied');
});

test('decided once; a request is immutable; the trail is append-only', async () => {
  await rejects(db.query(`update ops_action set result = 'edited' where id = 'r1'`), /already applied/);
  await request('r2');
  await rejects(db.query(`update ops_action set reason = 'something else entirely' where id = 'r2'`), /immutable/);
  await rejects(db.query(`delete from ops_action where id = 'r2'`), /append-only/);
});

test('shape: known kinds only, a real reason, decided iff not pending', async () => {
  await rejects(db.query(`insert into ops_action (id, tenant_id, kind, reason, requested_by) values ('r3', 't1', 'tenant.delete', 'nope nope', 'a@ops.test')`), /check/);
  await rejects(request('r4', 'a@ops.test', 'x'), /check/);
  await rejects(db.query(`update ops_action set status = 'rejected' where id = 'r2'`), /decided_iff/);
});
