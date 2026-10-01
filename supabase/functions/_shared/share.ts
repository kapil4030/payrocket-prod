// CUSTOMER SHARE LINKS — the quote's yes button, on the customer's phone.
// Staff mint a signed link (share.link); the customer opens it in any browser:
// a quote shows its lines and Approve/Decline, an invoice shows where it
// stands. Tokens are HS256 over the server secret (same scheme as invites) —
// nothing stored, nothing guessable, expiry built in. Approval runs the SAME
// approveEstimate command the app uses, so the job is born identically; the
// recorded actor is the tenant owner (the system-attribution convention from
// agent-worker) with the description noting the customer decided via link.

import { balanceDue, documentSubtotal } from '@field-os/ledger';
import type { Q } from './commands/context.ts';
import type { CommandCtx } from './commands/context.ts';
import { CommandError, emitOutbox, logActivity } from './commands/context.ts';
import { approveEstimate, declineEstimate, requestEstimateChanges } from './commands/estimates.ts';
import { decideJobChange } from './commands/changes.ts';
import { signJwt, verifyJwt } from './jwt.ts';

export const SHARE_DAYS = 30;

export type ShareKind = 'estimate' | 'invoice' | 'job_change' | 'portal' | 'visit';

/** Portal links live much longer than document links — they ARE the
 * customer's bookmark ('my stuff with this business'). */
export const PORTAL_DAYS = 90; // was 365; docs/18 #4 — a year of ambient access is too long

export interface ShareLink {
  code: string;
  kind: ShareKind;
  id: string;
  expiresAt: string;
}

/** Staff mint a link for a document in THEIR tenant. When `actorId` is given
 * (the HTTP door — a person tapped Send), a `share.created` outbox event fires
 * and the agent texts the link to the customer (shareLinkTexter policy, auto).
 * Internal callers (the reminder executor) mint WITHOUT actorId so a reminder
 * never re-triggers a second text. */
export async function createShareLink(
  db: Q,
  secret: string,
  actor: { tenantId: string; actorRole: 'owner' | 'dispatcher' | 'technician'; actorId?: string },
  kind: ShareKind,
  id: string,
  nowMs = Date.now(),
): Promise<ShareLink> {
  // The doc must exist, and the code carries its customer's CURRENT
  // link_epoch (0017): customer.revokeLinks bumps the epoch and every
  // outstanding code dies at load time.
  const ep = await shareEpoch(db, actor.tenantId, kind, id);
  if (ep === null) throw new CommandError('not_found', `no such ${kind} in this company`);
  const exp = Math.floor(nowMs / 1000) + (kind === 'portal' ? PORTAL_DAYS : SHARE_DAYS) * 86400;
  const code = await signJwt({ sub: id, tid: actor.tenantId, kind: 'share', st: kind, exp, ep }, secret);
  if (actor.actorId) {
    const ctx: CommandCtx = { db, tenantId: actor.tenantId, actorId: actor.actorId, actorRole: actor.actorRole, now: () => new Date(nowMs).toISOString() };
    await emitOutbox(ctx, 'share.created', { kind, id, code });
  }
  return { code, kind, id, expiresAt: new Date(exp * 1000).toISOString() };
}

export interface ShareClaims { sub: string; tid: string; st: ShareKind; ep: number }

export async function verifyShare(secret: string, code: string, nowMs: number): Promise<ShareClaims> {
  let claims: { sub: string; tid?: unknown; kind?: unknown; st?: unknown; ep?: unknown };
  try {
    claims = await verifyJwt(code.trim(), secret, Math.floor(nowMs / 1000));
  } catch {
    throw new CommandError('invalid_link', 'this link is not valid or has expired');
  }
  if (claims.kind !== 'share' || typeof claims.tid !== 'string' || (claims.st !== 'estimate' && claims.st !== 'invoice' && claims.st !== 'job_change' && claims.st !== 'portal' && claims.st !== 'visit')) {
    throw new CommandError('invalid_link', 'this link is not valid');
  }
  // Codes minted before 0017 carry no ep — they count as generation 0, so
  // the FIRST revoke also kills every pre-revocation link.
  return { sub: claims.sub, tid: claims.tid, st: claims.st, ep: typeof claims.ep === 'number' ? claims.ep : 0 };
}

/** The customer's current link_epoch for a document, or null when the doc
 * (or its customer) is gone. One query per kind — the customer behind an
 * estimate/invoice/job, or the customer itself for a portal code. */
export async function shareEpoch(db: Q, tenantId: string, kind: ShareKind, id: string): Promise<number | null> {
  const q = kind === 'portal'
    ? `select link_epoch as ep from customer where tenant_id = $1 and id = $2`
    : kind === 'estimate'
      ? `select c.link_epoch as ep from estimate e join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id where e.tenant_id = $1 and e.id = $2`
      : kind === 'invoice'
        ? `select c.link_epoch as ep from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id where i.tenant_id = $1 and i.id = $2`
        : `select c.link_epoch as ep from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id where j.tenant_id = $1 and j.id = $2`;
  const { rows } = await db.query<{ ep: number }>(q, [tenantId, id]);
  return rows.length ? Number(rows[0].ep) : null;
}

/** Refuse a code whose customer has revoked links since it was minted
 * (docs/18 #4). Every db-aware load calls this right after verifyShare. */
export async function assertLinkFresh(db: Q, c: ShareClaims): Promise<void> {
  const ep = await shareEpoch(db, c.tid, c.st, c.sub);
  if (ep === null || ep !== c.ep) {
    throw new CommandError('invalid_link', 'this link has been turned off — ask the business for a fresh one');
  }
}

export interface ShareView {
  kind: ShareKind;
  id: string;
  tenantId: string;
  businessName: string;
  customerName: string;
  title: string;
  status: string;
  totalCents: number;
  lineItems: { description: string; qty: number; unit_cents: number }[];
  dueOn: string | null;
  /** A quote in 'sent' can still be decided from the link. */
  decidable: boolean;
  /** Quotes only (0013): approving creates a deposit invoice for this much. */
  depositCents?: number;
  /** Sales tax included in totalCents (0023), with the rate for display. */
  taxCents?: number;
  taxRateBps?: number;
  /** Pre-tax subtotal when the document carries tax (ledger-derived; screens never subtract). */
  subtotalCents?: number;
  /** Invoices only (O16): settled so far, what's still owed, and whether the
   * customer may pay part of it from the link (shop setting; never a deposit). */
  paidCents?: number;
  balanceCents?: number;
  partialAllowed?: boolean;
}

/** Load what the customer sees. Read-only; scoped by the token's tenant. */
export async function loadShare(db: Q, secret: string, code: string, nowMs = Date.now()): Promise<ShareView> {
  const c = await verifyShare(secret, code, nowMs);
  await assertLinkFresh(db, c);
  if (c.st === 'portal') throw new CommandError('invalid_link', 'this is a portal link — open it as one');
  if (c.st === 'visit') throw new CommandError('invalid_link', 'this is a visit summary link — open it as one');
  if (c.st === 'estimate') {
    const { rows } = await db.query<{ title: string; status: string; total_cents: string | number; deposit_cents: string | number; tax_cents: string | number; tax_rate_bps: number; line_items: ShareView['lineItems']; customer_name: string; business_name: string }>(
      `select e.title, e.status, e.total_cents, e.deposit_cents, e.tax_cents, e.tax_rate_bps, e.line_items, c.name as customer_name, t.name as business_name
       from estimate e join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id
       join tenant t on t.id = e.tenant_id
       where e.tenant_id = $1 and e.id = $2`,
      [c.tid, c.sub],
    );
    if (rows.length === 0) throw new CommandError('not_found', 'this quote no longer exists');
    const r = rows[0];
    return {
      kind: 'estimate', id: c.sub, tenantId: c.tid, businessName: r.business_name, customerName: r.customer_name,
      title: r.title, status: r.status, totalCents: Number(r.total_cents), lineItems: r.line_items, dueOn: null,
      decidable: r.status === 'sent',
      depositCents: Number(r.deposit_cents) > 0 ? Number(r.deposit_cents) : undefined,
      taxCents: Number(r.tax_cents) > 0 ? Number(r.tax_cents) : undefined,
      taxRateBps: Number(r.tax_cents) > 0 ? Number(r.tax_rate_bps) : undefined,
      subtotalCents: Number(r.tax_cents) > 0 ? documentSubtotal(Number(r.total_cents), Number(r.tax_cents)) : undefined,
    };
  }
  if (c.st === 'job_change') {
    const { rows } = await db.query<{ title: string; status: string; line_items: (ShareView['lineItems'][number] & { approval?: string })[]; customer_name: string; business_name: string }>(
      `select j.title, j.status::text as status, j.line_items, c.name as customer_name, t.name as business_name
       from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
       join tenant t on t.id = j.tenant_id
       where j.tenant_id = $1 and j.id = $2`,
      [c.tid, c.sub],
    );
    if (rows.length === 0) throw new CommandError('not_found', 'this job no longer exists');
    const r = rows[0];
    // The customer sees ONLY the added work waiting on them — not the whole job.
    const pending = (r.line_items ?? []).filter((li) => (li as { approval?: string }).approval === 'pending');
    return {
      kind: 'job_change', id: c.sub, tenantId: c.tid, businessName: r.business_name, customerName: r.customer_name,
      title: r.title, status: pending.length > 0 ? 'pending' : 'decided',
      totalCents: pending.reduce((s, li) => s + li.qty * li.unit_cents, 0), lineItems: pending, dueOn: null,
      decidable: pending.length > 0,
    };
  }
  const { rows } = await db.query<{ title: string; status: string; amount_cents: string | number; tax_cents: string | number; tax_rate_bps: number; line_items: ShareView['lineItems']; due_on: string | Date | null; customer_name: string; business_name: string; paid_cents: string | number; credited_cents: string | number; is_deposit: boolean; allow_partial: boolean | null }>(
    `select i.title, i.status, i.amount_cents, i.tax_cents, i.tax_rate_bps, i.line_items, i.due_on, c.name as customer_name, t.name as business_name,
            i.is_deposit, (select allow_partial_payments from business_settings b where b.tenant_id = i.tenant_id) as allow_partial,
            (select coalesce(sum(p.amount_cents), 0) from payment p where p.tenant_id = i.tenant_id and p.invoice_id = i.id and p.status = 'succeeded') as paid_cents,
            (select coalesce(sum(p.amount_cents), 0) from payment p where p.tenant_id = i.tenant_id and p.invoice_id = i.id and p.status = 'succeeded')
              + (select coalesce(sum(a.amount_cents), 0) from invoice_adjustment a where a.tenant_id = i.tenant_id and a.invoice_id = i.id) as credited_cents
     from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
     join tenant t on t.id = i.tenant_id
     where i.tenant_id = $1 and i.id = $2`,
    [c.tid, c.sub],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'this invoice no longer exists');
  const r = rows[0];
  return {
    kind: 'invoice', id: c.sub, tenantId: c.tid, businessName: r.business_name, customerName: r.customer_name,
    title: r.title, status: r.status, totalCents: Number(r.amount_cents), lineItems: r.line_items,
    dueOn: r.due_on ? new Date(r.due_on as string).toISOString().slice(0, 10) : null,
    decidable: false,
    taxCents: Number(r.tax_cents) > 0 ? Number(r.tax_cents) : undefined,
    taxRateBps: Number(r.tax_cents) > 0 ? Number(r.tax_rate_bps) : undefined,
    subtotalCents: Number(r.tax_cents) > 0 ? documentSubtotal(Number(r.amount_cents), Number(r.tax_cents)) : undefined,
    paidCents: Number(r.paid_cents),
    balanceCents: r.status === 'sent' || r.status === 'overdue' ? balanceDue(Number(r.amount_cents), Number(r.credited_cents)) : 0,
    partialAllowed: !!r.allow_partial && !r.is_deposit,
  };
}

/** The customer's decision on a sent quote, through the real command. */
export async function decideShare(
  db: Q,
  secret: string,
  code: string,
  decision: 'approve' | 'decline' | 'changes',
  note = '',
  now: () => string = () => new Date().toISOString(),
): Promise<{ approved: boolean; jobId?: string; depositInvoiceId?: string; depositShareCode?: string; depositTexted?: boolean }> {
  // The injected clock, not Date.now() (playbook) — a test minted on a fixed date became a time bomb on Oct 1.
  const c = await verifyShare(secret, code, Date.parse(now()));
  await assertLinkFresh(db, c);
  if (c.st !== 'estimate' && c.st !== 'job_change') throw new CommandError('invalid_link', 'this link cannot be decided');

  const { rows: owners } = await db.query<{ id: string }>(
    `select id from app_user where tenant_id = $1 order by (role = 'owner') desc, created_at limit 1`,
    [c.tid],
  );
  if (owners.length === 0) throw new CommandError('not_found', 'this company has no staff');
  const ctx: CommandCtx = { db, tenantId: c.tid, actorId: owners[0].id, actorRole: 'owner', now };

  if (c.st === 'job_change') {
    if (decision === 'changes') throw new CommandError('invalid_decision', 'call or text the shop to adjust added work');
    await decideJobChange(ctx, c.sub, decision === 'approve');
    return { approved: decision === 'approve' };
  }

  if (decision === 'approve') {
    const out = await approveEstimate(ctx, c.sub);
    await logActivity(ctx, 'estimate_approved', 'estimate', c.sub, 'Customer approved via their share link');
    // The /s door builds ctx WITHOUT rails, so approveEstimate can't mint
    // the deposit pay code there (Opus, Sep 23: approve showed the promise
    // but no button). Mint it HERE from the door's own secret — the
    // customer is already on the page; the button matters, not the text.
    let depositShareCode = out.depositShareCode;
    if (out.depositInvoiceId && !depositShareCode) {
      const ep = await shareEpoch(db, c.tid, 'invoice', out.depositInvoiceId);
      depositShareCode = await signJwt(
        { sub: out.depositInvoiceId, tid: c.tid, kind: 'share', st: 'invoice',
          exp: Math.floor(Date.parse(now()) / 1000) + SHARE_DAYS * 86400, ep: ep ?? 0 },
        secret,
      );
    }
    return { approved: true, jobId: out.jobId, depositInvoiceId: out.depositInvoiceId, depositShareCode, depositTexted: out.depositTexted === true };
  }
  if (decision === 'changes') {
    await requestEstimateChanges(ctx, c.sub, note);
    return { approved: false };
  }
  await declineEstimate(ctx, c.sub);
  await logActivity(ctx, 'estimate_declined', 'estimate', c.sub, 'Customer declined via their share link');
  return { approved: false };
}

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);

/** The page the customer sees — self-contained HTML, brand system, no JS
 * beyond the two form posts. Pure string in, string out: unit-testable. */
export function renderSharePage(v: ShareView, opts: { message?: string } = {}): string {
  const isQuote = v.kind === 'estimate';
  const isChange = v.kind === 'job_change';
  const statusLine = isChange
    ? { pending: 'Added work needs your OK', decided: 'All decided — thank you!' }[v.status] ?? v.status
    : isQuote
    ? { sent: 'Waiting for your answer', changes_requested: 'Updating it for you — a new version is on the way', approved: 'Approved — thank you!', declined: 'Declined', draft: 'Being prepared', expired: 'This quote has expired' }[v.status] ?? v.status
    : { sent: v.dueOn ? `Due ${v.dueOn}` : 'Sent', paid: 'Paid — thank you!', overdue: v.dueOn ? `Past due (was due ${v.dueOn})` : 'Past due', draft: 'Being prepared', void: 'Cancelled' }[v.status] ?? v.status;

  const rows = v.lineItems.map((li) =>
    `<tr><td>${esc(li.description)}${li.qty > 1 ? ` &times;${li.qty}` : ''}</td><td class="amt">${money(li.unit_cents)}${li.qty > 1 ? ' ea' : ''}</td></tr>`,
  ).join('');

  const actions = isChange && v.decidable
    ? `<p style="font-size:14px;color:#5C6B7A;margin:14px 0 0">While working on "${esc(v.title)}", the crew found added work that needs your OK before it's billed.</p>
       <form method="post" class="actions">
         <button name="decision" value="approve" class="approve">Approve the added work &middot; ${money(v.totalCents)}</button>
         <button name="decision" value="decline" class="decline">Don't do it — skip this work</button>
       </form>
       <p class="fine">Only what you approve reaches the invoice. Questions? Call or text ${esc(v.businessName)}.</p>`
    : v.decidable
    ? `<form method="post" class="actions">
         <button name="decision" value="approve" class="approve">Approve this quote</button>
         <button name="decision" value="decline" class="decline">No thanks</button>
       </form>
       <details class="changes">
         <summary>Want something changed first?</summary>
         <form method="post" class="actions" style="margin-top:10px">
           <textarea name="note" maxlength="500" rows="3" placeholder="Tell them what you'd like different — price, scope, timing…"></textarea>
           <button name="decision" value="changes" class="decline">Send my request</button>
         </form>
       </details>
       <p class="fine">Approving tells ${esc(v.businessName)} to schedule the work. Questions? Just call or text them.</p>`
    : '';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(v.title)} — ${esc(v.businessName)}</title>
<style>
  body{margin:0;background:#F6F3EC;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;color:#222}
  .wrap{max-width:520px;margin:0 auto;padding:24px 16px}
  .brand{font-weight:900;color:#16213A;font-size:18px;margin-bottom:16px}
  .card{background:#fff;border-radius:16px;padding:20px;box-shadow:0 1px 3px rgba(22,33,58,.08)}
  h1{font-size:20px;margin:0 0 4px}
  .status{display:inline-block;background:#FDF0DC;color:#B35A00;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:800;margin-bottom:14px}
  table{width:100%;border-collapse:collapse;font-size:14px}
  td{padding:7px 0;border-bottom:1px solid #EFEAE0}
  .amt{text-align:right;color:#5C6B7A}
  .total td{border-bottom:none;font-weight:900;font-size:16px}
  .total .amt{color:#D9631E}
  .actions{margin-top:18px;display:grid;gap:8px}
  button{border:0;border-radius:10px;padding:13px;font-size:15px;font-weight:800;cursor:pointer}
  .approve{background:#D9631E;color:#fff}
  .decline{background:transparent;color:#5C6B7A;border:1px solid #D9D2C0}
  .fine{font-size:12px;color:#8A8F98;line-height:1.5}
  .changes{margin-top:12px}
  .changes summary{font-size:13px;font-weight:700;color:#5C6B7A;cursor:pointer}
  .changes textarea{width:100%;box-sizing:border-box;border:1px solid #D9D2C0;border-radius:10px;padding:10px;font-size:14px;font-family:inherit;resize:vertical}
  .msg{background:#E7F5EC;color:#1A7A3E;border-radius:10px;padding:10px 12px;font-size:13px;font-weight:700;margin-bottom:14px}
  .printbar{margin-top:14px;text-align:center}
  .printbtn{background:transparent;color:#5C6B7A;border:1px solid #D9D2C0;font-size:13px;padding:9px 16px}
  @media print{
    body{background:#fff}
    .wrap{max-width:none;padding:0}
    .card{box-shadow:none;border:1px solid #D9D2C0}
    .actions,.printbar,.fine{display:none}
  }
</style></head><body><div class="wrap">
  <div class="brand">${esc(v.businessName)}</div>
  <div class="card">
    ${opts.message ? `<div class="msg">${esc(opts.message)}</div>` : ''}
    <h1>${esc(v.title)}</h1>
    <div class="status">${esc(statusLine)}</div>
    <p style="font-size:13px;color:#5C6B7A;margin:0 0 10px">Prepared for ${esc(v.customerName)}</p>
    <table>${rows}${v.taxCents ? `<tr><td>Sales tax (${((v.taxRateBps ?? 0) / 100).toFixed(2)}%)</td><td class="amt">${money(v.taxCents)}</td></tr>` : ''}<tr class="total"><td>Total</td><td class="amt">${money(v.totalCents)}</td></tr></table>
    ${actions}
    <div class="printbar"><button type="button" class="printbtn" onclick="window.print()">Print / Save as PDF</button></div>
  </div>
  <p class="fine" style="text-align:center;margin-top:14px">Powered by Payrocket</p>
</div></body></html>`;
}

// ---------------------------------------------------------------- visit

export interface VisitView {
  businessName: string;
  customerName: string;
  title: string;
  status: string;
  /** YYYY-MM-DD of the last update — "when we were there" for a done job. */
  date: string | null;
  techs: string[];
  /** CUSTOMER-SAFE on purpose (docs/17 P0-3): only COMPLETED checklist
   * steps. Crew notes (gate codes) and owner expenses (cost internals)
   * never leave the shop; the bill is the customer's money truth. */
  checklist: { text: string; done: true }[];
  /** CUSTOMER-SAFE on purpose (docs/19 #3): only photos owner/dispatcher
   * marked customer_visible (photo.setVisibility) — a tech's photo defaults
   * hidden, same trust boundary as the checklist filter above. */
  photos: { url: string; caption: string | null }[];
  /** The bill, when one exists: status + a fresh signed /s code to view or pay it. */
  invoice: { status: string; totalCents: number; code: string } | null;
}

/**
 * The after-visit summary (docs/15 P1.6): what was done, by whom, the
 * checklist as it was left, receipts, and — when the invoice exists — one tap
 * through to pay it. Minted on job completion and texted to the customer.
 */
export async function loadVisit(db: Q, secret: string, code: string, nowMs = Date.now(), signReadUrls?: (paths: string[], expiresInSec: number) => Promise<Record<string, string>>): Promise<VisitView> {
  const c = await verifyShare(secret, code, nowMs);
  await assertLinkFresh(db, c);
  if (c.st !== 'visit') throw new CommandError('invalid_link', 'not a visit link');

  const { rows } = await db.query<{
    title: string; status: string; checklist: { text: string; done: boolean }[];
    updated_at: string; customer_name: string; business_name: string;
  }>(
    `select j.title, j.status::text as status, j.checklist, j.updated_at::text as updated_at,
            c.name as customer_name, t.name as business_name
     from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
     join tenant t on t.id = j.tenant_id
     where j.tenant_id = $1 and j.id = $2`,
    [c.tid, c.sub],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'this visit no longer exists');
  const j = rows[0];

  const { rows: techs } = await db.query<{ name: string }>(
    `select u.name from job_assignment a join app_user u on u.tenant_id = a.tenant_id and u.id = a.user_id
     where a.tenant_id = $1 and a.job_id = $2 order by (a.role = 'lead') desc, u.name`,
    [c.tid, c.sub],
  );
  // Customer-safe subset only (docs/19 #3): photos staff explicitly marked
  // visible, same filter shape as the completed-checklist line above.
  const { rows: photoRows } = await db.query<{ storage_path: string; caption: string | null }>(
    `select storage_path, caption from job_photo
     where tenant_id = $1 and job_id = $2 and customer_visible order by created_at`,
    [c.tid, c.sub],
  );
  const { rows: invs } = await db.query<{ id: string; status: string; amount_cents: string | number }>(
    `select id, status::text as status, amount_cents from invoice
     where tenant_id = $1 and job_id = $2 and status <> 'void' order by created_at desc limit 1`,
    [c.tid, c.sub],
  );

  let invoice: VisitView['invoice'] = null;
  if (invs.length > 0 && invs[0].status !== 'draft') {
    const invCode = await signJwt(
      { sub: invs[0].id, tid: c.tid, kind: 'share', st: 'invoice', exp: Math.floor(nowMs / 1000) + SHARE_DAYS * 86400, ep: c.ep },
      secret,
    );
    invoice = { status: invs[0].status, totalCents: Number(invs[0].amount_cents), code: invCode };
  }

  return {
    businessName: j.business_name, customerName: j.customer_name, title: j.title, status: j.status,
    date: j.updated_at?.slice(0, 10) ?? null,
    techs: techs.map((t) => t.name),
    checklist: (j.checklist ?? []).filter((c2) => c2.done).map((c2) => ({ text: c2.text, done: true as const })),
    // Private bucket (docs/21 PH1): signed per render, so an old link's
    // photos are minted fresh on every view and never live forever.
    photos: await (async () => {
      if (!signReadUrls || photoRows.length === 0) return [];
      const urls = await signReadUrls(photoRows.map((p) => p.storage_path), 3600).catch(() => ({}) as Record<string, string>);
      return photoRows.filter((p) => urls[p.storage_path]).map((p) => ({ url: urls[p.storage_path], caption: p.caption }));
    })(),
    invoice,
  };
}

// ---------------------------------------------------------------- portal

export interface PortalDoc {
  kind: 'estimate' | 'invoice' | 'job_change';
  id: string;
  title: string;
  status: string;
  totalCents: number;
  date: string | null;
  /** A fresh signed code for THIS document — the row links to /s/<code>. */
  code: string;
}

export interface PortalView {
  businessName: string;
  customerName: string;
  docs: PortalDoc[];
}

/**
 * The customer's persistent page: every quote and invoice this business has
 * for them, newest first, each row carrying its own signed /s code. Pending
 * added-work asks appear too, so nothing waiting on the customer hides. The
 * portal code's sub is the CUSTOMER id; scoping is tenant+customer, so one
 * customer of one business — never a directory of anyone else.
 */
export async function loadPortal(db: Q, secret: string, code: string, nowMs = Date.now()): Promise<PortalView> {
  const c = await verifyShare(secret, code, nowMs);
  await assertLinkFresh(db, c);
  if (c.st !== 'portal') throw new CommandError('invalid_link', 'not a portal link');

  const { rows: head } = await db.query<{ customer_name: string; business_name: string }>(
    `select c.name as customer_name, t.name as business_name
     from customer c join tenant t on t.id = c.tenant_id
     where c.tenant_id = $1 and c.id = $2`,
    [c.tid, c.sub],
  );
  if (head.length === 0) throw new CommandError('not_found', 'this page no longer exists');

  const { rows: ests } = await db.query<{ id: string; title: string; status: string; total_cents: string | number; created_at: string }>(
    `select id, title, status::text as status, total_cents, created_at::text as created_at
     from estimate where tenant_id = $1 and customer_id = $2 and status <> 'draft'
     order by created_at desc limit 25`,
    [c.tid, c.sub],
  );
  const { rows: invs } = await db.query<{ id: string; title: string; status: string; amount_cents: string | number; issued_on: string | null }>(
    `select id, title, status::text as status, amount_cents, issued_on::text as issued_on
     from invoice where tenant_id = $1 and customer_id = $2 and status <> 'draft'
     order by created_at desc limit 25`,
    [c.tid, c.sub],
  );
  const { rows: changes } = await db.query<{ id: string; title: string; line_items: { qty: number; unit_cents: number; approval?: string }[] }>(
    `select id, title, line_items from job
     where tenant_id = $1 and customer_id = $2
       and exists (select 1 from jsonb_array_elements(line_items) li where li->>'approval' = 'pending')
     order by created_at desc limit 10`,
    [c.tid, c.sub],
  );

  const mint = (kind: ShareKind, id: string) => signJwt(
    { sub: id, tid: c.tid, kind: 'share', st: kind, exp: Math.floor(nowMs / 1000) + SHARE_DAYS * 86400, ep: c.ep },
    secret,
  );
  const docs: PortalDoc[] = [];
  for (const j of changes) {
    const pending = (j.line_items ?? []).filter((li) => li.approval === 'pending');
    docs.push({ kind: 'job_change', id: j.id, title: `Added work: ${j.title}`, status: 'needs your OK',
      totalCents: pending.reduce((s, li) => s + li.qty * li.unit_cents, 0), date: null, code: await mint('job_change', j.id) });
  }
  for (const e of ests) docs.push({ kind: 'estimate', id: e.id, title: e.title, status: e.status, totalCents: Number(e.total_cents), date: e.created_at?.slice(0, 10) ?? null, code: await mint('estimate', e.id) });
  for (const i of invs) docs.push({ kind: 'invoice', id: i.id, title: i.title, status: i.status, totalCents: Number(i.amount_cents), date: i.issued_on, code: await mint('invoice', i.id) });

  return { businessName: head[0].business_name, customerName: head[0].customer_name, docs };
}
