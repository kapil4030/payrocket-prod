// plan.create / cancel / list — maintenance plans (0014): the recurring
// service agreement. The plan holds WHAT and HOW OFTEN; the daily detector
// (detectors.ts generatePlanVisits) turns each due date into an ordinary
// JOB that flows through the normal spine, so plan revenue is ledger
// revenue like any other — no parallel money path.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import type { LineItemIn } from './context.ts';
import { CommandError, logActivity, normalizeLineItems, requireRole } from './context.ts';

export interface ServicePlanRow {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  trade: string;
  cadence_months: number;
  visit_price_cents: string | number;
  status: 'active' | 'paused' | 'cancelled';
  next_visit_on: string;
}

const COLS = `p.id, p.customer_id, c.name as customer_name, p.name, p.trade, p.cadence_months,
              p.visit_price_cents, p.status::text as status, p.next_visit_on::text as next_visit_on`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface CreatePlanInput {
  customerId: string;
  name: string;
  trade?: string;
  cadenceMonths: number;
  lineItems: LineItemIn[];
  /** First visit date, YYYY-MM-DD; defaults to one cadence from today. */
  firstVisitOn?: string;
}

export async function createPlan(ctx: CommandCtx, input: CreatePlanInput): Promise<ServicePlanRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  if (!name) throw new CommandError('invalid_plan', 'give the plan a name');
  const cadence = input.cadenceMonths;
  if (!Number.isInteger(cadence) || cadence < 1 || cadence > 24) {
    throw new CommandError('invalid_plan', 'cadenceMonths must be 1–24');
  }
  const { rows: items, totalCents } = normalizeLineItems(input.lineItems);
  if (items.length === 0) throw new CommandError('invalid_plan', 'a plan needs at least one line item per visit');

  const { rows: cust } = await ctx.db.query<{ id: string }>(
    `select id from customer where tenant_id = $1 and id = $2`,
    [ctx.tenantId, input.customerId],
  );
  if (cust.length === 0) throw new CommandError('not_found', 'no such customer');

  let first = input.firstVisitOn?.trim();
  if (first !== undefined && first !== '' && !DATE.test(first)) throw new CommandError('invalid_plan', 'firstVisitOn is YYYY-MM-DD');
  if (!first) {
    const d = new Date(`${ctx.now().slice(0, 10)}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + cadence);
    first = d.toISOString().slice(0, 10);
  }

  const id = newId();
  const { rows } = await ctx.db.query<ServicePlanRow>(
    `with ins as (
       insert into service_plan (tenant_id, id, customer_id, name, trade, cadence_months, visit_price_cents, line_items, next_visit_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date) returning *
     ) select ${COLS} from ins p join customer c on c.tenant_id = $1 and c.id = p.customer_id`,
    [ctx.tenantId, id, input.customerId, name, input.trade?.trim() ?? '', cadence, totalCents, items, first],
  );
  await logActivity(ctx, 'plan_created', 'customer', input.customerId,
    `Maintenance plan: ${name}, every ${cadence} month${cadence === 1 ? '' : 's'}, first visit ${first}`);
  return rows[0];
}

export async function cancelPlan(ctx: CommandCtx, planId: string): Promise<ServicePlanRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query<ServicePlanRow>(
    `with upd as (
       update service_plan set status = 'cancelled' where tenant_id = $1 and id = $2 and status <> 'cancelled' returning *
     ) select ${COLS} from upd p join customer c on c.tenant_id = $1 and c.id = p.customer_id`,
    [ctx.tenantId, planId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such active plan');
  await logActivity(ctx, 'plan_cancelled', 'customer', rows[0].customer_id, `Plan cancelled: ${rows[0].name}`);
  return rows[0];
}

export async function listPlans(ctx: CommandCtx, input: { customerId?: string } = {}): Promise<ServicePlanRow[]> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const { rows } = await ctx.db.query<ServicePlanRow>(
    `select ${COLS} from service_plan p join customer c on c.tenant_id = p.tenant_id and c.id = p.customer_id
     where p.tenant_id = $1 and ($2::text is null or p.customer_id = $2) and p.status <> 'cancelled'
     order by p.next_visit_on`,
    [ctx.tenantId, input.customerId?.trim() || null],
  );
  return rows;
}
