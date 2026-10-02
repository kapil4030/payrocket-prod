// "Explore the demo shop" (Kapil, Oct 2): one tap on /sign-in signs a visitor into the shared demo business
// (Summit Heating & Air (demo), reseeded every Monday). The demo password lives ONLY in this function's server env
// (Vercel project env DEMO_LOGIN_EMAIL / DEMO_LOGIN_PASSWORD) — never in the app bundle. Off (404) when unset.
// The demo login can't publish the website, invite people, change settings or send real texts — the commands
// door and the messaging rail refuse those for the demo tenant (docs/29).
'use strict';
const { SUPABASE_URL, ANON } = require('./_config.cjs');

const hits = new Map(); // best-effort per-IP throttle (per warm instance): 10 demo sign-ins / 10 min
function throttled(ip) {
  const now = Date.now();
  const h = (hits.get(ip) || []).filter((t) => now - t < 600_000);
  h.push(now);
  hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.length > 10;
}

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  const email = process.env.DEMO_LOGIN_EMAIL;
  const password = process.env.DEMO_LOGIN_PASSWORD;
  if (!email || !password) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'demo is not available' })); }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'POST only' })); }
  const ip = String(req.headers['x-real-ip'] || req.headers['x-vercel-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (throttled(ip)) { res.statusCode = 429; return res.end(JSON.stringify({ error: 'too many demo sign-ins — try again in a few minutes' })); }
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: ANON },
      body: JSON.stringify({ email, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) { res.statusCode = 503; return res.end(JSON.stringify({ error: 'the demo is resting — try again shortly' })); }
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in }));
  } catch {
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'the demo is resting — try again shortly' }));
  }
};
