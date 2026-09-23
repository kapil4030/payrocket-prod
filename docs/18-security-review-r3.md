# 18 · Security & abuse review, round 3 — share links, site builder, admin console, inbound webhooks (Sep 23)

*Written findings only (Opus). Source review of `main` at 9609fab + read-only live checks (headers, 401s).
No forged webhook traffic was sent to production. Lanes: **backend** = supabase/ (Fable), **web** = apps/mobile or
payrocket-admin (Opus). Round 2 is in HANDOFF (Sep 22).*

## P0
1. **Inbound webhooks accept unsigned requests while production runs on the mock rail.**
   `inbound-sms/index.ts:26-31`, `inbound-voice/index.ts:~30`, `inbound-email/index.ts:38-41` all skip
   verification when `FIELD_OS_RAILS=mock` — and production is on mock. Anyone who knows (or guesses) a shop's claimed
   `inbound_number` (or the `FIELD_OS_INBOUND_TENANT` fallback) can POST a fake customer text: it threads into that
   shop's Messages, can create leads, and triggers `message.received` → the agent's inboundTriage (auto-answers /
   drafts; "sends" are mock today, real the day the rail flips). **Fix (backend):** decouple verification from the
   rail — verify whenever `TWILIO_AUTH_TOKEN` / `INBOUND_EMAIL_SECRET` is set, and in production refuse (403) when
   it isn't; only a local `FIELD_OS_ENV=local` may skip. Log rejects.
2. **Mock rail settles invoices (money trust).** `/s` pay on mock marks paid (docs/17 P0-1). Refuse pay unless the rail
   is sandbox/live. **backend** + web.
3. **Double settlement.** New PaymentIntent per tap; webhook books a second success on a paid invoice; webhook 200s on
   its own errors. Idempotency key per invoice, refuse settle on `paid`, 5xx on internal failure. **backend**.

## P1
4. **Share links can't be revoked.** Stateless HS256 JWTs signed with `FIELD_OS_JWT_SECRET`
   (`_shared/share.ts:51-52`): 30 days, **portal 365 days**, no per-link revocation, still valid after a void, a
   customer deletion (reads just 404) or an owner "I sent it to the wrong person". The only kill switch rotates the
   secret, which kills every link **and every invite**. **Fix:** add `jti` + a `share_revocation` table (or a
   per-customer `link_epoch` claim) checked in `verifyShare`; "Revoke links" on the customer page; portal 90 days.
5. **Visit summary over-shares** (docs/17 P0-4): crew notes (gate code), owner expenses, unchecked steps. **backend**.
6. **Role gaps in RLS.** `message` and `invoice`/ledger reads are tenant-only: a technician can read every customer
   thread and all money via PostgREST even though the UI hides it (Opus closed the Money screen; the data is still
   readable). **backend:** role-aware policies.
7. **lead-intake still has no size cap, rate limit or honeypot** (round 2 #2 unchanged; only the commands door got a
   2 MB cap). With messaging live, each lead also pings staff (`0015` notify) — a spam cannon for SMS cost.
   **backend:** 8 KB body cap, field caps, per-IP/per-slug limits, Turnstile on `/site/[slug]` (web).
8. **One outbound number for every shop + no STOP/HELP/START handling** — carrier/TCPA exposure the day texting is real.
   **backend** (per-tenant numbers or routing; opt-out table checked before every send).

## P2
9. **Slug/name impersonation.** Slugs derive from the business name at signup with no reserved list: a tenant can be
   `payrocket`, `payrocket-support`, or mimic another shop; the name appears in every customer text and page.
   Reserve brand/generic slugs; flag near-duplicates of existing names in the ops console. **backend**.
10. **Site builder inputs are otherwise sound:** colors are `#RRGGBB`-validated, social links must be http(s)
    (`site.ts:83`), the logo is an emoji/text choice (not a URL), and RN-web renders text, not HTML. Keep it that way
    if a logo *upload* lands (validate type/size, serve from storage, never hotlink).
11. **Admin console:** `/api/*` verifies every call with Supabase `/auth/v1/user` and checks `ADMIN_EMAILS` server-side;
    no allowlist in the bundle; bearer (not cookie) auth, so no CSRF; `Cache-Control: no-store` + `X-Robots-Tag`.
    Remaining: (a) no rate limit or lockout on the sign-in form (Supabase's own limits apply); (b) no MFA — put the
    admin accounts on Supabase MFA before real data grows; (c) the demo "Acting as" switcher and every mutation
    screen are still the demo world — they must not be wired to real data without server-side authorization and the
    maker≠checker rule enforced on the server; (d) the service-role key now lives in Vercel `payrocket-ops` env —
    scope future access via a narrow SQL function or view instead of full service role.
12. **Rotations to note:** `FIELD_OS_OPS_SECRET` was rotated Sep 23 (value in Mac `field-os-prod/.env.local` + Vercel).

## Re-verified from round 2
Fixed: app anti-framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), `nosniff`, `/s` `/p` `X-Robots-Tag:
noindex` + robots.txt, HSTS preload on www/app/ops, ops data behind a server gate (unauth `/api/*` → 401, valid
non-admin → 403, verified live). Still open: lead-intake limits (#7), share error responses as HTML without CORS,
the slug-less lead-intake fallback leaking config names.
