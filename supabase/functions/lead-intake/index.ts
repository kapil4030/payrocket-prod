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
import type { WebLeadInput } from '../_shared/lead-intake.ts';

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

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const body = (await req.json().catch(() => null)) as (WebLeadInput & { slug?: string }) | null;
  if (!body || typeof body !== 'object') return json({ error: 'bad request' }, 400);
  const { slug, ...input } = body;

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
    if (e instanceof CommandError) return json({ error: e.message, code: e.code }, e.code === 'not_found' ? 404 : 400);
    console.error('lead-intake failed:', e);
    return json({ error: 'something went wrong — please call us instead' }, 500);
  }
});
