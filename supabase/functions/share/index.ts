// `share` — the customer-facing door. No login: the signed code IS the
// authorization (mint via share.link, expiry built in). GET renders the quote
// or invoice; POST records the customer's decision through the real command.
// All logic lives in _shared/share.ts, contract-tested on PGlite.
import { sql } from '../_shared/db.ts';
import { asQ } from '../_shared/q-adapter.ts';
import { CommandError } from '../_shared/commands/context.ts';
import { decideShare, loadShare, renderSharePage } from '../_shared/share.ts';
import { ownJwtSecret } from '../_shared/jwt.ts';

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const oops = (msg: string, status: number) =>
  html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="font-family:sans-serif;background:#F6F3EC;padding:40px 16px;text-align:center"><h2 style="color:#16213A">${msg}</h2><p style="color:#5C6B7A">Ask the business to send you a fresh link.</p></body>`, status);

Deno.serve(async (req: Request): Promise<Response> => {
  const secret = ownJwtSecret((k) => Deno.env.get(k));
  if (!secret) return oops('This link is temporarily unavailable', 500);
  const code = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';

  try {
    if (req.method === 'GET') {
      const view = await sql.begin(async (tx) => loadShare(asQ(tx), secret, code));
      return html(renderSharePage(view));
    }
    if (req.method === 'POST') {
      const form = await req.formData().catch(() => null);
      const decision = form?.get('decision');
      const note = typeof form?.get('note') === 'string' ? String(form.get('note')) : '';
      if (decision !== 'approve' && decision !== 'decline' && decision !== 'changes') return oops('That action is not available', 422);
      const { view, message } = await sql.begin(async (tx) => {
        const q = asQ(tx);
        const out = await decideShare(q, secret, code, decision, note);
        return {
          view: await loadShare(q, secret, code),
          message: out.approved
            ? 'Thank you! The work is approved — they will be in touch to schedule.'
            : decision === 'changes'
              ? "Got it — they'll update the quote and send you a fresh one."
              : 'No problem — the business has been told.',
        };
      });
      return html(renderSharePage(view, { message }));
    }
    return oops('Method not allowed', 405);
  } catch (e) {
    if (e instanceof CommandError) {
      return oops(e.code === 'invalid_link' ? 'This link is not valid or has expired' : e.message, 400);
    }
    console.error('share failed:', e);
    return oops('Something went wrong', 500);
  }
});
