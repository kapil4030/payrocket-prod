-- 0015 · Per-teammate notification preferences
--
-- Who gets texted when the shop's life happens without them looking at the
-- app: a new lead lands, money arrives. Empty jsonb means role defaults
-- (owner: everything; dispatcher: leads; technician: nothing) — a shop
-- never has to configure anything to get sane behavior, and any teammate
-- can turn a channel off. Enforced in commands/notify.ts, sent through the
-- same rails as every other SMS (mock until Twilio).

alter type activity_action add value if not exists 'user_updated';

alter table app_user add column if not exists notify_prefs jsonb not null default '{}'::jsonb;

-- Down (manual):
-- alter table app_user drop column if exists notify_prefs;
