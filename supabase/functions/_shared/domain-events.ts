// Outbox row → DomainEvent (@field-os/agent) — the translation the worker
// runs before decide(). The outbox stores `type` and `created_at` as columns
// and a minimal payload; the agent wants one discriminated union with
// everything a policy may inspect. Some events need ENRICHMENT the emitting
// command didn't (and shouldn't) precompute — e.g. job.completed asks "is
// there an invoice NOW?", which must be answered at drain time, not emit time.
//
// Pure over Q, so PGlite contract tests and the Deno worker run the same code
// (same pattern as commands/*). Unknown or malformed rows map to null: the
// worker publishes them without proposals rather than wedging the drain.

import type { DomainEvent } from '@field-os/agent';
import type { Q } from './commands/context.ts';

export interface OutboxRow {
  id: string;
  tenant_id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: string | Date;
}

const iso = (d: string | Date): string => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export async function toDomainEvent(db: Q, tenantId: string, row: OutboxRow): Promise<DomainEvent | null> {
  const p = row.payload ?? {};
  const at = iso(row.created_at);

  switch (row.type) {
    case 'lead.created': {
      // Emit-time payload: leadId, source, trade, name. Enriched with the
      // lead's own words (the quote drafter's raw material) at drain time.
      const leadId = str(p.leadId);
      if (!leadId) return null;
      const { rows } = await db.query<{ message: string; phone: string | null }>(
        `select message, phone from lead where tenant_id = $1 and id = $2`,
        [tenantId, leadId],
      );
      return {
        type: 'lead.created', at, leadId,
        source: str(p.source) ?? 'other', trade: str(p.trade) ?? '', name: str(p.name) ?? 'Unknown',
        message: rows[0]?.message ?? '', phone: rows[0]?.phone ?? null,
      };
    }

    case 'estimate.changes_requested': {
      const estimateId = str(p.estimateId);
      if (!estimateId) return null;
      const { rows } = await db.query<{ title: string; customer_name: string }>(
        `select e.title, c.name as customer_name from estimate e
         join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id
         where e.tenant_id = $1 and e.id = $2`,
        [tenantId, estimateId],
      );
      if (rows.length === 0) return null;
      return { type: 'estimate.changes_requested', at, estimateId, title: rows[0].title, customerName: rows[0].customer_name, note: str(p.note) ?? '' };
    }

    case 'estimate.approved': {
      const estimateId = str(p.estimateId);
      const jobId = str(p.jobId);
      const customerId = str(p.customerId);
      if (!estimateId || !jobId || !customerId) return null;
      return { type: 'estimate.approved', at, estimateId, jobId, customerId, totalCents: num(p.totalCents) ?? 0 };
    }

    case 'job.completed': {
      // Emit-time payload: jobId, customerId, title. Enriched here with what
      // the invoiceOnCompletion policy actually decides on.
      const jobId = str(p.jobId);
      if (!jobId) return null;
      const { rows } = await db.query<{
        customer_id: string; technician_id: string | null; title: string; amount_cents: string | number; has_invoice: boolean;
        estimate_cents: string | number | null;
      }>(
        `select j.customer_id, j.technician_id, j.title,
                coalesce((select sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int)
                          from jsonb_array_elements(j.line_items) li), 0) as amount_cents,
                exists(select 1 from invoice i where i.tenant_id = $1 and i.job_id = j.id and i.status <> 'void') as has_invoice,
                (select e.total_cents from estimate e
                  where e.tenant_id = $1 and e.id = j.estimate_id and e.status = 'approved') as estimate_cents
         from job j where j.tenant_id = $1 and j.id = $2`,
        [tenantId, jobId],
      );
      if (rows.length === 0) return null;
      const j = rows[0];
      return {
        type: 'job.completed', at, jobId,
        customerId: str(p.customerId) ?? j.customer_id,
        technicianId: j.technician_id,
        hasInvoice: j.has_invoice,
        amount: Number(j.amount_cents) / 100, // policies speak dollars (see @field-os/agent money())
        title: str(p.title) ?? j.title,
        // Exact-match auto-invoicing compares to the APPROVED estimate only.
        estimateTotal: j.estimate_cents === null || j.estimate_cents === undefined ? null : Number(j.estimate_cents) / 100,
      };
    }

    case 'invoice.paid': {
      // Emit-time payload: invoice_id, amount_cents. Enriched with who to
      // thank and where reviews go (business_settings.review_link, 0008).
      const invoiceId = str(p.invoice_id) ?? str(p.invoiceId);
      if (!invoiceId) return null;
      const { rows } = await db.query<{ customer_id: string; amount_cents: string | number; method: string | null; customer_name: string; phone: string; review_link: string; title: string }>(
        `select i.customer_id, i.amount_cents, i.paid_via::text as method, i.title, c.name as customer_name, c.phone,
                coalesce((select review_link from business_settings b where b.tenant_id = i.tenant_id), '') as review_link
         from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
         where i.tenant_id = $1 and i.id = $2`,
        [tenantId, invoiceId],
      );
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        type: 'invoice.paid', at, invoiceId, customerId: r.customer_id,
        amount: (num(p.amount_cents) ?? num(p.amountCents) ?? Number(r.amount_cents)) / 100,
        method: r.method ?? 'card',
        customerName: r.customer_name, phone: r.phone || null, reviewLink: r.review_link,
        title: r.title,
      };
    }

    case 'invoice.partially_paid': {
      // O16: a piece landed and a balance remains — the receipt says both.
      const invoiceId = str(p.invoice_id);
      const amountCents = num(p.amount_cents);
      const remainingCents = num(p.remaining_cents);
      if (!invoiceId || amountCents === null || amountCents === undefined || remainingCents === null || remainingCents === undefined) return null;
      const { rows } = await db.query<{ customer_id: string; customer_name: string; phone: string; title: string }>(
        `select i.customer_id, i.title, c.name as customer_name, c.phone
         from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
         where i.tenant_id = $1 and i.id = $2`,
        [tenantId, invoiceId],
      );
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        type: 'invoice.partially_paid', at, invoiceId, customerId: r.customer_id,
        amount: amountCents / 100, remaining: remainingCents / 100,
        method: str(p.method) ?? 'card',
        customerName: r.customer_name, phone: r.phone || null, title: r.title,
      };
    }

    case 'payment.failed': {
      // Detector-free: the rail webhook precomputed everything (rail-events.ts).
      const invoiceId = str(p.invoiceId);
      const customerId = str(p.customerId);
      if (!invoiceId || !customerId) return null;
      return {
        type: 'payment.failed', at, invoiceId, customerId,
        amount: (num(p.amountCents) ?? 0) / 100,
        reason: str(p.reason) ?? 'payment failed',
      };
    }

    case 'invoice.overdue': {
      // The detector precomputes everything the escalation policy paces on.
      const invoiceId = str(p.invoiceId);
      const customerId = str(p.customerId);
      if (!invoiceId || !customerId) return null;
      return {
        type: 'invoice.overdue', at, invoiceId, customerId,
        amount: num(p.amount) ?? 0,
        daysOverdue: num(p.daysOverdue) ?? 0,
        remindersSent: num(p.remindersSent) ?? 0,
        daysSinceLastReminder: num(p.daysSinceLastReminder),
      };
    }

    case 'share.created': {
      // Emit-time payload: kind, id, code. Enriched with everything the
      // texter policy needs to write a human message — at drain time, so the
      // customer's CURRENT phone number is used.
      const kind = str(p.kind);
      const id = str(p.id);
      const code = str(p.code);
      if ((kind !== 'estimate' && kind !== 'invoice' && kind !== 'job_change') || !id || !code) return null;
      const q = kind === 'estimate'
        ? `select e.title, e.total_cents as cents, c.name as customer_name, c.phone, t.name as business_name
           from estimate e join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id
           join tenant t on t.id = e.tenant_id where e.tenant_id = $1 and e.id = $2`
        : kind === 'job_change'
        ? `select j.title,
                  coalesce((select sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int)
                            from jsonb_array_elements(j.line_items) li where li ->> 'approval' = 'pending'), 0) as cents,
                  c.name as customer_name, c.phone, t.name as business_name
           from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
           join tenant t on t.id = j.tenant_id where j.tenant_id = $1 and j.id = $2`
        : `select i.title, i.amount_cents as cents, c.name as customer_name, c.phone, t.name as business_name
           from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
           join tenant t on t.id = i.tenant_id where i.tenant_id = $1 and i.id = $2`;
      const { rows } = await db.query<{ title: string; cents: string | number; customer_name: string; phone: string; business_name: string }>(q, [tenantId, id]);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        type: 'share.created', at, shareKind: kind, entityId: id, code,
        title: r.title, totalCents: Number(r.cents), businessName: r.business_name,
        customerName: r.customer_name, phone: r.phone || null,
      };
    }

    case 'job.change_proposed': {
      const jobId = str(p.jobId);
      const description = str(p.description);
      if (!jobId || !description) return null;
      const { rows } = await db.query<{ title: string; customer_name: string }>(
        `select j.title, c.name as customer_name from job j
         join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
         where j.tenant_id = $1 and j.id = $2`,
        [tenantId, jobId],
      );
      if (rows.length === 0) return null;
      return { type: 'job.change_proposed', at, jobId, title: rows[0].title, customerName: rows[0].customer_name, description, qty: num(p.qty) ?? 1, unitCents: num(p.unitCents) ?? 0 };
    }

    case 'job.change_decided': {
      const jobId = str(p.jobId);
      if (!jobId) return null;
      const { rows } = await db.query<{ title: string; customer_name: string }>(
        `select j.title, c.name as customer_name from job j
         join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
         where j.tenant_id = $1 and j.id = $2`,
        [tenantId, jobId],
      );
      if (rows.length === 0) return null;
      return { type: 'job.change_decided', at, jobId, title: rows[0].title, customerName: rows[0].customer_name, approved: p.approved === true, amountCents: num(p.amountCents) ?? 0 };
    }

    case 'job.created': {
      // Emitted by the plan-visit detector (0014). Enriched with the job as
      // it stands so the autoAssign policy can staff it (or route to a
      // person when nobody fits).
      const jobId = str(p.jobId);
      if (!jobId) return null;
      const { rows } = await db.query<{ technician_id: string | null; trade: string; date: string | Date | null; title: string; address: string; start_at: string | null; end_at: string | null }>(
        `select technician_id, trade, date, title, address, start_at, end_at from job where tenant_id = $1 and id = $2`,
        [tenantId, jobId],
      );
      if (rows.length === 0) return null;
      const j = rows[0];
      return {
        type: 'job.created', at, jobId,
        technicianId: j.technician_id, trade: j.trade,
        date: j.date ? new Date(j.date as string).toISOString().slice(0, 10) : '',
        title: j.title, address: j.address || undefined,
        startTime: j.start_at ?? undefined, endTime: j.end_at ?? undefined,
      };
    }

    case 'message.received': {
      // Emit-time payload: messageId, customerId. Enriched with the message
      // body (the triage regexes' input) at drain time.
      const messageId = str(p.messageId);
      const customerId = str(p.customerId);
      if (!messageId || !customerId) return null;
      const { rows } = await db.query<{ body: string }>(
        `select body from message where tenant_id = $1 and id = $2`,
        [tenantId, messageId],
      );
      if (rows.length === 0) return null;
      return { type: 'message.received', at, threadId: customerId, customerId, text: rows[0].body };
    }

    case 'digest.evening': {
      // Emit-time payload has everything (detectEveningDigest computed it
      // all at emit time, unlike most cases here) — no enrichment query needed.
      const date = str(p.date);
      if (!date) return null;
      return {
        type: 'digest.evening', at, date,
        jobsCompleted: num(p.jobsCompleted) ?? 0,
        collected: (num(p.collectedCents) ?? 0) / 100,
        quotesOut: num(p.quotesOut) ?? 0,
        needsAttention: num(p.needsAttention) ?? 0,
      };
    }

    case 'estimate.stale': {
      // O13. Enrich at drain time AND re-check the silence: a quote approved,
      // declined or replied to between the sweep and the drain maps to nothing.
      const estimateId = str(p.estimateId);
      if (!estimateId) return null;
      const { rows } = await db.query<{ title: string; total_cents: string | number; customer_id: string; name: string; phone: string; business: string; answered: boolean }>(
        `select e.title, e.total_cents, e.customer_id, c.name, c.phone, t.name as business,
                exists (select 1 from message m where m.tenant_id = e.tenant_id and m.customer_id = e.customer_id
                          and m.direction = 'in' and m.created_at > e.sent_at) as answered
         from estimate e join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id
         join tenant t on t.id = e.tenant_id
         where e.tenant_id = $1 and e.id = $2 and e.status = 'sent'`,
        [tenantId, estimateId],
      );
      if (rows.length === 0 || rows[0].answered) return null;
      const r = rows[0];
      return {
        type: 'estimate.stale', at, estimateId, customerId: r.customer_id, title: r.title,
        totalCents: Number(r.total_cents), daysSinceSent: num(p.daysSinceSent) ?? 0,
        customerName: r.name, phone: r.phone?.trim() ? r.phone : null, businessName: r.business,
      };
    }

    default:
      return null; // no policy speaks this event yet; publish without proposals
  }
}
