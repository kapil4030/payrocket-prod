# apps/mobile — the Payrocket app (web · iOS · Android)

One Expo Router codebase. Thin by rule (CLAUDE.md): reads the database views
through PostgREST + RLS (migration 0004 scopes every row to the signed-in
user's tenant), writes ONLY through the typed command client
(`@field-os/client`, typed by the server's own contract map), no money math
(`src/lib/money.ts` formats and parses; totals always come from the server),
no policy logic (the Assistant tab renders proposals; `packages/agent`
decides).

## Screens (operations spine, Sep-1 scope)

Sign-in (password grant, self-serve business signup, join-by-invite-code,
dev-JWT path for local) → tabs:
**Home** (lead-inbox pulse + detector flags; technicians get **My Day**) ·
**Leads** (live inbox: capture/convert/archive) · **Jobs** (day-grouped board;
**Plan my week** fetches the server's cluster-first proposal and applies it;
job detail advances the status machine — server enforces lead-only close —
clocks assignees, assigns, reschedules, drafts the invoice) · **Customers**
(search, add, edit details, history, line-item quote builder) · **Money**
(ledger balances header + invoices by state; customer share links; send puts
it on the books) · **More** (AI Assistant queue with rationale +
approve/dismiss, Team & crews with invite codes, activity trail, crew rules,
sign out). Quotes: edit drafts in place; share links let the customer approve
from their phone, and the share page prints to PDF.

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
