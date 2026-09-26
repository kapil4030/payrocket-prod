// `lead-intake` — the per-shop website's "Request service" form POSTs here
// (JSON, from the visitor's browser) and becomes a lead. Same convergence as
// inbound SMS: one open card per caller, agent notified via the outbox.
// Logic lives in _shared/lead-intake.ts, contract-tested on PGlite; this
// file is transport: CORS for the browser, JSON in, JSON out.
//
// Two ways a request names its tenant, tried in this order:
//  1. `slug` in the body — the multi-tenant path. Every tenant's public site
//     (see the site-public function) posts here with its own slug, so one
//     shared endpoint serves every business, not just one pinned tenant.
//     Requires that tenant's site to be published (site_published = true) --
//     an unpublished draft site can't be used to spam a shop's lead inbox.
//  2. FIELD_OS_INBOUND_TENANT (pin the tenant; optional while single-tenant)
//     — the original single-tenant path, kept for the main marketing site
//     (landing/), which has no per-tenant slug of its own.
import { sql } from '../_shared/db.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { asQ } from '../_shared/q-adapter.ts';
import type { Q } from '../_shared/commands/context.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { resolveInboundTenant } from '../_shared/inbound-sms.ts';
import { handleWebLead } from '../_shared/lead-intake.ts';
import { checkTurnstile } from '../_shared/turnstile.ts';
import type { WebLeadInput } from '../_shared/lead-intake.ts';
import { afterResponse, captureException, logFailure, obsFromEnv } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

/** The multi-tenant path: a public site's own slug names the tenant. Only a
 * published site can receive leads this way. */
async function resolveTenantBySlug(db: Q, slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `select t.id from tenant t
       join business_settings bs on bs.tenant_id = t.id
      where t.slug = $1 and bs.site_published = true`,
    [slug],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no published site at that address');
  return rows[0].id;
}

// Best-effort per-IP brake (docs/18 #7): in-memory, so it resets on cold
// start and doesn't span instances — the durable per-tenant cap lives in
// _shared/lead-intake.ts. This one just blunts a naive single-IP flood.
const MAX_BODY = 8 * 1024;
const IP_LIMIT = 10; // per minute
const ipHits = new Map<string, { n: number; resetAt: number }>();
function ipAllowed(ip: string, nowMs: number): boolean {
  const cur = ipHits.get(ip);
  if (!cur || nowMs > cur.resetAt) {
    if (ipHits.size > 10_000) ipHits.clear(); // bound memory under a spoofed-IP flood
    ipHits.set(ip, { n: 1, resetAt: nowMs + 60_000 });
    return true;
  }
  cur.n += 1;
  return cur.n <= IP_LIMIT;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
  if (!ipAllowed(ip, Date.now())) return json({ error: 'too many requests — please call us instead' }, 429);

  const raw = await req.text().catch(() => '');
  if (raw.length > MAX_BODY) return json({ error: 'request too large' }, 413);
  let body: (WebLeadInput & { slug?: string }) | null = null;
  try { body = JSON.parse(raw); } catch { /* handled below */ }
  if (!body || typeof body !== 'object') return json({ error: 'bad request' }, 400);
  const { slug, turnstileToken, ...input } = body as typeof body & { turnstileToken?: unknown };

  // Captcha on the per-shop public site (docs/18 #7). Only the slug path —
  // the pinned marketing form has no widget. Unset secret = skip.
  if (slug && (await checkTurnstile(Deno.env.get('TURNSTILE_SECRET_KEY'), turnstileToken, ip)) === 'refuse') {
    return json({ error: "we couldn't confirm you're a person — reload the page and try again, or call us" }, 403);
  }

  try {
    await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = slug
        ? await resolveTenantBySlug(q, slug)
        : await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined);
      return handleWebLead(q, tenantId, input as WebLeadInput, undefined, 'website', messagingFromEnv((k) => Deno.env.get(k)));
    });
    // The honeypot path reads exactly like success — bots learn nothing.
    return json({ ok: true });
  } catch (e) {
    if (e instanceof CommandError) {
      // Ops detail to the logs; the body is public (docs/18 round-2: no
      // config names to strangers).
      console.warn('lead-intake refused:', e.code, e.message);
      const status = e.code === 'not_found' ? 404 : e.code === 'rate_limited' ? 429 : 400;
      return json({ error: e.message, code: e.code }, status);
    }
    logFailure('lead-intake failed:', e);
    afterResponse(captureException(obs, e, { fn: 'lead-intake' }));
    return json({ error: 'something went wrong — please call us instead' }, 500);
  }
});
