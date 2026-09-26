// MISSED CALL → LEAD + TEXT-BACK. Docs/12 reduction #4: the worst leak in
// the funnel was a phone call nobody answered — the lead just evaporated.
// Twilio posts the incoming call here; we file (or extend) a lead so nothing
// is lost, and hand back a text-back message that pulls the caller into the
// SMS flow, where intake is already fully automated.
//
// Pure logic over Q; Deno glue in functions/inbound-voice. Signature scheme
// is the same Twilio HMAC as inbound-sms (verify there, reuse here).

import type { CommandCtx, Q } from './commands/context.ts';
import { CommandError } from './commands/context.ts';
import { createLead } from './commands/leads.ts';

const prettyPhone = (p: string): string => {
  const m = p.replace(/\D/g, '').match(/^1?(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};

export interface MissedCallResult {
  leadId: string;
  appended: boolean;
  /** What to text the caller back — composed here so tests pin the copy. */
  textBack: string;
}

export async function handleMissedCall(
  db: Q,
  tenantId: string,
  from: string,
  now: () => string = () => new Date().toISOString(),
): Promise<MissedCallResult> {
  const caller = from.trim();
  if (!caller) throw new CommandError('invalid_call', 'no caller number');
  const digits = caller.replace(/\D/g, '');

  const { rows: biz } = await db.query<{ name: string }>(`select name from tenant where id = $1`, [tenantId]);
  if (biz.length === 0) throw new CommandError('not_found', 'no such tenant');
  const textBack = `Sorry we missed your call! This is ${biz[0].name} — text us here with what you need (or a photo of the problem) and we'll get right back to you.`;

  const note = `Missed call ${now().slice(0, 16).replace('T', ' ')} — texted them back.`;

  // Same caller with an open request → one card, note appended.
  const { rows: open } = await db.query<{ id: string }>(
    `select id from lead where tenant_id = $1 and right(regexp_replace(phone, '\\D', '', 'g'), 10) = right($2, 10) and status in ('new', 'contacted')
     order by created_at desc limit 1`,
    [tenantId, digits],
  );
  if (open.length > 0) {
    await db.query(
      `update lead set message = case when message = '' then $3 else message || E'\n' || $3 end where tenant_id = $1 and id = $2`,
      [tenantId, open[0].id, note],
    );
    return { leadId: open[0].id, appended: true, textBack };
  }

  const { rows: actors } = await db.query<{ id: string; role: 'owner' | 'dispatcher' | 'technician' }>(
    `select id, role from app_user where tenant_id = $1 and role <> 'customer' order by (role = 'owner') desc, created_at limit 1`,
    [tenantId],
  );
  if (actors.length === 0) throw new CommandError('not_found', 'this company has no staff to receive leads');
  const ctx: CommandCtx = { db, tenantId, actorId: actors[0].id, actorRole: actors[0].role, now };

  const { rows: known } = await db.query<{ name: string }>(
    `select name from customer where tenant_id = $1
       and right(regexp_replace(phone, '\\D', '', 'g'), 10) = right($2, 10) limit 1`,
    [tenantId, digits],
  );
  const name = known[0]?.name ?? `Call from ${prettyPhone(caller)}`;

  const lead = await createLead(ctx, { source: 'phone', name, phone: caller, message: note });
  return { leadId: lead.id, appended: false, textBack };
}

/** TwiML for the unanswered call: say one honest sentence, then hang up —
 * the text-back does the real work. */
export const TWIML_MISSED = (businessName: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Thanks for calling ${businessName.replace(/[<>&]/g, '')}. We can't pick up right now, so we just sent you a text. Reply there and we'll get right back to you.</Say></Response>`;

/** A call to Payrocket's CENTRAL number (docs/16): nobody answers it and no
 * business owns it, so no lead and no text-back — just point the caller home. */
export const TWIML_CENTRAL =
  '<?xml version="1.0" encoding="UTF-8"?><Response><Say>You have reached Payrocket, which sends text updates for local service businesses. This line does not take calls. Please call your service provider directly. Goodbye.</Say></Response>';
