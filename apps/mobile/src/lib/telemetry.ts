/** App telemetry (docs/20, HANDOFF O3): crash reports to Sentry and staff
 * screen views to PostHog, sent with plain fetch — no vendor SDK, so every
 * byte is built here and passes `scrubText` first. Both are no-ops until
 * EXPO_PUBLIC_SENTRY_DSN / EXPO_PUBLIC_POSTHOG_KEY are set at build time, and
 * never throw. Customer pages (/s, /p, /site) and signed-out screens send
 * nothing: those people are not our users. Spine events (quote sent, invoice
 * paid, …) are captured server-side in the commands door, not here.
 *
 * `scrubText` must match supabase/functions/_shared/observability.ts —
 * tests/telemetry.test.ts runs both over the same corpus. */

const DSN = process.env.EXPO_PUBLIC_SENTRY_DSN ?? '';
const PH_KEY = process.env.EXPO_PUBLIC_POSTHOG_KEY ?? '';
const PH_HOST = (process.env.EXPO_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com').replace(/\/+$/, '');
const RELEASE = process.env.EXPO_PUBLIC_RELEASE || undefined;

export function scrubText(s: string): string {
  return s
    .replace(/\/(s|p)\/[A-Za-z0-9._-]{8,}/g, '/$1/:code')
    .replace(/(\/functions\/v1\/share\/)[A-Za-z0-9._-]+/g, '$1:code')
    .replace(/(\/storage\/v1\/object\/(?:public|sign|upload\/sign)\/)[^\s?#"']+/g, '$1:object')
    .replace(/([?&](?:code|token|access_token|refresh_token)=)[^&#\s]+/gi, '$1:redacted')
    .replace(/#[^\s]*access_token=[^\s]*/g, '#:redacted')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, ':jwt')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer :redacted')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ':email')
    .replace(/(Key \([^)]*\)=)\([^)]*\)/g, '$1(:value)')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? ':phone' : m));
}

/** "/job/01M3AZ0H83TGRYD58J3PS8FZ0W" → "/job/:id" — routes, never ids or codes. */
export function routePattern(pathname: string): string {
  return pathname
    .split('?')[0]!
    .split('/')
    .map((seg) => (/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(seg) || /^[0-9a-f-]{32,36}$/i.test(seg) || seg.length > 24 ? ':id' : seg))
    .join('/') || '/';
}

export const isPublicPath = (p: string) =>
  p.startsWith('/s/') || p.startsWith('/p/') || p.startsWith('/site/') ||
  p === '/sign-in' || p === '/forgot-password' || p === '/reset-password';

interface Who { actorId: string; tenantId: string; role: string }
let who: Who | null = null;
/** Set on sign-in, cleared on sign-out; nothing is sent without it. */
export function setTelemetryUser(u: Who | null): void { who = u; }

function send(url: string, body: string, headers: Record<string, string>): void {
  try {
    void fetch(url, { method: 'POST', headers, body, keepalive: true }).catch(() => undefined);
  } catch { /* never let telemetry throw */ }
}

function frames(stack: string | undefined) {
  if (!stack) return [];
  const out: { function: string; filename: string; lineno?: number; colno?: number }[] = [];
  for (const line of stack.split('\n').slice(0, 40)) {
    const m = /(?:at )?(?:(.+?)[ @]\(?)?(https?:[^\s)]+?|\/[^\s)]+?):(\d+):(\d+)\)?$/.exec(line.trim());
    if (m) out.push({ function: m[1] || '?', filename: scrubText(m[2]!), lineno: Number(m[3]), colno: Number(m[4]) });
  }
  return out.reverse();
}

/** Build the Sentry envelope (exported for tests); null when no DSN or no signed-in staff. */
export function crashEnvelope(err: unknown, pathname: string, dsn = DSN, u: Who | null = who): { url: string; body: string; auth: string } | null {
  const m = /^(https?):\/\/([^@]+)@([^/]+)\/(\d+)$/.exec(dsn.trim());
  if (!m || !u || isPublicPath(pathname)) return null;
  const e = err instanceof Error ? err : new Error(String(err));
  const eventId = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-f0-9]/gi, '').slice(0, 32).padEnd(32, '0');
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    release: RELEASE,
    environment: 'production',
    // Internal ids + enums only: no email, no name, no IP (Sentry's ingest IP is off in project settings).
    user: { id: u.actorId },
    tags: { tenant: u.tenantId, role: u.role, route: routePattern(pathname) },
    exception: { values: [{ type: e.name || 'Error', value: scrubText(e.message || '').slice(0, 500), stacktrace: { frames: frames(e.stack) } }] },
  };
  const item = JSON.stringify(event);
  return {
    url: `${m[1]}://${m[3]}/api/${m[4]}/envelope/?sentry_key=${m[2]}&sentry_version=7`,
    body: `${JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: 'event', length: new TextEncoder().encode(item).length })}\n${item}\n`,
    auth: `Sentry sentry_version=7, sentry_key=${m[2]}, sentry_client=payrocket-app/1.0`,
  };
}

export function reportCrash(err: unknown, pathname: string): void {
  const env = crashEnvelope(err, pathname);
  // text/plain keeps the POST a "simple request" (no CORS preflight); Sentry parses the envelope regardless.
  if (env) send(env.url, env.body, { 'content-type': 'text/plain;charset=UTF-8' });
}

/** Build a PostHog screen view (exported for tests); null for public paths, no key, or no user. */
export function screenViewBody(pathname: string, key = PH_KEY, u: Who | null = who): string | null {
  if (!key || !u || isPublicPath(pathname)) return null;
  return JSON.stringify({
    api_key: key,
    event: 'screen_viewed',
    distinct_id: u.actorId,
    properties: {
      route: routePattern(pathname), role: u.role, tenant_id: u.tenantId, $groups: { tenant: u.tenantId },
      $lib: 'payrocket-app', $geoip_disable: true, $process_person_profile: false,
      // No $current_url / $referrer / page title: a URL can be a bearer key (docs/20).
    },
  });
}

export function trackScreen(pathname: string): void {
  const body = screenViewBody(pathname);
  if (body) send(`${PH_HOST}/capture/`, body, { 'content-type': 'text/plain;charset=UTF-8' });
}

/** Browser-level crash hooks (render errors come through the root ErrorBoundary). */
export function installCrashHandlers(getPath: () => string): void {
  if (typeof window === 'undefined' || !DSN) return;
  window.addEventListener('error', (ev) => reportCrash(ev.error ?? ev.message, getPath()));
  window.addEventListener('unhandledrejection', (ev) => reportCrash(ev.reason, getPath()));
}
