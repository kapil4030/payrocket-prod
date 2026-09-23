// WEBSITE FORM → LEAD. The per-shop marketing site's "Request service" form
// POSTs here and the visitor lands in the lead inbox — same dedupe and
// known-customer matching as inbound SMS, so every channel converges on one
// card per caller. Public endpoint: no auth, so validation is strict, the
// message is length-capped, and a honeypot field silently drops bots.
//
// Pure logic here (Q only); Deno glue in functions/lead-intake.

import type { CommandCtx, Q } from './commands/context.ts';
import type { Messaging } from './messaging.ts';
import { CommandError } from './commands/context.ts';
import { createLead } from './commands/leads.ts';

export interface WebLeadInput {
  name?: string;
  phone?: string;
  email?: string;
  trade?: string;
  address?: string;
  message?: string;
  /** Honeypot — real forms leave it empty; bots fill it. Filled = drop silently. */
  company?: string;
}

export interface WebLeadResult {
  leadId: string;
  /** true when the request joined the caller's already-open lead. */
  appended: boolean;
  /** true when the submission was silently dropped (honeypot). */
  dropped?: boolean;
}

const MAX_MESSAGE = 2000;
const MAX_FIELD = 200;
/** A lead card's message stops growing here — endless appends from one
 * number can't balloon a row (docs/18 #7). */
const MAX_CARD = 8000;
/** Per-tenant creation cap (docs/18 #7): more web/email leads than this in
 * an hour is a spam run, not a busy day — each one pings staff (0015), so
 * this also caps the SMS bill the day texting is real. */
const MAX_LEADS_PER_HOUR = 30;

const clean = (s: string | undefined, max = MAX_FIELD): string => (s ?? '').trim().slice(0, max);

/**
 * A website request becomes (or extends) a lead. Dedupe key is the phone
 * number (same rule as SMS): a second request from the same number while one
 * is still open appends to it. New requests go through the REAL lead.create
 * command — activity row + lead.created outbox → the agent notifies the owner.
 */
export async function handleWebLead(
  db: Q,
  tenantId: string,
  input: WebLeadInput,
  now: () => string = () => new Date().toISOString(),
  source: 'website' | 'email' = 'website',
  rails?: Messaging,
): Promise<WebLeadResult> {
  if (clean(input.company) !== '') return { leadId: '', appended: false, dropped: true };

  const name = clean(input.name);
  const phone = clean(input.phone, 40);
  const email = clean(input.email, 120);
  const trade = clean(input.trade, 60);
  const address = clean(input.address);
  const note = clean(input.message, MAX_MESSAGE);
  if (!phone && !email) throw new CommandError('invalid_lead', 'a phone number or email is required so the shop can reply');
  if (!name && !note) throw new CommandError('invalid_lead', 'tell us who you are or what you need');

  const message = [note || '(no message)', address ? `Address: ${address}` : ''].filter(Boolean).join('\n');

  // Same caller, still-open request → one card in the inbox.
  if (phone) {
    const digits = phone.replace(/\D/g, '');
    const { rows: open } = await db.query<{ id: string }>(
      `select id from lead where tenant_id = $1 and right(regexp_replace(phone, '\\D', '', 'g'), 10) = right($2, 10) and status in ('new', 'contacted')
       order by created_at desc limit 1`,
      [tenantId, digits],
    );
    if (open.length > 0) {
      await db.query(
        `update lead set message = left(case when message = '' then $3 else message || E'\n' || $3 end, ${MAX_CARD})
         where tenant_id = $1 and id = $2`,
        [tenantId, open[0].id, message],
      );
      return { leadId: open[0].id, appended: true };
    }
  }

  // Spam brake: cap NEW cards per tenant per hour (appends above don't count
  // — they make no noise). Durable and multi-instance-correct because it
  // reads the lead table itself; the transport adds a best-effort per-IP
  // limiter in front.
  const { rows: recent } = await db.query<{ n: number }>(
    `select count(*)::int as n from lead
     where tenant_id = $1 and source in ('website', 'email') and created_at > now() - interval '1 hour'`,
    [tenantId],
  );
  if (Number(recent[0]?.n ?? 0) >= MAX_LEADS_PER_HOUR) {
    throw new CommandError('rate_limited', 'too many requests right now — please call the shop directly');
  }

  // The system actor (worker convention): attributable, FK-safe.
  const { rows: actors } = await db.query<{ id: string; role: 'owner' | 'dispatcher' | 'technician' }>(
    `select id, role from app_user where tenant_id = $1 and role <> 'customer' order by (role = 'owner') desc, created_at limit 1`,
    [tenantId],
  );
  if (actors.length === 0) throw new CommandError('not_found', 'this company has no staff to receive leads');
  const ctx: CommandCtx = { db, tenantId, actorId: actors[0].id, actorRole: actors[0].role, now, rails };

  // Known customer? Their name beats whatever they typed into the form.
  let leadName = name;
  if (phone) {
    const { rows: known } = await db.query<{ name: string }>(
      `select name from customer where tenant_id = $1
         and right(regexp_replace(phone, '\\D', '', 'g'), 10) = right(regexp_replace($2, '\\D', '', 'g'), 10) limit 1`,
      [tenantId, phone],
    );
    if (known.length > 0) leadName = known[0].name;
  }
  if (!leadName) leadName = email || 'Website request';

  const lead = await createLead(ctx, { source, name: leadName, phone, email, trade, message });
  return { leadId: lead.id, appended: false };
}
