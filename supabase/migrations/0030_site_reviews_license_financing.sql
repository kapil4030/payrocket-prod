-- 0030_site_reviews_license_financing.sql — O23 (Kapil priority, Sep 28): the
-- tenant business site reaches prototype parity. Three owner-edited fields on
-- business_settings, exposed through site.get / site.update and the public
-- site read (site-public):
--   site_reviews            owner-entered testimonials [{name, stars 1–5, text, city?}], ≤10, ≤400 chars each
--   site_license            the contractor license line shown in the footer ('' = hidden)
--   site_financing_enabled  shows an honest "ask us about monthly payments" strip (no approval widget —
--                           real financing arrives with Wisetack, F1)
-- Validation lives in the command (site.ts); the checks below are the backstop.
--
-- Down (manual): alter table business_settings drop column site_reviews, drop column site_license,
-- drop column site_financing_enabled;

alter table business_settings add column if not exists site_reviews jsonb not null default '[]'::jsonb;
alter table business_settings add column if not exists site_license text not null default '';
alter table business_settings add column if not exists site_financing_enabled boolean not null default false;

alter table business_settings add constraint site_reviews_is_small_array
  check (jsonb_typeof(site_reviews) = 'array' and jsonb_array_length(site_reviews) <= 10);
alter table business_settings add constraint site_license_short check (length(site_license) <= 120);
