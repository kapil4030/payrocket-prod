# 20 · Observability review: what Sentry and PostHog may see (docs/19 #21, O half)

*Opus, Sep 25; **wired Sep 26 (HANDOFF O3)**. The contract below is enforced in code and tests.*

## What is wired (Sep 26)

No vendor SDKs anywhere. Both sides send plain `fetch` calls built from our own code, so nothing leaves
without passing `scrubText` and a property allowlist. Everything is a no-op until a key is set, never
throws, and runs after the response (`EdgeRuntime.waitUntil`).

- **Functions** (`_shared/observability.ts`, 7 tests):
  - Sentry envelopes from every catch-all: commands, share, lead-intake, site-public, stripe-webhook,
    inbound-sms/voice/email, agent-worker.
  - `logFailure` replaces raw `console.error` (it keeps the Postgres code and constraint and drops the
    detail).
  - Inbound signature logs show the last 4 digits only.
  - PostHog spine events are emitted from the commands door by `spineEventFor` (command + result): signup,
    customer, quote sent/approved (in-app **and** through the customer's link), job scheduled/completed,
    invoice sent/paid/refunded, payout requested, search used (result count, never the query), and one
    `agent_action` per proposal (policy, trust, outcome).
- **App** (`apps/mobile/src/lib/telemetry.ts`, 4 tests, including one that the app scrubber matches the
  server scrubber):
  - Crash reports from a root `ErrorBoundary`, which also replaces the blank screen with "Something broke
    on this screen, Try again / Home".
  - Crash reports from `window` `error` and `unhandledrejection`.
  - Staff `screen_viewed` events with the route **pattern** only.
  - Nothing is sent from /s, /p or /site, or when signed out.
- **Keys needed (Kapil):**
  - In Supabase secrets: `SENTRY_DSN` (a "payrocket-functions" project), `POSTHOG_KEY`, and optionally
    `POSTHOG_HOST` (default US cloud).
  - In the root `.env.local` for app builds: `SENTRY_DSN_APP` (a "payrocket-app" project), `POSTHOG_KEY`.
  - In both Sentry projects, turn **off** "Store client IP" and turn **on** the default data scrubbers as a
    second net.
  - Readable app stack traces need source-map upload (a `SENTRY_AUTH_TOKEN`). That's a follow-up; crash
    reports without it still carry the scrubbed message and route.

## The one rule that matters most: URLs here are keys

Five kinds of URL carry a **bearer credential in the path or query**. Anyone holding one can act as the
customer or join the team:

- `/s/<code>`: approve a quote, pay, see a receipt
- `/p/<code>`: the customer's portal (90 days), which can message the office, change access notes and
  ask for service
- `/sign-in?mode=join&code=<invite>`: join a tenant as staff
- `/reset-password#access_token=…`: a Supabase recovery session

By default, error trackers and analytics record the current URL, the referrer, fetch breadcrumbs and page
titles. **If a share code reaches Sentry or PostHog, anyone with dashboard access can open that customer's
portal.** Scrubbing is the gate for shipping this wiring, not a later cleanup.

Scrubbing rules, applied on the client before anything is sent:

| Pattern | Replace with |
|---|---|
| `/(s\|p)/[A-Za-z0-9._-]+` | `/$1/:code` |
| `[?&]code=[^&#]+` | `code=:redacted` |
| `#.*access_token=.*` | `#:redacted` |
| `authorization`, `apikey`, `idempotency-key` headers | drop |
| fetch/XHR breadcrumb URLs to `/functions/v1/share/<code>` | `/functions/v1/share/:code` |

## PII that never leaves the device or the function

Never send any of the following:

- customer or lead **names, phones, emails, addresses**
- **property notes** (gate codes)
- **message bodies**
- quote and invoice **line items or titles** (these are free text and often contain names)
- **tenant names**, which are often a person's name

Identify people by internal ULIDs only (`tenant_id`, `actor_id`, `role`). Money amounts may be sent as
integer cents with no customer attached.

## Sentry: app (web and native)

```ts
const SCRUB = (u: string) => u
  .replace(/\/(s|p)\/[A-Za-z0-9._-]+/g, '/$1/:code')
  .replace(/([?&]code=)[^&#]+/g, '$1:redacted')
  .replace(/#.*access_token=.*/, '#:redacted');
Sentry.init({
  dsn, sendDefaultPii: false, replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0, // no replay: it records typed gate codes
  beforeSend(e) {
    if (e.request?.url) e.request.url = SCRUB(e.request.url);
    if (e.request?.headers) e.request.headers = {};
    delete e.user?.email; delete e.user?.ip_address; delete e.user?.username;
    return e;
  },
  beforeBreadcrumb(b) {
    if (b.data?.url) b.data.url = SCRUB(String(b.data.url));
    if (b.data?.from) b.data.from = SCRUB(String(b.data.from));
    if (b.data?.to) b.data.to = SCRUB(String(b.data.to));
    if (b.category === 'console') return null;   // console args include command inputs
    if (b.category === 'ui.input') return null;
    return b;
  },
});
Sentry.setUser({ id: actorId });          // ULID only
Sentry.setTag('tenant', tenantId); Sentry.setTag('role', role);
```

Do not attach the `me.get` payload, command inputs, or PostgREST response bodies as context.

## Sentry: Edge Functions

- Wrap each `Deno.serve` handler. Capture only unexpected errors: `CommandError` is a normal refusal, so
  record it as a counter and not as a Sentry event.
- Postgres errors carry `detail` strings with values in them, for example
  `Key (phone)=(+1512…) already exists`. Before sending, strip `detail`, `where` and `parameters`, and
  keep `code` plus the constraint name.
- Put the function name and command name in tags. Never put the request body in an event.

## PostHog: product analytics

Configuration:

```ts
posthog.init(key, {
  autocapture: false, capture_pageview: false, disable_session_recording: true,
  person_profiles: 'identified_only', ip: false,
  sanitize_properties: (p) => ({ ...p, $current_url: SCRUB(p.$current_url ?? ''), $referrer: SCRUB(p.$referrer ?? ''), $pathname: SCRUB(p.$pathname ?? '') }),
});
```

- Send nothing at all from `/s`, `/p` or `/site`. Customers and visitors are not our users, and they have
  not agreed to be tracked.
- Staff pageviews are sent manually with the **route pattern** only (`/job/[id]`), never the ID.

Spine events. The properties are IDs, enums and cents only:

| Event | Properties |
|---|---|
| `signup_completed` | tenant_id, trades[] |
| `customer_created` | tenant_id, source (manual/import/lead) |
| `quote_sent` / `quote_approved` | tenant_id, total_cents, has_deposit |
| `job_scheduled` / `job_completed` | tenant_id, by_role |
| `invoice_sent` / `invoice_paid` | tenant_id, amount_cents, method |
| `agent_action` | tenant_id, policy, trust_level, outcome |
| `search_used` | tenant_id, result_count, took_ms (**not** the query text: it is names and phones) |

## What the functions log today (fix alongside the wiring)

- **Fix this:** `inbound-sms` and `inbound-voice` log the caller's phone number (`From:`) when a signature
  is bad, and `inbound-sms` also logs the full request URL. Log the last 4 digits only.
- **Fix this:** the catch-all handlers (`commands`, `share`, `site-public`, `lead-intake`) run
  `console.error(…, e)`. That prints Postgres errors whole, `detail` included, into Supabase logs. Apply
  the same stripping as for Sentry.
- **Already fine:** `lead-intake` refusal logs, which contain only the code and a fixed message.
- **Already fine:** the security headers on `/s` and `/p` (`Referrer-Policy: no-referrer` and
  `X-Robots-Tag: noindex`). They stop share codes leaking to third-party sites through the referrer.
  Keep them.

## Review checklist once events flow

- [ ] Search Sentry issues and breadcrumbs for `/s/ey`, `/p/ey`, `code=ey` and `access_token`. Expect zero
  hits (JWTs start with `ey`).
- [ ] Search Sentry for `+1` and `@` in event messages. Expect zero hits outside the SDK's own frames.
- [ ] Check that PostHog has no events from `/s`, `/p` or `/site`, and that `$current_url` never contains
  a code.
- [ ] Check that `search_used` has no `q` property.
- [ ] Check that no function log line contains a full phone number.
