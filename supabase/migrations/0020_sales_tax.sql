-- 0020_sales_tax.sql — sales tax exists (docs/19 #1). Until now the app could
-- not bill a WA customer correctly: no rate, no tax line, and collected tax
-- would have been booked as revenue.
--
-- Model: the tenant sets a default rate in basis points (1025 = 10.25%);
-- each quote/invoice STORES the rate and computed tax at creation, so a
-- later rate change never mutates a sent document. Line items may carry
-- `taxable: false` (labor in labor-exempt states). The math lives in
-- packages/ledger salesTax(); collected tax posts to the new
-- business:sales_tax_payable liability, never revenue.

alter table business_settings add column tax_rate_bps int not null default 0
  check (tax_rate_bps >= 0 and tax_rate_bps <= 2000);
comment on column business_settings.tax_rate_bps is
  'Default sales-tax rate in basis points (1025 = 10.25%). Applied at quote/invoice creation; stored per document.';

alter table estimate add column tax_cents bigint not null default 0 check (tax_cents >= 0);
alter table estimate add column tax_rate_bps int not null default 0;
comment on column estimate.tax_cents is 'Sales tax included in total_cents, computed at create/update from tax_rate_bps.';

alter table invoice add column tax_cents bigint not null default 0 check (tax_cents >= 0);
alter table invoice add column tax_rate_bps int not null default 0;
comment on column invoice.tax_cents is 'Sales tax included in amount_cents; posted to business:sales_tax_payable when sent.';

-- The ledger account whitelist gains the liability account.
alter table ledger_posting drop constraint ledger_posting_account_known;
alter table ledger_posting add constraint ledger_posting_account_known check (
  account in ('business:cash','business:receivables','business:revenue','business:expenses',
              'business:payroll_expense','business:tax_withheld','business:sales_tax_payable',
              'business:financing_liability',
              'external:customer','external:bank','external:vendor','external:lender',
              'external:tax_authority','external:processor')
  or account ~ '^tech:[0-9A-HJKMNP-TV-Z]{26}:(card|payable)$'
);

-- ---------------------------------------------------------------------------
-- Down (manual):
--   alter table invoice drop column tax_cents; alter table invoice drop column tax_rate_bps;
--   alter table estimate drop column tax_cents; alter table estimate drop column tax_rate_bps;
--   alter table business_settings drop column tax_rate_bps;
--   -- restore the previous ledger_posting_account_known without sales_tax_payable
--   -- (only after zeroing any postings that use it)
