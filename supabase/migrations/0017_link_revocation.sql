-- 0017_link_revocation.sql — share links can be turned off (docs/18 #4).
--
-- Problem: share codes are stateless JWTs (30 days; portal 365). Nothing
-- revokes one: not voiding the document, not deleting the customer, not
-- "I texted it to the wrong person". The only kill switch was rotating
-- FIELD_OS_JWT_SECRET, which kills every link AND every invite.
--
-- Fix: a per-customer epoch. Every share code minted from now on carries the
-- customer's link_epoch at mint time (`ep` claim; older codes count as 0);
-- every load compares it to the CURRENT epoch and refuses on mismatch.
-- customer.revokeLinks bumps the epoch: every outstanding link for that
-- customer dies at once, fresh ones work immediately. Portal TTL drops to
-- 90 days in code (share.ts PORTAL_DAYS).

alter table customer add column link_epoch int not null default 0;
comment on column customer.link_epoch is
  'Share-link generation. Codes minted with an older epoch are refused; customer.revokeLinks bumps it.';

alter type activity_action add value if not exists 'customer_updated';

-- ---------------------------------------------------------------------------
-- Down (manual):
--   alter table customer drop column link_epoch;
--   -- (enum values cannot be dropped; harmless to leave)
