// tenant.seedExamples — a brand-new shop's first 60 seconds. An empty app
// teaches nothing; three example customers, a starter price book, one lead
// already in the inbox (so the agent immediately drafts a quote to look at)
// and one job on tomorrow's calendar show the whole loop without the owner
// typing a thing. Refuses on any tenant that already has customers — this
// exists to un-blank a blank slate, never to pollute a live book.
import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, emitOutbox, logActivity, requireRole } from './context.ts';

export interface SeedExamplesResult {
  customers: number;
  priceBookItems: number;
  leads: number;
  jobs: number;
}

const PRICE_BOOK: [name: string, trade: string, cents: number][] = [
  ['Diagnostic visit', '', 8900],
  ['Water heater flush', 'plumbing', 18000],
  ['Drain snake', 'plumbing', 19500],
  ['AC tune-up', 'HVAC', 12900],
  ['Capacitor replacement', 'HVAC', 24500],
  ['Outlet replacement', 'electrical', 14500],
];

export async function seedExamples(ctx: CommandCtx): Promise<SeedExamplesResult> {
  requireRole(ctx, ['owner']);

  const { rows: existing } = await ctx.db.query<{ n: number }>(
    `select count(*)::int as n from customer where tenant_id = $1`,
    [ctx.tenantId],
  );
  if (existing[0].n > 0) {
    throw new CommandError('not_empty', 'this shop already has customers — example data is only for a fresh start');
  }

  // Three customers a trades shop would recognize on sight.
  const custs: [id: string, name: string, phone: string, address: string][] = [
    [newId(), 'Linda Harper', '+15552201145', '482 Maple Grove Dr'],
    [newId(), 'Marcus Webb', '+15552208830', '17 Cypress Bend Ct'],
    [newId(), 'Riverside Apartments (example)', '+15552204410', '600 Riverside Dr'],
  ];
  for (const [id, name, phone, address] of custs) {
    await ctx.db.query(
      `insert into customer (id, tenant_id, name, phone, email, address) values ($1, $2, $3, $4, '', $5)`,
      [id, ctx.tenantId, name, phone, address],
    );
  }

  for (const [name, trade, cents] of PRICE_BOOK) {
    await ctx.db.query(
      `insert into price_book_item (tenant_id, id, name, description, trade, unit, unit_price_cents, active)
       values ($1, $2, $3, '', $4, 'each', $5, true)`,
      [ctx.tenantId, newId(), name, trade, cents],
    );
  }

  // A lead already waiting — its outbox event is what makes the agent draft
  // a quote, so the owner's first Assistant visit has something real in it.
  const leadId = newId();
  await ctx.db.query(
    `insert into lead (id, tenant_id, source, name, phone, email, trade, message)
     values ($1, $2, 'website', 'Dana Ruiz', '+15552209917', '', 'plumbing', 'Water heater is leaking and the shower drains slow — can someone take a look this week?')`,
    [leadId, ctx.tenantId],
  );
  await emitOutbox(ctx, 'lead.created', { leadId, source: 'website', trade: 'plumbing', name: 'Dana Ruiz' });

  // One job on tomorrow's calendar so Schedule isn't a blank grid.
  const jobId = newId();
  const tomorrow = new Date(new Date(ctx.now()).getTime() + 86400_000).toISOString().slice(0, 10);
  await ctx.db.query(
    `insert into job (id, tenant_id, customer_id, title, trade, status, date, address, line_items)
     values ($1, $2, $3, 'AC tune-up (example)', 'HVAC', 'scheduled', $4, $5,
             '[{"description":"AC tune-up","qty":1,"unit_cents":12900}]')`,
    [jobId, ctx.tenantId, custs[0][0], tomorrow, custs[0][3]],
  );

  await logActivity(ctx, 'customer_created', 'tenant', ctx.tenantId,
    'Example data added: 3 customers, a starter price book, 1 lead, 1 scheduled job');

  return { customers: custs.length, priceBookItems: PRICE_BOOK.length, leads: 1, jobs: 1 };
}
