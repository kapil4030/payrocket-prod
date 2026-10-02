// `commands` — the ONE HTTP door for staff writes (operations spine, Sep 1).
// POST /commands/<name> with the caller's Supabase JWT and a JSON input body.
//
//   app (JWT) ──▶ verifyJwt ──▶ resolveActor ──▶ sql.begin ─▶ dispatch(name)
//                                                    │ (domain row + outbox +
//                                                    ▼  activity, one commit)
//                                              tested command modules
//
// Everything interesting is in tested code: jwt.ts (signature/exp),
// auth.ts (login → actor), registry.ts (name → command, error → status),
// commands/* (the behaviour, contract-tested on the real schema). This file
// is glue and stays boring on purpose. Reads don't come here — the app
// selects through RLS and the 0003 views.

import { sql } from '../_shared/db.ts';
import { json, preflight } from '../_shared/http.ts';
import { verifySessionJwt, ownJwtSecret } from '../_shared/jwt.ts';
import { resolveActor } from '../_shared/auth.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { claimIdempotencyKey, isUniqueViolation, readIdempotentReplay, storeIdempotentResult } from '../_shared/commands/idempotency.ts';
import { dispatch, statusFor } from '../_shared/commands/registry.ts';
import { signupTenant } from '../_shared/commands/signup.ts';
import { acceptInvite, createInvite } from '../_shared/invites.ts';
import { createShareLink } from '../_shared/share.ts';
import { messagingFromEnv } from '../_shared/messaging.ts';
import { vendorFromEnv } from '../_shared/vendor.ts';
import { storageFromEnv } from '../_shared/storage.ts';
import { aiFromEnv } from '../_shared/ai.ts';
import { assertDemoAllowed } from '../_shared/demo-guard.ts';
import { pushFromEnv } from '../_shared/push.ts';
import { afterResponse, captureException, logFailure, obsFromEnv, spineEventFor, track } from '../_shared/observability.ts';

const obs = obsFromEnv((k) => Deno.env.get(k));

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const name = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';

  const secret = ownJwtSecret((k) => Deno.env.get(k));
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  if (!secret && !supabaseUrl) return json({ error: 'server missing JWT config' }, 500);
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');

  let sub: string;
  try {
    sub = (await verifySessionJwt(token, {
      secret,
      jwksUrl: supabaseUrl ? `${supabaseUrl}/auth/v1/.well-known/jwks.json` : undefined,
    })).sub;
  } catch (e) {
    // never echo verifier internals (alg names, JWKS fetch status) to the caller — r5 L3
    console.warn('commands: token rejected:', e instanceof Error ? e.message : String(e));
    return json({ error: 'unauthorized — please sign in again' }, 401);
  }

  let input: unknown = {};
  try {
    const text = await req.text();
    // Abuse guard (docs/11): the biggest legitimate body is a CSV import
    // (customer.import caps at 1MB itself) — anything past 2MB is not a
    // client of ours.
    if (text.length > 2_000_000) return json({ error: 'request too large' }, 413);
    input = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: 'invalid JSON body' }, 422);
  }

  try {
    // The one pre-identity command: a verified login with no app_user creates
    // its business (see _shared/commands/signup.ts). Everything else resolves
    // an actor first.
    if (name === 'tenant.signup') {
      const result = await sql.begin(async (tx) => signupTenant(asQ(tx), sub, input as never));
      afterResponse(track(obs, 'signup_completed', result.actorId, result.tenantId, { trades_count: Array.isArray((input as { trades?: unknown[] })?.trades) ? (input as { trades: unknown[] }).trades.length : 0 }));
      return json({ ok: true, result }, 200);
    }

    // Invites carry the signing secret, so they live here beside signup:
    // user.invite runs as the resolved actor; user.acceptInvite is the second
    // pre-identity call (a fresh login redeeming its code).
    if (name === 'user.acceptInvite') {
      const code = (input as { code?: string })?.code ?? '';
      const result = await sql.begin(async (tx) => acceptInvite(asQ(tx), secret, sub, code));
      return json({ ok: true, result }, 200);
    }
    assertDemoAllowed(sub, Deno.env.get('FIELD_OS_DEMO_AUTH_USER'), name);
    if (name === 'user.invite') {
      const userId = (input as { userId?: string })?.userId ?? '';
      const result = await sql.begin(async (tx) => {
        const q = asQ(tx);
        const actor = await resolveActor(q, sub);
        return createInvite(q, secret, { tenantId: actor.tenantId, actorRole: actor.actorRole }, userId);
      });
      return json({ ok: true, result }, 200);
    }
    if (name === 'share.link') {
      const i = input as { kind?: 'estimate' | 'invoice'; id?: string };
      const result = await sql.begin(async (tx) => {
        const q = asQ(tx);
        const actor = await resolveActor(q, sub);
        return createShareLink(q, secret, { tenantId: actor.tenantId, actorRole: actor.actorRole, actorId: actor.actorId }, i?.kind ?? 'estimate', i?.id ?? '');
      });
      return json({ ok: true, result }, 200);
    }

    // Exact-once: the key is claimed BEFORE the handler and the result stored
    // after, all in the command's own transaction (see _shared/commands/
    // idempotency.ts). A duplicate — a double-tap or an ambiguous retry —
    // trips the primary key; we then return the committed result verbatim.
    const idemKey = req.headers.get('idempotency-key');
    let tenantForReplay = '';
    const who: { actorId?: string; role?: string } = {};
    try {
      const result = await sql.begin(async (tx) => {
        const q = asQ(tx);
        const actor = await resolveActor(q, sub);
        tenantForReplay = actor.tenantId;
        who.actorId = actor.actorId; who.role = actor.actorRole;
        if (idemKey) await claimIdempotencyKey(q, actor.tenantId, idemKey, name);
        const r = await dispatch(name, {
          db: q,
          tenantId: actor.tenantId,
          actorId: actor.actorId,
          actorRole: actor.actorRole,
          now: () => new Date().toISOString(),
          rails: messagingFromEnv((k) => Deno.env.get(k)),
          vendor: vendorFromEnv((k) => Deno.env.get(k)),
          storage: storageFromEnv((k) => Deno.env.get(k)),
          ai: aiFromEnv((k) => Deno.env.get(k)),
          push: pushFromEnv((k) => Deno.env.get(k)),
        }, input);
        if (idemKey) await storeIdempotentResult(q, actor.tenantId, idemKey, r ?? null);
        return r;
      });
      // Spine analytics (docs/20): ids, enums and cents only; after the response, never blocking it.
      const spine = who.actorId ? spineEventFor(name, result, who.role ?? '') : null;
      if (spine && who.actorId) afterResponse(track(obs, spine.event, who.actorId, tenantForReplay, spine.props));
      return json({ ok: true, result }, 200);
    } catch (e) {
      if (idemKey && tenantForReplay && isUniqueViolation(e)) {
        const replay = await sql.begin(async (tx) => readIdempotentReplay(asQ(tx), tenantForReplay, idemKey, name));
        if (replay) return json({ ok: true, result: replay.result, replayed: true }, 200);
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof CommandError) return json({ error: e.message, code: e.code }, statusFor(e.code));
    logFailure(`commands/${name} failed:`, e);
    afterResponse(captureException(obs, e, { fn: 'commands', command: name }));
    return json({ error: 'internal error' }, 500);
  }
});
