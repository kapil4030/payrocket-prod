// `lead-intake` — the per-shop website's "Request service" form POSTs here
// (JSON, from the visitor's browser) and becomes a lead. Same convergence as
// inbound SMS: one open card per caller, agent notified via the outbox.
// Logic lives in _shared/lead-intake.ts, contract-tested on PGlite; this
// file is transport: CORS for the browser, JSON in, JSON out.
//
// Env: FIELD_OS_INBOUND_TENANT (pin the tenant; optional while single-tenant).
// The site form sets window.PAYROCKET_INTAKE_URL to
// POST {project}/functions/v1/lead-intake.
import { sql } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { resolveInboundTenant } from '../_shared/inbound-sms.ts';
import { handleWebLead } from '../_shared/lead-intake.ts';
import type { WebLeadInput } from '../_shared/lead-intake.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const input = (await req.json().catch(() => null)) as WebLeadInput | null;
  if (!input || typeof input !== 'object') return json({ error: 'bad request' }, 400);

  try {
    await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined);
      return handleWebLead(q, tenantId, input);
    });
    // The honeypot path reads exactly like success — bots learn nothing.
    return json({ ok: true });
  } catch (e) {
    if (e instanceof CommandError) return json({ error: e.message, code: e.code }, 400);
    console.error('lead-intake failed:', e);
    return json({ error: 'something went wrong — please call us instead' }, 500);
  }
});
