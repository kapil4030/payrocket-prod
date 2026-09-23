-- 0016_role_rls.sql — role-aware reads (docs/17 P0-5, docs/18 #6).
--
-- Problem: every policy so far is tenant-only. The UI hides the Money screen
-- and other techs' threads from technicians, but PostgREST enforces none of
-- it: any technician's JWT could read every invoice, payment, ledger row and
-- customer message in the shop. The database must say no, not the UI.
--
-- Fix: RESTRICTIVE select policies that AND with tenant_isolation.
--   technician → money book (payment, payout, ledger_event, ledger_posting,
--                financing_advance) reads NOTHING;
--              → invoice only for jobs they are assigned to (lead or crew);
--              → message only their own office↔tech thread (customer threads
--                are the office's, matching message.list in the command layer).
--   owner / dispatcher → unchanged. Our Edge Functions connect as the table
--   owner (RLS-exempt), so the command layer is unchanged too.
--
-- Helpers mirror current_tenant() (0004): GUC override first (tests, server
-- code), else the authenticated user's app_user row. SECURITY DEFINER for the
-- same no-recursion reason, leaking nothing beyond the caller's own row.

create function current_app_user() returns text
  language sql stable security definer set search_path = public
as $$
  select coalesce(
    nullif(current_setting('app.actor_id', true), ''),
    (select id from app_user where auth_user_id = auth.uid() limit 1)
  )
$$;
comment on function current_app_user() is
  'The acting app_user.id: the app.actor_id GUC when server code/tests set it, else auth.uid() → app_user.';

create function current_app_role() returns text
  language sql stable security definer set search_path = public
as $$
  select coalesce(
    nullif(current_setting('app.actor_role', true), ''),
    (select role::text from app_user where auth_user_id = auth.uid() limit 1)
  )
$$;
comment on function current_app_role() is
  'The acting user''s role: the app.actor_role GUC when server code/tests set it, else auth.uid() → app_user.role.';

-- The money book is closed to technicians outright.
do $$
declare t text;
begin
  foreach t in array array['payment','payout','ledger_event','ledger_posting','financing_advance'] loop
    execute format(
      'create policy role_money_read on %I as restrictive for select using (current_app_role() is distinct from ''technician'')', t);
  end loop;
end $$;

-- Invoices: a technician sees only the invoices of jobs they are on —
-- assigned directly (job.technician_id) or through job_assignment (lead or
-- crew member). Deposit invoices carry job_id null and stay office-only.
create policy role_invoice_read on invoice as restrictive for select
  using (
    current_app_role() is distinct from 'technician'
    or (invoice.job_id is not null and (
      exists (select 1 from job j
              where j.tenant_id = invoice.tenant_id and j.id = invoice.job_id
                and j.technician_id = current_app_user())
      or exists (select 1 from job_assignment ja
                 where ja.tenant_id = invoice.tenant_id and ja.job_id = invoice.job_id
                   and ja.user_id = current_app_user())
    ))
  );

-- Messages: a technician reads only their own office↔tech thread.
create policy role_thread_read on message as restrictive for select
  using (
    current_app_role() is distinct from 'technician'
    or message.tech_user_id = current_app_user()
  );

-- ---------------------------------------------------------------------------
-- Down (manual):
--   drop policy role_thread_read on message;
--   drop policy role_invoice_read on invoice;
--   drop policy role_money_read on payment;
--   drop policy role_money_read on payout;
--   drop policy role_money_read on ledger_event;
--   drop policy role_money_read on ledger_posting;
--   drop policy role_money_read on financing_advance;
--   drop function current_app_role();
--   drop function current_app_user();
