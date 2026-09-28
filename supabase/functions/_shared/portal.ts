// CUSTOMER PORTAL, the rest of it: what the customer's persistent /p page needs
// beyond the document list in share.ts `loadPortal`, plus the few things the
// customer can DO from it. Prototype parity (field-os customer seat: Home ·
// Service · Payments · Messages): visits (upcoming with the crew + window,
// past with their summary link), service plans, balance due, the business's
// public phone, the message thread, and property-access notes.
//
// Every customer action lands as a customer→office message on their thread
// (channel 'app') through recordInboundCustomerMessage, so it shows in the
// office inbox AND emits `message.received` for the agent's inboundTriage —
// the same path as a texted reply. Nothing here moves a job or money:
// "reschedule" is a request the office confirms, never a calendar write.
// Only access notes write a column (customer.property_notes), and they are
// logged. No sign-in: the signed portal code is the authorization, exactly as
// in share.ts, and its link epoch is checked on every call.

import type { CommandCtx, Q } from './commands/context.ts';
import { CommandError, logActivity } from './commands/context.ts';
import { recordInboundCustomerMessage } from './commands/messages.ts';
import type { Messaging } from './messaging.ts';
import { SHARE_DAYS, assertLinkFresh, verifyShare } from './share.ts';
import { signJwt } from './jwt.ts';

export interface PortalVisit {
  id: string;
  title: string;
  status: string;
  startAt: string | null;
  endAt: string | null;
  address: string;
  techs: string[];
  /** Past visits only: a signed /s code for the visit summary. */
  summaryCode: string | null;
}
export interface PortalPlan { name: string; cadenceMonths: number; nextVisitOn: string; visitPriceCents: number; status: string }
export interface PortalMessage { id: string; from: 'you' | 'business'; body: string; at: string }

export interface PortalExtras {
  business: { phone: string; siteSlug: string | null };
  customer: { address: string; accessNotes: string };
  /** Sum of the customer's sent + overdue invoices (no partial payments exist in this model). */
  balanceDueCents: number;
  visits: { upcoming: PortalVisit[]; past: PortalVisit[] };
  plans: PortalPlan[];
  messages: PortalMessage[];
}

const UPCOMING = `('unscheduled','scheduled','en_route','in_progress')`;
const PAST = `('completed','invoiced','paid')`;
export const PORTAL_TEXT_MAX = 1000;
/** Customer→office portal messages per rolling hour; a leaked link can't flood the inbox. */
export const PORTAL_HOURLY_LIMIT = 20;

async function portalClaims(db: Q, secret: string, code: string, nowMs: number) {
  const c = await verifyShare(secret, code, nowMs);
  await assertLinkFresh(db, c);
  if (c.st !== 'portal') throw new CommandError('invalid_link', 'not a portal link');
  return c;
}

export async function loadPortalExtras(db: Q, secret: string, code: string, nowMs = Date.now()): Promise<PortalExtras> {
  const c = await portalClaims(db, secret, code, nowMs);
  const tid = c.tid;
  const cid = c.sub;

  const { rows: head } = await db.query<{ address: string; property_notes: string; slug: string; site_phone: string | null; site_published: boolean | null }>(
    `select c.address, c.property_notes, t.slug, s.site_phone, s.site_published
     from customer c join tenant t on t.id = c.tenant_id
     left join business_settings s on s.tenant_id = c.tenant_id
     where c.tenant_id = $1 and c.id = $2`,
    [tid, cid],
  );
  if (head.length === 0) throw new CommandError('not_found', 'this page no longer exists');
  const h = head[0];

  const { rows: bal } = await db.query<{ due: string | number | null }>(
    // O16: what's still owed — part payments already made come off.
    `select coalesce(sum(i.amount_cents), 0) - coalesce((select sum(p.amount_cents) from payment p join invoice i2
              on i2.tenant_id = p.tenant_id and i2.id = p.invoice_id
            where p.tenant_id = $1 and i2.customer_id = $2 and i2.status in ('sent', 'overdue') and p.status = 'succeeded'), 0)
          - coalesce((select sum(a.amount_cents) from invoice_adjustment a join invoice i3
              on i3.tenant_id = a.tenant_id and i3.id = a.invoice_id
            where a.tenant_id = $1 and i3.customer_id = $2 and i3.status in ('sent', 'overdue')), 0) as due
     from invoice i where i.tenant_id = $1 and i.customer_id = $2 and i.status in ('sent', 'overdue')`,
    [tid, cid],
  );

  type JobRow = { id: string; title: string; status: string; start_at: string | null; end_at: string | null; address: string; techs: string[] | null };
  const jobsSql = (statuses: string, order: string, limit: number) =>
    `select j.id, j.title, j.status::text as status, j.start_at::text as start_at, j.end_at::text as end_at, j.address,
            (select array_agg(u.name order by (a.role = 'lead') desc, u.name)
               from job_assignment a join app_user u on u.tenant_id = a.tenant_id and u.id = a.user_id
              where a.tenant_id = j.tenant_id and a.job_id = j.id) as techs
     from job j where j.tenant_id = $1 and j.customer_id = $2 and j.status in ${statuses}
     order by ${order} limit ${limit}`;
  const { rows: up } = await db.query<JobRow>(jobsSql(UPCOMING, 'j.start_at asc nulls last, j.created_at desc', 10), [tid, cid]);
  const { rows: past } = await db.query<JobRow>(jobsSql(PAST, 'coalesce(j.end_at, j.start_at, j.created_at) desc', 10), [tid, cid]);

  const mintVisit = (jobId: string) => signJwt(
    { sub: jobId, tid, kind: 'share', st: 'visit', exp: Math.floor(nowMs / 1000) + SHARE_DAYS * 86400, ep: c.ep },
    secret,
  );
  const toVisit = async (j: JobRow, withSummary: boolean): Promise<PortalVisit> => ({
    id: j.id, title: j.title, status: j.status, startAt: j.start_at, endAt: j.end_at,
    address: j.address || h.address, techs: j.techs ?? [],
    summaryCode: withSummary ? await mintVisit(j.id) : null,
  });

  const { rows: plans } = await db.query<{ name: string; cadence_months: number; next_visit_on: string; visit_price_cents: string | number; status: string }>(
    `select name, cadence_months, next_visit_on::text as next_visit_on, visit_price_cents, status::text as status
     from service_plan where tenant_id = $1 and customer_id = $2 and status <> 'cancelled'
     order by next_visit_on`,
    [tid, cid],
  );

  const { rows: msgs } = await db.query<{ id: string; direction: 'in' | 'out'; body: string; created_at: string }>(
    `select id, direction, body, created_at::text as created_at from (
       select id, direction, body, created_at from message
       where tenant_id = $1 and customer_id = $2 order by created_at desc limit 50
     ) m order by created_at asc`,
    [tid, cid],
  );

  return {
    business: { phone: h.site_phone ?? '', siteSlug: h.site_published ? h.slug : null },
    customer: { address: h.address, accessNotes: h.property_notes },
    balanceDueCents: Number(bal[0]?.due ?? 0),
    visits: {
      upcoming: await Promise.all(up.map((j) => toVisit(j, false))),
      past: await Promise.all(past.map((j) => toVisit(j, true))),
    },
    plans: plans.map((p) => ({ name: p.name, cadenceMonths: p.cadence_months, nextVisitOn: p.next_visit_on, visitPriceCents: Number(p.visit_price_cents), status: p.status })),
    messages: msgs.map((m) => ({ id: m.id, from: m.direction === 'in' ? 'you' : 'business', body: m.body, at: m.created_at })),
  };
}

export type PortalAction =
  | { action: 'message'; body: string; jobId?: string }
  | { action: 'request'; what: string; since?: string }
  | { action: 'reschedule'; jobId: string; when: string }
  | { action: 'access'; notes: string };

const clean = (v: unknown, max = PORTAL_TEXT_MAX): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

/** Owner-attributed system actor — the same convention inbound-sms and share use. */
async function systemCtx(db: Q, tenantId: string, now: () => string, rails?: Messaging): Promise<CommandCtx> {
  const { rows } = await db.query<{ id: string; role: 'owner' | 'dispatcher' | 'technician' }>(
    `select id, role from app_user where tenant_id = $1 and role <> 'customer' order by (role = 'owner') desc, created_at limit 1`,
    [tenantId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'this company has no staff to receive messages');
  return { db, tenantId, actorId: rows[0].id, actorRole: rows[0].role, now, rails };
}

async function customerJob(db: Q, tid: string, cid: string, jobId: unknown, statuses: string) {
  if (typeof jobId !== 'string' || !jobId) throw new CommandError('invalid_input', 'which visit?');
  const { rows } = await db.query<{ title: string; start_at: string | null }>(
    `select title, start_at::text as start_at from job
     where tenant_id = $1 and customer_id = $2 and id = $3 and status in ${statuses}`,
    [tid, cid, jobId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'that visit is not open for changes');
  return rows[0];
}

const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : 'time to be confirmed');

/** One customer action from the portal. Returns a customer-facing confirmation line. */
export async function portalAction(
  db: Q,
  secret: string,
  code: string,
  input: Record<string, unknown>,
  now: () => string = () => new Date().toISOString(),
  rails?: Messaging,
): Promise<{ message: string }> {
  const c = await portalClaims(db, secret, code, Date.parse(now()));
  const tid = c.tid;
  const cid = c.sub;
  const ctx = await systemCtx(db, tid, now, rails);

  if (input.action === 'access') {
    const notes = clean(input.notes);
    await db.query(`update customer set property_notes = $3 where tenant_id = $1 and id = $2`, [tid, cid, notes]);
    await logActivity(ctx, 'customer_updated', 'customer', cid, 'Customer updated their property access notes from the portal');
    return { message: 'Saved — the crew will see this before every visit.' };
  }

  let body: string;
  let confirm: string;
  if (input.action === 'message') {
    const text = clean(input.body);
    if (!text) throw new CommandError('invalid_input', 'write a message first');
    if (input.jobId) {
      const j = await customerJob(db, tid, cid, input.jobId, UPCOMING);
      body = `Note for the crew — ${j.title} (${dayOf(j.start_at)}): ${text}`;
      confirm = 'Sent — the crew will see it.';
    } else {
      body = text;
      confirm = 'Sent.';
    }
  } else if (input.action === 'request') {
    const what = clean(input.what);
    if (!what) throw new CommandError('invalid_input', 'tell us what you need help with');
    const since = clean(input.since, 120);
    body = `New service request: ${what}${since ? ` (started: ${since})` : ''}`;
    confirm = "Request sent — we'll get back to you with a time or a quote.";
  } else if (input.action === 'reschedule') {
    const j = await customerJob(db, tid, cid, input.jobId, `('unscheduled','scheduled')`);
    const when = clean(input.when, 200);
    if (!when) throw new CommandError('invalid_input', 'when would work better?');
    body = `Reschedule request — ${j.title} (now ${dayOf(j.start_at)}): ${when}`;
    confirm = "Request sent — your visit stays as is until we confirm a new time.";
  } else {
    throw new CommandError('invalid_input', 'that action is not available');
  }

  const { rows: recent } = await db.query<{ n: string | number }>(
    `select count(*) as n from message
     where tenant_id = $1 and customer_id = $2 and direction = 'in' and channel = 'app'
       and created_at > ($3::timestamptz - interval '1 hour')`,
    [tid, cid, now()],
  );
  if (Number(recent[0]?.n ?? 0) >= PORTAL_HOURLY_LIMIT) {
    throw new CommandError('rate_limited', 'that is a lot of messages — please call or text the business instead');
  }

  await recordInboundCustomerMessage(ctx, cid, body, 'app');
  return { message: confirm };
}
