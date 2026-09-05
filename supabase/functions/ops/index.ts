// `ops` — the platform health endpoint. GET returns the OpsSnapshot JSON
// (see _shared/ops.ts): 200 when ok, 503 when degraded, so a dumb uptime
// checker alerts on BOTH "down" and "sick" with zero configuration.
// Health belongs to operators, not the public: require the shared secret
// the runbook provisions (FIELD_OS_OPS_SECRET).
import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { computeOpsSnapshot } from '../_shared/ops.ts';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);
  const secret = Deno.env.get('FIELD_OS_OPS_SECRET') ?? '';
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || given !== secret) return json({ error: 'unauthorized' }, 401);

  const snapshot = await sql.begin(async (tx) => computeOpsSnapshot(asQ(tx), new Date().toISOString()));
  return json(snapshot, snapshot.status === 'ok' ? 200 : 503);
});
