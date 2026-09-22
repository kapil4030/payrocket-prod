/**
 * App smoke suite: the WEB BUILD of apps/mobile driven by a real browser
 * against a MOCK backend that speaks the two production protocols on the
 * app's default local ports — Supabase auth + commands door + PostgREST.
 * Proves the wiring the unit tests can't: routing, session persistence,
 * every tab rendering live rows, and command → refetch round-trips.
 *
 * Run:  npm run export:web && node scripts/smoke.mjs
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const DIST = new URL('../dist', import.meta.url).pathname;
const APP_PORT = 8898; // static web build
const API_PORT = 54321; // the app's default Supabase URL

// ---------------------------------------------------------------- mock state

const ME = {
  actorId: 'user-owner', role: 'owner', name: 'Kapil Bansal', tenantId: 't1', tenantName: 'Bansal HVAC',
  settings: { commission_split: 'hours', any_member_can_close: false, review_link: '' },
};
const ME_TECH = {
  actorId: 'user-marcus', role: 'technician', name: 'Marcus Reed', tenantId: 't1', tenantName: 'Bansal HVAC',
  settings: { commission_split: 'hours', any_member_can_close: false, review_link: '' },
};
let currentAuth = ''; // last-seen bearer token, set per request below

const TODAY = new Date().toISOString().slice(0, 10);
// Same formula schedule.applyPlan uses for day(1) — keeps the two in sync.
const TOMORROW = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);

const state = {
  lead: [
    { id: 'lead-1', source: 'text', name: 'Derek Nguyen', phone: '+15125550201', email: null, trade: 'HVAC', message: 'AC died, 98 out.', status: 'new', converted_customer_id: null, converted_estimate_id: null, created_at: '2026-09-02T01:00:00Z' },
  ],
  customer: [
    { id: 'cust-1', name: 'James Brown', phone: '+15125550101', email: 'james@example.com', address: '100 Maple Grove Dr', property_notes: '' },
  ],
  app_user: [
    { id: 'user-owner', name: 'Kapil Bansal', role: 'owner', phone: '+15550001', auth_user_id: 'au-1', hourly_rate_cents: 0 },
    { id: 'user-marcus', name: 'Marcus Reed', role: 'technician', phone: '+15550002', auth_user_id: 'au-2', hourly_rate_cents: 0 },
  ],
  estimate: [
    { id: 'est-1', customer_id: 'cust-1', job_id: null, title: 'Water heater replacement', trade: 'Plumbing', notes: '', status: 'sent', total_cents: 135500, line_items: [{ description: '50-gal water heater', qty: 1, unit_cents: 98000 }, { description: 'Install labor', qty: 3, unit_cents: 12500 }], created_at: '2026-09-01T12:00:00Z' },
  ],
  job: [
    { id: 'job-1', notes: '', checklist: [], line_items: [{ description: 'Igniter', qty: 1, unit_cents: 6500 }, { description: 'Labor', qty: 2, unit_cents: 12500 }] },
    // job-3 (see job_with_assignees below) is opened by the day-board smoke
    // check, which needs the base job row job/[id] actually reads details from.
    { id: 'job-3', notes: '', checklist: [], line_items: [] },
  ],
  tenant: [{ trust_overrides: { send_reminder: 'draft' } }],
  job_with_assignees: [
    { id: 'job-1', customer_id: 'cust-1', crew_id: 'crew-a', title: 'Igniter swap', trade: 'HVAC', status: 'scheduled', date: TODAY, start_at: `${TODAY}T09:00:00.000Z`, end_at: `${TODAY}T11:00:00.000Z`, crew_name: 'Crew A', crew_color: '#2E8A8A', customer_name: 'James Brown', assignees: [{ user_id: 'user-marcus', name: 'Marcus Reed', role: 'lead', clock_in_at: null, clock_out_at: null }] },
    // A different job on the day job-1 gets moved to (see schedule.applyPlan) —
    // gives the Dispatch grid a real busy cell for Marcus that isn't job-1 itself.
    { id: 'job-2', customer_id: 'cust-1', crew_id: 'crew-a', title: 'Filter change', trade: 'HVAC', status: 'scheduled', date: TOMORROW, start_at: `${TOMORROW}T09:00:00.000Z`, end_at: `${TOMORROW}T11:00:00.000Z`, crew_name: 'Crew A', crew_color: '#2E8A8A', customer_name: 'James Brown', assignees: [{ user_id: 'user-marcus', name: 'Marcus Reed', role: 'lead', clock_in_at: null, clock_out_at: null }] },
    // job-1 gets reassigned to the owner during the Block 2 test (solo-shop
    // case) — this one stays Marcus's, today, so the technician-mode checks
    // below stay meaningful regardless of what Block 2 did to job-1.
    { id: 'job-3', customer_id: 'cust-1', crew_id: 'crew-a', title: 'AC tune-up', trade: 'HVAC', status: 'scheduled', date: TODAY, start_at: `${TODAY}T13:00:00.000Z`, end_at: `${TODAY}T14:00:00.000Z`, crew_name: 'Crew A', crew_color: '#2E8A8A', customer_name: 'Priya Shah', assignees: [{ user_id: 'user-marcus', name: 'Marcus Reed', role: 'lead', clock_in_at: null, clock_out_at: null }] },
  ],
  invoice: [
    { id: 'inv-1', customer_id: 'cust-1', job_id: 'job-1', title: 'Igniter swap', status: 'draft', amount_cents: 31500, issued_on: null, due_on: null, line_items: [{ description: 'Igniter', qty: 1, unit_cents: 6500 }, { description: 'Labor', qty: 2, unit_cents: 12500 }] },
  ],
  price_book_item: [
    { id: 'pb-1', name: 'Water heater replacement (50 gal)', description: '', trade: 'plumbing', unit: 'each', unit_price_cents: 185000, active: true },
  ],
  proposal: [
    { id: 'prop-1', trust: 'draft', status: 'pending', rationale: 'Job "Igniter swap" is complete with $315.00 of logged work and no invoice.', action: { kind: 'draft_invoice', jobId: 'job-1', amount: 315 }, created_at: '2026-09-02T02:00:00Z' },
  ],
  balances: [
    { account: 'business:receivables', balance_cents: 31500 },
    { account: 'business:revenue', balance_cents: -31500 },
  ],
  lead_inbox: () => [{
    tenant_id: 't1',
    new_count: state.lead.filter((l) => l.status === 'new').length,
    open_count: state.lead.filter((l) => l.status === 'new' || l.status === 'contacted').length,
    converted_30d: state.lead.filter((l) => l.status === 'converted').length,
  }],
};

let nextId = 100;
const nid = (p) => `${p}-${nextId++}`;

const commands = {
  'me.get': () => (currentAuth.includes('jwt-tech') ? ME_TECH : ME),
  'lead.create': (i) => {
    const row = { id: nid('lead'), source: i.source, name: i.name, phone: i.phone ?? null, email: i.email ?? null, trade: i.trade ?? '', message: i.message ?? '', status: 'new', converted_customer_id: null, converted_estimate_id: null, created_at: new Date().toISOString() };
    state.lead.unshift(row);
    return row;
  },
  'lead.convert': (i) => {
    const lead = state.lead.find((l) => l.id === i.leadId);
    const cust = { id: nid('cust'), name: lead.name, phone: lead.phone ?? '', email: lead.email, address: '', property_notes: '' };
    state.customer.push(cust);
    lead.status = 'converted';
    lead.converted_customer_id = cust.id;
    return { lead, customerId: cust.id, estimateId: null };
  },
  'lead.archive': (i) => {
    state.lead.find((l) => l.id === i.leadId).status = 'archived';
  },
  'job.advance': (i) => {
    const j = state.job_with_assignees.find((x) => x.id === i.jobId);
    const order = ['scheduled', 'en_route', 'in_progress', 'completed'];
    j.status = order[order.indexOf(j.status) + 1] ?? j.status;
    return j;
  },
  // Block 2: the who's-free grid drives these two straight — same tech,
  // new time is a reschedule; a different tech is an assignment.
  'job.assignTechnician': (i) => {
    const j = state.job_with_assignees.find((x) => x.id === i.jobId);
    const person = state.app_user.find((u) => u.id === i.technicianId);
    if (i.slot?.date) j.date = i.slot.date;
    if (i.slot?.startAt) j.start_at = i.slot.startAt;
    if (i.slot?.endAt) j.end_at = i.slot.endAt;
    j.assignees = [{ user_id: i.technicianId, name: person ? person.name : 'Someone', role: 'lead', clock_in_at: null, clock_out_at: null }];
    if (j.status === 'unscheduled' && j.date) j.status = 'scheduled';
    return j;
  },
  'job.reschedule': (i) => {
    const j = state.job_with_assignees.find((x) => x.id === i.jobId);
    j.date = i.slot.date;
    if (i.slot.startAt) j.start_at = i.slot.startAt;
    if (i.slot.endAt) j.end_at = i.slot.endAt;
    if (j.status === 'unscheduled') j.status = 'scheduled';
    return j;
  },
  'invoice.send': (i) => {
    const inv = state.invoice.find((x) => x.id === i.invoiceId);
    inv.status = 'sent';
    inv.issued_on = '2026-09-02';
    inv.due_on = '2026-09-16';
    return inv;
  },
  // Standalone invoice, not tied to any job (docs/15 P1.5) -- customer/[id]'s
  // "+ New invoice" calls this directly.
  'invoice.create': (i) => {
    const amount = i.lineItems.reduce((sum, li) => sum + li.qty * li.unitCents, 0);
    const row = {
      id: nid('inv'), customer_id: i.customerId, job_id: null, estimate_id: null,
      title: i.title, status: 'draft', amount_cents: amount, issued_on: null, due_on: null,
      line_items: i.lineItems.map((li) => ({ description: li.description, qty: li.qty, unit_cents: li.unitCents })),
    };
    state.invoice.push(row);
    return row;
  },
  'metrics.pulse': () => ({
    at: new Date().toISOString(),
    customers: { total: 42, new30d: 5, active90d: 18, repeatPct: 61 },
    jobs: { booked30d: 31, completed30d: 27, scheduledNext7d: 9, uninvoicedCount: 2, uninvoicedCents: 84500, bookedNext28dCents: 1892000 },
    payments: { collected30dCents: 1264500, outstandingCents: 218000, overdueCount: 3, overdueCents: 96500, failed30d: 1 },
    automation: { actions30d: 120, agentSharePct30d: 34 },
  }),
  'pricebook.save': (i) => {
    const existing = i.id && state.price_book_item.find((x) => x.id === i.id);
    if (existing) return Object.assign(existing, { name: i.name, trade: i.trade ?? '', unit: i.unit ?? 'each', unit_price_cents: i.unitCents, active: i.active ?? true });
    const row = { id: nid('pb'), name: i.name, description: i.description ?? '', trade: i.trade ?? '', unit: i.unit ?? 'each', unit_price_cents: i.unitCents, active: i.active ?? true };
    state.price_book_item.push(row);
    return row;
  },
  'proposal.approve': (i) => {
    const p = state.proposal.find((x) => x.id === i.proposalId);
    p.status = 'approved';
    return p;
  },
  'estimate.approve': (i) => {
    const e = state.estimate.find((x) => x.id === i.estimateId);
    e.status = 'approved';
    e.job_id = 'job-1';
    return { estimate: e, jobId: 'job-1' };
  },
  'schedule.planWeek': () => {
    // Dates relative to the REAL clock — the app groups by its own "today".
    const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
    return {
      dates: [day(0), day(1), day(2), day(3), day(4)],
      moves: [{ jobId: 'job-1', title: 'Igniter swap', customerName: 'James Brown', fromDate: day(0), toDate: day(1) }],
      currentDrive: 120,
      plannedDrive: 80,
      unplacedIds: [],
    };
  },
  'job.updateDetails': (i) => {
    const j = state.job.find((x) => x.id === i.jobId);
    if (i.patch.checklist !== undefined) j.checklist = i.patch.checklist;
    if (i.patch.notes !== undefined) j.notes = i.patch.notes;
    return { notes: j.notes, checklist: j.checklist };
  },
  'settings.update': (i) => ({ tenant_id: 't1', commission_split: 'hours', any_member_can_close: false, review_link: i.reviewLink ?? '' }),
  'job.costing': (i) => ({ jobId: i.jobId, priceCents: 31500, laborCostCents: 10400, expenseCents: state.expenseCents ?? 0, profitCents: 21100 - (state.expenseCents ?? 0), marginPct: 67, laborMinutes: 120, unratedTechs: [] }),
  'expense.log': (i) => {
    state.expenseCents = (state.expenseCents ?? 0) + i.amountCents;
    return { eventId: nid('le'), jobId: i.jobId, amountCents: i.amountCents, description: i.description };
  },
  'job.proposeChange': (i) => {
    const j = state.job.find((x) => x.id === i.jobId);
    j.line_items = [...j.line_items, { description: i.description, qty: i.qty, unit_cents: i.unitCents, approval: 'pending' }];
    return { jobId: i.jobId, description: i.description, qty: i.qty, unitCents: i.unitCents, pendingCount: 1 };
  },
  'job.decideChange': (i) => ({ jobId: i.jobId, approved: i.approved, amountCents: 8000, decidedCount: 1 }),
  'share.link': (i) => ({ code: 'tok-' + i.kind, kind: i.kind, id: i.id, expiresAt: '2026-10-06T00:00:00Z' }),
  'estimate.draftFromWords': (i) => {
    // Same near-all-words rule as the server: nearly every significant word
    // of an item's name must appear in the message.
    const msg = i.words.toLowerCase();
    const top = state.price_book_item.filter((it) => {
      const words = it.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      if (words.length === 0) return false;
      const hits = words.filter((w) => msg.includes(w)).length;
      return hits >= Math.min(words.length, Math.max(2, words.length - 1));
    }).slice(0, 5);
    return { lineItems: top.map((m) => ({ description: m.name, qty: 1, unitCents: m.unit_price_cents })), matchedNames: top.map((m) => m.name) };
  },
  'user.setRate': (i) => ({ id: i.userId, role: 'technician', name: 'Marcus Reed', phone: '+15550002', email: null, hourly_rate_cents: i.hourlyRateCents }),
  'ledger.exportJournal': () => ({ filename: 'payrocket-journal.csv', csv: 'JournalNo,JournalDate,Memo,Account,Debit,Credit\n', events: 2 }),
  'settings.trust': (i) => {
    Object.assign(state.tenant[0].trust_overrides, i.overrides);
    return { trust_overrides: state.tenant[0].trust_overrides };
  },
  'schedule.applyPlan': (i) => {
    for (const m of i.moves) {
      const j = state.job_with_assignees.find((x) => x.id === m.jobId);
      if (j) j.date = m.toDate;
    }
    return { applied: i.moves.length, skipped: [] };
  },
};

// ---------------------------------------------------------------- mock server

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  });
  res.end(data);
}

const api = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, 200, {});
  const url = new URL(req.url, `http://127.0.0.1:${API_PORT}`);
  let body = '';
  for await (const chunk of req) body += chunk;

  currentAuth = req.headers.authorization ?? '';

  if (url.pathname === '/auth/v1/token') {
    const grant = url.searchParams.get('grant_type');
    const creds = body ? JSON.parse(body) : {};
    if (grant === 'password' && creds.password === 'goodpass') {
      return sendJson(res, 200, { access_token: 'jwt-smoke', refresh_token: 'refresh-smoke', expires_in: 3600 });
    }
    if (grant === 'password' && creds.password === 'techpass') {
      return sendJson(res, 200, { access_token: 'jwt-tech', refresh_token: 'refresh-tech', expires_in: 3600 });
    }
    return sendJson(res, 400, { error_description: 'Invalid login credentials' });
  }

  if (url.pathname.startsWith('/functions/v1/commands/')) {
    const name = url.pathname.split('/').pop();
    const handler = commands[name];
    if (!handler) return sendJson(res, 404, { error: `no such command: ${name}`, code: 'unknown_command' });
    const result = handler(body ? JSON.parse(body) : {});
    return sendJson(res, 200, { ok: true, result });
  }

  if (url.pathname.startsWith('/rest/v1/')) {
    const relation = url.pathname.split('/').pop();
    let rows = typeof state[relation] === 'function' ? state[relation]() : state[relation];
    if (!rows) return sendJson(res, 404, { message: `unknown relation ${relation}` });
    for (const [k, v] of url.searchParams) {
      if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === v.slice(3));
      else if (v.startsWith('neq.')) rows = rows.filter((r) => String(r[k]) !== v.slice(4));
    }
    return sendJson(res, 200, rows);
  }

  sendJson(res, 404, { error: 'not found' });
});

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon', '.png': 'image/png', '.ttf': 'font/ttf' };
const app = createServer((req, res) => {
  const path = new URL(req.url, `http://127.0.0.1:${APP_PORT}`).pathname;
  let file = join(DIST, path === '/' ? 'index.html' : path);
  if (!existsSync(file)) file = existsSync(`${file}.html`) ? `${file}.html` : join(DIST, 'index.html');
  try {
    const data = readFileSync(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

// ---------------------------------------------------------------- the run

let passed = 0;
const fail = (msg) => { console.error(`  [FAIL] ${msg}`); process.exitCode = 1; };
const pass = (msg) => { passed++; console.log(`  [PASS] ${msg}`); };

async function expectText(page, text, label) {
  try {
    await page.getByText(text, { exact: false }).first().waitFor({ timeout: 8000 });
    pass(label);
  } catch {
    fail(`${label} — did not find "${text}"`);
  }
}

async function run() {
  await new Promise((r) => api.listen(API_PORT, r));
  await new Promise((r) => app.listen(APP_PORT, r));

  // Pinned system chromium (PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD environments).
  const executablePath = process.env.SMOKE_CHROMIUM ?? '/opt/pw-browsers/chromium';
  const browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : {});
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // 1 · Sign in (bad password first — the error must be honest).
  await page.goto(`http://127.0.0.1:${APP_PORT}/sign-in`, { waitUntil: 'load' });
  await page.getByLabel('Email').fill('kapil@example.com');
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expectText(page, 'Invalid login credentials', 'bad password shows the server message');

  await page.getByLabel('Password').fill('goodpass');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expectText(page, 'Hi, Kapil', 'sign-in lands on Home with the actor');
  await expectText(page, 'new lead', 'Home shows the live lead-inbox pulse');

  // 2 · Leads: live row, capture, convert.
  await page.getByRole('button', { name: 'Open Leads' }).click();
  await expectText(page, 'Derek Nguyen', 'Leads shows the live lead');
  await page.getByRole('button', { name: '+ Capture a phone lead' }).click();
  await page.getByLabel('Lead name').fill('Walk-in Wanda');
  await page.getByLabel('Lead phone').fill('+15125550999');
  await page.getByRole('button', { name: 'Save lead' }).click();
  await expectText(page, 'Walk-in Wanda', 'captured lead round-trips through the mock backend');
  await page.getByRole('button', { name: 'Convert to customer' }).first().click();
  await expectText(page, 'is a customer now', 'convert SAYS what happened (no silent success)');
  await expectText(page, 'Quotes · 0', "convert lands on the new customer's page — context, not a dead end");
  await page.getByRole('button', { name: '+ New quote' }).click();
  await page.getByLabel('Describe the job').fill('the water heater needs a full replacement, 50 gal');
  await page.getByRole('button', { name: 'Draft the lines' }).click();
  await expectText(page, 'Drafted 1 line from your words', 'driveway estimating: words become price-book lines');
  {
    // Drafted lines live in TextInput VALUES, not page text — read them directly.
    const values = await page.evaluate(() => Array.from(document.querySelectorAll('input')).map((el) => el.value).join(' | '));
    if (/Water heater replacement/.test(values) && /1850\.00/.test(values)) pass('driveway estimating: the drafted line carries the book price');
    else fail(`driveway estimating: the drafted line carries the book price — inputs: ${values.slice(0, 140)}`);
  }
  await page.goBack();
  await expectText(page, 'Converted to a customer', 'back on Leads, the lead sits under Handled');

  // 3 · Jobs: board + the week planner + advance.
  await page.getByRole('tab', { name: 'Jobs' }).click().catch(() => page.getByText('Jobs', { exact: true }).first().click());
  await expectText(page, 'Igniter swap', 'board shows the live job');
  await page.getByRole('button', { name: '✨ Plan my week' }).click();
  await expectText(page, '1 move, about 40 min less driving', 'plan preview explains its win');
  await page.getByRole('button', { name: 'Apply the plan' }).click();
  await expectText(page, 'Plan applied — 1 job moved', 'applying the plan announces the outcome');
  await expectText(page, 'Tomorrow · 1', 'applied plan moved the job to tomorrow');
  await page.getByLabel('Open job Igniter swap').click();
  await expectText(page, 'Head out (en route)', 'job detail shows the next status action');
  await page.getByRole('button', { name: 'Head out (en route)' }).click();
  await expectText(page, 'Status updated: En route', 'advance announces the new status');
  await expectText(page, 'Arrived — start work', 'advance moved the machine (scheduled → en_route)');
  await expectText(page, 'Scope of work', 'job detail shows the scope of work');
  await page.getByLabel('New checklist step').fill('Test heat cycle');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expectText(page, 'Test heat cycle', 'checklist step round-trips through the command');

  // 3b · Mid-job change order + expense (migration 0009).
  await page.getByLabel('Added work description').fill('Expansion valve');
  await page.getByLabel('Added work price').fill('80');
  await page.getByRole('button', { name: 'Ask the customer to OK it' }).click();
  await expectText(page, "they'll get a text with an Approve button", 'change order: proposing announces the customer text');
  await expectText(page, 'awaiting customer OK', 'change order: the scope marks the pending line');
  await page.getByLabel('Expense description').fill('Dump fee');
  await page.getByLabel('Expense amount').fill('45');
  await page.getByRole('button', { name: 'Log expense' }).click();
  await expectText(page, '$45.00', 'expense: the costing card subtracts the logged expense');

  // 3c · Block 2: the who's-free grid (ported from the prototype's
  // AvailabilityGrid) replaces the old plain tech-list + date field.
  await expectText(page, "Dispatch — pick a day & time", 'job detail shows the new Dispatch grid section');
  try {
    await page.getByLabel('Marcus — 9:00 AM booked: Filter change').waitFor({ timeout: 5000 });
    pass('the grid lists the currently-assigned tech as a column, busy where another job overlaps');
  } catch {
    fail('the grid lists the currently-assigned tech as a column — busy cell not found');
  }
  const kapilOpenSlot = page.getByLabel('Kapil — 10:00 AM open');
  try {
    await kapilOpenSlot.waitFor({ timeout: 5000 });
    pass('the grid lists the owner as an assignable column (solo-shop case)');
  } catch {
    fail('the grid lists the owner as an assignable column — open cell not found');
  }
  await kapilOpenSlot.click();
  await expectText(page, 'Kapil Bansal at', 'picking an open slot shows the confirm step');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expectText(page, 'Kapil Bansal is on this job', 'confirming the pick announces the new assignment');
  await expectText(page, 'Kapil Bansal', 'the crew section now shows the newly assigned person');

  // 3d · Block 3 gap: solo shops assign the owner to jobs (see 3c above), so
  // the owner's own Home now shows "My day" too -- same as a technician's,
  // on top of the normal owner dashboard, not instead of it. Job detail is a
  // pushed stack screen (the tab bar isn't there), so back to the board first.
  await page.goBack();
  await page.getByRole('tab', { name: 'Home' }).click().catch(() => page.getByText('Home', { exact: true }).last().click());
  await expectText(page, 'My day', "the owner's Home shows My day now that they're assigned to a job (solo-shop case)");
  await expectText(page, 'Igniter swap', "the owner's My day lists the job they were just assigned to");
  await expectText(page, 'Account', 'the owner still gets the rest of the dashboard below My day, not instead of it');

  // 4 · Money: send the draft invoice.
  await page.getByText('Money', { exact: true }).first().click();
  await expectText(page, 'Business pulse', 'the pulse renders on Money');
  await expectText(page, 'Export for your accountant', 'the books can leave the building (QBO CSV)');
  await expectText(page, '$12,645.00', 'pulse: collected 30d from the server');
  await expectText(page, '$18,920.00', 'pulse: forward book (next 28d) from the server');
  await expectText(page, 'Ran itself', 'pulse: automation share renders');
  await expectText(page, 'payment attempt failed', 'pulse: failed payments surface, never silent');
  await expectText(page, 'Owed to you', 'Money leads with the real books');
  await expectText(page, '$315.00', 'Money lists the invoice with server cents');
  await page.getByLabel('Open invoice Igniter swap').click();
  await page.getByRole('button', { name: 'Send the invoice' }).click();
  await expectText(page, 'we texted James', 'send says the link was texted to the customer');
  await expectText(page, 'on the books as receivable', 'send flips draft → sent');
  await page.getByRole('button', { name: 'Void', exact: true }).click();
  await expectText(page, 'Tap again to void', 'void asks before destroying (no one-tap disasters)');
  await page.getByRole('button', { name: 'Keep the invoice' }).click();
  await expectText(page, 'on the books as receivable', 'keeping the invoice backs out of the void');

  // 5 · Agent inbox: its own tab (Sep 22, ported from the prototype) — one
  // verb per tab (Needs approval approves/dismisses, Handled is read-only),
  // trust dial lives on its own route reached via the gear icon.
  await page.goBack();
  await page.getByText('Agent', { exact: true }).first().click();
  await expectText(page, 'no invoice', 'proposal rationale is shown on the Agent tab');
  await page.getByRole('button', { name: 'Approve' }).first().click();
  await page.getByText('Handled', { exact: true }).first().click();
  await expectText(page, 'Draft the invoice', 'approved proposal lands in the Handled tab');
  await page.getByLabel('Trust settings').click();
  await expectText(page, 'Assistant trust', 'the trust dial is on its own route');
  await expectText(page, 'The dial only tightens', 'rule 7 is stated to the owner');
  await page.goBack();

  // 5b · Price book: the quote drafter's raw material is owner-editable.
  await page.getByText('More', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Price book' }).click();
  await expectText(page, 'Water heater replacement (50 gal)', 'the priced work list renders');
  await page.getByRole('button', { name: 'Add priced work' }).click();
  await page.getByPlaceholder('Water heater replacement (50 gal)').fill('Drain cleaning');
  await page.getByPlaceholder('1850').fill('245');
  await page.getByRole('button', { name: 'Save to the book' }).click();
  await expectText(page, 'Drain cleaning', 'saving adds the item to the book');
  await page.goBack();

  // 5c · Reports (docs/15 P1.8) and My hours (P1.7) -- both computed
  // client-side from tables already selectable, linked from More.
  await page.getByRole('button', { name: 'Reports' }).click();
  await expectText(page, 'Revenue by month', 'reports: revenue section renders');
  await expectText(page, 'Quote win rate', 'reports: win-rate section renders');
  await expectText(page, 'Lead funnel', 'reports: lead funnel section renders');
  await expectText(page, 'Receivables aging', 'reports: receivables aging section renders');
  await page.goBack();
  await page.getByRole('button', { name: 'View my hours' }).click();
  await expectText(page, 'Shifts · 0', "timesheets: no clocked shifts in this mock, and it says so honestly");
  await expectText(page, 'No clocked shifts yet', 'timesheets: empty state renders instead of a blank screen');
  await page.goBack();

  // 5d · The day board (docs/15 P0.2) -- Jobs gets a List/Board toggle; Board
  // is the who's-free grid across the WHOLE crew for one day, not just one
  // job's own dispatch section.
  await page.getByRole('tab', { name: 'Jobs' }).click().catch(() => page.getByText('Jobs', { exact: true }).first().click());
  await page.getByRole('button', { name: 'Board', exact: false }).click();
  await page.getByLabel('Marcus — 1:00 PM booked: AC tune-up').waitFor({ timeout: 5000 });
  try {
    await page.getByLabel('Kapil — 7:30 AM open').waitFor({ timeout: 5000 });
    pass('board: the owner is a column too (solo-shop case)');
  } catch {
    fail('board: the owner is a column too (solo-shop case) — open cell not found');
  }
  await page.getByLabel('Marcus — 1:00 PM booked: AC tune-up').click();
  // "AC tune-up" itself is ambiguous here: the board screen we just left is
  // still mounted (hidden) behind job/[id], and its own busy cell shows the
  // same title text. The customer name is unique to the job detail header.
  await expectText(page, 'Priya Shah', 'board: tapping a booked cell opens that job');
  await page.goBack();

  // 5e · A standalone invoice not tied to any job (docs/15 P1.5) -- a
  // maintenance plan or materials-only charge, using the invoice.create
  // command the job-attached flow never needed.
  await page.getByText('Customers', { exact: true }).first().click();
  await page.getByLabel('Open customer James Brown').click();
  await page.getByRole('button', { name: '+ New invoice' }).click();
  await page.getByLabel('Invoice title').fill('Spring maintenance plan');
  await page.getByLabel('Invoice item 1 description').fill('Seasonal tune-up');
  await page.getByLabel('Invoice item 1 quantity').fill('1');
  await page.getByLabel('Invoice item 1 unit price').fill('129');
  await page.getByRole('button', { name: 'Create draft invoice' }).click();
  // "Spring maintenance plan" is ambiguous too: the customer page we came
  // from is still mounted (hidden) and its own invoice list now shows the
  // same title. "Not issued yet" is unique to the invoice detail header.
  await expectText(page, 'Not issued yet', 'standalone invoice: created and opened, not tied to a job');
  await page.goBack();

  // 6 · The technician's app: My Day, and no sales/money surfaces.
  const techCtx = await browser.newContext({ viewport: { width: 480, height: 900 } });
  const tech = await techCtx.newPage();
  tech.on('pageerror', (e) => errors.push(String(e)));
  await tech.goto(`http://127.0.0.1:${APP_PORT}/sign-in`, { waitUntil: 'load' });
  await tech.getByLabel('Email').fill('marcus@example.com');
  await tech.getByLabel('Password').fill('techpass');
  await tech.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expectText(tech, 'Hi, Marcus', 'technician signs in to their own Home');
  await expectText(tech, 'My day', 'technician Home is My Day');
  await expectText(tech, 'AC tune-up', "the tech's assigned job is on their day");
  const leadsTabs = await tech.getByText('Leads', { exact: true }).count();
  const moneyTabs = await tech.getByText('Money', { exact: true }).count();
  if (leadsTabs === 0 && moneyTabs === 0) pass('sales and money tabs are hidden for technicians');
  else fail(`technician still sees staff tabs (Leads: ${leadsTabs}, Money: ${moneyTabs})`);
  await techCtx.close();

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  else pass('no uncaught page errors');

  await browser.close();
  api.close();
  app.close();
  console.log(`\nSMOKE: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
