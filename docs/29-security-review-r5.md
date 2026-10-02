# 29 · Security review, round 5 (Oct 2, 2026)

*Opus, acting as application security engineer. Kapil asked for a secure baseline plus an OWASP Top 10 review
covering injection, broken authentication, insecure token/password handling, IDOR and missing authorization.
Rounds 3 and 4 are docs/18 and docs/21; every fix from them was re-checked and still holds.*

## Coverage

This review covered:

- the backend: every command, all migrations and RLS, and every Edge Function;
- the client: the app SPA, the public site and the share pages;
- the ops console;
- www;
- secrets and supply chain.

Method: read every code path end to end, run live GETs against the headers, scan the live bundle and the full
git history for secrets, run `npm audit`, and run the app under an enforced CSP in a headless browser.

## Baseline the request asked for, and where it stands

| Control | State after this round |
|---|---|
| Inputs validated and sanitized | Commands validate shape, enums and amounts. User text renders only as RN `<Text>`, never as HTML. URLs: http(s) only on the server, now also checked on the client. Logo: raster data URLs only, enforced by the database. **Open:** size caps on line items and text (L1). |
| Parameterized queries | Holds. Every query binds parameters; the only `${}` inside SQL is a constant; plpgsql uses `%I`/`%L`. No SQL, shell or SSRF injection found. |
| Secrets only in env | Holds. The live bundle carries only the anon key and public ingest keys. No secret is in the repo or its git history. The deploy scripts now pass the Vercel token via the environment, not on the command line. |
| HttpOnly SameSite cookies | **Not a fit as asked.** The app is a bearer-token client of Supabase on two platforms (web + native). GoTrue issues no cookies, and native apps can't use them. The equivalent protection is below (CSP, revocation, rotation), plus an optional same-site cookie backend for web later. |
| Rate limiting / brute force | Supabase Auth limits are now in `config.toml` (they were dashboard-only). The portal and lead-intake have limits, but the lead-intake one is weak (P-M3). **Open:** per-tenant SMS caps and signup abuse gates (P-H3), which must land before live rails. |
| CORS locked to trusted origins | Every endpoint is `*`. Bearer auth with no credentials means that alone exposes nothing. **Open:** an allowlist for `commands` and `ops`; webhooks don't need CORS at all. |
| No keys in client code | Holds (see secrets). |
| No debug routes / unused deps | The dev-token sign-in is `__DEV__`-only; mock pay is refused. **Open:** five possibly-unused deps to confirm; `npm audit`: 5 high, all Expo build tooling, none shipped. |

## Fixed in this round

The commit lists the evidence for each. Every fix has a regression test unless marked otherwise.

| ID | Sev | Issue | Fix |
|---|---|---|---|
| A-H1 | **High** | Technicians could read every customer's portal link code (in `domain_event_outbox`) and every command result (`command_execution`: journal exports, refunds) through `/rest/v1`. | 0033 revokes API access to both. Proposals are office-only. Tested. |
| P-H1 | **High** | Central-number replies routed to whichever tenant held a customer row with the sender's phone. A free signup could type in a stranger's number and capture their replies (gate codes, approvals). | Replies route only to businesses that actually texted that phone (`sms_contact`, written by every central send, plus real thread messages). STOP still opts the sender out everywhere. Tested. |
| A-H2 / P-H2 | **High** | Any owner could set their "dedicated number" to another shop's number written differently, and receive its texts and send as it. | Self-assignment is removed (Payrocket provisions numbers). 0033 adds a unique index on the last 10 digits. Tested. |
| C-H1 | **High** | The ops console admitted any session whose email was on the allowlist. With confirmation off, whoever registers that address first passes. No MFA. | The gate now requires a confirmed email. **Fable must set `ADMIN_USER_IDS`** (the real fix). `REQUIRE_ADMIN_MFA=1` switches on MFA once admins enroll. Deployed. Tested. |
| A-M2 | Medium | Photo path traversal (`T/J/../../T2/…`) let `photo.remove` delete someone else's photo with the service key. | Paths must exactly match the minted `<tenant>/<job>/<ULID>.<ext>` shape; storage URLs are segment-encoded. Tested. |
| A-M4 | Medium | Technicians weren't limited to their own jobs. One could propose a change order, record the customer's "yes" himself, then bill it. Also: send office invoices, log expenses on any job, list internal photos. | `requireOnJob` on propose, invoice-from-job, send, expenses and photos. Recording a customer decision is office-only. Tested. |
| A-M1 (part) | Medium | Two SECURITY DEFINER money helpers returned paid/adjusted/refunded totals for every invoice to technicians. | They now answer only for invoices the caller can read (0016 predicate). Tested. |
| P-M1 | Medium | Our own share and invite codes (HS256, same secret) were accepted as login tokens. Only an accidental uuid cast stopped a takeover. | Session tokens must not carry `kind`/`st`, must expire, and must match the audience and role. Forced JWKS refetch is throttled. Tested. |
| P-M2 | Medium | `agent-worker` and `detectors` ran for anyone if the cron secret was unset. | They fail closed (local only), with constant-time compare. Same for ops, inbound-email and the internal writers (`requireServiceRole` was a substring match). |
| C-M2 | Medium | Sign-out and password reset didn't revoke sessions; recovery tokens stayed in browser history. | Sign-out calls `/auth/v1/logout`, a reset ends every session, and the hash is cleared on read. Sign-out tested. |
| C-M3 | Medium | Signup handoff showed a truncated email, so a look-alike domain could pre-make an account for a shop. | The full address is shown. The real close is email confirmation (decision below). |
| C-M1 (step 1) | Medium | No script-restricting CSP, while tokens sit in localStorage beside tenant pages and third-party scripts. | A full CSP ships **Report-Only**. It ran clean under enforcement in a headless test of /site, the editor and signup. Enforce after a clean release. |
| P-L3 | Low | The commands door echoed verifier internals (alg, JWKS status) on 401. | Generic message; detail goes to logs only. |
| C-L2 | Low | SEO head injection expanded `$'`/`$&` in tenant text. | Function replacers. |
| C-L6 | Low | Signup accepted any password; reset allowed 6 characters. | Minimum 8 characters in the client and in `config.toml`. |
| C-Info | Info | Social links were opened without a client-side scheme check. | http(s)-only filter in `BusinessSite`. |

## Open, ranked: owner and what to do

| ID | Sev | Issue (evidence) | Fix | Owner |
|---|---|---|---|---|
| P-H3 | **High** (blocks live rails) | Free unlimited tenants (no confirmation or captcha), no SMS caps (14 `sendSms` call sites), PaymentIntents on the platform Stripe account with no Connect, and partial pay usable as a card-testing tool. | Email confirmation + Turnstile captcha. Per-tenant daily SMS cap (low for new tenants); Twilio Geo Permissions US/CA and SMS-pumping protection. Stripe Connect (shop = merchant of record). Minimum partial amount and an intents-per-invoice-per-hour cap. Brand/homoglyph name check. | Opus (code) · Fable (Stripe Connect, Twilio console) · Kapil (decide confirmation) |
| A-M3 | Medium | Teammate access can never be removed: no deactivate command, and invites can't be revoked. | `app_user.active`, checked in `resolveActor` and the RLS helpers. `user.deactivate` nulls `auth_user_id` and signs the login out. `invite_epoch`. | Opus (migration) → Fable applies; Sonnet (Team row actions) |
| A-M1 (rest) | Medium | Technicians can read pay rates (`app_user.hourly_rate_cents`), money lines in `activity_log`, and invoice amounts/phones via `search.query`. | Move rates to an owner-only table or view; restrictive policy for money activity; filter search by role. | Opus |
| A-M5 | Medium | Technicians can inflate earned pay: clock-in on any job status, no shift cap. | Clock-in only `en_route`/`in_progress`; 16h cap or office approval; show hours on payout approval. | Opus |
| P-M3 | Medium | lead-intake: the per-tenant cap is shared between bots and people; the per-IP limit trusts the first `x-forwarded-for` hop and is in-memory; Turnstile is skipped when the secret is unset. | Set `TURNSTILE_SECRET_KEY` (K/Fable). Real client IP, Postgres counters, count only verified submissions toward the cap, mute rather than refuse over it. | Opus |
| P-M4 | Medium | A second card intent that no longer fits the balance is marked `failed` with no refund: the customer is charged with nothing recorded. | Refund (or `needs_refund` + ops alert) when an intent doesn't fit; cancel open intents when a payment settles. | Opus (code) · Fable (money review) |
| P-M5 | Medium | A change-order link approves every pending line, including ones added after the customer looked. | Bind the POST to the line ids or a total hash shown; one code per request. | Opus |
| C-M1 (step 2) | Medium | CSP is Report-Only; tenant pages share an origin with staff tokens. | Enforce after a clean release. Then move `/site`, `/s`, `/p` to `sites.payrocket.ai`. | Opus |
| L1 | Low | No caps on line-item qty/price, text fields or signup names (bigint overflow → 500; SMS segment cost). | qty ≤ 10k, unit ≤ $1M, ≤ 200 items, per-field length caps. | Opus |
| L-misc | Low | Missed-call text-back on every repeat call; invite redeem race; rename skips reserved names; techs can opt into payment alerts; tokens without `exp` accepted (now fixed); native tokens unencrypted with `allowBackup` default; marketing handoff PII in the query string; stale `payrocket-prod.vercel.app` without headers; CI actions pinned by tag; `npm audit` overrides; ops CSP; CORS allowlist for `commands`/`ops`. | Per finding, in the agent reports (session log). | Opus; Sonnet for `expo-secure-store` + `allowBackup` |

## Decisions and actions for Kapil and Fable

1. **Email confirmation: ON (Kapil, Oct 2).**
   - The app is ready. Signup shows "Check your email", and the business details are saved in the login's metadata.
   - The link signs the user in and creates the business, on any device.
   - Branded email template: `supabase/templates/confirmation.html`.
   - **Prerequisite:** custom SMTP. Supabase's built-in mailer reaches team members only. That means a Resend
     account with payrocket.ai verified (Kapil), then the `RESEND_API_KEY` secret (Fable), then config push.
2. **Fable:**
   - Apply 0033. Run its pre-check first; it fails if two tenants already share a number.
   - Set `ADMIN_USER_IDS` on the payrocket-ops Vercel project.
   - Redeploy every function.
   - Confirm `FIELD_OS_CRON_SECRET` is set; the cron functions now refuse without it.
   - `supabase config push` the new `[auth]` block once Kapil decides on #1.
3. **Kapil: enroll an authenticator on your admin login.** Then Fable sets `REQUIRE_ADMIN_MFA=1`.
