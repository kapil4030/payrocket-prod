// invoice.createFromJob / create (standalone) / send / void — spine step 4,
// the END of the spine for now (Sep-1 decision: money flows deferred — an
// invoice is created and SENT here; collection, settlement, and rails come
// later and nothing in this file touches a vendor).
//
// The money math is the ledger's (rule 3): sending an invoice writes the
// balanced invoice_issued event (receivables / revenue) through the
// @field-os/ledger builder; voiding a sent invoice writes invoice_voided.
// Amounts are recomputed from line items in cents — never trusted.

import { newId } from '@field-os/types';
import { invoiceIssued, invoiceVoided } from '@field-os/ledger';
import type { LedgerEvent } from '@field-os/ledger';

import type { CommandCtx, LineItemIn } from './context.ts';
import { CommandError, logActivity, normalizeLineItems, requireRole } from './context.ts';

export interface InvoiceRow {
  id: string;
  customer_id: string;
  job_id: string | null;
  estimate_id: string | null;
  title: string;
  amount_cents: string | number;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
  issued_on: string | null;
  due_on: string | null;
}

const RETURNING = 'id, customer_id, job_id, estimate_id, title, amount_cents, status, issued_on, due_on';
const NET_DAYS = 14;

/** Write a ledger event built by @field-os/ledger through the parameterized-Q
 * path (the Edge wrapper and PGlite tests share it). Same shape as
 * ledger-write.ts: event + postings in the caller's transaction; the deferred
 * trigger re-proves balance at commit; idempotency key makes retries safe. */
async function writeLedger(ctx: CommandCtx, ev: LedgerEvent, idempotencyKey: string): Promise<string> {
  const { rows: existing } = await ctx.db.query<{ id: string }>(
    `select id from ledger_event where tenant_id = $1 and idempotency_key = $2 limit 1`,
    [ctx.tenantId, idempotencyKey],
  );
  if (existing.length) return existing[0].id;

  const eventId = newId();
  const refs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev.refs)) {
    if (v !== undefined && v !== null) refs[k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase())] = v;
  }
  await ctx.db.query(
    `insert into ledger_event (id, tenant_id, kind, at, amount_cents, memo, refs, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [eventId, ctx.tenantId, ev.kind, ev.at, ev.amountCents, ev.memo, JSON.stringify(refs), idempotencyKey],
  );
  let seq = 0;
  for (const p of ev.postings) {
    await ctx.db.query(
      `insert into ledger_posting (id, tenant_id, event_id, account, delta_cents, seq) values ($1, $2, $3, $4, $5, $6)`,
      [newId(), ctx.tenantId, eventId, p.account, p.deltaCents, seq++],
    );
  }
  return eventId;
}

/** Completed work → a draft invoice carrying the job's line items. */
export async function createInvoiceFromJob(ctx: CommandCtx, jobId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows: jobs } = await ctx.db.query<{
    id: string; customer_id: string; estimate_id: string | null; title: string; status: string; line_items: unknown;
  }>(
    `select id, customer_id, estimate_id, title, status, line_items from job where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, jobId],
  );
  if (jobs.length === 0) throw new CommandError('not_found', 'no such job in this tenant');
  const job = jobs[0];
  if (job.status !== 'completed') throw new CommandError('not_completed', 'finish the job before invoicing it');
  const all = (job.line_items as { description: string; qty: number; unit_cents: number; approval?: string }[]) ?? [];
  // Change orders: pending or declined added work is NEVER billable — only
  // what the customer OK'd (or ordinary lines with no approval field) bills.
  const items = all.filter((li) => li.approval !== 'pending' && li.approval !== 'declined')
    .map(({ approval: _a, ...li }) => li);
  if (items.length === 0) throw new CommandError('no_line_items', 'add a line item to invoice this job');
  const amountCents = items.reduce((s, li) => s + li.qty * li.unit_cents, 0);

  const id = newId();
  const { rows } = await ctx.db.query<InvoiceRow>(
    `insert into invoice (id, tenant_id, customer_id, job_id, estimate_id, title, line_items, amount_cents, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'draft')
     returning ${RETURNING}`,
    [id, ctx.tenantId, job.customer_id, jobId, job.estimate_id, job.title, JSON.stringify(items), amountCents],
  );
  await logActivity(ctx, 'invoice_created', 'invoice', id, `Invoice drafted for ${job.title}`);
  return rows[0];
}

/** A standalone invoice (no job) — counter sales, callbacks, misc. */
export async function createInvoice(ctx: CommandCtx, input: { customerId: string; title: string; lineItems: LineItemIn[] }): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const title = input.title?.trim();
  if (!title) throw new CommandError('invalid_invoice', 'invoice needs a title');
  const { rows: customer } = await ctx.db.query(`select id from customer where tenant_id = $1 and id = $2`, [ctx.tenantId, input.customerId]);
  if (customer.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');
  const { rows: items, totalCents } = normalizeLineItems(input.lineItems);
  if (items.length === 0) throw new CommandError('no_line_items', 'an invoice needs at least one line item');

  const id = newId();
  const { rows } = await ctx.db.query<InvoiceRow>(
    `insert into invoice (id, tenant_id, customer_id, title, line_items, amount_cents, status)
     values ($1, $2, $3, $4, $5, $6, 'draft')
     returning ${RETURNING}`,
    [id, ctx.tenantId, input.customerId, title, JSON.stringify(items), totalCents],
  );
  await logActivity(ctx, 'invoice_created', 'invoice', id, `Invoice drafted: ${title}`);
  return rows[0];
}

/**
 * Send the invoice: draft → sent, due in NET_DAYS, the job (if any) marked
 * invoiced, and the balanced invoice_issued ledger event written — receivable
 * up, revenue up. This is where the spine currently ENDS; nothing here
 * collects money.
 */
export async function sendInvoice(ctx: CommandCtx, invoiceId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows: found } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  if (found[0].status !== 'draft') throw new CommandError('not_draft', 'only a draft invoice can be sent');
  const inv = found[0];

  const issuedOn = ctx.now().slice(0, 10);
  const dueOn = new Date(new Date(ctx.now()).getTime() + NET_DAYS * 86400_000).toISOString().slice(0, 10);
  const { rows } = await ctx.db.query<InvoiceRow>(
    `update invoice set status = 'sent', issued_on = $3, due_on = $4 where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, invoiceId, issuedOn, dueOn],
  );
  if (inv.job_id) {
    await ctx.db.query(
      `update job set status = 'invoiced', updated_at = now() where tenant_id = $1 and id = $2 and status = 'completed'`,
      [ctx.tenantId, inv.job_id],
    );
  }

  // The ledger builder does the money math (dollars in, balanced postings out).
  const ev = invoiceIssued(ctx.now(), Number(inv.amount_cents) / 100, {
    invoiceId, jobId: inv.job_id ?? undefined, estimateId: inv.estimate_id ?? undefined, customerId: inv.customer_id,
  }, `Invoice sent: ${inv.title}`);
  await writeLedger(ctx, ev, `invoice_issued:${invoiceId}`);
  await logActivity(ctx, 'invoice_sent', 'invoice', invoiceId, `Invoice sent: ${inv.title}`);
  return rows[0];
}

/** Cancel a sent invoice before collection — writes the reversing ledger event. */
export async function voidInvoice(ctx: CommandCtx, invoiceId: string): Promise<InvoiceRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows: found } = await ctx.db.query<InvoiceRow>(
    `select ${RETURNING} from invoice where tenant_id = $1 and id = $2 for update`,
    [ctx.tenantId, invoiceId],
  );
  if (found.length === 0) throw new CommandError('not_found', 'no such invoice in this tenant');
  const inv = found[0];
  if (inv.status !== 'sent' && inv.status !== 'overdue' && inv.status !== 'draft') {
    throw new CommandError('not_voidable', 'a paid invoice cannot be voided — refund it instead (later spine)');
  }

  const { rows } = await ctx.db.query<InvoiceRow>(
    `update invoice set status = 'void' where tenant_id = $1 and id = $2 returning ${RETURNING}`,
    [ctx.tenantId, invoiceId],
  );
  if (inv.job_id) {
    await ctx.db.query(
      `update job set status = 'completed', updated_at = now() where tenant_id = $1 and id = $2 and status = 'invoiced'`,
      [ctx.tenantId, inv.job_id],
    );
  }
  if (inv.status !== 'draft') {
    // Only a SENT invoice reached the books; voiding a draft reverses nothing.
    const ev = invoiceVoided(ctx.now(), Number(inv.amount_cents) / 100, {
      invoiceId, jobId: inv.job_id ?? undefined, estimateId: inv.estimate_id ?? undefined, customerId: inv.customer_id,
    }, `Invoice voided: ${inv.title}`);
    await writeLedger(ctx, ev, `invoice_voided:${invoiceId}`);
  }
  await logActivity(ctx, 'invoice_voided', 'invoice', invoiceId, `Invoice voided: ${inv.title}`);
  return rows[0];
}
