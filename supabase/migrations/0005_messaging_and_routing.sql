-- 0005_messaging_and_routing.sql — approved by Kapil, Sep 4 2026.
-- Three enum values and one routing column; nothing else.
--
-- 1) domain_event_type 'share.created': staff minting a customer link emits it,
--    the shareLinkTexter policy texts the link (docs/12 reduction #2).
-- 2) activity_action 'user_created' / 'job_updated': the two commands that were
--    shipping WITHOUT activity rows rather than mislabel (users.create,
--    job.updateDetails) can now log honestly.
-- 3) business_settings.inbound_number: which Twilio number belongs to which
--    tenant — replaces the FIELD_OS_INBOUND_TENANT single-tenant env pin for
--    inbound SMS/voice routing.
--
-- Reversibility: the column and index drop cleanly (below). Added enum values
-- cannot be dropped in Postgres; they are inert if unused (same note as 0002).

alter type domain_event_type add value if not exists 'share.created';
alter type activity_action   add value if not exists 'user_created';
alter type activity_action   add value if not exists 'job_updated';

alter table business_settings add column if not exists inbound_number text not null default '';

-- One tenant per number (blank means "no number yet" and stays non-unique).
create unique index if not exists business_settings_inbound_number_key
  on business_settings (inbound_number) where inbound_number <> '';

-- Down (manual):
-- drop index if exists business_settings_inbound_number_key;
-- alter table business_settings drop column if exists inbound_number;
-- (enum values remain, inert.)
