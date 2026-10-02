// `detectors` — the daily sweep that turns passing time into domain events.
// pg_cron hits this once a day (POST for a manual run); the real logic lives
// in _shared/detectors.ts and is contract-tested on PGlite. The agent-worker
// then drains whatever these emit, so the full chain is:
//   time passes → detector emits invoice.overdue → worker maps + decide()
//   → reminder proposal (auto/draft/human per the escalation policy).
import { secretMatches } from '../_shared/secret-auth.ts';
import { sql } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { reseedDemo } from '../_shared/demo.ts';
import { detectEveningDigest, detectExpiredEstimates, detectOverdueInvoices, detectStaleQuotes, generatePlanVisits } from '../_shared/detectors.ts';

// Only the pg_cron tick (or an operator with the secret) may trigger a run:
// this surface drafts invoices and sends messages, not a public button.
const CRON_SECRET = Deno.env.get('FIELD_OS_CRON_SECRET') ?? '';
function cronAuthorized(req: Request): boolean {
  // fail closed: an unset secret is open only on a laptop (FIELD_OS_ENV=local) — security review r5 M2
  return secretMatches(req.headers.get('x-cron-secret') ?? '', CRON_SECRET, (k) => Deno.env.get(k));
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!cronAuthorized(req)) return new Response('forbidden', { status: 403 });
  if (req.method !== 'POST' && req.method !== 'GET') return json({ error: 'GET or POST' }, 405);
  const today = new Date().toISOString().slice(0, 10);

  const result = await sql.begin(async (tx) => {
    const q = asQ(tx);
    const overdue = await detectOverdueInvoices(q, today);
    const expired = await detectExpiredEstimates(q, today);
    // O13: after expiry, so a quote that just expired is never nudged.
    const staleQuotes = await detectStaleQuotes(q, today);
    const planVisits = await generatePlanVisits(q, today);
    // docs/19 #13: bundled into the same sweep as everything else above for
    // now — if the shop wants the digest at a distinct time of day from the
    // overdue/expiry checks, this is the call to split into its own
    // pg_cron-triggered function later.
    const digest = await detectEveningDigest(q, today);
    // docs/19 #25: the sales-demo shop resets itself once per ISO week (no-op otherwise, and off
    // unless FIELD_OS_DEMO_AUTH_USER names the demo login's auth user id).
    const demoUser = Deno.env.get('FIELD_OS_DEMO_AUTH_USER') ?? '';
    const demo = demoUser ? await reseedDemo(q, { authUserId: demoUser, now: new Date().toISOString() }) : null;
    return { today, overdue, expired, staleQuotes, planVisits, digest, demo: demo?.action ?? 'off' };
  });

  return json(result);
});
