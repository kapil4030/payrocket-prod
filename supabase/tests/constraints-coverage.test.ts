/**
 * O20 — every named CHECK constraint and guard trigger in supabase/migrations
 * is exercised: one violating write each, asserting the database refuses it
 * for THAT reason. The last test is the guard — a constraint or trigger added
 * to a migration without a case here fails the suite, so coverage can't rot.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { newId } from '@field-os/types';

import type { CommandCtx, Q } from '../functions/_shared/commands/context.ts';
import { createInvoice, sendInvoice, recordPayment } from '../functions/_shared/commands/invoices.ts';

const FILES = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
const MIGRATIONS = FILES.map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

const T = newId(); const OWNER = newId(); const TECH = newId(); const CUST = newId(); const EST = newId(); const JOB = newId();
let INV = ''; let PAY = ''; let EV = '';
let db: PGlite;

before(async () => {
  db = new PGlite();
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    insert into tenant (id, name, slug) values ('${T}', 'Acme', 'acme');
    insert into app_user (id, tenant_id, role, name, phone) values
      ('${OWNER}', '${T}', 'owner', 'Kai', '+15550001'), ('${TECH}', '${T}', 'technician', 'Rosa', '+15550002');
    insert into customer (id, tenant_id, name, phone) values ('${CUST}', '${T}', 'Jane', '+15550100');
    insert into estimate (id, tenant_id, customer_id, title, trade, total_cents) values ('${EST}', '${T}', '${CUST}', 'Quote', 'HVAC', 1000);
    insert into job (id, tenant_id, customer_id, title, trade) values ('${JOB}', '${T}', '${CUST}', 'Job', 'HVAC');
    insert into business_settings (tenant_id) values ('${T}');
  `);
  const ctx = (q: Q): CommandCtx => ({ db: q, tenantId: T, actorId: OWNER, actorRole: 'owner', now: () => '2026-09-28T12:00:00Z' });
  const tx = <R>(fn: (q: Q) => Promise<R>) => db.transaction(async (t) => fn(t as unknown as Q));
  const inv = await tx((q) => createInvoice(ctx(q), { customerId: CUST, title: 'Inv', lineItems: [{ description: 'x', qty: 1, unitCents: 5_000 }] }));
  await tx((q) => sendInvoice(ctx(q), inv.id));
  const paid = await tx((q) => recordPayment(ctx(q), { invoiceId: inv.id, method: 'check', amountCents: 1_000 }));
  INV = inv.id; PAY = paid.payment.id;
  EV = (await db.query<{ id: string }>(`select id from ledger_event where tenant_id = '${T}' limit 1`)).rows[0].id;
});
after(async () => { await db.close(); });

async function refused(sqlText: string, pattern: RegExp) {
  let err: Error | null = null;
  try { await db.exec(`begin; ${sqlText}; commit;`); } catch (e) { err = e as Error; }
  await db.exec('rollback').catch(() => {});
  assert.ok(err, `expected a refusal for: ${sqlText}`);
  assert.match(err.message, pattern, `wrong refusal for: ${sqlText}\n→ ${err.message}`);
}
const id = () => `'${newId()}'`;

/** name → [violating SQL, the refusal we expect]. Constraint names appear in Postgres's message. */
const CASES: Record<string, () => [string, RegExp]> = {
  tenant_trust_overrides_object: () => [`update tenant set trust_overrides = '"x"' where id = '${T}'`, /tenant_trust_overrides_object|jsonb_each on a non-object/],
  app_user_customer_role: () => [`update app_user set role = 'customer' where id = '${TECH}'`, /app_user_customer_role/],
  estimate_total_nonneg: () => [`update estimate set total_cents = -1 where id = '${EST}'`, /estimate_total_nonneg/],
  invoice_amount_nonneg: () => [`insert into invoice (id, tenant_id, customer_id, title, amount_cents) values (${id()}, '${T}', '${CUST}', 'n', -1)`, /invoice_amount_nonneg/],
  ledger_event_amount_nonneg: () => [`insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values (${id()}, '${T}', 'expense_logged', now(), -1, 'x', '{}', ${id()})`, /ledger_event_amount_nonneg/],
  ledger_event_method_only_on_payment: () => [`insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, method, refs, idempotency_key) values (${id()}, '${T}', 'expense_logged', now(), 1, 'x', 'cash', '{}', ${id()})`, /ledger_event_method_only_on_payment/],
  ledger_event_refs_object: () => [`insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values (${id()}, '${T}', 'expense_logged', now(), 1, 'x', '[]', ${id()})`, /ledger_event_refs_object/],
  ledger_posting_account_known: () => [`insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values (${id()}, '${T}', '${EV}', 99, 'business:slush_fund', 0)`, /ledger_posting_account_known/],
  payment_amount_nonneg: () => [`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified) values (${id()}, '${T}', '${INV}', '${CUST}', 'cash', -1, 'pending', 'manual', ${id()}, false)`, /payment_amount_nonneg/],
  payment_verified_matches_method: () => [`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified) values (${id()}, '${T}', '${INV}', '${CUST}', 'cash', 1, 'pending', 'manual', ${id()}, true)`, /payment_verified_matches_method/],
  payment_ledger_event_iff_succeeded: () => [`insert into payment (id, tenant_id, invoice_id, customer_id, method, amount_cents, status, rail, rail_ref, verified) values (${id()}, '${T}', '${INV}', '${CUST}', 'cash', 1, 'succeeded', 'manual', ${id()}, false)`, /payment_ledger_event_iff_succeeded/],
  payout_amount_nonneg: () => [`insert into payout (id, tenant_id, technician_id, amount_cents, destination, speed) values (${id()}, '${T}', '${TECH}', -1, 'card', 'instant')`, /payout_amount_nonneg/],
  advance_amount_nonneg: () => [`insert into financing_advance (id, tenant_id, amount_cents, fee_cents, factor_rate, remittance_rate) values (${id()}, '${T}', -1, 0, 1.1, 0.1)`, /advance_amount_nonneg/],
  proposal_rationale_present: () => [`insert into proposal (id, tenant_id, event, action, trust, rationale) values (${id()}, '${T}', '{}', '{}', 'draft', '   ')`, /proposal_rationale_present/],
  price_book_price_nonneg: () => [`insert into price_book_item (tenant_id, id, name, unit_price_cents) values ('${T}', ${id()}, 'x', -1)`, /price_book_price_nonneg/],
  price_book_name_nonblank: () => [`insert into price_book_item (tenant_id, id, name, unit_price_cents) values ('${T}', ${id()}, '  ', 1)`, /price_book_name_nonblank/],
  app_user_rate_nonneg: () => [`update app_user set hourly_rate_cents = -1 where id = '${TECH}'`, /app_user_rate_nonneg/],
  business_settings_site_brand_color_hex: () => [`update business_settings set site_brand_color = 'red' where tenant_id = '${T}'`, /business_settings_site_brand_color_hex/],
  business_settings_site_accent_color_hex: () => [`update business_settings set site_accent_color = 'blue' where tenant_id = '${T}'`, /business_settings_site_accent_color_hex/],
  business_settings_site_hours_object: () => [`update business_settings set site_hours = '[]' where tenant_id = '${T}'`, /business_settings_site_hours_object/],
  business_settings_site_social_links_array: () => [`update business_settings set site_social_links = '{}' where tenant_id = '${T}'`, /business_settings_site_social_links_array/],
  message_one_thread: () => [`insert into message (tenant_id, id, customer_id, tech_user_id, direction, body) values ('${T}', ${id()}, '${CUST}', '${TECH}', 'out', 'hi')`, /message_one_thread/],
  message_body_nonblank: () => [`insert into message (tenant_id, id, customer_id, direction, body) values ('${T}', ${id()}, '${CUST}', 'out', '  ')`, /message_body_nonblank/],
  time_off_range_valid: () => [`insert into time_off (tenant_id, id, user_id, start_date, end_date, created_by) values ('${T}', ${id()}, '${TECH}', '2026-10-05', '2026-10-01', '${OWNER}')`, /time_off_range_valid/],
  time_off_range_sane: () => [`insert into time_off (tenant_id, id, user_id, start_date, end_date, created_by) values ('${T}', ${id()}, '${TECH}', '2026-10-01', '2027-01-01', '${OWNER}')`, /time_off_range_sane/],
  estimate_deposit_nonneg: () => [`update estimate set deposit_cents = -1 where id = '${EST}'`, /estimate_deposit_nonneg/],
  plan_cadence_sane: () => [`insert into service_plan (tenant_id, id, customer_id, name, cadence_months, visit_price_cents, next_visit_on) values ('${T}', ${id()}, '${CUST}', 'P', 0, 1, '2027-01-01')`, /plan_cadence_sane/],
  plan_price_nonneg: () => [`insert into service_plan (tenant_id, id, customer_id, name, cadence_months, visit_price_cents, next_visit_on) values ('${T}', ${id()}, '${CUST}', 'P', 6, -1, '2027-01-01')`, /plan_price_nonneg/],
  plan_name_nonblank: () => [`insert into service_plan (tenant_id, id, customer_id, name, cadence_months, visit_price_cents, next_visit_on) values ('${T}', ${id()}, '${CUST}', ' ', 6, 1, '2027-01-01')`, /plan_name_nonblank/],
  job_photo_path_nonblank: () => [`insert into job_photo (tenant_id, id, job_id, storage_path, created_by) values ('${T}', ${id()}, '${JOB}', ' ', '${OWNER}')`, /job_photo_path_nonblank/],
  job_template_name_nonblank: () => [`insert into job_template (tenant_id, id, name) values ('${T}', ${id()}, ' ')`, /job_template_name_nonblank/],
  ops_action_four_eyes: () => [`insert into ops_action (id, tenant_id, kind, reason, requested_by, status, decided_by, decided_at) values (${id()}, '${T}', 'site.unpublish', 'spam site', 'a@x.com', 'approved', 'A@x.com', now())`, /ops_action_four_eyes/],
  ops_action_decided_iff: () => [`insert into ops_action (id, tenant_id, kind, reason, requested_by, status, decided_by) values (${id()}, '${T}', 'site.unpublish', 'spam site', 'a@x.com', 'pending', 'b@x.com')`, /ops_action_decided_iff/],
  site_reviews_is_small_array: () => [`update business_settings set site_reviews = (select jsonb_agg(x) from generate_series(1, 11) x) where tenant_id = '${T}'`, /site_reviews_is_small_array/],
  site_logo_image_is_raster_data_url: () => [`update business_settings set site_logo_image = 'data:image/svg+xml;base64,PHN2Zz4=' where tenant_id = '${T}'`, /site_logo_image_is_raster_data_url/],
  site_license_short: () => [`update business_settings set site_license = repeat('x', 121) where tenant_id = '${T}'`, /site_license_short/],

  lead_contactable: () => [`insert into lead (id, tenant_id, source, name) values (${id()}, '${T}', 'website', 'No contact')`, /lead_contactable/],
  lead_converted_has_customer: () => [`insert into lead (id, tenant_id, source, name, phone, status) values (${id()}, '${T}', 'website', 'X', '+15550999', 'converted')`, /lead_converted_has_customer/],
  assignment_clock_order: () => [`insert into job_assignment (tenant_id, job_id, user_id, clock_in_at, clock_out_at) values ('${T}', '${JOB}', '${TECH}', '2026-09-28T12:00:00Z', '2026-09-28T11:00:00Z')`, /assignment_clock_order/],
  // guard triggers (their own messages)
  tenant_trust_overrides: () => [`update tenant set trust_overrides = '{"assign_job":"auto"}' where id = '${T}'; update tenant set trust_overrides = '{}' where id = '${T}'`, /would loosen trust|may only tighten/],
  ledger_event_append_only: () => [`update ledger_event set memo = 'edited' where id = '${EV}'`, /append-only/],
  ledger_posting_append_only: () => [`delete from ledger_posting where event_id = '${EV}'`, /append-only/],
  payment_guard: () => [`update payment set amount_cents = 1 where id = '${PAY}'`, /only status, ledger_event_id and settled_at may change/],
  payout_terminal: () => [`insert into payout (id, tenant_id, technician_id, amount_cents, destination, speed, status) values ('po-term', '${T}', '${TECH}', 1, 'card', 'instant', 'failed'); update payout set status = 'requested' where id = 'po-term'`, /terminal/],
  advance_terminal: () => [`insert into financing_advance (id, tenant_id, status, amount_cents, fee_cents, factor_rate, remittance_rate) values ('fa-term', '${T}', 'declined', 1, 0, 1.1, 0.1); update financing_advance set status = 'offered' where id = 'fa-term'`, /terminal/],
  activity_log_append_only: () => [`delete from activity_log where tenant_id = '${T}'`, /append-only/],
  ops_action_guard: () => [`insert into ops_action (id, tenant_id, kind, reason, requested_by) values ('oa-1', '${T}', 'site.unpublish', 'spam site', 'a@x.com'); update ops_action set reason = 'changed reason' where id = 'oa-1'`, /immutable/],
  ops_action_no_delete: () => [`insert into ops_action (id, tenant_id, kind, reason, requested_by) values ('oa-2', '${T}', 'site.unpublish', 'spam site', 'a@x.com'); delete from ops_action where id = 'oa-2'`, /append-only/],
  invoice_adjustment_append_only: () => [`update invoice_adjustment set reason = 'x'`, /append-only|0 rows|^$/],
  invoice_adjustment_guard: () => [`insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values ('ev-adj', '${T}', 'invoice_adjusted', now(), 4001, 'x', '{}', 'k-adj'); insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values ('p1', '${T}', 'ev-adj', 0, 'business:receivables', -4001), ('p2', '${T}', 'ev-adj', 1, 'business:revenue', 4001); insert into invoice_adjustment (id, tenant_id, invoice_id, amount_cents, tax_cents, reason, actor_id, ledger_event_id) values ('adj-1', '${T}', '${INV}', 4001, 0, 'too much', '${OWNER}', 'ev-adj')`, /exceeds invoice/],
  ledger_event_refund_cap: () => [`insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values ('ev-rf', '${T}', 'refund_issued', now(), 1001, 'x', '{"payment_id":"${PAY}"}', 'k-rf')`, /exceeds payment/],
};

for (const [name, make] of Object.entries(CASES)) {
  if (name === 'invoice_adjustment_append_only') continue; // needs a row; covered below
  test(`database refuses: ${name}`, async () => { const [s, p] = make(); await refused(s, p); });
}

test('database refuses: invoice_adjustment_append_only (edit or delete a write-off)', async () => {
  await db.exec(`begin;
    insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key) values ('ev-ok', '${T}', 'invoice_adjusted', now(), 100, 'x', '{}', 'k-ok');
    insert into ledger_posting (id, tenant_id, event_id, seq, account, delta_cents) values ('q1', '${T}', 'ev-ok', 0, 'business:receivables', -100), ('q2', '${T}', 'ev-ok', 1, 'business:revenue', 100);
    insert into invoice_adjustment (id, tenant_id, invoice_id, amount_cents, tax_cents, reason, actor_id, ledger_event_id) values ('adj-ok', '${T}', '${INV}', 100, 0, 'goodwill', '${OWNER}', 'ev-ok');
    commit;`);
  await refused(`update invoice_adjustment set amount_cents = 1 where id = 'adj-ok'`, /append-only/);
  await refused(`delete from invoice_adjustment where id = 'adj-ok'`, /append-only/);
});

test('coverage guard: every named CHECK constraint and trigger in the migrations has a case above', () => {
  const declared = new Set<string>();
  for (const s of MIGRATIONS) {
    for (const m of s.matchAll(/constraint\s+(\w+)\s+check/gi)) declared.add(m[1]);
    for (const m of s.matchAll(/create (?:or replace )?trigger\s+(\w+)/gi)) declared.add(m[1]);
  }
  // Triggers proven elsewhere by behaviour, not by a single refusal.
  const provenElsewhere = new Set([
    'ledger_event_balanced', 'ledger_event_check', 'ledger_posting_check', 'invoice_status_guard', 'domain_event_outbox_guard',
  ]);
  const missing = [...declared].filter((n) => !(n in CASES) && ![...provenElsewhere].some((p) => n.startsWith(p)));
  assert.deepEqual(missing, [], `add a refusal case for: ${missing.join(', ')}`);
});
