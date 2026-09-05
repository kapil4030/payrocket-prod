# 11 · Launch runbook — from "domain picked" to live on the WWW

*Written Sep 2, 2026. Everything below is sequenced so that the moment the
domain exists, going live is checklist work. Steps marked **[K]** need Kapil's
accounts or approval; everything else Claude can drive.*

## 0 · What's already done

Code-complete to invoicing: schema 0001–0004, ~30 commands behind one door,
agent loop (worker + detectors + proposal approvals), the Expo app (web/iOS/
Android) with signup, invites, role-aware screens, customer share links, the
inbound-SMS webhook (mock mode), and the landing page (`landing/index.html`,
brand swappable in one block). 169 automated checks; browser smoke 18/18.

## 1 · Hosted Supabase (the production backend) — ~45 min

1. **[K]** Create a Supabase org + project (region near Texas customers:
   `us-east-1` or `us-west-1`). Grab: project URL, anon key, service-role key,
   JWT secret, DB password.
2. `supabase link --project-ref <ref>` then `supabase db push` — applies
   0001–0008. (Do NOT run seed.sql in prod.)
3. Set function secrets: `supabase secrets set SUPABASE_DB_URL=... SUPABASE_JWT_SECRET=...
   FIELD_OS_RAILS=mock FIELD_OS_OPS_SECRET=<random>` (Twilio vars come later).
4. Deploy functions: `supabase functions deploy commands agent-worker detectors share inbound-sms inbound-voice inbound-email lead-intake ops`
   (`ledger-post` too; `stripe-webhook` stays undeployed — money is parked).
5. Schedule the workers (SQL editor, pg_cron):
   `select cron.schedule('agent-worker', '* * * * *', $$select net.http_post('<url>/functions/v1/agent-worker', '{}'::jsonb)$$);`
   and `detectors` at `0 6 * * *` (daily, ~midnight Central).
6. **[K]** Auth settings: enable email+password; DECIDE email confirmation
   on/off (off = fastest onboarding; the app already handles both honestly).
7. Backups: PITR on (paid tier) or accept daily snapshots to start.
8. Smoke it: sign up from the deployed web app → the tenant appears; text
   flow via curl against inbound-sms (mock mode).

## 2 · The domain **[K picks the name]** — ~30 min once bought

DNS plan (any registrar; Cloudflare recommended for the proxy + free TLS):

| Host | Points at | Serves |
|---|---|---|
| `@` (apex) + `www` | static host (Cloudflare Pages / Netlify / Vercel) | `landing/index.html` |
| `app.` | same static host, second site | the Expo web export (`apps/mobile/dist`) |
| share links | keep on Supabase URL for v1 | `…/functions/v1/share/<code>` |

1. Update `landing/index.html`'s BRAND block (name if it changes, `hello@<domain>`).
2. Build the app for prod: `EXPO_PUBLIC_SUPABASE_URL=<url> EXPO_PUBLIC_SUPABASE_ANON_KEY=<key>
   npx expo export --platform web` → deploy `dist/` to `app.<domain>`.
3. **[K]** Registrar/DNS clicks + email forwarding for `hello@` (registrar
   forwarding or Cloudflare Email Routing, free).
4. Later polish: a tiny redirect worker so share links read
   `<domain>/q/<code>` → Supabase (customers trust the branded link more).

## 3 · Twilio (real texts in) **[K account]** — ~30 min

1. **[K]** Create account, buy a local number, note the auth token.
2. `supabase secrets set TWILIO_AUTH_TOKEN=... TWILIO_ACCOUNT_SID=...
   TWILIO_FROM_NUMBER=... FIELD_OS_RAILS=sandbox` and either set the tenant's
   `business_settings.inbound_number` to the bought number (0005 routing) or
   pin `FIELD_OS_INBOUND_TENANT=<tenant id>`.
3. Point the number's "A message comes in" webhook at
   `<url>/functions/v1/inbound-sms` and "A call comes in" at
   `<url>/functions/v1/inbound-voice` (both POST). Text it — the lead
   appears; call it and hang unanswered — a lead appears AND the caller gets
   the text-back. With the same secrets set, quote/invoice links and payment
   reminders now text automatically (they were mock-logged until now).
4. Outbound (reminders actually sending) is a later step: it unlocks the
   `send_reminder` executor that today refuses honestly.

## 4 · Stores (iOS + Android) **[K accounts]** — days, mostly waiting

1. **[K]** Apple Developer Program ($99/yr) + Google Play Console ($25 once).
2. `eas build --profile production --platform ios|android` (eas.json is ready;
   fill its env placeholders with the prod URL/key first).
3. TestFlight internal testing immediately; store review when ready.
   The web app at `app.<domain>` is the zero-review fallback from day one.

## 4b · Observability (once hosted)

- Point an uptime checker (UptimeRobot/BetterStack free tier) at
  `GET /functions/v1/ops` with the `FIELD_OS_OPS_SECRET` bearer header. It
  returns 200 ok / 503 degraded with named problems (stuck outbox drain,
  failed-automation burst), so one check covers "down" AND "sick".
- Supabase dashboard gives function logs/invocations and DB metrics for free.
- **[K]** Sentry project (or Supabase log drains) for stack traces; DSN goes
  in function secrets + the app config.
- **[K]** Product analytics account — recommendation: PostHog (free tier,
  autocapture, session replay, RN + web); Mixpanel works through the same
  adapter if preferred. Until then, activity_log/domain_event_outbox already
  record every product event first-party (docs/12 §4 metrics derive from
  them with zero vendor).

## 5 · Before the first real customer

- ~~[K] Approve migration 0005~~ — approved Sep 4; ~~0006 (price book)~~ —
  approved Sep 5; ~~0007 (reliability)~~, ~~0008 (customer voice + costing)~~ — approved Sep 5. All applied by the step-1 migration run.
- **[K]** Seed the real price book (More → Price book) — every item added
  widens the leads-arrive-pre-quoted path.
- **[K]** Attended `supabase start` walkthrough OR use the hosted project as
  the walkthrough (steps 1.8) — either satisfies "seen it live end to end".
- Terms of service + privacy policy pages on the domain (drafts on request —
  needs a lawyer's pass before real customers).
- Turn CI required on main (GitHub repo + branch protection) if the repos
  move to GitHub. **[K]** owns the org.

## Order that minimizes waiting

Buy domain → §1 (backend live, 45 min) → §2 (landing + app live on the
domain, same day) → §3 Twilio (same day) → §4 stores (starts the multi-day
review clocks) → §5 while reviews run.
