// `ledger-post` — the only HTTP writer of ledger rows (ADR-3). Called by the
// other functions and by command handlers with the service role; never by the
// app directly. Request: { tenantId, idempotencyKey, event: LedgerEvent } where
// event is built with @field-os/ledger post.ts (amounts already in integer
// cents). Response: 201 { eventId } | 200 { eventId, replayed: true } | 422 { error }.
import { sql } from '../_shared/db.ts';
import { json, requireServiceRole } from '../_shared/http.ts';
import { insertLedgerEvent } from '../_shared/ledger-write.ts';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!requireServiceRole(req)) return json({ error: 'service role required' }, 403);

  let body: {
    tenantId?: string;
    idempotencyKey?: string;
    event?: {
      kind?: string;
      at?: string;
      amountCents?: number;
      method?: string | null;
      memo?: string;
      refs?: Record<string, unknown>;
      postings?: { account: string; deltaCents: number }[];
    };
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON' }, 422);
  }

  const { tenantId, idempotencyKey, event } = body;
  if (!tenantId || !idempotencyKey || !event) {
    return json({ error: 'tenantId, idempotencyKey and event are required' }, 422);
  }
  if (!event.kind || !event.at || typeof event.amountCents !== 'number' || !Array.isArray(event.postings)) {
    return json({ error: 'event needs kind, at, amountCents and postings' }, 422);
  }

  try {
    const result = await sql.begin((tx) =>
      insertLedgerEvent(tx, {
        tenantId,
        idempotencyKey,
        kind: event.kind!,
        at: event.at!,
        amountCents: event.amountCents!,
        method: event.method ?? null,
        memo: event.memo,
        refs: event.refs,
        postings: event.postings!,
      }),
    );
    return result.replayed ? json({ eventId: result.eventId, replayed: true }, 200) : json({ eventId: result.eventId }, 201);
  } catch (e) {
    // Balanced/append-only/idempotency violations surface here as 422, never 500.
    return json({ error: e instanceof Error ? e.message : String(e) }, 422);
  }
});
