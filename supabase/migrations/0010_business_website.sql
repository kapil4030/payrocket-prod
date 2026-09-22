-- 0010 · Every tenant can build a public website (kapil403.payrocket.ai's
-- prototype-only "Website" screen, ported for real) -- live request
-- 2026-09-22: "every tenant should be able to build their website."
--
-- Reuses what already exists rather than duplicating it: tenant.name is the
-- business name, tenant.slug is the public URL slug (already unique, already
-- minted at signup), tenant.trades is "services offered". This adds only the
-- content a tenant actually needs to author: tagline/about/hours/branding/
-- socials, plus the publish switch. One row per tenant, same shape as
-- business_settings' other owner-editable sections (review_link, etc.).
--
-- The public page is served by a new edge function reading these columns
-- directly with the service-role connection (same trust model as `share`:
-- ADR-3, explicit scoping in code, not RLS+anon) -- it enforces
-- site_published = true itself, so no RLS/grant changes are needed here.

alter table business_settings add column if not exists site_published boolean not null default false;
alter table business_settings add column if not exists site_tagline text not null default '';
alter table business_settings add column if not exists site_about text not null default '';
alter table business_settings add column if not exists site_phone text not null default '';
alter table business_settings add column if not exists site_service_area text not null default '';
alter table business_settings add column if not exists site_logo text not null default '';
alter table business_settings add column if not exists site_brand_color text not null default '#16213A';
alter table business_settings add column if not exists site_accent_color text not null default '#D9631E';
alter table business_settings add column if not exists site_hours jsonb not null default '{}'::jsonb;
alter table business_settings add column if not exists site_social_links jsonb not null default '[]'::jsonb;

alter table business_settings add constraint business_settings_site_brand_color_hex
  check (site_brand_color ~ '^#[0-9a-fA-F]{6}$');
alter table business_settings add constraint business_settings_site_accent_color_hex
  check (site_accent_color ~ '^#[0-9a-fA-F]{6}$');
alter table business_settings add constraint business_settings_site_hours_object
  check (jsonb_typeof(site_hours) = 'object');
alter table business_settings add constraint business_settings_site_social_links_array
  check (jsonb_typeof(site_social_links) = 'array');

alter type activity_action add value if not exists 'site_updated';

-- ---------------------------------------------------------------- down (reversal)
-- alter table business_settings drop constraint if exists business_settings_site_social_links_array;
-- alter table business_settings drop constraint if exists business_settings_site_hours_object;
-- alter table business_settings drop constraint if exists business_settings_site_accent_color_hex;
-- alter table business_settings drop constraint if exists business_settings_site_brand_color_hex;
-- alter table business_settings drop column if exists site_social_links;
-- alter table business_settings drop column if exists site_hours;
-- alter table business_settings drop column if exists site_accent_color;
-- alter table business_settings drop column if exists site_brand_color;
-- alter table business_settings drop column if exists site_logo;
-- alter table business_settings drop column if exists site_service_area;
-- alter table business_settings drop column if exists site_phone;
-- alter table business_settings drop column if exists site_about;
-- alter table business_settings drop column if exists site_tagline;
-- alter table business_settings drop column if exists site_published;
