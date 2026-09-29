// message.send / message.list / message.markRead — two-way messaging
// (docs/15 P0.4). A thread is a counterpart, not a table: a CUSTOMER thread
// (office ↔ customer, SMS on both legs) or a TECH thread (office ↔ one
// technician, in-app). Directions read from the OFFICE's seat: 'out' left the
// office (to the customer, or to the tech), 'in' arrived at it — so a tech
// writing on their own thread writes 'in', and "unread" for staff is unread
// 'in' rows while a tech's unread is 'out' rows.
//
// Sends follow the executor convention: the SMS goes LAST, after every write,
// so a rollback can never strand a sent text. Inbound customer rows are
// written by recordInboundCustomerMessage (called from inbound-sms) and emit
// `message.received` through the outbox — the agent's inboundTriage policy
// (packages/agent) answers or drafts from there.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { assertSmsAllowed } from '../optout.ts';
import { CommandError, emitOutbox, logActivity, requireRole } from './context.ts';

export interface MessageRow {
  id: string;
  customer_id: string | null;
  tech_user_id: string | null;
  direction: 'in' | 'out';
  channel: 'sms' | 'app';
  sender_id: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

export interface ThreadKey {
  customerId?: string;
  techUserId?: string;
}

const COLS = `id, customer_id, tech_user_id, direction, channel, sender_id, body,
              created_at::text as created_at, read_at::text as read_at`;

function threadOf(input: ThreadKey): { customerId: string | null; techUserId: string | null } {
  const customerId = input.customerId?.trim() || null;
  const techUserId = input.techUserId?.trim() || null;
  if ((customerId === null) === (techUserId === null)) {
    throw new CommandError('invalid_thread', 'pass exactly one of customerId or techUserId');
  }
  return { customerId, techUserId };
}

/** A technician may only be in their own tech thread; staff go anywhere. */
function requireThreadAccess(ctx: CommandCtx, t: { customerId: string | null; techUserId: string | null }): void {
  if (ctx.actorRole === 'technician') {
    if (t.techUserId !== ctx.actorId) {
      throw new CommandError('forbidden', 'technicians message the office on their own thread');
    }
    return;
  }
  requireRole(ctx, ['owner', 'dispatcher']);
}

export async function sendMessage(ctx: CommandCtx, input: ThreadKey & { body?: string }): Promise<MessageRow> {
  const t = threadOf(input);
  requireThreadAccess(ctx, t);
  const body = input.body?.trim();
  if (!body) throw new CommandError('invalid_message', 'message body is empty');

  let phone: string | null = null;
  if (t.customerId) {
    const { rows } = await ctx.db.query<{ phone: string }>(
      `select phone from customer where tenant_id = $1 and id = $2`,
      [ctx.tenantId, t.customerId],
    );
    if (rows.length === 0) throw new CommandError('not_found', 'no such customer');
    phone = rows[0].phone || null;
    if (!phone) throw new CommandError('no_contact', 'customer has no phone on file');
    if (!ctx.rails) throw new CommandError('unsupported_action', 'no messaging rails configured');
  } else {
    const { rows } = await ctx.db.query<{ id: string }>(
      `select id from app_user where tenant_id = $1 and id = $2 and role <> 'customer'`,
      [ctx.tenantId, t.techUserId],
    );
    if (rows.length === 0) throw new CommandError('not_found', 'no such teammate');
  }

  // A tech writing to the office is inbound FROM the office's seat.
  const direction = ctx.actorRole === 'technician' && t.techUserId ? 'in' : 'out';
  const id = newId();
  const { rows: inserted } = await ctx.db.query<MessageRow>(
    `insert into message (tenant_id, id, customer_id, tech_user_id, direction, channel, sender_id, body, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${COLS}`,
    [ctx.tenantId, id, t.customerId, t.techUserId, direction, t.customerId ? 'sms' : 'app', ctx.actorId, body, ctx.now()],
  );
  await logActivity(ctx, 'message_sent', t.customerId ? 'customer' : 'user',
    (t.customerId ?? t.techUserId)!, `Message sent: ${body.slice(0, 80)}`);

  // Send last (customer threads only) — a failed SMS rolls the row back too.
  // STOP means stop (0018): a deliberate send to an opted-out customer is
  // refused visibly, and the throw rolls the message row back with it.
  if (phone && ctx.rails) {
    await assertSmsAllowed(ctx.db, ctx.tenantId, phone);
    try {
      await ctx.rails.sendSms(phone, body, { db: ctx.db, tenantId: ctx.tenantId });
    } catch (e) {
      if (e instanceof CommandError) throw e;
      // O24: the texting rail is down — say so plainly (4xx, not a 500); the
      // throw rolls the message row back, so nothing claims it was sent.
      throw new CommandError('sms_unavailable', "the text didn't go out — texting isn't answering right now. Try again in a minute.");
    }
  }
  return inserted[0];
}

export async function listMessages(ctx: CommandCtx, input: ThreadKey & { limit?: number }): Promise<MessageRow[]> {
  const t = threadOf(input);
  requireThreadAccess(ctx, t);
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const { rows } = await ctx.db.query<MessageRow>(
    `select ${COLS} from message
     where tenant_id = $1 and ${t.customerId ? 'customer_id' : 'tech_user_id'} = $2
     order by created_at desc, id desc limit $3`,
    [ctx.tenantId, (t.customerId ?? t.techUserId)!, limit],
  );
  return rows.reverse(); // oldest → newest, the way a chat renders
}

/** Mark the OTHER side's rows read: staff read 'in', a tech reads 'out'. */
export async function markThreadRead(ctx: CommandCtx, input: ThreadKey): Promise<{ marked: number }> {
  const t = threadOf(input);
  requireThreadAccess(ctx, t);
  const dir = ctx.actorRole === 'technician' ? 'out' : 'in';
  const { rows } = await ctx.db.query<{ id: string }>(
    `update message set read_at = $4
     where tenant_id = $1 and ${t.customerId ? 'customer_id' : 'tech_user_id'} = $2
       and direction = $3 and read_at is null returning id`,
    [ctx.tenantId, (t.customerId ?? t.techUserId)!, dir, ctx.now()],
  );
  return { marked: rows.length };
}

/**
 * An SMS (or a portal message, channel 'app') from a known customer becomes a thread row + a `message.received`
 * outbox event (the agent triages it). Called from inbound-sms with the
 * system-actor ctx it already builds; not in the command registry.
 */
export async function recordInboundCustomerMessage(
  ctx: CommandCtx,
  customerId: string,
  body: string,
  channel: 'sms' | 'app' = 'sms',
): Promise<MessageRow> {
  const text = body.trim() || '(empty message)';
  const id = newId();
  const { rows } = await ctx.db.query<MessageRow>(
    `insert into message (tenant_id, id, customer_id, direction, channel, sender_id, body, created_at)
     values ($1, $2, $3, 'in', $6, '', $4, $5) returning ${COLS}`,
    [ctx.tenantId, id, customerId, text, ctx.now(), channel],
  );
  await logActivity(ctx, 'message_received', 'customer', customerId, `Customer replied: ${text.slice(0, 80)}`);
  await emitOutbox(ctx, 'message.received', { messageId: id, customerId });
  return rows[0];
}
