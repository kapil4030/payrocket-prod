// O27 — tenant-site SEO for app.payrocket.ai/site/<slug>. The app is a single-page Expo web build, so a
// crawler (or a link unfurler in iMessage/Slack/Facebook) sees one generic "Payrocket" shell for every
// business. The Vercel functions in ./api use these pure helpers to serve each business's page with its
// own <title>, description, canonical URL, Open Graph/Twitter cards, LocalBusiness JSON-LD and a
// crawler-readable <noscript> summary — then the same JS app boots as before. Pure + tested
// (apps/mobile/tests/site-seo.test.ts); the functions only do I/O.
'use strict';

const ORIGIN = 'https://app.payrocket.ai';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** JSON inside <script> must not be able to close the tag. */
const jsonLd = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

/** A slug we will ever render: same shape tenant slugs take at signup. */
function validSlug(slug) { return typeof slug === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug); }

function describe(site) {
  const services = (site.services ?? []).filter(Boolean);
  const bits = [site.tagline, site.about].map((x) => clip(x, 400)).filter(Boolean);
  const lead = bits[0] || `${site.businessName}${services.length ? ` — ${services.slice(0, 3).join(', ')}` : ''}`;
  const area = site.serviceArea ? ` Serving ${site.serviceArea}.` : '';
  const call = site.phone ? ` Call ${site.phone} or request service online.` : ' Request service online.';
  return clip(`${lead}.${area}${call}`.replace(/\.\./g, '.'), 160);
}

function avgRating(reviews) {
  const rs = (reviews ?? []).filter((r) => Number.isInteger(r?.stars) && r.stars >= 1 && r.stars <= 5);
  if (rs.length === 0) return null;
  return { ratingValue: Math.round((rs.reduce((s, r) => s + r.stars, 0) / rs.length) * 10) / 10, reviewCount: rs.length };
}

/** Everything that goes in <head> for one business, plus its <title>. */
function siteHead(site) {
  const url = `${ORIGIN}/site/${site.slug}`;
  const title = clip(`${site.businessName}${site.serviceArea ? ` · ${site.serviceArea}` : ''}`, 70);
  const description = describe(site);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: site.businessName,
    url,
    description,
    ...(site.phone ? { telephone: site.phone } : {}),
    ...(site.serviceArea ? { areaServed: site.serviceArea } : {}),
    ...((site.services ?? []).length ? { knowsAbout: site.services } : {}),
  };
  const rating = avgRating(site.reviews);
  if (rating) ld.aggregateRating = { '@type': 'AggregateRating', ...rating, bestRating: 5, worstRating: 1 };
  const tags = [
    `<meta name="description" content="${esc(description)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(site.businessName)}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    `<meta name="theme-color" content="${esc(/^#[0-9a-fA-F]{6}$/.test(site.brandColor ?? '') ? site.brandColor : '#0F2B46')}" />`,
    `<script type="application/ld+json">${jsonLd(ld)}</script>`,
  ];
  return { title, head: tags.join('\n    ') };
}

/** Crawler-readable summary for engines that don't run JavaScript. */
function siteNoscript(site) {
  const services = (site.services ?? []).map((s) => `<li>${esc(s)}</li>`).join('');
  const reviews = (site.reviews ?? []).slice(0, 5)
    .map((r) => `<blockquote>${esc(r.text)} — ${esc(r.name)}${r.city ? `, ${esc(r.city)}` : ''} (${esc(r.stars)}/5)</blockquote>`).join('');
  return [
    `<h1>${esc(site.businessName)}</h1>`,
    site.tagline ? `<p>${esc(site.tagline)}</p>` : '',
    site.about ? `<p>${esc(clip(site.about, 1200))}</p>` : '',
    services ? `<h2>Services</h2><ul>${services}</ul>` : '',
    site.serviceArea ? `<p>Service area: ${esc(site.serviceArea)}</p>` : '',
    site.phone ? `<p>Call <a href="tel:${esc(site.phone.replace(/[^+\d]/g, ''))}">${esc(site.phone)}</a></p>` : '',
    reviews ? `<h2>Reviews</h2>${reviews}` : '',
    site.license ? `<p>${esc(site.license)}</p>` : '',
  ].filter(Boolean).join('\n      ');
}

/** Put one business's head + noscript into the app shell. Leaves the shell untouched if it isn't the shape we expect. */
function injectSite(indexHtml, site) {
  if (!/<title>[^<]*<\/title>/.test(indexHtml) || !/<noscript>[\s\S]*?<\/noscript>/.test(indexHtml)) return indexHtml;
  const { title, head } = siteHead(site);
  return indexHtml
    // function replacers: tenant text containing `$'`, `$&` or `` $` `` must be inserted literally, never
    // expanded as a replacement pattern (security review r5, L2)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>\n    ${head}`)
    .replace(/<noscript>[\s\S]*?<\/noscript>/, () => `<noscript>\n      ${siteNoscript(site)}\n    </noscript>`);
}

/** sitemap.xml for every published business site. */
function sitemapXml(sites) {
  const urls = sites.filter((s) => validSlug(s.slug)).map((s) =>
    `  <url><loc>${ORIGIN}/site/${s.slug}</loc>${s.updatedAt ? `<lastmod>${esc(String(s.updatedAt).slice(0, 10))}</lastmod>` : ''}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

module.exports = { ORIGIN, validSlug, siteHead, siteNoscript, injectSite, sitemapXml, describe };
