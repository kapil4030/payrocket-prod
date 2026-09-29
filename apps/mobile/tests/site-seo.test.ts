// O27: every business site gets its own crawlable head. Pure helpers in web-edge/site-seo.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const seo = require('../web-edge/site-seo.cjs') as {
  validSlug: (s: string) => boolean;
  injectSite: (html: string, site: Record<string, unknown>) => string;
  sitemapXml: (s: { slug: string; updatedAt?: string | null }[]) => string;
  describe: (site: Record<string, unknown>) => string;
};

const SHELL = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>Payrocket</title></head>
<body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script src="/_expo/x.js" defer></script></body></html>`;
const SITE = {
  slug: 'summit-heating', businessName: 'Summit Heating & Air', tagline: 'Licensed & insured · upfront pricing',
  about: 'Family-owned since 1998.', phone: '(425) 555-0100', serviceArea: 'Bellevue, WA', services: ['HVAC', 'Plumbing'],
  brandColor: '#16213A', reviews: [{ name: 'Linda H.', stars: 5, text: 'Fast and fair.', city: 'Bellevue' }, { name: 'Marcus', stars: 4, text: 'Clean install.' }],
  license: 'WA Lic. SUMMIHA812KQ',
};

test('a business page gets its own title, description, canonical, OG/Twitter cards and LocalBusiness JSON-LD', () => {
  const html = seo.injectSite(SHELL, SITE);
  assert.match(html, /<title>Summit Heating &amp; Air · Bellevue, WA<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/app\.payrocket\.ai\/site\/summit-heating" \/>/);
  assert.match(html, /<meta property="og:title" content="Summit Heating &amp; Air · Bellevue, WA" \/>/);
  assert.match(html, /<meta name="description" content="Licensed &amp; insured · upfront pricing\. Serving Bellevue, WA\. Call \(425\) 555-0100/);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]);
  assert.equal(ld['@type'], 'LocalBusiness');
  assert.equal(ld.telephone, '(425) 555-0100');
  assert.deepEqual(ld.aggregateRating, { '@type': 'AggregateRating', ratingValue: 4.5, reviewCount: 2, bestRating: 5, worstRating: 1 });
  // crawler-readable content, and the app still boots exactly as before
  assert.match(html, /<noscript>[\s\S]*<h1>Summit Heating &amp; Air<\/h1>[\s\S]*<li>HVAC<\/li>[\s\S]*WA Lic\. SUMMIHA812KQ[\s\S]*<\/noscript>/);
  assert.match(html, /<div id="root"><\/div><script src="\/_expo\/x\.js" defer><\/script>/);
});

test('owner-entered text can never break out of the page (XSS)', () => {
  const html = seo.injectSite(SHELL, { ...SITE, businessName: '</title><script>alert(1)</script>', about: '</script><img src=x onerror=alert(1)>',
    reviews: [{ name: '"><svg onload=alert(1)>', stars: 5, text: '</noscript><script>x()</script>' }] });
  assert.doesNotMatch(html, /<script>alert|<img src=x|<svg onload|<\/noscript><script>/);
  const ld = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)![1];
  assert.doesNotMatch(ld, /<\//, 'JSON-LD cannot close its own script tag');
});

test('descriptions stay under 160 chars; a shell of an unexpected shape is returned untouched', () => {
  assert.ok(seo.describe({ ...SITE, tagline: 'x'.repeat(500) }).length <= 160);
  assert.equal(seo.injectSite('<html><body>odd</body></html>', SITE), '<html><body>odd</body></html>');
});

test('slugs and sitemap', () => {
  assert.ok(seo.validSlug('summit-heating'));
  for (const bad of ['', 'UPPER', '../etc', 'a b', '-lead', 'x'.repeat(70)]) assert.ok(!seo.validSlug(bad), bad);
  const xml = seo.sitemapXml([{ slug: 'summit-heating', updatedAt: '2026-09-29T10:00:00Z' }, { slug: '../bad' }]);
  assert.match(xml, /<loc>https:\/\/app\.payrocket\.ai\/site\/summit-heating<\/loc><lastmod>2026-09-29<\/lastmod>/);
  assert.doesNotMatch(xml, /bad/);
});

test('the Vercel functions degrade to the plain shell (never a broken page) and never hard-code keys', () => {
  const src = readFileSync(new URL('../web-edge/api/site.js', import.meta.url), 'utf8');
  assert.match(src, /fall back to the plain shell/);
  assert.doesNotMatch(src + readFileSync(new URL('../web-edge/api/sitemap.js', import.meta.url), 'utf8'), /eyJ[A-Za-z0-9_-]{10,}/);
});
