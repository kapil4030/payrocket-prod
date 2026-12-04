// tenant.seedDemoStory — the WEEKLY PUBLIC DEMO's dataset.
//
// seedExamples() (seed.ts) is a brand-new shop's first 60 seconds — deliberately
// thin, three customers and one job, so an owner never stares at someone else's
// data on day one. The public demo a stranger explores from payrocket.ai is a
// different audience: it needs to look like "Summit Heating & Air" has been
// running for months. This seeds THAT story — a full book of customers, jobs in
// every stage, money that has actually moved through the real ledger, a
// maintenance-plan customer, an overdue bill the agent is already nagging
// about, fresh leads, and message history on both legs.
//
// Every write goes through the REAL commands (estimate -> job -> invoice ->
// payment) so the ledger, activity log and status machine stay exactly as
// consistent as a real shop's (rule 3: never hand-roll money math). The only
// liberty taken is the injected clock: each "day" of the story gets its own
// ctx.now() so dates spread across a believable week instead of everything
// landing at the moment the weekly reseed runs. notifyTeam/SMS/push are no-ops
// here because the base ctx carries no rails/push (same reason reseedDemo's own
// ctx omits them: the weekly reseed must never text a real phone).
//
// Called ONLY by reseedDemo() right after a brand-new tenant is created — never
// safe to run against a tenant that might already have data (unlike
// seedExamples(), this has no not_empty guard of its own).

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { logActivity } from './context.ts';
import { createCustomer } from './customers.ts';
import { createUser } from './users.ts';
import { createCrew, assignCrew, assignTechnician, advanceJobStatus } from './jobs.ts';
import { createEstimate, sendEstimate, approveEstimate, declineEstimate } from './estimates.ts';
import { createInvoiceFromJob, sendInvoice, recordPayment } from './invoices.ts';
import { createPlan } from './plans.ts';
import { createLead } from './leads.ts';

export interface SeedDemoStoryResult {
  customers: number;
  technicians: number;
  crews: number;
  priceBookItems: number;
  leads: number;
  quotes: number;
  jobsPaid: number;
  jobsOverdue: number;
  jobsPartiallyPaid: number;
  jobsInProgress: number;
  jobsUpcoming: number;
  plans: number;
  messages: number;
}

const PRICE_BOOK: [name: string, trade: string, cents: number][] = [
  ['Diagnostic visit', '', 8900],
  ['Water heater flush', 'plumbing', 18000],
  ['Drain snake', 'plumbing', 19500],
  ['Water heater replacement (40 gal)', 'plumbing', 185000],
  ['Sewer camera inspection', 'plumbing', 22500],
  ['AC tune-up', 'HVAC', 12900],
  ['Capacitor replacement', 'HVAC', 24500],
  ['Mini-split install (per zone)', 'HVAC', 320000],
  ['Outlet replacement', 'electrical', 14500],
  ['Panel upgrade (100A to 200A)', 'electrical', 280000],
];

function daysFrom(iso: string, n: number): string {
  return new Date(new Date(iso).getTime() + n * 86400_000).toISOString();
}
function dateOnly(iso: string): string {
  return iso.slice(0, 10);
}
function atHour(iso: string, hour: number): string {
  return `${dateOnly(iso)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
}

export async function seedDemoStory(ctx: CommandCtx): Promise<SeedDemoStoryResult> {
  const today = ctx.now();
  const ctxAt = (iso: string): CommandCtx => ({ ...ctx, now: () => iso });

  // ---------------------------------------------------------------- team
  const derek = await createUser(ctx, { role: 'technician', name: 'Derek Sato', phone: '+15552301001' });
  const jamal = await createUser(ctx, { role: 'technician', name: 'Jamal Booker', phone: '+15552301002' });
  const ellie = await createUser(ctx, { role: 'technician', name: 'Ellie Vance', phone: '+15552301003' });
  await createUser(ctx, { role: 'dispatcher', name: 'Angela Price', phone: '+15552301004' });
  const crew = await createCrew(ctx, { name: 'North Crew', memberIds: [derek.id, jamal.id], leadId: derek.id, color: '#2E8A8A' });

  // ------------------------------------------------------------ price book
  for (const [name, trade, cents] of PRICE_BOOK) {
    await ctx.db.query(
      `insert into price_book_item (tenant_id, id, name, description, trade, unit, unit_price_cents, active)
       values ($1, $2, $3, '', $4, 'each', $5, true)`,
      [ctx.tenantId, newId(), name, trade, cents],
    );
  }

  // ------------------------------------------------------------- customers
  const mk = (name: string, phone: string, address: string) => createCustomer(ctx, { name, phone, address });
  const linda = await mk('Linda Harper', '+15552201145', '482 Maple Grove Dr, Bellevue, WA');
  const marcus = await mk('Marcus Webb', '+15552208830', '17 Cypress Bend Ct, Renton, WA');
  const priya = await mk('Priya Nair', '+15552204471', '2210 Fremont Ave N, Seattle, WA');
  const whitmore = await mk('The Whitmore Family', '+15552206612', '905 Lake Washington Blvd, Kirkland, WA');
  const riverside = await mk('Riverside Apartments', '+15552204410', '600 Riverside Dr, Seattle, WA');
  const reyes = await mk('Tom & Carla Reyes', '+15552209944', '44 Alder Crest Way, Issaquah, WA');
  const diane = await mk('Diane Okafor', '+15552207723', '1180 Cedar Park Ave, Bothell, WA');
  const northgate = await mk('Northgate Dental', '+15552203398', '310 Northgate Way, Seattle, WA');
  const hank = await mk('Hank Esposito', '+15552205567', '77 Juniper Hollow Rd, Redmond, WA');
  const lindqvist = await mk('The Lindqvists', '+15552208812', '512 Birchwood Ln, Sammamish, WA');

  // --------------------------------------------------------- fresh leads
  await createLead(ctx, {
    source: 'website', name: 'Sam Okafor', phone: '+15552209917', trade: 'plumbing',
    message: 'Garbage disposal is jammed and making a grinding noise under the sink.',
  });
  await createLead(ctx, {
    source: 'phone', name: 'Patricia Lin', phone: '+15552206654', trade: 'HVAC',
    message: "Furnace won't kick on even though the pilot light looks fine.",
  });

  // ----------------------------------------------------- quotes out (2)
  const pendingEst = await createEstimate(ctx, {
    customerId: diane.id, title: 'Mini-split install — primary bedroom', trade: 'HVAC',
    lineItems: [{ description: 'Mini-split install (per zone)', qty: 1, unitCents: 320000 }],
  });
  await sendEstimate(ctx, pendingEst.id);

  const declinedEst = await createEstimate(ctx, {
    customerId: reyes.id, title: 'Water heater replacement', trade: 'plumbing',
    lineItems: [{ description: 'Water heater replacement (40 gal)', qty: 1, unitCents: 185000 }],
  });
  await sendEstimate(ctx, declinedEst.id);
  await declineEstimate(ctx, declinedEst.id);

  // ------------------------------------------------------ job lifecycle
  async function runJob(opts: {
    customerId: string; title: string; trade: string;
    lineItems: { description: string; qty: number; unitCents: number }[];
    dayOffset: number; // relative to "today" (the reseed moment); negative = past
    crewId?: string; technicianId?: string;
    advanceTo: 'scheduled' | 'in_progress' | 'invoiced';
    pay?: { method: 'card' | 'ach' | 'check' | 'cash'; amountCents?: number };
  }): Promise<string> {
    const happenedAt = daysFrom(today, opts.dayOffset);
    const c = ctxAt(happenedAt);
    const est = await createEstimate(c, { customerId: opts.customerId, title: opts.title, trade: opts.trade, lineItems: opts.lineItems });
    await sendEstimate(c, est.id);
    const { jobId } = await approveEstimate(c, est.id);
    const slot = { date: dateOnly(happenedAt), startAt: atHour(happenedAt, 9), endAt: atHour(happenedAt, 11) };
    if (opts.crewId) await assignCrew(c, jobId, { crewId: opts.crewId, ...slot });
    else await assignTechnician(c, jobId, opts.technicianId!, slot);
    if (opts.advanceTo === 'scheduled') return jobId;

    await advanceJobStatus(c, jobId); // scheduled -> en_route
    await advanceJobStatus(c, jobId); // en_route -> in_progress
    if (opts.advanceTo === 'in_progress') return jobId;

    await advanceJobStatus(c, jobId); // in_progress -> completed
    const inv = await createInvoiceFromJob(c, jobId);
    await sendInvoice(c, inv.id);
    if (opts.pay) await recordPayment(c, { invoiceId: inv.id, method: opts.pay.method, amountCents: opts.pay.amountCents });
    return jobId;
  }

  // past, completed + paid in full (3)
  await runJob({
    customerId: marcus.id, title: 'Drain snake — kitchen sink', trade: 'plumbing',
    lineItems: [{ description: 'Drain snake', qty: 1, unitCents: 19500 }],
    dayOffset: -9, technicianId: jamal.id, advanceTo: 'invoiced', pay: { method: 'cash' },
  });
  await runJob({
    customerId: whitmore.id, title: 'AC tune-up (2 units)', trade: 'HVAC',
    lineItems: [{ description: 'AC tune-up', qty: 2, unitCents: 12900 }],
    dayOffset: -7, crewId: crew.id, advanceTo: 'invoiced', pay: { method: 'card' },
  });
  await runJob({
    customerId: northgate.id, title: 'Panel upgrade to 200A', trade: 'electrical',
    lineItems: [{ description: 'Panel upgrade (100A to 200A)', qty: 1, unitCents: 280000 }],
    dayOffset: -5, technicianId: ellie.id, advanceTo: 'invoiced', pay: { method: 'ach' },
  });

  // past, completed + billed, unpaid long enough that due_on has already passed
  await runJob({
    customerId: hank.id, title: 'Water heater flush + capacitor check', trade: 'plumbing',
    lineItems: [
      { description: 'Water heater flush', qty: 1, unitCents: 18000 },
      { description: 'Capacitor replacement', qty: 1, unitCents: 24500 },
    ],
    dayOffset: -20, technicianId: jamal.id, advanceTo: 'invoiced',
  });

  // past, completed + PART paid
  await runJob({
    customerId: lindqvist.id, title: 'Outlet replacement x3', trade: 'electrical',
    lineItems: [{ description: 'Outlet replacement', qty: 3, unitCents: 14500 }],
    dayOffset: -4, technicianId: ellie.id, advanceTo: 'invoiced', pay: { method: 'check', amountCents: 20000 },
  });

  // today, actually in progress
  await runJob({
    customerId: priya.id, title: 'Diagnostic visit — AC not cooling', trade: 'HVAC',
    lineItems: [{ description: 'Diagnostic visit', qty: 1, unitCents: 8900 }],
    dayOffset: 0, crewId: crew.id, advanceTo: 'in_progress',
  });

  // upcoming, scheduled only (2)
  await runJob({
    customerId: riverside.id, title: 'Water heater replacement (unit 4B)', trade: 'plumbing',
    lineItems: [{ description: 'Water heater replacement (40 gal)', qty: 1, unitCents: 185000 }],
    dayOffset: 2, crewId: crew.id, advanceTo: 'scheduled',
  });
  await runJob({
    customerId: lindqvist.id, title: 'AC tune-up', trade: 'HVAC',
    lineItems: [{ description: 'AC tune-up', qty: 1, unitCents: 12900 }],
    dayOffset: 4, technicianId: ellie.id, advanceTo: 'scheduled',
  });

  // --------------------------------------------------------------- plan
  await createPlan(ctx, {
    customerId: linda.id, name: 'Seasonal HVAC maintenance', trade: 'HVAC', cadenceMonths: 6,
    lineItems: [{ description: 'AC tune-up', qty: 1, unitCents: 12900 }],
  });

  // ------------------------------------------------------------ messages
  // Raw inserts, not message.send: the base ctx carries no messaging rails by
  // design (the weekly reseed must never text a real phone), and message.send
  // refuses a customer thread outright without ctx.rails. This mirrors exactly
  // the shape sendMessage's own insert uses.
  async function rawMessage(row: {
    customerId?: string; techUserId?: string; direction: 'in' | 'out'; channel: 'sms' | 'app'; senderId: string; body: string; at: string;
  }): Promise<void> {
    await ctx.db.query(
      `insert into message (tenant_id, id, customer_id, tech_user_id, direction, channel, sender_id, body, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [ctx.tenantId, newId(), row.customerId ?? null, row.techUserId ?? null, row.direction, row.channel, row.senderId, row.body, row.at],
    );
  }
  const ownerId = ctx.actorId;
  await rawMessage({
    customerId: priya.id, direction: 'in', channel: 'sms', senderId: '',
    body: 'Hey, do you have anything open Thursday for a quick look at a leak under the sink?', at: daysFrom(today, -1),
  });
  await rawMessage({
    customerId: priya.id, direction: 'out', channel: 'sms', senderId: ownerId,
    body: "We do — Thursday 1–3pm work for you? We'll send a reminder the day before.", at: daysFrom(today, -1),
  });
  await rawMessage({
    techUserId: jamal.id, direction: 'out', channel: 'app', senderId: ownerId,
    body: 'Heads up — Webb job this morning, bring the extra drain cable.', at: daysFrom(today, -9),
  });
  await rawMessage({
    techUserId: jamal.id, direction: 'in', channel: 'app', senderId: jamal.id,
    body: 'Got it, already in the van. On my way.', at: daysFrom(today, -9),
  });

  await logActivity(ctx, 'customer_created', 'tenant', ctx.tenantId,
    'Demo data refreshed: a full book of customers, jobs in every stage, and real money moved through the ledger.');

  return {
    customers: 10, technicians: 3, crews: 1, priceBookItems: PRICE_BOOK.length,
    leads: 2, quotes: 9, jobsPaid: 3, jobsOverdue: 1, jobsPartiallyPaid: 1, jobsInProgress: 1, jobsUpcoming: 2,
    plans: 1, messages: 4,
  };
}
