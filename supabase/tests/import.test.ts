/**
 * customer.import — the switching shop's CSV. Header guessing (Name or
 * First+Last), quoted commas, phone/email dedupe against the book AND within
 * the file, dryRun previews without writing, and — critically — importing
 * never texts anyone.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { CommandError } from '../functions/_shared/commands/context.ts';
import { guessColumns, importCustomers, parseCsv } from '../functions/_shared/commands/import.ts';
import { mockMessaging } from '../functions/_shared/messaging.ts';

const MIGRATIONS = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId();
const OWNER = newId();

let db: PGlite;
let rails: ReturnType<typeof mockMessaging>;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  rails = mockMessaging();
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme HVAC', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001');
    insert into customer (id, tenant_id, name, phone) values ('cust-existing', '${T}', 'Linda Harper', '(512) 220-1145');
  `);
});
after(async () => { await db.close(); });

async function inTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Q));
}
const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => new Date().toISOString(), rails });

test('parser + header guessing handle the real-world shapes', () => {
  const rows = parseCsv('a,"b, with comma","say ""hi"""\nx,y,z\n');
  assert.deepEqual(rows[0], ['a', 'b, with comma', 'say "hi"']);
  assert.equal(rows.length, 2);

  const jobber = guessColumns(['First Name', 'Last Name', 'Mobile Phone', 'Email Address', 'Street Address']);
  assert.equal(jobber.name, null);
  assert.ok(jobber.first !== null && jobber.last !== null && jobber.phone !== null && jobber.address !== null);
  const simple = guessColumns(['Name', 'Address', 'Phone', 'Email']);
  assert.equal(simple.name, 0);
});

test('import: dedupes against the book and within the file, and texts NO ONE', async () => {
  const csv = [
    'Name,Address,Phone,Email',
    '"Jordan Ellis","412 Maple St, Austin TX",(555) 019-2211,jordan@example.com',
    'Linda Harper,"1 Elm St",512-220-1145,linda@example.com', // phone matches existing
    'Jordan Ellis Again,"same phone",(555) 019-2211,other@example.com', // in-file dupe
    ',"no name row",555-1000,x@example.com', // invalid
    'Priya Shah,,,priya@example.com',
  ].join('\n');

  const preview = await inTx((q) => importCustomers(ctx(q), { csv, dryRun: true }));
  assert.deepEqual(
    [preview.imported, preview.skippedDuplicates, preview.skippedInvalid, preview.dryRun],
    [2, 2, 1, true],
  );
  const { rows: none } = await db.query<{ n: number }>(`select count(*)::int as n from customer where tenant_id = '${T}'`);
  assert.equal(none[0].n, 1, 'dryRun wrote nothing');

  const real = await inTx((q) => importCustomers(ctx(q), { csv }));
  assert.equal(real.imported, 2);
  const { rows: got } = await db.query<{ name: string }>(
    `select name from customer where tenant_id = '${T}' order by name`);
  assert.deepEqual(got.map((r) => r.name), ['Jordan Ellis', 'Linda Harper', 'Priya Shah']);
  assert.equal(rails.sent.length, 0, 'imports never text');

  // Re-running the same file is a clean no-op.
  const again = await inTx((q) => importCustomers(ctx(q), { csv }));
  assert.equal(again.imported, 0);
  assert.equal(again.skippedDuplicates, 4, 'both survivors now dupe too');
});

test('refusals: no header, technician role, oversized', async () => {
  await assert.rejects(inTx((q) => importCustomers(ctx(q), { csv: 'just one line' })),
    (e: Error) => (e as CommandError).code === 'invalid_csv');
  await assert.rejects(inTx((q) => importCustomers({ ...ctx(q), actorRole: 'technician' }, { csv: 'Name\nX' })),
    (e: Error) => (e as CommandError).code === 'forbidden');
  await assert.rejects(inTx((q) => importCustomers(ctx(q), { csv: 'Name\n' + 'x\n'.repeat(2001) })),
    (e: Error) => (e as CommandError).code === 'invalid_csv');
});
