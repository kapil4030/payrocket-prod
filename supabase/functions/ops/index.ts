// `ops` — the operator endpoints, gated by the shared secret the runbook
// provisions (FIELD_OS_OPS_SECRET). GET /ops returns the health OpsSnapshot
// (200 ok / 503 degraded, so a dumb uptime checker alerts on both "down"
// and "sick"); GET /ops/metrics returns the cross-tenant PlatformMetrics
// the admin console charts (tenants, GPV, work, agent) — the one read that
// deliberately crosses tenants, which is exactly why it lives behind this
// door and not the app's.
import { safeEqual } from '../_shared/secret-auth.ts';
import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { computeOpsSnapshot, computePlatformMetrics, computeTenantRows } from '../_shared/ops.ts';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);
  const secret = Deno.env.get('FIELD_OS_OPS_SECRET') ?? '';
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !safeEqual(given, secret)) return json({ error: 'unauthorized' }, 401);

  const leaf = new URL(req.url).pathname.split('/').filter(Boolean).pop();
  if (leaf === 'metrics') {
    const metrics = await sql.begin(async (tx) => computePlatformMetrics(asQ(tx), new Date().toISOString()));
    return json(metrics, 200);
  }
  if (leaf === 'tenants') {
    const tenants = await sql.begin(async (tx) => computeTenantRows(asQ(tx)));
    return json({ tenants }, 200);
  }
  const snapshot = await sql.begin(async (tx) => computeOpsSnapshot(asQ(tx), new Date().toISOString()));
  return json(snapshot, snapshot.status === 'ok' ? 200 : 503);
});
