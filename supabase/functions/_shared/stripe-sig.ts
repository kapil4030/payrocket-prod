/**
 * Pure Stripe webhook signature verification. No Deno/Node-specific APIs — uses
 * Web Crypto (`globalThis.crypto.subtle`), which both the Edge runtime (Deno)
 * and the Node test runner (22+) provide, so the exact code that guards the
 * money handler is unit-tested independently of Stripe's SDK and of Postgres.
 *
 * Implements Stripe's documented scheme
 * (https://docs.stripe.com/webhooks/signature): the `Stripe-Signature` header is
 * `t=<unix ts>,v1=<hex hmac>[,v1=<hmac>...]`; the signed payload is
 * `${t}.${rawBody}`; each `v1` is HMAC-SHA256 of that with the endpoint secret.
 * A request is authentic when ANY `v1` matches and `t` is within tolerance.
 *
 * Verifying here (rather than via `stripe.webhooks.constructEventAsync`) drops
 * the SDK from the trust-critical path and makes the check testable in Node.
 */

export interface StripeSigResult {
  ok: boolean;
  /** Why it failed, for logging. Never surfaced to the caller of the webhook. */
  reason?: 'missing_header' | 'malformed_header' | 'timestamp_out_of_tolerance' | 'no_match';
  /** The parsed `t` value, when the header parsed, for observability. */
  timestamp?: number;
}

interface ParsedHeader {
  t: number;
  v1: string[];
}

/** Parse `t=...,v1=...,v1=...`. Tolerates unknown scheme keys (e.g. `v0=`). */
function parseHeader(header: string): ParsedHeader | null {
  let t = NaN;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') t = Number(value);
    else if (key === 'v1' && value) v1.push(value.toLowerCase());
  }
  if (!Number.isFinite(t) || v1.length === 0) return null;
  return { t, v1 };
}

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** Length-independent, value-constant-time comparison of two hex strings. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** HMAC-SHA256 of `message` keyed by `secret`, hex-encoded. */
export async function computeStripeSignature(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return toHex(mac);
}

/**
 * Verify a Stripe webhook. `rawBody` MUST be the exact bytes Stripe sent
 * (verify before JSON.parse — re-serializing changes the signed payload).
 * `nowSec` is injectable so the tolerance check is deterministic in tests.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
  opts: { toleranceSec?: number; nowSec?: number } = {},
): Promise<StripeSigResult> {
  if (!signatureHeader) return { ok: false, reason: 'missing_header' };
  const parsed = parseHeader(signatureHeader);
  if (!parsed) return { ok: false, reason: 'malformed_header' };

  const toleranceSec = opts.toleranceSec ?? 300;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - parsed.t) > toleranceSec) {
    return { ok: false, reason: 'timestamp_out_of_tolerance', timestamp: parsed.t };
  }

  const expected = await computeStripeSignature(secret, `${parsed.t}.${rawBody}`);
  const matched = parsed.v1.some((candidate) => timingSafeEqualHex(candidate, expected));
  return matched ? { ok: true, timestamp: parsed.t } : { ok: false, reason: 'no_match', timestamp: parsed.t };
}

/**
 * Build a valid `Stripe-Signature` header for a payload — the exact bytes a
 * genuine Stripe delivery would carry. Test/fixture helper; also usable to
 * sign fixtures recorded from sandbox. Not used by the webhook itself.
 */
export async function signStripePayload(secret: string, rawBody: string, timestampSec: number): Promise<string> {
  const sig = await computeStripeSignature(secret, `${timestampSec}.${rawBody}`);
  return `t=${timestampSec},v1=${sig}`;
}
