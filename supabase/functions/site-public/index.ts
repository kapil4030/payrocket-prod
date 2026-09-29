// `site-public` — the customer-facing door for a tenant's public website
// (kapil403.payrocket.ai's prototype-only website.tsx/site/[slug], ported for
// real). No login, same trust model as `share`: the service-role connection
// reads directly (ADR-3) and this function enforces its own authorization —
// site_published = true — instead of RLS+anon. GET returns the content the
// app's /site/[slug] screen renders; the visitor's "Request service" form
// posts to lead-intake with { slug }, not here (this function is read-only).
import { sql } from '../_shared/db.ts';
import type { Tx } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { listPublishedSites, loadPublicSite } from '../_shared/site-public.ts';
import { afterResponse, captureException, logFailure, obsFromEnv } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'accept',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);

  const slug = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';
  if (!slug) return json({ error: 'missing slug' }, 400);

  try {
    if (slug === 'sitemap') {
      // O27: the app host's /sitemap.xml reads this list ('sitemap' is a reserved slug).
      const sites = await listPublishedSites(asQ(sql as unknown as Tx));
      return new Response(JSON.stringify({ ok: true, sites }), {
        status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', ...CORS },
      });
    }
    // O18: one read, no BEGIN/COMMIT — a single pooler round trip.
    const site = await loadPublicSite(asQ(sql as unknown as Tx), slug);
    if (!site) return json({ ok: false, error: 'not_found' }, 404);
    // Browsers may reuse it briefly; an owner's edit shows within a minute.
    return new Response(JSON.stringify({ ok: true, site }), {
      status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60', ...CORS },
    });
  } catch (e) {
    logFailure('site-public failed:', e);
    afterResponse(captureException(obs, e, { fn: 'site-public' }));
    return json({ ok: false, error: 'something went wrong' }, 500);
  }
});
