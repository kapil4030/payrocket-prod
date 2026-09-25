-- 0021_payout_rls.sql — a technician can read THEIR OWN payouts (docs/19 #7).
--
-- 0016 closed the whole money book to technicians, payout included. Earned-
-- wage cash-out makes the tech a party to their own payout rows: their
-- "your pay" screen reads them via PostgREST. Narrow the restriction for
-- payout only — a tech sees rows where they are the technician; everyone
-- else's payouts and the rest of the money book stay closed.

drop policy role_money_read on payout;
create policy role_payout_read on payout as restrictive for select
  using (
    current_app_role() is distinct from 'technician'
    or payout.technician_id = current_app_user()
  );

-- ---------------------------------------------------------------------------
-- Down (manual):
--   drop policy role_payout_read on payout;
--   create policy role_money_read on payout as restrictive for select
--     using (current_app_role() is distinct from 'technician');
