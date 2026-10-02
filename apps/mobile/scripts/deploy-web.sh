#!/usr/bin/env bash
# Build + deploy the web app to app.payrocket.ai (Vercel project payrocket-app).
# One command so env, hosting headers and the Pro-team deploy trap are never forgotten:
#   - EXPO_PUBLIC_* come from the repo-root .env.local (share links MUST be app.payrocket.ai/s/)
#   - `--clear`: Metro's cache ignores env changes (a stale bundle once shipped 127.0.0.1)
#   - dist/vercel.json carries SPA rewrites + security headers (anti-framing, nosniff, noindex /s /p)
#   - deploy from a scratch dir OUTSIDE git (Pro team rejects Claude-authored commit meta)
# Usage: apps/mobile/scripts/deploy-web.sh [--no-deploy]
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(cd ../.. && pwd)"
ENVF="${ENV_FILE:-$ROOT/.env.local}"
env_get() { grep "^$1=" "$ENVF" | cut -d= -f2- | tr -d '"'; }
export EXPO_PUBLIC_SUPABASE_URL="$(env_get SUPABASE_URL)"
export EXPO_PUBLIC_SUPABASE_ANON_KEY="$(env_get SUPABASE_ANON_KEY)"
export EXPO_PUBLIC_SHARE_BASE_URL="https://app.payrocket.ai/s/"
# Optional: Cloudflare Turnstile on /site forms (public key; the secret lives in Supabase as TURNSTILE_SECRET_KEY).
export EXPO_PUBLIC_TURNSTILE_SITE_KEY="$(env_get TURNSTILE_SITE_KEY || true)"
# Optional telemetry (docs/20): public ingest keys only — both are no-ops when unset.
export EXPO_PUBLIC_SENTRY_DSN="$(env_get SENTRY_DSN_APP || true)"
export EXPO_PUBLIC_POSTHOG_KEY="$(env_get POSTHOG_KEY || true)"
export EXPO_PUBLIC_POSTHOG_HOST="$(env_get POSTHOG_HOST || true)"
export EXPO_PUBLIC_RELEASE="app@$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
[ -n "$EXPO_PUBLIC_SUPABASE_URL" ] && [ -n "$EXPO_PUBLIC_SUPABASE_ANON_KEY" ] || { echo "missing SUPABASE_URL/ANON_KEY in .env.local"; exit 1; }

rm -rf dist
npx expo export --platform web --clear >/tmp/expo-export.log 2>&1 || { tail -30 /tmp/expo-export.log; exit 1; }
BUNDLE=$(ls dist/_expo/static/js/web/*.js | head -1)
grep -q "${EXPO_PUBLIC_SUPABASE_URL#https://}" "$BUNDLE" || { echo "bundle lacks the Supabase URL — stale build?"; exit 1; }
grep -q "app.payrocket.ai/s/" "$BUNDLE" || { echo "bundle lacks the branded share base"; exit 1; }

# Universal/app links (native apps, S14 + O15): serve the two .well-known files so iOS and Android open
# texted /s and /p links (and invite/reset links) in the installed app; the web stays the fallback. The
# templates in wellknown/ are the source of truth; the real IDs are substituted at deploy time from the root
# .env.local (APPLE_TEAM_ID, ANDROID_CERT_SHA256) once the store accounts exist. Until then the files keep
# their placeholders — valid JSON that simply matches no installed app.
mkdir -p dist/.well-known
cp wellknown/apple-app-site-association wellknown/assetlinks.json dist/.well-known/
TEAM_ID="$(env_get APPLE_TEAM_ID || true)"
ANDROID_SHA="$(env_get ANDROID_CERT_SHA256 || true)"
[ -n "$TEAM_ID" ] && sed -i.bak "s/APPLE_TEAM_ID/$TEAM_ID/g" dist/.well-known/apple-app-site-association
[ -n "$ANDROID_SHA" ] && sed -i.bak "s/ANDROID_SIGNING_CERT_SHA256/$ANDROID_SHA/g" dist/.well-known/assetlinks.json
rm -f dist/.well-known/*.bak
if grep -q "APPLE_TEAM_ID" dist/.well-known/apple-app-site-association; then
  echo "note: .well-known still has placeholder IDs (fine until the store accounts exist)"
fi


cat > dist/robots.txt <<'R'
User-agent: *
Disallow: /s/
Disallow: /p/
Disallow: /
Allow: /site/
Sitemap: https://app.payrocket.ai/sitemap.xml
R

# O27 tenant-site SEO: /site/<slug> is served by a tiny function that injects that business's title,
# description, canonical, OG/Twitter cards, LocalBusiness JSON-LD and a crawler-readable <noscript>
# into the same app shell (web-edge/). /sitemap.xml lists every published business site.
mkdir -p dist/api
cp web-edge/site-seo.cjs dist/site-seo.cjs
cp web-edge/api/site.js web-edge/api/sitemap.js web-edge/api/demo-login.js dist/api/
printf "module.exports = { SUPABASE_URL: %s, ANON: %s };\n" \
  "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$EXPO_PUBLIC_SUPABASE_URL")" \
  "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$EXPO_PUBLIC_SUPABASE_ANON_KEY")" > dist/api/_config.cjs
# r5 M1: a script-restricting CSP. Shipped Report-Only first (violations show in the console, nothing breaks);
# switch the header name to Content-Security-Policy once a release runs clean. Origins come from this build's env.
export CSP_CONNECT="$EXPO_PUBLIC_SUPABASE_URL ${EXPO_PUBLIC_POSTHOG_HOST:-https://us.i.posthog.com} https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://api.stripe.com https://challenges.cloudflare.com"
export CSP_IMG="$EXPO_PUBLIC_SUPABASE_URL"
node -e '
const csp = [
  "default-src '\''self'\''",
  "script-src '\''self'\'' https://js.stripe.com https://challenges.cloudflare.com",
  "style-src '\''self'\'' '\''unsafe-inline'\''",
  "img-src '\''self'\'' data: blob: " + process.env.CSP_IMG,
  "font-src '\''self'\'' data:",
  "connect-src '\''self'\'' " + process.env.CSP_CONNECT,
  "frame-src https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com",
  "worker-src '\''self'\'' blob:",
  "object-src '\''none'\''", "base-uri '\''none'\''", "form-action '\''self'\''", "frame-ancestors '\''none'\''",
].join("; ");
const sec = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors '\''none'\''; base-uri '\''none'\''; object-src '\''none'\''" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self), payment=(self)" },
  { key: "Content-Security-Policy-Report-Only", value: csp },
];
const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }, { key: "Referrer-Policy", value: "no-referrer" }];
require("fs").writeFileSync("dist/vercel.json", JSON.stringify({
  functions: { "api/site.js": { includeFiles: "index.html" } },
  rewrites: [
    { source: "/site/:slug", destination: "/api/site?slug=:slug" },
    { source: "/sitemap.xml", destination: "/api/sitemap" },
    { source: "/:path*", destination: "/index.html" },
  ],
  headers: [
    { source: "/(.*)", headers: sec },
    { source: "/s/(.*)", headers: noindex },
    { source: "/p/(.*)", headers: noindex },
    // Apple requires the extensionless AASA file to be served as JSON.
    { source: "/.well-known/apple-app-site-association", headers: [{ key: "Content-Type", value: "application/json" }] },
  ],
}, null, 2));'

[ "${1:-}" = "--no-deploy" ] && { echo "built dist/ (not deployed)"; exit 0; }
STAGE="$(mktemp -d /tmp/payrocket-app-XXXX)"
cp -R dist/. "$STAGE/"
mkdir -p "$STAGE/.vercel"
echo '{"projectId":"prj_CEeaYPKb9kLxWvpjAhEFMWceEA7w","orgId":"team_HvBreTqM0SMx5IKPiezVV9c6","projectName":"payrocket-app"}' > "$STAGE/.vercel/project.json"
# PREVIEW=1: deploy a preview (not the live domain) to check risky changes first; prints its URL.
PROD_FLAG="--prod"; [ "${PREVIEW:-}" = "1" ] && PROD_FLAG=""
# token via env, never argv (r5 L7: argv is visible to every process on the machine)
(cd "$STAGE" && VERCEL_TOKEN="$(env_get VERCEL_TOKEN)" npx -y vercel@latest deploy $PROD_FLAG --yes 2>&1 | grep -E 'Production|Preview|https://|Error|error' | grep -v -i token)
echo "deployed from $STAGE"
