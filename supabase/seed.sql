-- seed.sql — dev data for `supabase start` / `supabase db reset`.
-- One demo tenant that shows the OPERATIONS SPINE (Sep-1 scope) on first boot:
-- a crew, customers, open leads to triage, a week of jobs, and one job taken
-- all the way to a SENT invoice with its balanced ledger event. No payments —
-- the spine currently ends at "invoice sent".
--
-- Ids are fixed (not ULIDs) so local tooling and docs can reference them.
-- To log in as the owner locally, create a Supabase auth user and link it:
--   update app_user set auth_user_id = '<auth.uid>' where id = 'user-owner';

insert into tenant (id, name, slug) values ('tenant-demo', 'Bansal HVAC & Plumbing', 'bansal-hvac');

insert into app_user (id, tenant_id, role, name, phone, email) values
  ('user-owner',  'tenant-demo', 'owner',      'Kapil Bansal',  '+15125550001', 'owner@bansalhvac.example'),
  ('user-priya',  'tenant-demo', 'dispatcher', 'Priya Malhotra','+15125550002', 'priya@bansalhvac.example'),
  ('user-marcus', 'tenant-demo', 'technician', 'Marcus Reed',   '+15125550003', null),
  ('user-dana',   'tenant-demo', 'technician', 'Dana Ortiz',    '+15125550004', null),
  ('user-sam',    'tenant-demo', 'technician', 'Sam Whitaker',  '+15125550005', null);

insert into business_settings (tenant_id) values ('tenant-demo');  -- by-hours, lead-only close

insert into crew (id, tenant_id, name, color, lead_user_id) values
  ('crew-a', 'tenant-demo', 'Crew A', '#2E8A8A', 'user-marcus');
insert into crew_member (tenant_id, crew_id, user_id, position) values
  ('tenant-demo', 'crew-a', 'user-marcus', 0),
  ('tenant-demo', 'crew-a', 'user-dana',   1),
  ('tenant-demo', 'crew-a', 'user-sam',    2);

insert into customer (id, tenant_id, name, phone, email, address) values
  ('cust-brown',  'tenant-demo', 'James Brown',    '+15125550101', 'james@example.com',  '100 Maple Grove Dr, Austin, TX'),
  ('cust-harris', 'tenant-demo', 'Patricia Harris','+15125550102', null,                 '58 Riverside Dr, Austin, TX'),
  ('cust-chu',    'tenant-demo', 'Ellen Chu',      '+15125550103', 'ellen@example.com',  '9 Pecan Hollow, Austin, TX');

-- Open leads for the inbox (+ lead.created outbox rows so agent-worker has work).
insert into lead (id, tenant_id, source, name, phone, trade, message) values
  ('lead-nguyen', 'tenant-demo', 'text',    'Derek Nguyen', '+15125550201', 'HVAC',     'AC just stopped blowing cold and it''s 98° out.'),
  ('lead-alvarez','tenant-demo', 'website', 'Sofia Alvarez','+15125550202', 'Plumbing', 'Remodeling the kitchen — need the sink moved.'),
  ('lead-patel',  'tenant-demo', 'text',    'Anika Patel',  '+15125550203', 'Plumbing', 'Our water heater is leaking all over the garage — 50 gallon tank, probably needs a replacement.');
insert into domain_event_outbox (id, tenant_id, type, payload) values
  ('obx-lead-1', 'tenant-demo', 'lead.created', '{"leadId":"lead-nguyen","source":"text","trade":"HVAC","name":"Derek Nguyen"}'),
  ('obx-lead-2', 'tenant-demo', 'lead.created', '{"leadId":"lead-alvarez","source":"website","trade":"Plumbing","name":"Sofia Alvarez"}'),
  -- lead-patel's words name price-book work, so the first agent-worker run
  -- demos reduction #5: a drafted quote proposal waiting on one approve tap.
  ('obx-lead-3', 'tenant-demo', 'lead.created', '{"leadId":"lead-patel","source":"text","trade":"Plumbing","name":"Anika Patel"}');

-- Price book — the quote drafter's raw material. Named the way customers
-- talk, priced like a mid-size Austin shop; trade '' = any trade.
insert into price_book_item (tenant_id, id, name, description, trade, unit, unit_price_cents) values
  ('tenant-demo', 'pb-diag',      'Diagnostic / service call',                'Tech on site, full inspection; waived if we do the work', '',         'each', 8900),
  ('tenant-demo', 'pb-actune',    'AC tune-up & safety inspection',           'Coil clean, refrigerant check, 21-point inspection',      'hvac',     'each', 12900),
  ('tenant-demo', 'pb-accap',     'AC capacitor replacement',                 '',                                                        'hvac',     'each', 24900),
  ('tenant-demo', 'pb-recharge',  'AC refrigerant recharge',                  'R-410A, leak check included',                             'hvac',     'each', 38900),
  ('tenant-demo', 'pb-blower',    'Blower motor replacement',                 '',                                                        'hvac',     'each', 68500),
  ('tenant-demo', 'pb-igniter',   'Furnace igniter replacement',              '',                                                        'hvac',     'each', 28500),
  ('tenant-demo', 'pb-furntune',  'Furnace tune-up',                          'Burner clean, heat exchanger + CO check',                 'hvac',     'each', 11900),
  ('tenant-demo', 'pb-tstat',     'Smart thermostat install',                 'Device included',                                         'hvac',     'each', 32900),
  ('tenant-demo', 'pb-minisplit', 'Ductless mini split install (single zone)','Equipment + labor, standard mount',                       'hvac',     'each', 425000),
  ('tenant-demo', 'pb-acswap',    'Central AC replacement (3 ton)',           'Condenser + coil, permit included',                       'hvac',     'each', 690000),
  ('tenant-demo', 'pb-wh50',      'Water heater replacement (50 gal)',        'Tank, pan, haul-away, code-required expansion tank',      'plumbing', 'each', 185000),
  ('tenant-demo', 'pb-tankless',  'Tankless water heater install',            'Gas line + venting evaluated on site',                    'plumbing', 'each', 395000),
  ('tenant-demo', 'pb-drain',     'Drain cleaning (main line)',               'Cable machine up to 100 ft, camera extra',                'plumbing', 'each', 24500),
  ('tenant-demo', 'pb-disposal',  'Garbage disposal replacement',             '1/2 HP unit included',                                    'plumbing', 'each', 38500),
  ('tenant-demo', 'pb-toilet',    'Toilet replacement',                       'Comfort-height unit, wax ring, haul-away',                'plumbing', 'each', 42500),
  ('tenant-demo', 'pb-faucet',    'Kitchen faucet replacement',               'Customer-supplied or stock fixture',                      'plumbing', 'each', 26500),
  ('tenant-demo', 'pb-sump',      'Sump pump replacement',                    '1/3 HP with check valve',                                 'plumbing', 'each', 67500),
  ('tenant-demo', 'pb-leak',      'Leak repair (minor)',                      'Accessible supply-line or fitting leak',                  'plumbing', 'each', 22500);


-- A week of work for the board (dates relative to seed time).
insert into job (id, tenant_id, customer_id, crew_id, technician_id, title, trade, status, date, address, line_items) values
  ('job-igniter', 'tenant-demo', 'cust-brown',  'crew-a', 'user-marcus', 'No heat — igniter swap',   'HVAC',     'completed',
    current_date, '100 Maple Grove Dr, Austin, TX',
    '[{"description":"Igniter","qty":1,"unit_cents":6500},{"description":"Labor","qty":2,"unit_cents":12500}]'),
  ('job-fan',     'tenant-demo', 'cust-harris', 'crew-a', 'user-marcus', 'Ceiling fan install',      'Electrical','scheduled',
    current_date + 1, '58 Riverside Dr, Austin, TX',
    '[{"description":"Install","qty":1,"unit_cents":17500}]'),
  ('job-drain',   'tenant-demo', 'cust-chu',    null,     'user-dana',   'Drain cleaning',           'Plumbing', 'scheduled',
    current_date + 2, '9 Pecan Hollow, Austin, TX',
    '[{"description":"Drain service","qty":1,"unit_cents":15500}]'),
  ('job-tuneup',  'tenant-demo', 'cust-brown',  'crew-a', 'user-marcus', 'Fall furnace tune-up',     'HVAC',     'unscheduled',
    null, '100 Maple Grove Dr, Austin, TX',
    '[{"description":"Tune-up","qty":1,"unit_cents":14500}]');

insert into job_assignment (tenant_id, job_id, user_id, role, clock_in_at, clock_out_at) values
  ('tenant-demo', 'job-igniter', 'user-marcus', 'lead',   current_date + time '08:05', current_date + time '10:20'),
  ('tenant-demo', 'job-igniter', 'user-dana',   'member', current_date + time '08:10', current_date + time '10:15'),
  ('tenant-demo', 'job-fan',     'user-marcus', 'lead',   null, null),
  ('tenant-demo', 'job-fan',     'user-sam',    'member', null, null),
  ('tenant-demo', 'job-drain',   'user-dana',   'lead',   null, null);

-- The finished job is invoiced and SENT — with the balanced books to prove it.
insert into invoice (id, tenant_id, customer_id, job_id, title, line_items, amount_cents, status, issued_on, due_on) values
  ('inv-igniter', 'tenant-demo', 'cust-brown', 'job-igniter', 'No heat — igniter swap',
   '[{"description":"Igniter","qty":1,"unit_cents":6500},{"description":"Labor","qty":2,"unit_cents":12500}]',
   31500, 'sent', current_date, current_date + 14);
update job set status = 'invoiced' where id = 'job-igniter';

insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values
  ('le-inv-igniter', 'tenant-demo', 'invoice_issued', now(), 31500, 'Invoice sent: No heat — igniter swap',
   '{"invoice_id":"inv-igniter","job_id":"job-igniter","customer_id":"cust-brown"}', 'invoice_issued:inv-igniter');
insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values
  ('lp-inv-igniter-1', 'tenant-demo', 'le-inv-igniter', 'business:receivables',  31500, 0),
  ('lp-inv-igniter-2', 'tenant-demo', 'le-inv-igniter', 'business:revenue',     -31500, 1);

-- An open estimate awaiting the customer's answer.
insert into estimate (id, tenant_id, customer_id, title, trade, line_items, total_cents, status, sent_at) values
  ('est-chu', 'tenant-demo', 'cust-chu', 'Water heater replacement', 'Plumbing',
   '[{"description":"50-gal water heater","qty":1,"unit_cents":98000},{"description":"Install labor","qty":3,"unit_cents":12500}]',
   135500, 'sent', now());
