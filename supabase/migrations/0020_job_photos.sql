-- 0020_job_photos.sql — job photos (docs/19 #3): before/after proof-of-work,
-- and the tech's proof of work. Deliberately NOT touching the storage.*
-- schema here — Supabase Storage is administered entirely over its HTTP API
-- by the service role (_shared/storage.ts, same injected-vendor pattern as
-- Stripe in vendor.ts), so this table is the only thing that needs a
-- migration, and PGlite tests never need a real storage schema at all.
--
-- The bucket is public-read (paths are opaque ids minted server-side,
-- job-photo table below is where the tenant-scoped truth and RLS live) —
-- the same trust level as a share code, which already lets a stranger with
-- the link view a quote or invoice with no login. Uploads are never public:
-- only a service-role-signed PUT (storage.ts's signUpload) can write into it.
--
-- customer_visible mirrors docs/17 P0-3's crew-notes-never-leave-the-shop
-- line: a tech's photo defaults hidden; only owner/dispatcher (photo.
-- setVisibility) decide what reaches loadVisit's customer-safe summary.

alter type activity_action add value if not exists 'job_photo_added';
alter type activity_action add value if not exists 'job_photo_removed';

create table job_photo (
  tenant_id        text not null references tenant(id),
  id               text not null,
  job_id           text not null,
  storage_path     text not null,
  caption          text,
  customer_visible boolean not null default false,
  created_by       text not null,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, job_id)     references job(tenant_id, id) on delete cascade,
  foreign key (tenant_id, created_by) references app_user(tenant_id, id),
  constraint job_photo_path_nonblank check (length(trim(storage_path)) > 0)
);

create index job_photo_by_job on job_photo (tenant_id, job_id, created_at);
create index job_photo_customer_visible on job_photo (tenant_id, job_id) where customer_visible;

alter table job_photo enable row level security;
create policy tenant_isolation on job_photo
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- App reads the gallery via PostgREST (RLS above, staff only — the customer
-- never gets a Postgres session; loadVisit reads through the service role
-- like every other share.ts view). Every write goes through the command layer.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on job_photo to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists job_photo;
-- (enum values remain, inert; the storage bucket, if ever created on a real
-- project, is administered outside migrations — see storage.ts.)
