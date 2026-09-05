-- 0006_price_book.sql — approved by Kapil, Sep 5 2026 (docs/12 reduction #5).
-- One table: the price book quotes are assembled from. The agent's quote
-- drafter matches a lead's own words against active items and proposes a
-- draft estimate (draft trust — a person approves before anything exists);
-- owners manage the items themselves.
--
-- Reversibility: the table drops cleanly (manual down at the bottom).

-- Editing the book is a real command and logs honestly (same note as 0002:
-- added enum values cannot be dropped; inert if unused).
alter type activity_action add value if not exists 'pricebook_updated';

create table price_book_item (
  tenant_id        text not null references tenant(id),
  id               text not null,
  name             text not null,
  description      text not null default '',
  trade            text not null default '',           -- '' = any trade
  unit             text not null default 'each',
  unit_price_cents bigint not null,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint price_book_price_nonneg check (unit_price_cents >= 0),
  constraint price_book_name_nonblank check (length(trim(name)) > 0)
);

alter table price_book_item enable row level security;
create policy tenant_isolation on price_book_item
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- Supabase app roles (no-op on bare Postgres/PGlite): items deactivate, never delete.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select, insert, update on price_book_item to authenticated;
  end if;
end $$;

-- Down (manual):
-- drop table if exists price_book_item;
