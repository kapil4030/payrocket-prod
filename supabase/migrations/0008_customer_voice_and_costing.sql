-- 0008_customer_voice_and_costing.sql — approved by Kapil, Sep 5 2026
-- ("make all possible changes" from the Jobber gap analysis).
--
-- 1) estimate_status 'changes_requested': a customer can ask for quote
--    changes from their share link instead of texting around the product.
--    New event + activity value carry the customer's own note.
-- 2) app_user.hourly_rate_cents: what a tech's hour costs the business —
--    the missing input for per-job profit (job costing).
-- 3) business_settings.review_link: where a happy customer leaves a review
--    (Google/Yelp URL) — powers the paid-invoice review ask.
-- 4) trust_overrides_ok relearns the kinds added since 0001: send_share_link
--    (0005 — the dial offered it but the DB refused to tighten it: bug) and
--    the new send_review_ask.
--
-- Reversibility: columns drop cleanly (below); enum values are inert if
-- unused; the function recreate is idempotent.

alter type estimate_status   add value if not exists 'changes_requested';
alter type domain_event_type add value if not exists 'estimate.changes_requested';
alter type activity_action   add value if not exists 'estimate_changes_requested';

alter table app_user add column if not exists hourly_rate_cents bigint not null default 0;
alter table app_user add constraint app_user_rate_nonneg check (hourly_rate_cents >= 0);

alter table business_settings add column if not exists review_link text not null default '';

create or replace function trust_overrides_ok(old_o jsonb, new_o jsonb) returns boolean
  language plpgsql immutable as $$
  declare k text; v text;
  begin
    for k, v in select key, value #>> '{}' from jsonb_each(new_o) loop
      if k not in ('assign_job','draft_invoice','draft_estimate','send_reminder','send_share_link','send_review_ask','reply_customer','notify_owner','page_oncall','explain_cashflow') then
        raise exception 'trust_overrides: unknown action kind %', k;
      end if;
      if trust_rank(v) is null then raise exception 'trust_overrides: unknown trust level % for %', v, k; end if;
      if old_o ? k and trust_rank(v) < trust_rank(old_o ->> k) then
        raise exception 'trust_overrides: % may only tighten (% -> % refused)', k, old_o ->> k, v;
      end if;
    end loop;
    -- dropping a key would loosen back to the policy default
    for k in select key from jsonb_each(old_o) loop
      if not new_o ? k then raise exception 'trust_overrides: removing % would loosen trust', k; end if;
    end loop;
    return true;
  end $$;

-- Down (manual):
-- alter table app_user drop constraint if exists app_user_rate_nonneg;
-- alter table app_user drop column if exists hourly_rate_cents;
-- alter table business_settings drop column if exists review_link;
-- (enum values remain, inert; restore the 0001 body of trust_overrides_ok.)
