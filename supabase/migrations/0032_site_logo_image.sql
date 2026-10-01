-- 0032_site_logo_image.sql — a real logo on the business site (Kapil, Oct 1: "There is no logo").
-- The owner uploads a PNG/JPEG/WebP from the website editor; it's stored inline as a base64 data URL
-- (≤ ~200 KB image) so the public site renders it with no storage bucket, no signed URLs and no new
-- public surface. SVG is refused on purpose (script-capable). site_logo (emoji/initials) stays as the
-- fallback mark.
--
-- Down (manual): alter table business_settings drop column site_logo_image;

alter table business_settings add column if not exists site_logo_image text not null default '';
alter table business_settings add constraint site_logo_image_is_raster_data_url check (
  site_logo_image = ''
  or (length(site_logo_image) <= 280000
      and site_logo_image ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$')
);
