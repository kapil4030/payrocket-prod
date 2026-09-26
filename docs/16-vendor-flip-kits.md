# 16 · Vendor flip kits — keys land, minutes later it's live

Everything below is pre-wired and contract-tested against mocks; each kit is
the EXACT sequence for the moment Kapil hands over keys. Nothing else changes.

## Stripe (test mode first — sandbox)

```
supabase secrets set --project-ref zzugqzhsihfxowndsxnn \
  FIELD_OS_RAILS=sandbox \
  STRIPE_SECRET_KEY=sk_test_... \
  STRIPE_PUBLISHABLE_KEY=pk_test_... \
  STRIPE_WEBHOOK_SECRET=whsec_...
supabase functions deploy --project-ref zzugqzhsihfxowndsxnn
```

- Webhook endpoint to register in the Stripe dashboard (test mode):
  `https://zzugqzhsihfxowndsxnn.supabase.co/functions/v1/stripe-webhook`
  events: `payment_intent.succeeded`, `payment_intent.payment_failed`
  (transfers later). Signature verification is already enforced
  (stripe-sig.ts; forged/tampered/stale all rejected — tested).
- Guardrails already in place: sandbox+non-sk_test refuses before any vendor
  call (share/index.ts); the /s page mounts Stripe's Payment Element and
  confirms with redirect-if-required; the webhook settles the books and
  texts the receipt + staff ping.
- Verify: run the gate — a real test card (4242…) through the /s pay flow:
  `PLAYWRIGHT_CHROME_PATH=… FIELD_OS_CRON_SECRET=… node apps/mobile/scripts/spine-live.e2e.mjs`
  then pay one invoice by hand at its /s link with 4242 4242 4242 4242.

## Twilio

```
supabase secrets set --project-ref zzugqzhsihfxowndsxnn \
  FIELD_OS_RAILS=sandbox \
  TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... TWILIO_FROM_NUMBER=+1...
supabase functions deploy --project-ref zzugqzhsihfxowndsxnn
```

- Point the number's "A message comes in" webhook (POST) at
  `https://zzugqzhsihfxowndsxnn.supabase.co/functions/v1/inbound-sms`
  and voice at `/inbound-voice`. **Signature verification is already ON**
  (docs/18 #1): a random placeholder `TWILIO_AUTH_TOKEN` is set on the
  project (cloud `~/.payrocket/twilio_auth_token`); the real token simply
  REPLACES it in the same secret. Never unset it — with no token the doors
  refuse everything except on a laptop with `FIELD_OS_ENV=local`.
- **STOP/HELP/START are handled** (0018): STOP is recorded per tenant in
  `sms_opt_out` and every customer-facing send checks it first (deliberate
  sends refuse `opted_out`; courtesy texts skip silently); START clears it;
  HELP never becomes a lead. Keep Twilio **Advanced Opt-Out** enabled on the
  Messaging Service so the carrier-mandated confirmation replies come from
  Twilio — our table is the send-side bookkeeping.
- **Number strategy (REVISED Sep 26, 2026 — Kapil: "start lean"; supersedes
  the per-tenant decision of docs/17 #6):** ONE central Payrocket number
  (`TWILIO_FROM_NUMBER`, +1 425-699-7300, campaign: Mobikasa LLC dba Payrocket,
  Mixed) sends for every tenant. `composeTenantSms` (messaging.ts) brands every
  text "<Business> via Payrocket: … Reply STOP to opt out." Replies to the
  central number route to the tenant that most recently dealt with the sender
  (`tenantsForSender`: customer thread/job/quote/invoice or lead); a stranger
  gets one courtesy auto-reply and never becomes a lead; calls to it hear a
  "this line takes no calls" message. STOP there is recorded for EVERY tenant
  that knows the phone. Nobody can claim the central number (`number_taken`).
- **Dedicated number = the paid upgrade (not built yet):** a tenant's own
  `business_settings.inbound_number` is its dedicated number — sends go out
  from it branded "<Business>: …", inbound on it routes by the To number, and
  missed-call text-back + "text us" leads work only there. Building it = a
  per-tenant brand + campaign via Twilio's ISV API at signup, number purchase
  or hosted SMS on the shop's existing line, and an onboarding status screen.
  One-pager with use cases and costs: the "Payrocket SMS Strategy" doc.
- Everything that texts starts texting for real, at once: quote/invoice
  links, portal welcome, visit summaries, deposit asks, receipts, reminders,
  review asks, agent replies, staff lead/payment pings. Consider flipping
  the trust dial to draft for send_reminder on day one if volume worries.

## Resend (email) — also unblocks Payrocket-branded auth mail

- Add SMTP in Supabase Auth settings (host smtp.resend.com, user `resend`,
  pass = the API key, sender no-reply@payrocket.ai after domain verify).
- Then re-apply the branded recovery template (written Sep 23, refused on
  the default provider): PATCH /v1/projects/{ref}/config/auth with
  mailer_subjects_recovery + mailer_templates_recovery_content.
- App-side email rail (messaging.ts sendEmail) still refuses honestly until
  a Resend sender is wired there — small follow-up, flagged in HANDOFF.

## Also before real design partners

- Supabase Pro: PITR backups + no template restriction (free tier has
  neither) — the DB now runs through the Supavisor transaction pooler
  (FIELD_OS_DB_POOL_URL), which removed the connection-exhaustion failures,
  but backups need the plan.
- Vercel team settings: allow unverified commit authors, or keep deploying
  from outside a git checkout as documented in HANDOFF.
