# 11 · Launch runbook — run it, break it, roll it back, support it

*First written Sep 2, 2026 (go-live checklist). Rewritten Sep 23 for the design-partner phase:
current state, incident playbook, rollback, support flow and the day-1 onboarding script.
Owners: **[K]** Kapil (the only human; accounts, approvals, customer contact) · **[F]** Fable
(`supabase/`, `packages/`, function deploys, secrets, migrations) · **[O]** Opus (app + ops
console deploys, live e2e, docs, marketing) · **[S]** Sonnet (app UI). Agent sessions are not
on call. Kapil opens a session and pastes in the symptom and the relevant section below.*

## 0 · What is live (Sep 23)

| Surface | Where | Source | Ships with | Owner |
|---|---|---|---|---|
| Owner/tech app + `/s` `/p` `/site` pages | app.payrocket.ai (Vercel `payrocket-app`) | `apps/mobile` | `apps/mobile/scripts/deploy-web.sh` | O |
| Ops console | ops.payrocket.ai (Vercel `payrocket-ops`) | `payrocket-admin` repo | same scratch-dir deploy as the app | O |
| Marketing | www.payrocket.ai (Vercel `payrocket-web`; apex 308 → www) | `payrocket-web` repo | `vercel deploy --prod` from that repo | O |
| Backend | Supabase `zzugqzhsihfxowndsxnn`: migrations 0001–0015; functions `commands share lead-intake site-public ops agent-worker detectors inbound-sms inbound-email inbound-voice stripe-webhook ledger-post` | `supabase/` | `supabase functions deploy … --project-ref zzugqzhsihfxowndsxnn` | F |

- **Rails: `FIELD_OS_RAILS=mock`.** No real texts or charges. In mock, the customer's "Pay by card" marks the invoice **paid with no money moving**. Flip kit: docs/16.
- **Email:** no vendor yet. Supabase's default mailer only reaches project-team addresses (~2/hour), so **reset mail does not reach design partners**; the app's email rail refuses. Resend kit: docs/16.
- **Gate:** `cd apps/mobile && BASE_URL=https://app.payrocket.ai FIELD_OS_CRON_SECRET=… node scripts/spine-live.e2e.mjs`
  (65 steps, signup → customer pays). Each run creates a real `spine-<ts>@payrocket.ai` tenant; ignore those in the roster.
- **Monitoring:** the nightly e2e and hourly uptime smoke (in `payrocket-web`) **don't run until that GitHub repo and its Actions exist [K]**. Until then, detection is manual (§7.2).

## 1 · Backend: re-provisioning notes (already done once)

1. Link and migrate: `supabase link --project-ref zzugqzhsihfxowndsxnn && supabase db push`. Never run seed.sql against prod.
2. Secrets (names only; values live in Supabase and `.env.local`): `FIELD_OS_RAILS`,
   `FIELD_OS_JWT_SECRET`, `FIELD_OS_OPS_SECRET`, `FIELD_OS_CRON_SECRET`, `FIELD_OS_DB_POOL_URL`
   (Supavisor transaction pooler; required), `FIELD_OS_SHARE_BASE_URL=https://app.payrocket.ai/s/`,
   and the vendor keys from docs/16. Check with `supabase secrets list --project-ref zzugqzhsihfxowndsxnn`.
3. Deploy functions from a **clean checkout of `main`** (a dirty-tree deploy silently dropped `site.update` on Sep 22):
   `supabase functions deploy --project-ref zzugqzhsihfxowndsxnn` (config.toml sets `verify_jwt=false` on each).
4. pg_cron. The worker and detectors reject requests that lack `x-cron-secret` once the secret is set:
   ```sql
   select cron.schedule('agent-worker', '* * * * *', $$select net.http_post(
     url := 'https://zzugqzhsihfxowndsxnn.supabase.co/functions/v1/agent-worker',
     headers := '{"x-cron-secret":"<FIELD_OS_CRON_SECRET>"}'::jsonb, body := '{}'::jsonb)$$);
   -- same for 'detectors' at '0 6 * * *' (daily, ~1am Central)
   select jobname, schedule, active from cron.job;   -- verify
   ```
5. Auth: Site URL `https://app.payrocket.ai`; redirect URLs `https://app.payrocket.ai/**` and
   `https://ops.payrocket.ai/**`. Email confirmation is off; turning it on is part of the signup hardening in §6.
6. Backups: the free tier has no restorable backups we can rely on. Pro + PITR before real money **[K]**; until then, dump before every migration (§8.5).

## 2 · Domains

`www` / apex → `payrocket-web`; `app.` → `payrocket-app`; `ops.` → `payrocket-ops` (CNAMEs to
`cname.vercel-dns.com` at Spaceship). The `*.vercel.app` hosts 308 to the branded host. Share
links are `app.payrocket.ai/s/<code>`, portals `/p/<code>`, tenant sites `/site/<slug>`.
**[K]** still open: MX/SPF/DKIM/DMARC for payrocket.ai and `mail.payrocket.ai`. The exact records are in the HANDOFF
security/email section and are needed for Resend.

## 3 · Vendors (Twilio, Stripe, Resend)

The flip procedure is in docs/16. Read these caveats before flipping Twilio for more than one shop:
- **One outbound number for everyone.** Every tenant texts from the single `TWILIO_FROM_NUMBER`.
  Inbound routing matches the `To` number against `business_settings.inbound_number`, so customer
  replies to that shared number all land in whichever shop claimed it. Real multi-shop texting needs one number per shop
  and a per-tenant From. **[F] build before the 2nd texting shop.** No app screen exists to claim a
  number; Fable sets it via `settings.update` or SQL.
- **A2P 10DLC registration [K]** is required before US carriers will deliver our texts reliably.
- **STOP:** the code has no opt-out handling. Twilio's default opt-out blocks later sends to a
  number that texted STOP. Those sends fail loudly as failed proposals, so the owner gets a heads-up. A STOP text
  still reaches `inbound-sms` like any other message.
- **First overdue reminder goes by email.** Once rails ≠ mock, those sends fail until Resend is wired. That
  alone can push ops health to Degraded (more than 5 failed actions in 24h).

## 4 · Stores [K accounts] — later

Apple Developer + Google Play → `eas build --profile production --platform ios|android` → TestFlight. Until then the web app is the product.

## 5 · Observability

- `curl -s -H "Authorization: Bearer $FIELD_OS_OPS_SECRET" https://zzugqzhsihfxowndsxnn.supabase.co/functions/v1/ops`
  → 200 `ok` or 503 `degraded` with `problems[]`. Degraded fires on only two things: the oldest
  unpublished outbox event is older than 600s, or more than 5 proposals failed in 24h. `payments.failed24h` is
  reported but does **not** trigger Degraded, so read it yourself. `/ops/metrics` and `/ops/tenants` feed the console.
- ops.payrocket.ai → Live platform shows the same health, metrics and tenant roster (admin login).
- Supabase dashboard → Edge Functions → logs per function. That is the first place to look for a 500.
- **[K]** still open: point an external uptime checker at `/ops` (bearer header), add Sentry, add PostHog.

## 6 · Before the first real design partner

- [ ] **[K]** Stripe test keys → docs/16 flip → gate green → one hand-paid 4242 invoice.
- [ ] **[K]** Resend + DNS → branded reset mail reaches Gmail and Outlook (docs/16).
- [ ] **[K]** Supabase Pro + PITR. **[K]** GitHub repo for `payrocket-web` so the monitors run.
- [ ] **[F]** Signup hardening: email confirmation, a per-IP rate limit, and a lead-intake size and rate cap (HANDOFF P1s).
- [ ] **[F]** Double-pay guard (§7.4-C) and a refund path. Neither exists today.
- [ ] **[O/S]** Import-customers screen. `customer.import` exists but has no UI.
- [ ] **[K]** Terms and privacy pages (lawyer pass). **[K]** Approve each migration before it is pushed.

## 7 · Incident playbook

### 7.1 Severity

| Sev | Means | Examples | Ack | Mitigate | Tell shops |
|---|---|---|---|---|---|
| SEV1 | Money wrong, data exposed, or product down | Double charge; a paid invoice not marked paid; cross-tenant data visible; app blank; login broken for all | 15 min | 1 h | Within 1 h of confirming |
| SEV2 | A feature is broken for many shops, or anything compliance-related | `/s` links fail; texts not sending; agent stuck; STOP ignored | 1 h | Same day | If they'd notice |
| SEV3 | One shop, or cosmetic, or a workaround exists | A wrong label; one tenant's import fails | Next business day | Next deploy | Reply to the reporter |

When unsure, pick the higher severity. Kapil is the incident lead for every SEV1/SEV2. The agent sessions diagnose and fix
in their lanes.

### 7.2 Detection sources

1. Ops console Live platform: health shows **Degraded** (or `/ops` returns 503).
2. Hourly uptime smoke opens a GitHub issue in `payrocket-web` (once Actions run).
3. Nightly live e2e opens a GitHub issue (once Actions run). Until then, run the gate by hand after each deploy.
4. Vercel / Supabase / Twilio / Stripe status pages, plus Vercel's "deployment failed" emails to Kapil.
5. A shop texts or calls Kapil. For now this is the most likely source, so treat it as signal.

### 7.3 First 15 minutes (Kapil, or the session he opens)

1. Write down the time and the exact symptom. Open a HANDOFF entry: `## INCIDENT <date> SEV<n> — <symptom>`.
2. Scope it. Is it one shop or all? Check the `/ops` JSON and the console roster (`lastActivityAt`), and load app.payrocket.ai signed in.
3. Did we just change something? Check the last Vercel production deploy (`vercel ls payrocket-app`), the last
   `supabase functions deploy`, `supabase secrets list`, and `git log -5`.
4. Check vendor status pages.
5. If a deploy or secret change in the last 24h lines up with the symptom, **roll back first and debug after** (§8).
6. If money or data is involved, stop the bleeding with a kill switch (§8.6) before investigating.
7. SEV1: send the shop text from §7.6 once the scope is known. Don't wait for the fix.
8. Hand off: Fable for backend, functions, secrets and data; Opus for the app, the console and e2e. Paste in the HANDOFF entry.

### 7.4 Specific runbooks

**A · App down or blank page** (SEV1)
1. `curl -sI https://app.payrocket.ai` gives 200? If not, check Vercel status and domain config (the CNAME).
2. If you get 200 but a blank page, open devtools. A console error right after a deploy → §8.1 rollback (a stale-env build once shipped `127.0.0.1`).
3. If the app loads but data fails, look at the `/functions/v1/commands` status. For 5xx, check the function logs and Supabase status. If the
   project was paused or connections ran out, confirm `FIELD_OS_DB_POOL_URL` is set.
4. Verify: run `smoke-live.mjs` and the gate.

**B · Share links (`/s`) broken** (SEV2; SEV1 if payments ride on it)
1. Open a fresh link from the app ("Get the customer's link"). Is the host `app.payrocket.ai/s/`?
2. "Invalid link" on every link: `FIELD_OS_JWT_SECRET` changed or is missing (`supabase secrets list`).
   The codes are HS256-signed with it, so changing it kills every outstanding link.
3. The page renders but actions fail: check the `share` function logs. A pay failure ties to rails and keys (§7.4-C).
4. A single link failing is usually expiry (30 days) or a converted quote. Have the shop re-send it.

**C · Payments failing or double-charging** (SEV1)
- Known gap: every "Pay" tap mints a new PaymentIntent, and the webhook books any succeeded
  intent. So one invoice can be paid twice (two tabs, or a double tap), which produces a second ledger event and a second receipt.
  Webhook errors are logged and answered 200, so Stripe will not retry.
1. Compare Stripe (Payments, filter by `metadata.invoice_id`) against our `payment` rows:
   `select id,status,rail_ref,amount_cents,created_at from payment where invoice_id='<id>';`
2. Double charge: refund in the **Stripe dashboard [K]** (we have no refund command or refund ledger kind).
   Record the reversal as a new ledger event (Fable, a compensating entry that Kapil approves). Never delete a posting, because the ledger is append-only.
3. Failures across all shops: check the key/rails mismatch guard (`sandbox` needs `sk_test_`, `live` needs `sk_live_`),
   the Stripe status page, and the `stripe-webhook` logs (signature rejects mean `STRIPE_WEBHOOK_SECRET` rotated).
4. Stripe paid but our invoice is still open: find the `stripe-webhook` log error, fix it, then resend the event from the Stripe dashboard.
   Replays are idempotent on `stripe:{event.id}`.

**D · Texts not sending / STOP handling** (SEV2)
1. Is `FIELD_OS_RAILS` = `mock`? Then nothing sends, by design. The e2e shows "(mock SMS)".
2. If not, check the Twilio console → Messaging logs for error codes. 21610 = the recipient
   texted STOP (correct behavior). 30007/30034 = carrier filtering or 10DLC.
3. Failed sends show up as failed proposals: `select tenant_id, action->>'kind', created_at from proposal where status='failed' order by created_at desc limit 20;`.
   The vendor error text is in the paired owner heads-up: `select action->>'body' from proposal where action->>'title' like 'An automated action failed%' order by created_at desc limit 20;`.
4. STOP ignored (a customer says STOP and is still texted): SEV2. Tighten that shop's dial for
   `send_reminder`/`reply_customer` to `human` (this is **one-way**, see §8.6). Log it in HANDOFF for Fable to add opt-out storage.
5. Inbound texts land in the wrong shop: this is the shared-number routing issue in §3. Fix `business_settings.inbound_number`.

**E · Agent worker / outbox stuck (drain lag)** (SEV2)
1. `/ops` → `outbox.oldestWaitSeconds` > 600 means stuck. The worker ticks every minute.
2. `select jobname, active from cron.job;` then `select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;`
   `select status_code, content, created from net._http_response order by created desc limit 10;`. A 403 means a cron-secret mismatch.
3. Kick it by hand: `curl -X POST -H "x-cron-secret: $FIELD_OS_CRON_SECRET" https://zzugqzhsihfxowndsxnn.supabase.co/functions/v1/agent-worker`.
4. If it drains 0 and errors, one poison event is rolling back the whole batch of 100. Find it:
   `select id,type,tenant_id,created_at from domain_event_outbox where published_at is null order by created_at limit 5;`
   Fix the code (Fable). Skipping the event (`update … set published_at=now()`) is a last resort and needs Kapil's approval, and it goes in the HANDOFF entry.

**F · Login or reset-email failures** (SEV1 if nobody can log in; SEV3 for one person)
1. Can nobody log in? Check Supabase Auth status and the logs, and that Site URL/redirects point at app.payrocket.ai.
2. Reset mail not arriving is **expected** until Resend is wired (§0). Workaround in §9 macro 1.
3. After Resend: check Resend's logs for bounces and SPF/DKIM results. Make sure click tracking is off, because it rewrites reset links.

**G · Suspected data exposure** (SEV1)
1. Contain first. Rotate the secret that leaked (table below). If the source is unknown, rotate everything in the table.
2. Check whether RLS still holds: anon reads of `tenant/customer/invoice` must return `[]`.
3. Find out whose data it was. Use the function logs, Vercel logs and the Supabase API logs. List the affected tenants.
4. Notify the affected shops within 24h (§7.6). **[K]** checks with counsel on state breach-notice rules if end-customer PII is involved.

| Secret | Lives in | Rotating it also means |
|---|---|---|
| `FIELD_OS_JWT_SECRET` | Supabase function secrets | **Every** `/s`, `/p` and invite link dies. Shops re-send open quotes and invoices; customers see "ask for a fresh link". |
| `FIELD_OS_OPS_SECRET` | Function secrets, `payrocket-ops` Vercel env, `.env.local`, the uptime checker | Update all four, or the console and monitor go dark |
| `FIELD_OS_CRON_SECRET` | Function secrets, the pg_cron job SQL, e2e/Actions env | Re-run `cron.schedule` with the new header (§1.4) |
| DB password / `FIELD_OS_DB_POOL_URL` | Supabase settings, function secrets, `.env.local` (`SUPABASE_DB_PASSWORD`) | Reset the password → update the pool URL secret → redeploy functions |
| Supabase service-role / secret API key | Supabase API settings, `.env.local` | Rotate in the dashboard. Functions get it injected. Never in a bundle (verified). |
| Supabase auth signing keys | Supabase Auth → JWT keys | Everyone is logged out |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe dashboard → function secrets | Roll the key in Stripe, set it, redeploy |
| `TWILIO_AUTH_TOKEN` | Twilio console → function secrets | Inbound signature checks fail until both sides match |
| `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, `GITHUB_TOKEN` | `.env.local` only | Revoke in each vendor's account settings, then issue new ones |
| Anon key | App bundle (public by design) | No rotation unless RLS itself is broken |

After `supabase secrets set …`, redeploy the functions (as docs/16 does) and run the gate.

### 7.5 Postmortem (within 3 days, blameless, in HANDOFF under the incident entry)

- **What happened:** timeline in UTC, from the first signal to all-clear.
- **Impact:** which shops, how many customers, how much money, how long.
- **Why:** the root cause and the reason our checks missed it (no names, just systems).
- **What fixed it:** the mitigation, then the real fix, with commit SHAs.
- **Never again:** one guard (test, e2e step, ux-guard rule or alert), its owner and a date.

### 7.6 Comms templates (Kapil sends, from his phone or email)

- **Outage:** "Heads up from Payrocket: the app is down right now (since ~{time}). Nothing
  you've entered is lost. I'll text you the minute it's back — expect {ETA}. — Kapil"
- **Money:** "Payrocket here. A card payment for {customer} may have gone through twice. We're
  refunding the extra ${amt} today; it takes 5–10 days to show on their card. Want me to
  text them, or would you rather? — Kapil"
- **Texts:** "Quick note: texts from Payrocket weren't going out between {start} and {end}.
  These didn't reach customers: {list}. Please resend them from the app or call. Fixed now."
- **Data:** "I need to tell you about a security issue. On {date} {what} may have been visible
  to {who}. We've {contained it}. Here's what it means for you: {…}. Call me any time: {phone}."
- **All clear:** "Fixed as of {time}. Cause: {one line}. What we changed: {one line}."

## 8 · Rollback

Rule: roll back the layer that changed, and only that layer. The app, the functions and the DB version separately.
Commands only get added, so an older app works against newer functions. The reverse is not guaranteed.

**8.1 App (`payrocket-app`).** Set `V="npx -y vercel@latest --token $VERCEL_TOKEN --scope team_HvBreTqM0SMx5IKPiezVV9c6"`.
1. `$V ls payrocket-app` → note the previous Ready production URL.
2. `$V rollback <previous-url>`, or use the dashboard: Project → Deployments → ⋯ → Instant Rollback. The REST promote
   endpoint (`/projects/{id}/promote/{deploymentId}?teamId=…`) is the API fallback; check Vercel's docs before scripting it.
3. Rollback repoints an **existing** build, so the Pro-team commit-author trap doesn't apply.
   Rolling **forward** does: rerun `deploy-web.sh` from a clean checkout of the good SHA. Never use a bare
   `vercel deploy` inside a git tree (TEAM_ACCESS_REQUIRED), and never inside `dist/` without
   `.vercel/project.json` (it creates a stray project).
4. After a rollback, Vercel stops auto-assigning the domain to new production deploys. When the fix ships,
   run `$V promote <new-url>`, or the fix won't go live.
5. Verify with `smoke-live.mjs` and the gate.

**8.2 Ops console (`payrocket-ops`)** and **8.3 marketing (`payrocket-web`)**: same `ls` → `rollback` → `promote`, project swapped.
Deploy marketing only from the `payrocket-web` repo, never from `landing/` (retired; it 404'd signup twice on Sep 22).

**8.4 Edge Functions.** Supabase has no rollback button, so the git SHA is the version.
1. `git log --oneline -- supabase/functions/<fn> supabase/functions/_shared packages/` → pick the good SHA.
2. `git worktree add /tmp/fn-rb <sha> && cd /tmp/fn-rb && supabase functions deploy <fn> --project-ref zzugqzhsihfxowndsxnn`.
3. **Secrets are not versioned.** If a secret change caused it, set the old value again (from `.env.local`
   or the vendor). Run `supabase secrets list` before and after any change and paste it into HANDOFF.
4. Roll back all functions that share a changed `_shared` module together, then run the gate.

**8.5 Database.** Migrations are forward-only.
1. Before every `db push`: `supabase db dump --linked -f ~/pr-backups/pre-00NN.sql` and
   `supabase db dump --linked --data-only -f ~/pr-backups/pre-00NN-data.sql`. These contain PII, so keep them out of git.
2. To undo, write `00NN+1_revert_<x>.sql`, the compensating migration (the "Down (manual)" notes in each migration help).
   Kapil approves it, then `supabase db push`. Enum values can't be dropped, so leave them inert.
3. Ledger mistakes are reversing events, never deletes (append-only triggers enforce this).
4. Full restore: Pro gives daily backups in the dashboard, and PITR if the add-on is on. On the free tier, all we have is the dump from step 1.

**8.6 Kill switches (what actually exists)**
- `supabase secrets set FIELD_OS_RAILS=mock`: **all** texting and card payments go to mock. It is one switch
  for both. ⚠ Don't use this to stop payments on a live system. In mock, "Pay" marks invoices paid with no
  money moving.
- **Texts only:** `supabase secrets unset TWILIO_FROM_NUMBER`. Messaging falls back to
  `mock (missing Twilio config)` and payments keep running.
- **Card payments only:** set test keys (`sk_test_`/`pk_test_`) with `FIELD_OS_RAILS=sandbox`. Real
  cards then fail harmlessly. A proper "pay button off" switch doesn't exist yet (F).
- **All agent automation:** `select cron.unschedule('agent-worker');`. Events queue up and drain when you reschedule (§1.4).
- **One shop, one action kind:** the trust dial (Agent → gear, `settings.trust`) set to `draft`/`human`.
  ⚠ The DB only allows tightening. Loosening again needs a Fable migration or SQL that Kapil approves.
- One customer's overdue reminders: `customer.flag='frustrated'` routes them to the owner (reminder policy only).
- A global per-action kill switch is planned (docs/14 §4) and not built.

## 9 · Support inbox

**Where requests arrive today:**
1. Design partners text, call or email **Kapil** directly. This is the only real channel.
2. Texts to a shop's number go to **that shop** as leads or threads, not to us.
3. The ops console Support screen is **demo data**. Don't triage from it.
4. The planned `hello@payrocket.ai` forwarding exists only once DNS lands (§2).

**Triage and SLA for design partners** (7am–7pm Central, Mon–Sat)

| P | Means | First response | Resolution target |
|---|---|---|---|
| P1 | Can't work, or money/data is wrong (= SEV1/2) | 1 h | Same day, or a workaround within 4 h |
| P2 | A feature is broken and has a workaround | 4 h | 2 business days |
| P3 | Question, how-to, or feature request | Next business day | Roadmap answer within a week |

**Lookup:** ops.payrocket.ai → Live platform → tenant roster (name, users, customers, open jobs,
GPV, outstanding, last activity). Deeper reads are SQL by Fable. There is no impersonation yet, so don't sign
in as a shop.

**Who handles what:** Kapil does all customer contact, refunds, account/billing decisions and promises. Sessions do diagnosis, fixes, lookups and draft replies.

**Filing for Fable/Opus:** append to `HANDOFF.md → Open requests` in this form:
`- YYYY-MM-DD (Kapil, P2) <shop> — <symptom, exact words>. Repro: <steps>. Expected: <x>. Lane: F|O|S.`

**Macros** (Kapil adapts and sends):
1. **Can't log in / reset email not arriving:** "Our reset emails aren't reliable yet, sorry. I'm
   setting a temporary password for you now and will call you with it." Fable sets it:
   `curl -X PUT $SUPABASE_URL/auth/v1/admin/users/<uid> -H "apikey: $SRK" -H "Authorization: Bearer $SRK" -d '{"password":"…"}'`. Give it by voice, never by text.
2. **Customer didn't get the text:** "While we're in setup mode, the app doesn't send texts itself.
   Tap 'Get the customer's link' and send it from your phone." (After the flip: check §7.4-D.)
3. **Card payment failed:** "Stripe declined it: {reason}. The customer can retry from the same
   link, or you can take a check or cash and tap Record payment." (Before the flip: card payments are not live.)
4. **Wrong invoice amount / refund:** before it's paid, void it (`invoice.void`) and re-issue. After it's paid:
   "I'll refund {amt} through Stripe and correct your books today." That's Kapil plus a Fable ledger reversal (§7.4-C).
5. **How to add a tech:** "More → Team → add their name and phone → tap Invite on their row →
   'Text the link'. They can be scheduled before they ever sign in."
6. **How to cancel:** "Sorry to hear it. Can you tell me what didn't work?" There is no subscription
   billing yet. Kapil confirms by phone, then logs it in HANDOFF. Offer an export first (7).
7. **Data export:** Money → QuickBooks export (the journal CSV) is self-serve. Customer, job and invoice lists
   aren't self-serve yet: Fable produces CSVs by SQL for that tenant and Kapil emails them.
8. **Bug report:** "Thanks. What screen, what did you tap, what did you expect, and a screenshot
   if you can?" Then file it in HANDOFF as above, and tell them when to expect news.

## 10 · Design-partner day-1 onboarding (45–60 min, video call plus screen share)

**Pre-call (day before, Kapil plus one session, 20 min)**
- [ ] The gate is green against app.payrocket.ai today, and ops health is `ok`.
- [ ] From the partner: a customer list CSV (Name, Phone, Email, Address), their top 20 services with
  prices, tech names and phones, a logo, and their hours.
- [ ] Decide what's live for them: rails mock or sandbox, and whether their number is claimed. Both "no" until docs/16 is done.
- [ ] Customer import: there's no app screen yet. Add the top 10 by hand on the call, and do the rest when the import UI ships.
  Don't sign in as the shop to run `customer.import`.
- [ ] They'll need a laptop browser plus their phone, both open at app.payrocket.ai.

**The call**

| Min | Step | Where | Check |
|---|---|---|---|
| 0–5 | Goals: what does a good week look like for them? Set expectations (below) | — | — |
| 5–10 | Sign up: business name, owner, phone, email, password. They write the password down (no reset email yet) | app.payrocket.ai/sign-in | Lands on Home |
| 10–17 | Website: tagline, phone, hours, colors → Published → open `/site/<slug>` on their phone | More → Website | The page renders; a test request lands in Leads |
| 17–25 | Customers: add 5–10 real ones (the rest later) | Customers | They appear |
| 25–32 | Price book: their top 10–20 services | More → Price book | "Describe the job" matches an item |
| 32–37 | Techs: add each one → Invite → text the link from their phone | More → Team | A tech signs in on their own phone |
| 37–45 | First real quote with a deposit: "Describe the job" → edit → deposit → send → copy the link and text it from their phone | Customer → quote | The link opens on a phone |
| 45–50 | Schedule it: the who's-free grid → pick a tech and slot | Job → Dispatch | Shows on Today and Schedule |
| 50–54 | Assistant: tour the Agent inbox; set the trust dial to taste. Warn them it only tightens | Agent → gear | They chose each level on purpose |
| 54–58 | Money: Pulse, open invoices, how to record a check, the QuickBooks export | Money | They know where "paid" shows |
| 58–60 | Recap, the week-1 goals, how to reach Kapil | — | Date booked for the next call |

**Promise:** quotes, jobs, scheduling, invoices, the website, the assistant, the web app on any phone,
Kapil answering P1s within an hour.
**Do not promise (yet):** card payments or automatic texting until docs/16 flips (**never send
real customers a Pay link while rails are mock**, because it marks invoices paid with no money), a native iOS
or Android app, email receipts or reset emails, customer self-import, per-shop texting numbers,
financing or banking, and a delete-my-account button.

**Success:** Day 1 means signed up, website published, 5+ customers, a price book, 1+ tech signed in,
one real quote sent and scheduled. Week 1 means 5+ quotes, 1+ approved from the link, 1+ job completed →
invoice, the owner opening the app on 4 of 5 days (roster `lastActivityAt`), and zero unresolved P1s.

**Follow-up:** Day 1 evening, a recap text with 3 next steps. Day 2, check the roster and text if they're quiet. Day 3, a 15-min call.
Day 7, a 30-min review against the week-1 criteria. Then weekly for a month. After each touch, log `YYYY-MM-DD <shop>: <status, top asks>` in HANDOFF.
