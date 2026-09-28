-- 0026_push_token.sql — Expo push tokens (docs/19 #4): one row per device a
-- teammate has signed into, so notify.ts can ring an actual phone instead of
-- only sending an SMS on the mock rail. Deliberately thin (same shape as the
-- spec): tenant_id, user_id, expo_token, platform, created_at.
--
-- RLS: a push token is never useful to anyone but the device it names and the
-- server (which reads it service-role, bypassing RLS, same as every command).
-- No office-staff read path exists here on purpose — unlike payout (0024),
-- nobody's job is to look at someone else's device tokens.

create table push_token (
  tenant_id   text not null references tenant(id),
  id          text not null,
  user_id     text not null,
  expo_token  text not null,
  platform    text not null default '',
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint push_token_unique_per_device unique (tenant_id, user_id, expo_token)
);

create index push_token_user_idx on push_token (tenant_id, user_id);

alter table push_token enable row level security;
create policy own_push_tokens on push_token
  using (tenant_id = current_tenant() and user_id = current_app_user())
  with check (tenant_id = current_tenant() and user_id = current_app_user());

-- Down (manual):
-- drop table if exists push_token;
