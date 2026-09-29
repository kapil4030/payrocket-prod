// O27: /site/<slug> → the app shell with this business's SEO head injected (see ../site-seo.cjs).
// Any failure falls back to the plain shell — the page must never break because SEO couldn't load.
'use strict';
const fs = require('fs');
const path = require('path');
const { injectSite, validSlug, ORIGIN } = require('../site-seo.cjs');

// Written by deploy-web.sh from the same public values baked into the app bundle.
const { SUPABASE_URL, ANON } = require('./_config.cjs');

async function text(url, init) { const r = await fetch(url, init); if (!r.ok) throw new Error(String(r.status)); return r.text(); }

module.exports = async (req, res) => {
  const slug = String((req.query && req.query.slug) || '').toLowerCase();
  let shell;
  // The shell ships inside the function (vercel.json includeFiles); fetch it only as a fallback.
  try { shell = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8'); } catch {
    try { shell = await text(`${ORIGIN}/index.html`); } catch { res.statusCode = 502; return res.end('temporarily unavailable'); }
  }
  let html = shell;
  let found = true;
  if (validSlug(slug)) {
    try {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/site-public/${slug}`, { headers: ANON ? { apikey: ANON, authorization: `Bearer ${ANON}` } : {} });
      if (r.status === 404) found = false;
      else if (r.ok) { const j = await r.json(); if (j && j.ok && j.site) html = injectSite(shell, j.site); }
    } catch { /* fall back to the plain shell */ }
  } else found = false;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  // Fresh enough that an owner's edit shows within minutes; the CDN absorbs crawler bursts.
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400');
  if (!found) res.setHeader('x-robots-tag', 'noindex');
  res.statusCode = 200; // the SPA renders its own "not found" state
  res.end(html);
};
