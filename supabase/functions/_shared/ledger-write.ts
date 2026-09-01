// The single code path that inserts ledger rows (ADR-3). Both `ledger-post`
// (the HTTP writer) and `stripe-webhook` (rail settlement) call this INSIDE
// their own transaction, so a payment's ledger event, its payment/invoice
// updates, and the outbox row all commit together. The deferred constraint
// trigger re-checks "postings sum to zero" and the payout-overdraft rule at
// commit; `(tenant_id, idempotency_key)` makes retries safe.
import { newId } from '@field-os/types';

import type { Tx } from './db.ts';

export interface Posting {
  account: string;
  deltaCents: number;
}

export interface LedgerWrite {
  tenantId: string;
  idempotencyKey: string;
  kind: string;
  at: string;
  amountCents: number;
  method?: string | null;
  /** snake_case ref keys (invoice_id, job_id, …) — jsonb as stored. */
  refs?: Record<string, unknown>;
  memo?: string;
  postings: Posting[];
}

export interface LedgerWriteResult {
  eventId: string;
  replayed: boolean;
}

const camelToSnake = (k: string) => k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());

/** Normalize ref keys to the snake_case the schema documents (invoiceId → invoice_id). */
export function snakeRefs(refs: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(refs)) if (v !== undefined && v !== null) out[camelToSnake(k)] = v;
  return out;
}

export async function insertLedgerEvent(tx: Tx, w: LedgerWrite): Promise<LedgerWriteResult> {
  if (w.postings.length < 2) throw new Error('at least two postings');
  const sum = w.postings.reduce((s, p) => s + p.deltaCents, 0);
  if (sum !== 0) throw new Error(`postings must sum to zero (got ${sum})`);

  const existing = await tx`
    select id from ledger_event
    where tenant_id = ${w.tenantId} and idempotency_key = ${w.idempotencyKey}
    limit 1`;
  if (existing.length) return { eventId: existing[0].id as string, replayed: true };

  const eventId = w.at && w.kind ? newId() : newId();
  await tx`
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, method, refs, idempotency_key)
    values (${eventId}, ${w.tenantId}, ${w.kind}, ${w.at}, ${w.amountCents}, ${w.memo ?? ''},
            ${w.method ?? null}, ${tx.json(snakeRefs(w.refs))}, ${w.idempotencyKey})`;

  let seq = 0;
  for (const p of w.postings) {
    await tx`
      insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq)
      values (${newId()}, ${w.tenantId}, ${eventId}, ${p.account}, ${p.deltaCents}, ${seq++})`;
  }
  return { eventId, replayed: false };
}
