# 10 · The backend bridge — running the prototype against the real spine

> **Sep 2 update:** the production app now exists (`apps/mobile` — see its
> README): real sign-in, self-serve signup, and every spine screen live. The
> prototype bridge below remains the design-iteration path; the app is the
> product path. Both speak the same two protocols.

*Written Sep 2, 2026. The first live path from the prototype UI to field-os-prod:
the Leads domain, end to end. Everything here is dev-mode; real sign-in and the
thin production app come later (build order step 6).*

## What exists

Two halves, kept honest by one contract:

- **Server**: `supabase/functions/_shared/commands/contracts.ts` — the typed map
  of every command's input and result. The compiler holds it equal to the
  registry; `commands-platform.test.ts` proves it.
- **Clients**: `packages/client` (`FieldOSClient`) imports those types directly
  (type-only, erased at runtime) — this is what the thin production app will
  use. The prototype (a separate repo, runnable offline by design) carries a
  hand-mirrored copy in `field-os/src/api/backend.ts`; if the wire format
  changes, update that file to match `contracts.ts`.

The prototype's bridge is scoped to **Leads**: with the Developer-screen flag
on, the lead inbox reads the real `lead` table and capture/convert/archive
write through `POST /commands/*`. All other screens stay on demo data. Writes
are local-first — the UI updates instantly, the backend call follows, and a
failure logs a console warning and leaves the local state standing.

## Standing the stack up (attended — needs Docker)

```bash
cd field-os-prod
supabase start                 # local Postgres + PostgREST + Edge runtime
supabase db reset              # applies migrations 0001–0003 + seed.sql
supabase functions serve       # commands / agent-worker / detectors
```

`seed.sql` creates the demo tenant (Bansal HVAC, `tenant-demo`) with the owner
`user-owner`, Crew A, two open leads, a week of jobs, and one sent invoice with
balanced books.

## The dev login (until real auth ships)

The `commands` function verifies an HS256 JWT with `SUPABASE_JWT_SECRET` and
maps `sub` → `app_user.auth_user_id`. Locally:

1. Create an auth user (Supabase Studio → Authentication, or the CLI) and copy
   its UUID.
2. Link it: `update app_user set auth_user_id = '<uuid>' where id = 'user-owner';`
3. Mint a token for the app: sign in as that user (Studio serves a session
   token), or sign one directly with the local JWT secret (`supabase status`
   prints it) — payload `{ "sub": "<uuid>", "exp": <future> }`.

## Pointing the prototype at it

Prototype → sidebar → Settings & more → Developer → **Live backend (dev)**:

- URL: `http://127.0.0.1:54321`
- Dev JWT: the token from above
- Anon key: from `supabase status` (PostgREST reads need it)
- Toggle **Use the real backend for Leads**, then **Test connection** — it
  counts the live `lead_inbox` view through RLS.

From there the Leads screen is real: capture a lead in the prototype, watch the
`lead` table; run `agent-worker` (POST it, or wait for pg_cron) and the
`lead.created` outbox row becomes a `notify_owner` proposal with a rationale.

## Known dev-mode gaps (accepted until the thin app)

- Converting a lead posts `lead.convert` with no estimate payload — the backend
  creates the customer; the rough quote the prototype shows is still local.
- `captureLead` returns a local id synchronously; the list reconciles to server
  ids on the follow-up fetch.
- One prototype `Lead.channel` (four values) is narrower than the server's
  `lead_source` (six) — referral/other render as phone.
