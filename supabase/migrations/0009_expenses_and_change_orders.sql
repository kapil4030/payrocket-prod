-- 0009 · Expenses & mid-job change orders (enum-only; approved Sep 6)
--
-- Job expenses (permits, dump fees, supply runs) already live in the ledger
-- as expense_logged events; this lets the activity trail name them, and lets
-- a tech's mid-job "found a broken flange" proposal flow through the outbox
-- like every other domain event. No new tables, no new columns: the pending
-- line item itself lives inside job.line_items jsonb ({"approval": ...}),
-- exactly as the prototype models it.

alter type activity_action add value if not exists 'expense_logged';
alter type activity_action add value if not exists 'job_updated';

alter type domain_event_type add value if not exists 'job.change_proposed';
alter type domain_event_type add value if not exists 'job.change_decided';
