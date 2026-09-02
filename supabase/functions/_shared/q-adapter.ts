// Adapts a postgres-js transaction handle to the command layer's Q interface,
// so the exact code proven on PGlite in supabase/tests runs unchanged inside
// the Edge Functions. postgres-js's `unsafe` is the parameterized-text entry
// point — parameters are still bound server-side, nothing is interpolated.

import type { Tx } from './db.ts';
import type { Q } from './commands/context.ts';

export function asQ(tx: Tx): Q {
  return {
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<{ rows: T[] }> {
      const rows = await tx.unsafe(text, params as never[]);
      return { rows: rows as unknown as T[] };
    },
  };
}
