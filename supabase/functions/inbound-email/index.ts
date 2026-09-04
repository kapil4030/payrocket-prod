// `inbound-email` — an email to the shop (via a provider's inbound-parse
// webhook: Postmark/Resend/SendGrid all POST a similar JSON shape) becomes a
// lead through the SAME intake handler as the website form, so email joins
// SMS, web, and missed calls in the one converged inbox. Docs/12 reduction #5.
//
// Auth: the provider can't sign like Twilio, so the webhook URL carries a
// shared secret — set INBOUND_EMAIL_SECRET and configure the provider to POST
// to .../inbound-email?secret=<value>. Mock mode skips the check for local runs.
import { sql } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { resolveInboundTenant } from '../_shared/inbound-sms.ts';
import { handleWebLead } from '../_shared/lead-intake.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The fields every major inbound-parse provider sends, under varying names. */
function parseEmail(p: Record<string, unknown>): { fromEmail: string; fromName: string; subject: string; body: string } {
  const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const rawFrom = s(p.From) || s(p.from);
  // "Jane Smith <jane@x.com>" or bare address; Postmark also sends FromName/FromFull.
  const m = rawFrom.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  const fromEmail = s(p.FromEmail) || (m ? m[2].trim() : rawFrom);
  const fromName = s(p.FromName) || (m ? m[1].trim() : '');
  return {
    fromEmail,
    fromName,
    subject: s(p.Subject) || s(p.subject),
    body: s(p.TextBody) || s(p.text) || s(p['body-plain']) || s(p.StrippedTextReply),
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const secret = Deno.env.get('INBOUND_EMAIL_SECRET') ?? '';
  const mock = (Deno.env.get('FIELD_OS_RAILS') ?? 'mock') === 'mock';
  if (!mock) {
    if (!secret) return json({ error: 'server missing INBOUND_EMAIL_SECRET' }, 500);
    if (new URL(req.url).searchParams.get('secret') !== secret) return json({ error: 'forbidden' }, 403);
  }

  const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!payload) return json({ error: 'bad request' }, 400);
  const mail = parseEmail(payload);
  if (!mail.fromEmail) return json({ error: 'no sender address' }, 400);

  try {
    await sql.begin(async (tx) => {
      const q = asQ(tx);
      const tenantId = await resolveInboundTenant(q, Deno.env.get('FIELD_OS_INBOUND_TENANT') || undefined);
      const message = [mail.subject && `Subject: ${mail.subject}`, mail.body].filter(Boolean).join('\n');
      return handleWebLead(q, tenantId, { name: mail.fromName, email: mail.fromEmail, message }, undefined, 'email');
    });
    return json({ ok: true });
  } catch (e) {
    if (e instanceof CommandError) return json({ error: e.message, code: e.code }, 400);
    console.error('inbound-email failed:', e);
    return json({ error: 'internal error' }, 500);
  }
});
