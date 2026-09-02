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
import { json } from '../_shared/http.ts';
import { verifyJwt } from '../_shared/jwt.ts';
import { resolveActor } from '../_shared/auth.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { dispatch, statusFor } from '../_shared/commands/registry.ts';
import { signupTenant } from '../_shared/commands/signup.ts';

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const name = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';

  const secret = Deno.env.get('SUPABASE_JWT_SECRET') ?? '';
  if (!secret) return json({ error: 'server missing JWT secret' }, 500);
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');

  let sub: string;
  try {
    sub = (await verifyJwt(token, secret)).sub;
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'unauthorized' }, 401);
  }

  let input: unknown = {};
  try {
    const text = await req.text();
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
      return json({ ok: true, result }, 200);
    }

    const result = await sql.begin(async (tx) => {
      const q = asQ(tx);
      const actor = await resolveActor(q, sub);
      return dispatch(name, {
        db: q,
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        now: () => new Date().toISOString(),
      }, input);
    });
    return json({ ok: true, result }, 200);
  } catch (e) {
    if (e instanceof CommandError) return json({ error: e.message, code: e.code }, statusFor(e.code));
    console.error(`commands/${name} failed:`, e);
    return json({ error: 'internal error' }, 500);
  }
});
