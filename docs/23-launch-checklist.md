# 23 · Launch go / no-go — first design partner (O8)

*Opus, Sep 28. One page, honest. **Verdict: GO for a supervised design partner** who runs real jobs, quotes and
invoices, collects by check or cash, and is told plainly that card payments and bank payouts are "coming" and not
yet live. **NO-GO for self-serve or paid launch** until the red rows turn green.*

## Real today (verified by the live suites on Sep 28)

- Signup, team invites by link, and technicians on their own phones.
- Customers, quotes (with tax and deposits), the customer's approve link, jobs, the schedule and dispatch, the job
  checklist, "Getting there" notes, and photos.
- Invoices (sales tax posted to a liability, never revenue), recorded check and cash payments, refunds, and the
  accountant CSV export.
- The customer portal (Home · Visits · Payments · Messages) and the visit summary.
- The public website builder: request form, honeypot, rate limits, and Turnstile once keys exist.
- The agent: invoice drafting, reminders, quote follow-up (drafted), evening digest, and the receipt and
  review-ask policies.
- Two-way messaging over the central Payrocket SMS number. Twilio is only partly live.
- The ops console on real data, with the two-person operator actions.
- Security rounds 1–4. The round-4 P0 fix ships the moment 0028 is applied.

## Red: must be green before real customers pay

| # | Item | Owner | Why it blocks |
|---|---|---|---|
| 1 | **Apply 0028** (API roles read-only) and redeploy the functions. | Fable | Until then, a signed-in member can write money and identity rows directly (docs/21 P0). |
| 2 | **Stripe keys → sandbox, then live**; `FIELD_OS_RAILS` flip. | Kapil → Fable | There is no online card payment; /s honestly says "pay by check or cash". |
| 3 | **Email: Resend (SMTP) + Supabase Pro.** | Kapil | Supabase's built-in mailer only reaches team members. A partner's password reset **never arrives**. |
| 4 | **Admin MFA** on both ops-console accounts. | Kapil | Five minutes. The console can take a tenant's website down. |
| 5 | **Error tracking keys** (Sentry ×2, PostHog). | Kapil | Wired but inert. Without them the first real-user crash goes unseen (docs/20). |

## Amber: fine for a supervised partner, fix before self-serve

- **Twilio:** a dedicated number per tenant is the upgrade path. Carrier registration (A2P 10DLC) is needed for
  volume. (Kapil + Fable)
- **Deposit bigger than total − tax** makes the final invoice fail to send (docs/21 T1). Rare; avoid 90%+
  deposits. (Fable)
- **Payouts** settle on the mock rail only. Real transfers need Stripe Connect; the UI says so. (Fable, after #2)
- **Wisetack financing** isn't built yet; marketing says "coming soon". (Fable F1)
- **Push notifications** are in progress (Sonnet S13); SMS pings stand in. (Sonnet)
- **Native apps** need the Apple, Google and Expo accounts (docs/22); the web app works on phones today. (Kapil)
- **Legal pages** are drafts; counsel review is pending. (Kapil)
- **payrocket-web** has no GitHub remote, so the nightly and uptime CI isn't running; the suites run by hand.
  (Kapil: create the repo)

## Before the partner's day 1 (runbook: docs/11)

1. Close red rows #1 and #4 at minimum. #3 is needed if they'll ever reset a password.
2. Seed their price book and tax rate with them on a call, then send one real quote to themselves end to end.
3. Tell them in writing: card payments and payouts are coming, and until then collect by check or cash and record
   it in the app.
4. Run customer-surfaces, team-personas and docs19-web against production; all green.
5. Watch their first week in the ops console (Live → their tenant → activity).
