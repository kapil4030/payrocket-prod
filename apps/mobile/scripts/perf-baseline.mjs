#!/usr/bin/env node
// O18 — production performance baseline, deliberately GENTLE (production is
// shared with the demo tenant): every phase is capped at ~8 requests/second
// and the whole run sends a few hundred requests. Plain fetch, no deps.
//
//   node apps/mobile/scripts/perf-baseline.mjs                # public surfaces only
//   SESSION_TOKEN=<a signed-in staff JWT> node …/perf-baseline.mjs   # + read-only commands
//
// SESSION_TOKEN is a person's own session (copy it from the signed-in web app's
// storage, e.g. the demo login) — this script never takes a password. Only
// READ commands are called; nothing is created, sent or texted.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (public values; same as the web build),
// SITE_SLUG (default payrocket-demo), OUT (default: print markdown).

const URL_ = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
const ANON = process.env.SUPABASE_ANON_KEY ?? '';
const TOKEN = process.env.SESSION_TOKEN ?? '';
const SLUG = process.env.SITE_SLUG ?? 'payrocket-demo';
if (!URL_ || !ANON) { console.error('set SUPABASE_URL and SUPABASE_ANON_KEY'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN; };

/** Run `n` requests at `concurrency`, never faster than `maxRps` overall. */
async function phase(name, n, concurrency, maxRps, fn) {
  const times = []; const statuses = {}; let next = 0;
  const gap = 1000 / maxRps; let lastStart = 0;
  const t0 = Date.now();
  async function worker() {
    while (next < n) {
      next++;
      const wait = Math.max(0, lastStart + gap - Date.now()); lastStart = Date.now() + wait; if (wait) await sleep(wait);
      const s = performance.now();
      let status = 'ERR';
      try { const r = await fn(); status = String(r.status); await r.arrayBuffer(); } catch { /* network error counted as ERR */ }
      times.push(performance.now() - s);
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { name, n, concurrency, secs: (Date.now() - t0) / 1000, p50: pct(times, 50), p95: pct(times, 95), p99: pct(times, 99), max: Math.max(...times), statuses };
}

const H = { apikey: ANON, authorization: `Bearer ${ANON}` };
const cmd = (name, input = {}) => () => fetch(`${URL_}/functions/v1/commands/${name}`, {
  method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${TOKEN || ANON}`, 'content-type': 'application/json' }, body: JSON.stringify(input),
});

const results = [];
// Warm-up (cold starts excluded from the numbers, reported separately).
const cold = {};
for (const [k, f] of Object.entries({
  'site-public': () => fetch(`${URL_}/functions/v1/site-public/${SLUG}`, { headers: H }),
  share: () => fetch(`${URL_}/functions/v1/share/not-a-real-code`, { headers: { ...H, accept: 'application/json' } }),
  commands: cmd('metrics.pulse'),
})) { const s = performance.now(); try { await (await f()).arrayBuffer(); } catch {} cold[k] = Math.round(performance.now() - s); }

results.push(await phase('site-public GET (published site)', 40, 2, 8, () => fetch(`${URL_}/functions/v1/site-public/${SLUG}`, { headers: H })));
results.push(await phase('share GET, invalid code (verify + refuse)', 40, 2, 8, () => fetch(`${URL_}/functions/v1/share/not-a-real-code`, { headers: { ...H, accept: 'application/json' } })));
results.push(await phase('commands door, no session (auth refusal)', 40, 2, 8, cmd('metrics.pulse')));
results.push(await phase('PostgREST anon read (RLS → empty)', 40, 2, 8, () => fetch(`${URL_}/rest/v1/job?select=id&limit=1`, { headers: H })));
results.push(await phase('app shell (app.payrocket.ai)', 20, 2, 8, () => fetch('https://app.payrocket.ai/')));

if (TOKEN) {
  const auth = { apikey: ANON, authorization: `Bearer ${TOKEN}` };
  for (const [name, input] of [
    ['metrics.pulse', {}], ['search.query', { q: 'fur' }], ['payout.availability', {}], ['message.list', {}], ['plan.list', {}],
  ]) results.push(await phase(`command ${name}`, 30, 2, 6, cmd(name, input)));
  results.push(await phase('PostgREST job list (RLS, 50 rows)', 30, 2, 6, () => fetch(`${URL_}/rest/v1/job_with_assignees?select=*&order=start_at.desc&limit=50`, { headers: auth })));
  results.push(await phase('PostgREST invoice_balance (definer fns per row)', 30, 2, 6, () => fetch(`${URL_}/rest/v1/invoice_balance?select=*&limit=50`, { headers: auth })));
  // Burst: the pooler question — 20 in flight at once, twice.
  results.push(await phase('BURST commands metrics.pulse ×20 in flight', 40, 20, 40, cmd('metrics.pulse')));
}

const fmt = (x) => (Number.isFinite(x) ? Math.round(x) : '—');
const lines = [
  `Run ${new Date().toISOString()} · cold starts (ms): ${Object.entries(cold).map(([k, v]) => `${k} ${v}`).join(', ')}`,
  '',
  '| Surface | n | conc | p50 ms | p95 ms | p99 ms | max ms | statuses |',
  '|---|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.name} | ${r.n} | ${r.concurrency} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.p99)} | ${fmt(r.max)} | ${Object.entries(r.statuses).map(([k, v]) => `${k}×${v}`).join(' ')} |`),
];
console.log(lines.join('\n'));
