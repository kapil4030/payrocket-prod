// Observability for the Edge Functions (docs/20, docs/19 #21 / HANDOFF O3):
// error tracking (Sentry, raw envelope API) and product analytics (PostHog
// capture API) with NO vendor SDK, so every byte that leaves is built here and
// passes the scrubbers below. Both are no-ops until their key is configured
// (SENTRY_DSN, POSTHOG_KEY), never throw, and give up after a short timeout:
// telemetry must never fail or slow a customer's request.
//
// The hard rule (docs/20): share/portal/invite/reset URLs are bearer keys and
// customer data never leaves. Analytics carry ULIDs, enums and cents only —
// enforced by a per-event property allowlist, not by convention.

export interface ObsEnv {
  sentryDsn?: string;
  posthogKey?: string;
  posthogHost?: string;
  environment: string;
  release?: string;
}

export function obsFromEnv(get: (k: string) => string | undefined): ObsEnv {
  return {
    sentryDsn: get('SENTRY_DSN') || undefined,
    posthogKey: get('POSTHOG_KEY') || undefined,
    posthogHost: (get('POSTHOG_HOST') || 'https://us.i.posthog.com').replace(/\/+$/, ''),
    environment: get('FIELD_OS_ENV') || (get('FIELD_OS_RAILS') === 'live' ? 'production' : 'prod-mock-rails'),
    release: get('FIELD_OS_RELEASE') || undefined,
  };
}

// ------------------------------------------------------------------ scrubbing

/** Remove bearer keys and personal data from any free text (messages, URLs, stacks). */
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
    // Postgres detail: Key (phone)=(+15125550100) already exists → keep the column, drop the value.
    .replace(/(Key \([^)]*\)=)\([^)]*\)/g, '$1(:value)')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? ':phone' : m));
}

/** Last 4 digits only — for the rare log line that must identify a number. */
export const last4 = (phone: string | null | undefined): string =>
  phone ? `…${phone.replace(/\D/g, '').slice(-4)}` : '?';

export interface SafeError { type: string; message: string; code?: string; constraint?: string; table?: string; stack?: string }

/** An error reduced to what is safe to log or send: Postgres errors keep their
 * SQLSTATE + constraint/table names and lose detail/where/parameters (which
 * carry row values). */
export function safeError(e: unknown): SafeError {
  if (e instanceof Error || (e && typeof e === 'object')) {
    const x = e as Record<string, unknown>;
    const out: SafeError = {
      type: (e instanceof Error ? e.constructor?.name || e.name : 'Object') || 'Error',
      message: scrubText(String(x.message ?? 'error')).slice(0, 500),
    };
    if (typeof x.code === 'string') out.code = x.code;
    if (typeof x.constraint === 'string') out.constraint = x.constraint;
    if (typeof x.constraint_name === 'string') out.constraint = x.constraint_name;
    if (typeof x.table === 'string') out.table = x.table;
    if (typeof x.table_name === 'string') out.table = x.table_name;
    if (typeof x.stack === 'string') out.stack = scrubText(x.stack).slice(0, 4000);
    return out;
  }
  return { type: typeof e, message: scrubText(String(e)).slice(0, 500) };
}

/** console.error replacement for catch-alls: never prints row values. */
export function logFailure(label: string, e: unknown): void {
  const s = safeError(e);
  console.error(label, JSON.stringify({ type: s.type, message: s.message, code: s.code, constraint: s.constraint, table: s.table }));
}

// ------------------------------------------------------------------ transport

type FetchLike = typeof fetch;
const TIMEOUT_MS = 1500;

async function post(fetchImpl: FetchLike, url: string, body: string, headers: Record<string, string>): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { method: 'POST', headers, body, signal: ctl.signal });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

// ------------------------------------------------------------------ Sentry

interface Dsn { key: string; host: string; project: string; protocol: string }
export function parseDsn(dsn: string): Dsn | null {
  const m = /^(https?):\/\/([^@]+)@([^/]+)\/(\d+)$/.exec(dsn.trim());
  return m ? { protocol: m[1], key: m[2], host: m[3], project: m[4] } : null;
}

function frames(stack: string | undefined): { function: string; filename: string; lineno?: number; colno?: number; in_app: boolean }[] {
  if (!stack) return [];
  const out = [];
  for (const line of stack.split('\n').slice(1, 40)) {
    const m = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line.trim());
    if (!m) continue;
    const filename = m[2];
    out.push({ function: m[1] ?? '?', filename, lineno: Number(m[3]), colno: Number(m[4]), in_app: !/node_modules|deno\.land|esm\.sh|npm:/.test(filename) });
  }
  return out.reverse(); // Sentry wants oldest call first
}

/** Build the Sentry envelope for one exception (exported for tests). */
export function sentryEnvelope(env: ObsEnv, e: unknown, tags: Record<string, string>, nowMs = Date.now()): { url: string; body: string; auth: string } | null {
  const dsn = env.sentryDsn ? parseDsn(env.sentryDsn) : null;
  if (!dsn) return null;
  const s = safeError(e);
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const safeTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) safeTags[k] = scrubText(String(v)).slice(0, 200);
  const event = {
    event_id: eventId,
    timestamp: nowMs / 1000,
    platform: 'javascript',
    level: 'error',
    environment: env.environment,
    release: env.release,
    server_name: 'supabase-edge',
    tags: { ...safeTags, ...(s.code ? { pg_code: s.code } : {}), ...(s.constraint ? { constraint: s.constraint } : {}) },
    exception: { values: [{ type: s.type, value: s.message, stacktrace: { frames: frames(s.stack) } }] },
    // No request, no user, no extra: nothing here can carry a body, header, or URL.
  };
  const header = JSON.stringify({ event_id: eventId, sent_at: new Date(nowMs).toISOString(), dsn: env.sentryDsn });
  const item = JSON.stringify(event);
  return {
    url: `${dsn.protocol}://${dsn.host}/api/${dsn.project}/envelope/`,
    body: `${header}\n${JSON.stringify({ type: 'event', length: new TextEncoder().encode(item).length })}\n${item}\n`,
    auth: `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=payrocket-fn/1.0`,
  };
}

export async function captureException(env: ObsEnv, e: unknown, tags: Record<string, string> = {}, fetchImpl: FetchLike = fetch): Promise<boolean> {
  try {
    const env_ = sentryEnvelope(env, e, tags);
    if (!env_) return false;
    return await post(fetchImpl, env_.url, env_.body, { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': env_.auth });
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ PostHog

/** The spine events and the ONLY properties each may carry (docs/20). */
export const SPINE_EVENTS = {
  signup_completed: ['trades_count'],
  customer_created: ['source'],
  customers_imported: ['count'],
  quote_sent: ['total_cents', 'has_deposit'],
  quote_approved: ['total_cents', 'via'],
  job_scheduled: [],
  job_completed: ['by_role'],
  invoice_sent: ['amount_cents'],
  invoice_paid: ['amount_cents', 'method'],
  invoice_part_paid: ['amount_cents', 'method'],
  invoice_refunded: ['amount_cents'],
  payout_requested: ['amount_cents'],
  agent_action: ['policy', 'trust_level', 'outcome'],
  search_used: ['result_count'],
} as const satisfies Record<string, readonly string[]>;
export type SpineEvent = keyof typeof SPINE_EVENTS;

const ULID_OR_UUID = /^[0-9A-HJKMNP-TV-Z]{26}$|^[0-9a-f-]{32,36}$/i;

/** Build the PostHog capture body (exported for tests). Anything off-list is dropped;
 * strings must be short enums; numbers must be finite. */
export function posthogBody(env: ObsEnv, event: SpineEvent, distinctId: string, tenantId: string, props: Record<string, unknown>, nowMs = Date.now()): string | null {
  if (!env.posthogKey || !(event in SPINE_EVENTS)) return null;
  if (!ULID_OR_UUID.test(distinctId) || !ULID_OR_UUID.test(tenantId)) return null;
  const allowed = new Set<string>(SPINE_EVENTS[event]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!allowed.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
    else if (typeof v === 'boolean') clean[k] = v;
    else if (typeof v === 'string' && /^[a-z0-9_.:-]{1,40}$/i.test(v)) clean[k] = v;
  }
  return JSON.stringify({
    api_key: env.posthogKey,
    event,
    distinct_id: distinctId,
    timestamp: new Date(nowMs).toISOString(),
    properties: {
      ...clean,
      tenant_id: tenantId,
      $groups: { tenant: tenantId },
      environment: env.environment,
      $lib: 'payrocket-fn',
      $geoip_disable: true,
      $process_person_profile: false,
    },
  });
}

export async function track(env: ObsEnv, event: SpineEvent, distinctId: string, tenantId: string, props: Record<string, unknown> = {}, fetchImpl: FetchLike = fetch): Promise<boolean> {
  try {
    const body = posthogBody(env, event, distinctId, tenantId, props);
    if (!body) return false;
    return await post(fetchImpl, `${env.posthogHost}/capture/`, body, { 'content-type': 'application/json' });
  } catch {
    return false;
  }
}

const n = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));

/** Command name + its result → the spine event it represents (or null). Pure; tested. */
export function spineEventFor(command: string, result: unknown, actorRole: string): { event: SpineEvent; props: Record<string, unknown> } | null {
  const r = (result ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (command) {
    case 'customer.create': return { event: 'customer_created', props: { source: 'manual' } };
    case 'lead.convert': return { event: 'customer_created', props: { source: 'lead' } };
    case 'customer.import': return r.dryRun ? null : { event: 'customers_imported', props: { count: n(r.imported) } };
    case 'estimate.send': return { event: 'quote_sent', props: { total_cents: n(r.total_cents), has_deposit: Number(r.deposit_cents ?? 0) > 0 } };
    case 'estimate.approve': return { event: 'quote_approved', props: { total_cents: n(r.estimate?.total_cents), via: 'app' } };
    case 'job.assignTechnician':
    case 'job.assignCrew': return { event: 'job_scheduled', props: {} };
    case 'job.advance': return r.status === 'completed' ? { event: 'job_completed', props: { by_role: actorRole } } : null;
    case 'invoice.send': return { event: 'invoice_sent', props: { amount_cents: n(r.amount_cents) } };
    case 'payment.record': return r.invoice?.status === 'paid'
      ? { event: 'invoice_paid', props: { amount_cents: n(r.invoice?.amount_cents), method: r.payment?.method } }
      : { event: 'invoice_part_paid', props: { amount_cents: n(r.payment?.amount_cents), method: r.payment?.method } };
    case 'invoice.refund': return { event: 'invoice_refunded', props: { amount_cents: n(r.amount_cents) } };
    case 'payout.request': return { event: 'payout_requested', props: { amount_cents: n(r.amount_cents) } };
    case 'search.query': return { event: 'search_used', props: { result_count: Array.isArray(r.hits) ? r.hits.length : 0 } };
    default: return null;
  }
}

/** Run telemetry after the response without holding it (Supabase Edge exposes
 * EdgeRuntime.waitUntil); fall back to fire-and-forget. */
export function afterResponse(p: Promise<unknown>): void {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p.catch(() => undefined));
  else void p.catch(() => undefined);
}
