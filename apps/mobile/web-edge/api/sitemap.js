// O27: /sitemap.xml — every published business site (site-public's /sitemap list).
'use strict';
const { sitemapXml } = require('../site-seo.cjs');
// Written by deploy-web.sh from the same public values baked into the app bundle.
const { SUPABASE_URL, ANON } = require('./_config.cjs');

module.exports = async (_req, res) => {
  let sites = [];
  try {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/site-public/sitemap`, { headers: ANON ? { apikey: ANON, authorization: `Bearer ${ANON}` } : {} });
    const j = r.ok ? await r.json() : null;
    if (j && j.ok && Array.isArray(j.sites)) sites = j.sites;
  } catch { /* an empty sitemap beats a 500 */ }
  res.setHeader('content-type', 'application/xml; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=3600');
  res.end(sitemapXml(sites));
};
