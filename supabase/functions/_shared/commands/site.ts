// site.update — the owner's public website (prototype's website.tsx /
// site/[slug], ported for real, live request 2026-09-22: "every tenant
// should be able to build their website"). One row per tenant on
// business_settings, same shape as the other owner-editable sections
// (settings.ts's crew rules, review_link). Business name and services offered
// already exist elsewhere (tenant.name, tenant.trades) -- this only adds the
// content unique to the site: tagline/about/hours/branding/socials, plus the
// publish switch that gates the public page (see the site-public function).

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface BusinessHoursDay {
  open: string;
  close: string;
  closed?: boolean;
}
export type BusinessHours = Record<string, BusinessHoursDay>;

export interface SocialLink {
  platform: string;
  url: string;
}

export interface SiteRow {
  tenant_id: string;
  slug: string;
  business_name: string;
  trades: string[];
  site_published: boolean;
  site_tagline: string;
  site_about: string;
  site_phone: string;
  site_service_area: string;
  site_logo: string;
  site_brand_color: string;
  site_accent_color: string;
  site_hours: BusinessHours;
  site_social_links: SocialLink[];
  /** O23 (0030): owner-entered testimonials, rendered only when present. */
  site_reviews: SiteReview[];
  site_license: string;
  site_financing_enabled: boolean;
  /** 0032: uploaded logo as a raster data URL ('' = use site_logo's emoji/initials). */
  site_logo_image: string;
}

export interface SiteReview { name: string; stars: number; text: string; city?: string }

export interface UpdateSiteInput {
  /** tenant.name doubles as the site's business name -- kept in sync here so the owner has one field, not two. */
  businessName?: string;
  /** tenant.trades doubles as "services offered" on the site. */
  services?: string[];
  published?: boolean;
  tagline?: string;
  about?: string;
  phone?: string;
  serviceArea?: string;
  logo?: string;
  brandColor?: string;
  accentColor?: string;
  businessHours?: BusinessHours;
  socialLinks?: SocialLink[];
  /** ≤10 reviews; stars integer 1–5; text ≤400 chars. Replaces the whole list. */
  reviews?: SiteReview[];
  /** contractor license line, e.g. "WA Lic. SUMMIHA812KQ" ('' hides it) */
  license?: string;
  /** show the honest "ask us about monthly payments" strip */
  financingEnabled?: boolean;
  /** 0032: data:image/(png|jpeg|webp);base64,… up to ~200 KB; '' removes it */
  logoImage?: string;
}

export const MAX_LOGO_DATA_URL = 280_000;
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_TEXT = 4000;
const MAX_SHORT = 200;
const MAX_SOCIAL_LINKS = 12;
const MAX_SERVICES = 20;
const clip = (s: string, max: number) => s.trim().slice(0, max);

function normalizeHours(input: BusinessHours): BusinessHours {
  const out: BusinessHours = {};
  for (const [day, v] of Object.entries(input)) {
    const d = Number(day);
    if (!Number.isInteger(d) || d < 0 || d > 6) throw new CommandError('invalid_site', 'businessHours keys must be 0-6 (Sun-Sat)');
    if (!v || typeof v !== 'object') throw new CommandError('invalid_site', 'each businessHours entry must be an object');
    out[String(d)] = { open: clip(String(v.open ?? ''), 20), close: clip(String(v.close ?? ''), 20), closed: Boolean(v.closed) };
  }
  return out;
}

function normalizeSocialLinks(input: SocialLink[]): SocialLink[] {
  if (input.length > MAX_SOCIAL_LINKS) throw new CommandError('invalid_site', `at most ${MAX_SOCIAL_LINKS} social links`);
  return input.map((l) => {
    const platform = clip(String(l?.platform ?? ''), 40);
    const url = clip(String(l?.url ?? ''), 500);
    if (!platform) throw new CommandError('invalid_site', 'each social link needs a platform');
    if (url !== '' && !/^https?:\/\//.test(url)) throw new CommandError('invalid_site', `${platform} link must be an http(s) URL (or blank)`);
    return { platform, url };
  });
}

export const MAX_REVIEWS = 10;
export const MAX_REVIEW_TEXT = 400;

export function normalizeReviews(input: unknown): SiteReview[] {
  if (!Array.isArray(input)) throw new CommandError('invalid_site', 'reviews must be a list');
  if (input.length > MAX_REVIEWS) throw new CommandError('invalid_site', `at most ${MAX_REVIEWS} reviews`);
  return input.map((r, i) => {
    const name = clip(String(r?.name ?? ''), 60);
    const text = String(r?.text ?? '').trim();
    const city = clip(String(r?.city ?? ''), 60);
    const stars = Number(r?.stars);
    if (!name) throw new CommandError('invalid_site', `review ${i + 1} needs a name`);
    if (!text) throw new CommandError('invalid_site', `review ${i + 1} needs the words`);
    if (text.length > MAX_REVIEW_TEXT) throw new CommandError('invalid_site', `review ${i + 1} is over ${MAX_REVIEW_TEXT} characters`);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new CommandError('invalid_site', `review ${i + 1}: stars must be a whole number 1–5`);
    return city ? { name, stars, text, city } : { name, stars, text };
  });
}

function normalizeServices(input: string[]): string[] {
  if (input.length > MAX_SERVICES) throw new CommandError('invalid_site', `at most ${MAX_SERVICES} services`);
  const out = input.map((s) => clip(String(s ?? ''), 60)).filter(Boolean);
  return Array.from(new Set(out));
}

function toRow(r: {
  tenant_id: string; slug: string; business_name: string; trades: string[]; site_published: boolean;
  site_tagline: string; site_about: string; site_phone: string; site_service_area: string; site_logo: string;
  site_brand_color: string; site_accent_color: string; site_hours: unknown; site_social_links: unknown;
  site_reviews: unknown; site_license: string; site_financing_enabled: boolean; site_logo_image?: string | null;
}): SiteRow {
  return {
    tenant_id: r.tenant_id, slug: r.slug, business_name: r.business_name, trades: r.trades,
    site_published: r.site_published, site_tagline: r.site_tagline, site_about: r.site_about,
    site_phone: r.site_phone, site_service_area: r.site_service_area, site_logo: r.site_logo,
    site_brand_color: r.site_brand_color, site_accent_color: r.site_accent_color,
    site_hours: (r.site_hours ?? {}) as BusinessHours, site_social_links: (r.site_social_links ?? []) as SocialLink[],
    site_reviews: (r.site_reviews ?? []) as SiteReview[], site_license: r.site_license ?? '',
    site_financing_enabled: Boolean(r.site_financing_enabled),
    site_logo_image: r.site_logo_image ?? '',
  };
}

/** Read-only fetch for the editor screen. */
export async function getSite(ctx: CommandCtx): Promise<SiteRow> {
  const { rows } = await ctx.db.query<{
    tenant_id: string; slug: string; business_name: string; trades: string[]; site_published: boolean;
    site_tagline: string; site_about: string; site_phone: string; site_service_area: string; site_logo: string;
    site_brand_color: string; site_accent_color: string; site_hours: unknown; site_social_links: unknown;
    site_reviews: unknown; site_license: string; site_financing_enabled: boolean; site_logo_image: string;
  }>(
    `select t.id as tenant_id, t.slug, t.name as business_name, t.trades,
            coalesce(bs.site_published, false) as site_published,
            coalesce(bs.site_tagline, '') as site_tagline,
            coalesce(bs.site_about, '') as site_about,
            coalesce(bs.site_phone, '') as site_phone,
            coalesce(bs.site_service_area, '') as site_service_area,
            coalesce(bs.site_logo, '') as site_logo,
            coalesce(bs.site_brand_color, '#16213A') as site_brand_color,
            coalesce(bs.site_accent_color, '#D9631E') as site_accent_color,
            coalesce(bs.site_hours, '{}'::jsonb) as site_hours,
            coalesce(bs.site_social_links, '[]'::jsonb) as site_social_links,
            coalesce(bs.site_reviews, '[]'::jsonb) as site_reviews,
            coalesce(bs.site_license, '') as site_license,
            coalesce(bs.site_financing_enabled, false) as site_financing_enabled,
            coalesce(bs.site_logo_image, '') as site_logo_image
       from tenant t
       left join business_settings bs on bs.tenant_id = t.id
      where t.id = $1`,
    [ctx.tenantId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'tenant not found');
  return toRow(rows[0]);
}

export async function updateSite(ctx: CommandCtx, patch: UpdateSiteInput): Promise<SiteRow> {
  requireRole(ctx, ['owner']);
  const keys = Object.keys(patch) as (keyof UpdateSiteInput)[];
  if (keys.length === 0) throw new CommandError('empty_patch', 'nothing to change');

  if (patch.brandColor !== undefined && !HEX_RE.test(patch.brandColor.trim())) {
    throw new CommandError('invalid_site', 'brandColor must be a 6-digit hex color, e.g. #16213A');
  }
  if (patch.accentColor !== undefined && !HEX_RE.test(patch.accentColor.trim())) {
    throw new CommandError('invalid_site', 'accentColor must be a 6-digit hex color, e.g. #D9631E');
  }
  if (patch.phone !== undefined && patch.phone.trim().length > MAX_SHORT) {
    throw new CommandError('invalid_site', 'phone is too long');
  }
  const hours = patch.businessHours !== undefined ? normalizeHours(patch.businessHours) : undefined;
  const social = patch.socialLinks !== undefined ? normalizeSocialLinks(patch.socialLinks) : undefined;
  const services = patch.services !== undefined ? normalizeServices(patch.services) : undefined;
  const reviews = patch.reviews !== undefined ? normalizeReviews(patch.reviews) : undefined;
  if (patch.license !== undefined && patch.license.trim().length > 120) throw new CommandError('invalid_site', 'license is too long (120 max)');
  if (patch.logoImage !== undefined && patch.logoImage !== '' && (patch.logoImage.length > MAX_LOGO_DATA_URL || !LOGO_RE.test(patch.logoImage))) {
    throw new CommandError('invalid_site', patch.logoImage.length > MAX_LOGO_DATA_URL
      ? 'that logo is too large — pick an image under 200 KB'
      : 'the logo must be a PNG, JPEG or WebP image');
  }
  if (patch.financingEnabled !== undefined && typeof patch.financingEnabled !== 'boolean') {
    throw new CommandError('invalid_site', 'financingEnabled must be true or false');
  }

  if (patch.businessName !== undefined) {
    const name = clip(patch.businessName, MAX_SHORT);
    if (!name) throw new CommandError('invalid_site', 'businessName cannot be blank');
    await ctx.db.query(`update tenant set name = $2 where id = $1`, [ctx.tenantId, name]);
  }
  if (services !== undefined) {
    await ctx.db.query(`update tenant set trades = $2 where id = $1`, [ctx.tenantId, services]);
  }

  const { rows } = await ctx.db.query<{ tenant_id: string }>(
    `insert into business_settings (
       tenant_id, site_published, site_tagline, site_about, site_phone, site_service_area,
       site_logo, site_brand_color, site_accent_color, site_hours, site_social_links,
       site_reviews, site_license, site_financing_enabled, site_logo_image, updated_at
     ) values (
       $1, coalesce($2, false), coalesce($3, ''), coalesce($4, ''), coalesce($5, ''), coalesce($6, ''),
       coalesce($7, ''), coalesce($8, '#16213A'), coalesce($9, '#D9631E'), coalesce($10::jsonb, '{}'::jsonb), coalesce($11::jsonb, '[]'::jsonb),
       coalesce($13::jsonb, '[]'::jsonb), coalesce($14, ''), coalesce($15, false), coalesce($16, ''), $12
     )
     on conflict (tenant_id) do update set
       site_published     = coalesce($2, business_settings.site_published),
       site_tagline        = coalesce($3, business_settings.site_tagline),
       site_about          = coalesce($4, business_settings.site_about),
       site_phone          = coalesce($5, business_settings.site_phone),
       site_service_area   = coalesce($6, business_settings.site_service_area),
       site_logo           = coalesce($7, business_settings.site_logo),
       site_brand_color    = coalesce($8, business_settings.site_brand_color),
       site_accent_color   = coalesce($9, business_settings.site_accent_color),
       site_hours          = coalesce($10::jsonb, business_settings.site_hours),
       site_social_links   = coalesce($11::jsonb, business_settings.site_social_links),
       site_reviews        = coalesce($13::jsonb, business_settings.site_reviews),
       site_license        = coalesce($14, business_settings.site_license),
       site_financing_enabled = coalesce($15, business_settings.site_financing_enabled),
       site_logo_image     = coalesce($16, business_settings.site_logo_image),
       updated_at          = $12
     returning tenant_id`,
    [
      ctx.tenantId,
      patch.published ?? null,
      patch.tagline !== undefined ? clip(patch.tagline, MAX_SHORT) : null,
      patch.about !== undefined ? clip(patch.about, MAX_TEXT) : null,
      patch.phone !== undefined ? patch.phone.trim() : null,
      patch.serviceArea !== undefined ? clip(patch.serviceArea, MAX_SHORT) : null,
      patch.logo !== undefined ? clip(patch.logo, 20) : null,
      patch.brandColor !== undefined ? patch.brandColor.trim() : null,
      patch.accentColor !== undefined ? patch.accentColor.trim() : null,
      hours !== undefined ? JSON.stringify(hours) : null,
      social !== undefined ? JSON.stringify(social) : null,
      ctx.now(),
      reviews !== undefined ? JSON.stringify(reviews) : null,
      patch.license !== undefined ? patch.license.trim() : null,
      patch.financingEnabled ?? null,
      patch.logoImage ?? null,
    ],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'tenant not found');

  await logActivity(
    ctx, 'site_updated', 'business_settings', ctx.tenantId,
    `Website updated: ${keys.join(', ')}${patch.published !== undefined ? ` (site ${patch.published ? 'published' : 'unpublished'})` : ''}`,
  );
  return getSite(ctx);
}
