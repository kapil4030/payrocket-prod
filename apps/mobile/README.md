# apps/mobile — the Field OS app (web · iOS · Android)

One Expo Router codebase. Thin by rule (CLAUDE.md): reads the database views
through PostgREST + RLS (migration 0004 scopes every row to the signed-in
user's tenant), writes ONLY through the typed command client
(`@field-os/client`, typed by the server's own contract map), no money math
(`src/lib/money.ts` formats and parses; totals always come from the server),
no policy logic (the Assistant tab renders proposals; `packages/agent`
decides).

## Screens (operations spine, Sep-1 scope)

Sign-in (Supabase password grant; dev-JWT path for local) → tabs:
**Home** (lead-inbox pulse) · **Leads** (live inbox: capture/convert/archive)
· **Jobs** (board from `job_with_assignees`; detail advances the status
machine — the server enforces lead-only close — clocks assignees, assigns,
reschedules, drafts the invoice) · **Customers** (search, add, history,
line-item quote builder) · **Money** (invoices by state; send puts it on the
books, void reverses) · **More** (AI Assistant proposal queue with rationale +
approve/dismiss, crew rules for the owner, sign out).

## Run it

```bash
npm ci                                  # repo root
cd apps/mobile
npx expo start --web                    # web dev
npx expo start                          # iOS/Android via Expo Go / dev client
npm run export:web                      # static web build → dist/
```

Point it at a stack with `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY`
(defaults: local `supabase start`). Sign in with a Supabase auth user linked
to an `app_user` (docs/10-backend-bridge.md), or paste a dev JWT.

## Ship it

- **Web**: `npm run export:web` → host `dist/` anywhere static (needs a domain).
- **iOS/Android**: `eas build --profile preview|production` (eas.json). Fill
  the env placeholders per environment first. Needs Kapil's Apple Developer +
  Google Play accounts, signing, and store listings — see the launch-pending
  list.

## Tests

`npm run test -w apps/mobile` — SessionStore against a mock backend (auth wire
format, me.get round-trip, persistence, refresh, honest failures) and the
money helpers. Included in root `npm run check`.

Browser smoke: `npm run export:web && npm run smoke` — Playwright drives the
static web build against a mock backend speaking the production protocols
(sign-in incl. bad password, live leads capture/convert, job advance, invoice
send, proposal approve). Not part of `check` (needs the export + a browser);
run it before shipping app changes.
