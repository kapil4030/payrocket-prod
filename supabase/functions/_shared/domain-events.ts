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
      const leadId = str(p.leadId);
      if (!leadId) return null;
      return { type: 'lead.created', at, leadId, source: str(p.source) ?? 'other', trade: str(p.trade) ?? '', name: str(p.name) ?? 'Unknown' };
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
      }>(
        `select j.customer_id, j.technician_id, j.title,
                coalesce((select sum((li ->> 'qty')::int * (li ->> 'unit_cents')::int)
                          from jsonb_array_elements(j.line_items) li), 0) as amount_cents,
                exists(select 1 from invoice i where i.tenant_id = $1 and i.job_id = j.id and i.status <> 'void') as has_invoice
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

    default:
      return null; // no policy speaks this event yet; publish without proposals
  }
}
