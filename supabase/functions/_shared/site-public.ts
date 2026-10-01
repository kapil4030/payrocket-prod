// The public business site's read (site-public function), over Q so PGlite
// proves it. Authorization is the publish switch: an unpublished site is
// not_found. O23 (0030): reviews, license line and the financing strip flag
// ride along; reviews are re-filtered on the way out so a hand-edited row can
// never render a malformed card.

import type { Q } from './commands/context.ts';
import type { BusinessHours, SiteReview, SocialLink } from './commands/site.ts';

export interface PublicSite {
  slug: string;
  businessName: string;
  tagline: string;
  about: string;
  phone: string;
  serviceArea: string;
  services: string[];
  logo: string;
  brandColor: string;
  accentColor: string;
  businessHours: BusinessHours;
  socialLinks: SocialLink[];
  reviews: SiteReview[];
  license: string;
  financingEnabled: boolean;
  /** 0032: uploaded logo (raster data URL) or ''. */
  logoImage: string;
}

export async function loadPublicSite(db: Q, slug: string): Promise<PublicSite | null> {
  const { rows } = await db.query<{
    business_name: string; slug: string; trades: string[]; site_tagline: string; site_about: string; site_phone: string;
    site_service_area: string; site_logo: string; site_brand_color: string; site_accent_color: string; site_hours: unknown;
    site_social_links: unknown; site_reviews: unknown; site_license: string; site_financing_enabled: boolean; site_logo_image: string | null;
  }>(
    `select t.name as business_name, t.slug, t.trades,
            bs.site_tagline, bs.site_about, bs.site_phone, bs.site_service_area,
            bs.site_logo, bs.site_brand_color, bs.site_accent_color,
            bs.site_hours, bs.site_social_links, bs.site_reviews, bs.site_license, bs.site_financing_enabled, bs.site_logo_image
       from tenant t
       join business_settings bs on bs.tenant_id = t.id
      where t.slug = $1 and bs.site_published = true
      limit 1`,
    [slug],
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  const reviews = (Array.isArray(r.site_reviews) ? r.site_reviews : [])
    .filter((x): x is SiteReview => !!x && typeof x.name === 'string' && typeof x.text === 'string'
      && Number.isInteger(x.stars) && x.stars >= 1 && x.stars <= 5)
    .slice(0, 10)
    .map((x) => (x.city ? { name: x.name, stars: x.stars, text: x.text, city: x.city } : { name: x.name, stars: x.stars, text: x.text }));
  return {
    slug: r.slug, businessName: r.business_name, tagline: r.site_tagline ?? '', about: r.site_about ?? '',
    phone: r.site_phone ?? '', serviceArea: r.site_service_area ?? '', services: r.trades ?? [],
    logo: r.site_logo ?? '', brandColor: r.site_brand_color, accentColor: r.site_accent_color,
    businessHours: (r.site_hours ?? {}) as BusinessHours, socialLinks: (r.site_social_links ?? []) as SocialLink[],
    reviews, license: r.site_license ?? '', financingEnabled: Boolean(r.site_financing_enabled),
    logoImage: /^data:image\/(png|jpeg|webp);base64,/.test(r.site_logo_image ?? '') ? (r.site_logo_image as string) : '',
  };
}

/** O27: every published business site for sitemap.xml. Our own demo shop (and its weekly archives)
 * stays out of search results — it's a sales tool, not a business anyone should find on Google.
 * So do the live-gate's throwaway tenants (slugs starting spine- or e2e-): a test shop published
 * mid-run must never become a Google result (found live in the sitemap, Sep 29). */
export async function listPublishedSites(db: Q): Promise<{ slug: string; updatedAt: string | null }[]> {
  const { rows } = await db.query<{ slug: string; updated_at: string | null }>(
    `select t.slug, bs.updated_at::text as updated_at
       from tenant t join business_settings bs on bs.tenant_id = t.id
      where bs.site_published = true
        and t.slug not like 'payrocket%' and t.slug not like 'e2e-%' and t.slug not like 'spine-%'
      order by bs.updated_at desc nulls last
      limit 50000`,
  );
  return rows.map((r) => ({ slug: r.slug, updatedAt: r.updated_at }));
}
