// SMS OPT-OUT (docs/17 #6, docs/18 #8). STOP means stop: the inbound door
// records the carrier keywords in sms_opt_out (0018), and every
// customer-facing send calls assertSmsAllowed first. Best-effort courtesy
// texts (visit summary, welcome portal, deposit nudge) sit in try/catch, so
// the throw suppresses them silently; deliberate sends (message.send, agent
// actions) surface `opted_out` to whoever asked. Staff pings (notifyTeam)
// are exempt — teammates aren't marketing recipients, and their off switch
// is notify_prefs (0015).
//
// Twilio note (docs/16): keep Advanced Opt-Out enabled on the messaging
// service so the carrier-mandated STOP/HELP confirmations are sent by
// Twilio itself; this module is OUR bookkeeping so no later send slips out.

import type { Q } from './commands/context.ts';
import { CommandError } from './commands/context.ts';

/** Same last-10 normalization as the lead/customer phone matchers. */
export const phoneDigits = (p: string): string => p.replace(/\D/g, '').slice(-10);

const STOP_WORDS = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit']);
const START_WORDS = new Set(['start', 'unstop', 'yes']);
const HELP_WORDS = new Set(['help', 'info']);

/** Carrier keyword classification: the WHOLE message (trimmed, case-blind)
 * must be the keyword — "please stop by tomorrow" is a real message. */
export function classifySmsKeyword(body: string): 'stop' | 'start' | 'help' | null {
  const w = body.trim().toLowerCase();
  if (STOP_WORDS.has(w)) return 'stop';
  if (START_WORDS.has(w)) return 'start';
  if (HELP_WORDS.has(w)) return 'help';
  return null;
}

export async function recordOptOut(db: Q, tenantId: string, phone: string): Promise<void> {
  const digits = phoneDigits(phone);
  if (!digits) return;
  await db.query(
    `insert into sms_opt_out (tenant_id, phone_digits) values ($1, $2)
     on conflict (tenant_id, phone_digits) do nothing`,
    [tenantId, digits],
  );
}

export async function clearOptOut(db: Q, tenantId: string, phone: string): Promise<void> {
  const digits = phoneDigits(phone);
  if (!digits) return;
  await db.query(`delete from sms_opt_out where tenant_id = $1 and phone_digits = $2`, [tenantId, digits]);
}

export async function isOptedOut(db: Q, tenantId: string, phone: string): Promise<boolean> {
  const digits = phoneDigits(phone);
  if (!digits) return false;
  const { rows } = await db.query(
    `select 1 from sms_opt_out where tenant_id = $1 and phone_digits = $2`,
    [tenantId, digits],
  );
  return rows.length > 0;
}

/** Call before EVERY customer-facing SMS. Throws `opted_out` — visible on a
 * deliberate send, swallowed by the courtesy senders' try/catch. */
export async function assertSmsAllowed(db: Q, tenantId: string, phone: string): Promise<void> {
  if (await isOptedOut(db, tenantId, phone)) {
    throw new CommandError('opted_out', 'this customer has opted out of texting (replied STOP) — call them instead');
  }
}
