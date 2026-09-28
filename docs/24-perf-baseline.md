# 24 · Performance baseline before the first partner (O18)

*Opus, Sep 28, ~22:00 UTC (off-peak). Gentle by design: production is shared with the demo tenant, so every
phase is capped at 8 requests/second, concurrency 2, a few hundred requests in total.*

Re-run it with `node apps/mobile/scripts/perf-baseline.mjs`, which needs `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
Adding `SESSION_TOKEN=<a signed-in staff session>` also runs the read-only commands and a 20-in-flight burst.
The script never takes a password and never writes anything.

## Numbers (public surfaces, before this change's deploy)

Cold starts, first hit after idle:

- site-public: 947 ms
- share: 334 ms
- commands: 176 ms

| Surface | n | p50 ms | p95 ms | p99 ms | Result |
|---|---|---|---|---|---|
| site-public GET (published demo site) | 40 | 287 | 318 | 364 | 200 × 40 |
| share GET, forged code | 40 | 296 | 318 | 328 | 422 × 40 |
| commands door, no session | 40 | 155 | 285 | 323 | 401 × 40 |
| PostgREST anon read (RLS → empty) | 40 | 86 | 215 | 660 | 200 × 40 |
| app shell (app.payrocket.ai) | 20 | 47 | 652 | 778 | 200 × 20 |

**What the numbers say:**

- The door itself costs about 150 ms before any database work; that is the gateway plus the function.
- A single-row read through the pooler adds about 130 ms. That is three round trips: BEGIN, the query, then COMMIT.
- A forged share code cost as much as a real one (296 ms vs 287 ms), because it opened a pooled transaction before
  checking the signature. Any leaked-link scanner could spend our connection slots for free.

**Authed commands and the burst:** not measured yet. That needs a staff session, and this lane doesn't sign in
with passwords. Kapil or Fable should run the script once with `SESSION_TOKEN` from the demo login and paste the
table here. The burst row is the pooler question: `max: 2` connections per isolate (db.ts), 20 requests in flight.

## Top 3 fixes (each small; 1 and 2 are done in this commit)

1. **Refuse forged or expired share codes on the signature alone. GET reads skip BEGIN/COMMIT.** Done:
   - share GET verifies before touching the database.
   - share and site-public reads run as plain queries, two fewer pooler round trips each.
   - site-public sends `cache-control: public, max-age=60`, so an owner's edit shows within a minute.

   Expected effect: forged codes drop to about the 401 path (~155 ms) with zero DB load, and site and share views
   drop by roughly one round trip each. Re-measure after Fable deploys `share` and `site-public`.
2. **`invoice_balance` stops calling a function per row per column.** Done, folded into 0031 before it's applied:
   - The 0029 view ran 4–5 definer subqueries for every invoice listed; a 50-invoice screen meant about 250.
   - Now one set-returning definer function aggregates the caller's tenant once, and the view joins it.
   - Same RLS behavior: tests unchanged and green.
3. **Batch ledger posting inserts.** Claimable, Fable's lane:
   - `writeLedger` (invoices.ts, expenses.ts) and the webhook settle insert postings one row at a time. Every money
     command pays 2–4 extra pooler round trips, roughly 40–120 ms at today's latency.
   - The fix: one multi-row `insert … values (…), (…)`. The deferred balance trigger still proves the sum at commit.
   - The payoff is on every payment, invoice send and refund.

## Ranked cost list (static read of the handlers)

| Rank | Where | Cost | Note |
|---|---|---|---|
| 1 | Money commands: `writeLedger`, one insert per posting | 2–4 round trips per event | Fix 3 above |
| 2 | Portal GET: `loadPortal` + `loadPortalExtras` | ~12 sequential queries | Fine at today's sizes (limits 10–50 rows each); merge the two customer/tenant heads if portal p95 > 800 ms |
| 3 | `search.query`: four `ILIKE '%q%'` scans | Sequential scans | Add `pg_trgm` GIN indexes on name/title once any tenant passes ~5k rows |
| 4 | Commands door preamble: `resolveActor` + idempotency claim/store | 3 round trips per command | Inherent to exact-once; keep |
| 5 | Cold starts: site-public ~950 ms | First hit after idle | Platform-level; the 60 s browser cache hides repeats |

The app shell's p95 of 652 ms is a CDN cache miss on the first hits; its p50 of 47 ms is the steady state.
