# 21 · Security review, round 4 — the money surfaces (O1 + O9)

*Opus, Sep 28. Covers sales tax (0023), earned-wage payouts (0024 + payouts.ts), and direct API writes, plus a
regression pass on rounds 1–3. Findings are proven by a test, a live probe on a throwaway test tenant, or both.*

## P0: any signed-in member could write money and identity rows directly (FIXED in 0028; Fable to apply)

0001, 0002 and 0006 granted `insert, update` on `tenant, app_user, customer, estimate, job, invoice, payout, proposal,
domain_event_outbox, lead, crew, business_settings, price_book_item` to `authenticated`. Supabase's default
privileges also grant ALL on every new table. RLS checked the **tenant** only, never the role.

Proven live (Sep 28, own test tenant, through `/rest/v1` with a normal session token):

- `PATCH business_settings` (tax rate) → 200
- `PATCH app_user` (hourly rate) → 200
- `POST payout` → 201

The same door lets a technician:

- set their own `role` to `owner`;
- raise their own hourly rate, which inflates the earned pay they can cash out;
- insert payouts that skip the availability cap;
- mark invoices paid;
- forge outbox events for the agent;
- delete customers.

**Fix:** `0028_api_roles_read_only.sql`. `anon` and `authenticated` keep SELECT only, on every table, including tables
created later (default privileges). Nothing legitimate breaks: `packages/client` only GETs from `/rest/v1`, and
every write goes through the commands door on a direct Postgres connection.

**Test:** `no-direct-writes.test.ts` emulates Supabase's grants before our migrations run. It fails on 0027 and
passes on 0028.

**Fable:**

1. Apply 0028 as `postgres`.
2. Verify: `select grantee, table_name, privilege_type from information_schema.role_table_grants where
   table_schema='public' and grantee in ('anon','authenticated') and privilege_type <> 'SELECT'` must return 0 rows.
3. Re-run the gate.

## Payouts

| # | Sev | Finding | Status |
|---|---|---|---|
| P1 | P1 | **Cap race:** `requestPayout` read availability, then inserted, with no lock. Two taps or two phones could both pass and over-draw earned pay. | **Fixed:** the tech's row is locked `for update` first, so requests serialize. |
| P2 | P1 | **Approval never re-checked:** earnings can shrink between request and approval (e.g. a rate corrected down), and approval still paid the old number. | **Fixed + test:** approve re-derives availability and refuses `exceeds_available`; no money moves. |
| P3 | P3 | An owner can request a payout for a tech and then approve that same request (maker = checker). | Accepted for a one-owner shop; revisit when a business has a second approver. |
| P4 | Decide | A **refunded** job stays `paid`, so its labor still counts as earned pay. | **Kapil to decide:** the tech did the work (wages are owed), but the shop didn't keep the money. The recommendation is to keep it as is. |
| P5 | P3 | Earned pay uses the tech's *current* rate for past work (noted in the code). | Open, low. Pin the rate per clock-out when rates start changing. |
| — | ok | Approving twice is refused; the ledger idempotency key is `payout:<id>`. RLS 0024 lets a tech read only their own payout rows. | Verified. |

## Sales tax

| # | Sev | Finding | Status |
|---|---|---|---|
| T1 | P2 | **Big deposits break the final invoice.** The deposit invoice carries no tax, while the final invoice carries **all** the tax after crediting the deposit. If the deposit is more than about `total − tax` (a deposit above roughly 90% at 10% tax), the final amount is smaller than its tax. `invoiceIssued` then throws a plain Error, `invoice.send` returns 500, and the job can't be billed. The books still net out correctly: deposit plus final revenue equals total minus tax. | **Fable (ledger math):** give deposit invoices their proportional tax (`round(deposit × tax / total)`) and have the final invoice take the rest, or cap deposits at `total − tax`. A failing repro is below. |
| T2 | P2 | "Collected, 30 days" (Home pulse) counted `payment_received` and ignored refunds. | **Fixed + test:** net of `refund_issued`. (Ops GPV stays gross by definition.) |
| T3 | ok | Tax is rounded once on the aggregate taxable base, never per line, and tax_rate_bps is stored on the document, so a later rate change never alters a sent document. Refund and void reverse the tax payable. | Verified in code. |
| T4 | ok | Could a caller set the tax fields directly? Yes, through the P0 hole above; 0028 closes it. Commands compute tax server-side from the line items. | Fixed by 0028. |

T1 repro: a quote for $1,000 plus 10% tax ($1,100 total) with a $1,050 deposit. The deposit is paid, then the job
is completed, and `invoice.createFromJob` produces amount $50 with tax $100. `invoice.send` throws "tax must be
between 0 and the total".

## Regression pass, rounds 1–3

Each earlier fix is still covered by an automated check that ran green today:

- Share-link revocation and link freshness: `share-revoke.test.ts`, plus the live docs19-web "turn off sent links".
- The /s and /p noindex and anti-framing headers: the customer-surfaces live suite.
- The ops console data gate: the customer-surfaces suite.
- Lead-intake caps and no config names in public errors: unit tests.
- STOP handling: `inbound-sms.test.ts`.
- Signed inbound webhooks: covered by tests. No forged requests were sent to production.
- Portal actions: 20 per hour cap, epoch check and job ownership (`portal-extras.test.ts`).

## Addendum (Sep 28): job photos (docs/19 #3), which no review had covered yet

| # | Sev | Finding | Status |
|---|---|---|---|
| PH1 | P2 | The `job-photos` bucket is **public-read for every photo**, including the internal ones (`customer_visible=false`: alarm panels, interiors, gate-code notes). The only protection is an unguessable path (`tenant/job/ULID`, about 80 random bits). Anyone who ever sees a URL (a forwarded screenshot, a referrer, a log) can view the photo forever. | **Fable:** make the bucket private and mint short-lived signed read URLs, both in the app's photo list and in `loadVisit`, for customer-visible photos only. Until then telemetry scrubs storage paths (done: scrubbers + parity test). |
| PH2 | P3 | The bucket has no `allowed_mime_types`, so a signed upload can store any content type (HTML, SVG) on the storage domain. That needs a staff account, which keeps it low. | **Fable:** set `allowed_mime_types: ['image/jpeg','image/png','image/webp']` on the bucket, and PATCH the existing bucket too, since `ensureBucket` only sets it at creation. |
| — | ok | Only owners and dispatchers can make a photo customer-visible; a technician can remove only their own photos; attach checks the path prefix, so a photo can't be attached across a tenant or job; the upload is a service-role-signed PUT. | Verified in `commands/photos.ts`. |
