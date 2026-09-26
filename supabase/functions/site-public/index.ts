// `site-public` — the customer-facing door for a tenant's public website
// (kapil403.payrocket.ai's prototype-only website.tsx/site/[slug], ported for
// real). No login, same trust model as `share`: the service-role connection
// reads directly (ADR-3) and this function enforces its own authorization —
// site_published = true — instead of RLS+anon. GET returns the content the
// app's /site/[slug] screen renders; the visitor's "Request service" form
// posts to lead-intake with { slug }, not here (this function is read-only).
import { sql } from '../_shared/db.ts';
import { afterResponse, captureException, logFailure, obsFromEnv } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'accept',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

interface SiteRow {
  business_name: string;
  slug: string;
  trades: string[];
  site_tagline: string;
  site_about: string;
  site_phone: string;
  site_service_area: string;
  site_logo: string;
  site_brand_color: string;
  site_accent_color: string;
  site_hours: unknown;
  site_social_links: unknown;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);

  const slug = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';
  if (!slug) return json({ error: 'missing slug' }, 400);

  try {
    const rows = await sql<SiteRow[]>`
      select t.name as business_name, t.slug, t.trades,
             bs.site_tagline, bs.site_about, bs.site_phone, bs.site_service_area,
             bs.site_logo, bs.site_brand_color, bs.site_accent_color,
             bs.site_hours, bs.site_social_links
        from tenant t
        join business_settings bs on bs.tenant_id = t.id
       where t.slug = ${slug} and bs.site_published = true
       limit 1`;
    if (rows.length === 0) return json({ ok: false, error: 'not_found' }, 404);
    const r = rows[0];
    return json({
      ok: true,
      site: {
        slug: r.slug,
        businessName: r.business_name,
        tagline: r.site_tagline,
        about: r.site_about,
        phone: r.site_phone,
        serviceArea: r.site_service_area,
        services: r.trades,
        logo: r.site_logo,
        brandColor: r.site_brand_color,
        accentColor: r.site_accent_color,
        businessHours: r.site_hours,
        socialLinks: r.site_social_links,
      },
    });
  } catch (e) {
    logFailure('site-public failed:', e);
    afterResponse(captureException(obs, e, { fn: 'site-public' }));
    return json({ ok: false, error: 'something went wrong' }, 500);
  }
});
