// The command layer's runtime contract. Commands are pure functions over a
// SQL handle that is ALREADY inside a transaction — they never begin/commit
// themselves, so the same code runs under PGlite in tests and under
// postgres-js in the Edge Functions. Every statement a command issues is
// scoped by ctx.tenantId explicitly (service role bypasses RLS by design;
// explicit scoping is the discipline that replaces it — ADR-3).
//
// Operations-spine only (Sep 1 decision): nothing in this directory touches a
// payment rail. Invoice issuance writes our own ledger via ledger-write.

import { newId } from '@field-os/types';

import type { Messaging } from '../messaging.ts';
import type { PushSender } from '../push.ts';

/** Minimal parameterized-query surface both PGlite and postgres-js can satisfy. */
export interface Q {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface CommandCtx {
  db: Q;
  tenantId: string;
  /** The acting user (owner/dispatcher/technician) — stamped on the activity log. */
  actorId: string;
  actorRole: 'owner' | 'dispatcher' | 'technician';
  /** Injected clock, ISO string (playbook: no Date.now() without injection). */
  now: () => string;
  /** Messaging rails (_shared/messaging.ts) — only the executor's send actions
   * use them; commands that don't message never touch this. Absent → sends refuse. */
  rails?: Messaging;
  /** Expo push (_shared/push.ts) — docs/19 #4, same injection pattern as
   * rails above. Absent → notifyTeam sends SMS only, exactly like today. */
  push?: PushSender;
  /** Vendor money calls, INJECTED by the transport (commands/index.ts builds
   * them from env) so this layer stays pure and PGlite-testable. Absent →
   * the command refuses honestly rather than pretending. */
  vendor?: {
    /** Refund a Stripe PaymentIntent in full. Called LAST in the command's
     * transaction: a vendor failure throws and rolls the books back. */
    stripeRefund?: (paymentIntentId: string, amountCents: number, metadata: Record<string, string>) => Promise<{ id: string }>;
  };
  /** A text-generation model, INJECTED by the transport (_shared/ai.ts reads
   * ANTHROPIC_API_KEY). Absent → AI-assisted commands fall back to their
   * deterministic drafts and say so; nothing pretends a model ran. */
  ai?: { complete: (system: string, user: string, maxTokens?: number) => Promise<string> };
  /** Supabase Storage calls, INJECTED by the transport (commands/index.ts
   * builds them from env, same pattern as vendor above) — job photos
   * (docs/19 #3). Absent → photo.requestUpload refuses honestly. */
  storage?: {
    /** A one-time signed PUT URL for a brand-new object at `path`. */
    signUpload?: (path: string) => Promise<{ uploadUrl: string }>;
    /** Short-lived signed READ URLs for already-uploaded paths (docs/21 PH1:
     * the bucket is private). Paths that fail to sign are simply absent. */
    signReadUrls?: (paths: string[], expiresInSec: number) => Promise<Record<string, string>>;
    /** Best-effort delete of the stored object; callers still remove their
     * own DB row even if this throws. */
    remove?: (path: string) => Promise<void>;
  };
}

/** A command refusal the caller can map to a 4xx — as opposed to a bug. */
export class CommandError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}

export function requireRole(ctx: CommandCtx, roles: CommandCtx['actorRole'][]): void {
  if (!roles.includes(ctx.actorRole)) {
    throw new CommandError('forbidden', `${ctx.actorRole} may not perform this command`);
  }
}

/** Technicians act only on jobs they are on — directly (job.technician_id) or through job_assignment; office
 * roles pass. Security review r5 (M4): several job-scoped commands checked the role but not the job, so any tech
 * could add change orders, bill, log expenses or read internal photos on any job in the shop. */
export async function requireOnJob(ctx: CommandCtx, jobId: string): Promise<void> {
  if (ctx.actorRole !== 'technician') return;
  const { rows } = await ctx.db.query<{ ok: number }>(
    `select 1 as ok from job j where j.tenant_id = $1 and j.id = $2
       and (j.technician_id = $3 or exists (select 1 from job_assignment ja where ja.tenant_id = j.tenant_id and ja.job_id = j.id and ja.user_id = $3))`,
    [ctx.tenantId, jobId, ctx.actorId],
  );
  if (rows.length === 0) throw new CommandError('forbidden', 'you are not on this job');
}

/** One activity_log row per command — rule 4: no unlogged action. */
export async function logActivity(
  ctx: CommandCtx,
  action: string,
  entityType: string,
  entityId: string,
  description: string,
): Promise<void> {
  await ctx.db.query(
    `insert into activity_log (id, tenant_id, actor_id, actor_role, action, entity_type, entity_id, description)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [newId(), ctx.tenantId, ctx.actorId, ctx.actorRole, action, entityType, entityId, description],
  );
}

/** Transactional-outbox write — same transaction as the domain row, always. */
export async function emitOutbox(ctx: CommandCtx, type: string, payload: Record<string, unknown>): Promise<string> {
  const id = newId();
  await ctx.db.query(
    `insert into domain_event_outbox (id, tenant_id, type, payload) values ($1, $2, $3, $4)`,
    [id, ctx.tenantId, type, payload],
  );
  return id;
}

/** Line items as the schema stores them: description, qty, unit_cents. */
export interface LineItemIn {
  description: string;
  qty: number;
  unitCents: number;
  /** false = exempt from sales tax (labor in labor-exempt states) — 0023. */
  taxable?: boolean;
}

export function normalizeLineItems(items: LineItemIn[] | undefined): { rows: object[]; totalCents: number } {
  const rows = (items ?? []).map((li) => {
    if (!li.description?.trim()) throw new CommandError('invalid_line_item', 'line item needs a description');
    if (!Number.isInteger(li.qty) || li.qty <= 0) throw new CommandError('invalid_line_item', 'qty must be a positive integer');
    if (!Number.isInteger(li.unitCents) || li.unitCents < 0) throw new CommandError('invalid_line_item', 'unit_cents must be non-negative integer cents');
    // `taxable` is stored only when explicitly false — the default (taxed)
    // stays implicit so existing rows and payloads are unchanged.
    return li.taxable === false
      ? { description: li.description.trim(), qty: li.qty, unit_cents: li.unitCents, taxable: false }
      : { description: li.description.trim(), qty: li.qty, unit_cents: li.unitCents };
  });
  const totalCents = rows.reduce((s, r: { qty: number; unit_cents: number }) => s + r.qty * r.unit_cents, 0);
  return { rows, totalCents };
}

/** The tenant's default sales-tax rate in basis points (0023); 0 when unset. */
export async function tenantTaxRateBps(ctx: CommandCtx): Promise<number> {
  const { rows } = await ctx.db.query<{ tax_rate_bps: number }>(
    `select tax_rate_bps from business_settings where tenant_id = $1`,
    [ctx.tenantId],
  );
  return Number(rows[0]?.tax_rate_bps ?? 0);
}
