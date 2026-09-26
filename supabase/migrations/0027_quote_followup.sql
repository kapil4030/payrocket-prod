-- 0027_quote_followup.sql — O13: a quote that goes quiet gets one drafted nudge.
-- One new event type (detectStaleQuotes emits it daily) and one new trust-dial
-- kind, 'send_quote_followup', so the owner can tighten follow-ups on their
-- own (draft → human) without touching payment reminders. The dial's rules
-- are unchanged (invariant 11): known kinds only, tighten-only, no removal.
--
-- Down (manual): restore 0008's body of trust_overrides_ok (enum value stays, inert).

alter type domain_event_type add value if not exists 'estimate.stale';

create or replace function trust_overrides_ok(old_o jsonb, new_o jsonb) returns boolean
  language plpgsql immutable as $$
  declare k text; v text;
  begin
    for k, v in select key, value #>> '{}' from jsonb_each(new_o) loop
      if k not in ('assign_job','draft_invoice','draft_estimate','send_reminder','send_share_link','send_review_ask',
                   'send_quote_followup','reply_customer','notify_owner','page_oncall','explain_cashflow') then
        raise exception 'trust_overrides: unknown action kind %', k;
      end if;
      if trust_rank(v) is null then raise exception 'trust_overrides: unknown trust level % for %', v, k; end if;
      if old_o ? k and trust_rank(v) < trust_rank(old_o ->> k) then
        raise exception 'trust_overrides: % may only tighten (% -> % refused)', k, old_o ->> k, v;
      end if;
    end loop;
    for k in select key from jsonb_each(old_o) loop
      if not new_o ? k then raise exception 'trust_overrides: removing % would loosen trust', k; end if;
    end loop;
    return true;
  end $$;
