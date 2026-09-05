// Exact-once commands (migration 0007). The client sends an Idempotency-Key
// per command; the wrapper CLAIMS the key inside the command's own
// transaction BEFORE the handler runs, stores the result after, and on a
// duplicate reads the stored result back instead of executing twice.
//
// Why claim-first matters: a concurrent duplicate blocks on the primary key
// until the first transaction commits, then raises unique_violation — so two
// racing copies of the same tap can never both execute. An ambiguous retry
// (network died after the server committed) hits the same path and gets the
// original result, transparently.

import type { Q } from './context.ts';
import { CommandError } from './context.ts';

/** Insert the key row (result comes later, same transaction). Raises 23505 on a duplicate. */
export async function claimIdempotencyKey(db: Q, tenantId: string, key: string, command: string): Promise<void> {
  await db.query(
    `insert into command_execution (tenant_id, key, command) values ($1, $2, $3)`,
    [tenantId, key, command],
  );
}

/** Stamp the handler's result onto the claimed key, inside the same transaction. */
export async function storeIdempotentResult(db: Q, tenantId: string, key: string, result: unknown): Promise<void> {
  await db.query(
    `update command_execution set result = $3 where tenant_id = $1 and key = $2`,
    [tenantId, key, JSON.stringify(result ?? null)],
  );
}

/** After a duplicate-key refusal: the committed result, or null if the
 * violation came from somewhere else (then the original error stands). */
export async function readIdempotentReplay(
  db: Q,
  tenantId: string,
  key: string,
  command: string,
): Promise<{ result: unknown } | null> {
  const { rows } = await db.query<{ command: string; result: unknown }>(
    `select command, result from command_execution where tenant_id = $1 and key = $2`,
    [tenantId, key],
  );
  if (rows.length === 0) return null;
  if (rows[0].command !== command) {
    throw new CommandError('idempotency_key_reused', `this key was already used for ${rows[0].command}`);
  }
  return { result: rows[0].result };
}

/** Postgres unique-violation, across postgres-js and PGlite error shapes. */
export function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return code === '23505' || /duplicate key value/i.test(msg);
}
