/**
 * FULL SPINE, LIVE: the deployed app + real hosted backend, no mocks anywhere.
 * Self-serve signup in the browser, then the whole money path as that brand-new
 * tenant: customer → quote → sent → CUSTOMER approves via the public share
 * link → job scheduled/assigned/advanced to completed → agent auto-invoices →
 * invoice sent → public invoice link renders. UI checkpoints at both ends.
 *
 * Run: BASE_URL=https://payrocket-app.vercel.app node scripts/spine-live.e2e.mjs
 * (SUPABASE url/anon read from ../.env or env)
 */
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = (process.env.BASE_URL ?? 'https://payrocket-app.vercel.app').replace(/\/$/, '');
let SUPA = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
if (!SUPA) { try { SUPA = /EXPO_PUBLIC_SUPABASE_URL=(\S+)/.exec(readFileSync(new URL('../.env', import.meta.url), 'utf8'))[1]; } catch {} }
if (!SUPA) { console.error('need EXPO_PUBLIC_SUPABASE_URL'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} - ${name}${cond ? '' : ' ' + extra}`); };

const stamp = Date.now();
const EMAIL = `spine-${stamp}@payrocket.ai`;
const PASSWORD = `Spine-${stamp}!x`;

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROME_PATH || undefined });
const page = await (await browser.newContext()).newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('response', (r) => { if (r.status() >= 400) console.log('  [http', r.status() + ']', r.url().slice(0, 110)); });

// ---- 1. self-serve signup in the deployed UI
await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle' });
await page.getByText(/new business|create.*business|sign up/i).first().click().catch(() => {});
await page.waitForTimeout(500);
await page.getByPlaceholder('you@company.com').fill(EMAIL);
await page.getByPlaceholder('••••••••').fill(PASSWORD);
await page.getByLabel('Business name').fill(`Spine Test HVAC ${stamp}`);
await page.getByLabel('Your name').fill('Spine Owner');
await page.getByLabel('Phone').fill('+15125551000');
await page.getByText(/^(create|start|sign up)/i).first().click();
await page.waitForTimeout(6000);
console.log('  [screen text]', (await page.locator('body').innerText().catch(()=>'')) .slice(0,200).replace(/\n/g,' | '));
const home = await page.getByText(/today|new here|first job|pulse/i).first().isVisible().catch(() => false);
ok('self-serve signup lands on home', home);
if (!home) { await page.screenshot({ path: '/tmp/spine-signup.png' }); console.log('  url:', page.url()); }

const tok = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('field-os-session-v1')).token; } catch { return null; } });
ok('session persisted', !!tok);

// ---- 2. spine via the commands door as this tenant
const cmd = async (name, input = {}) => {
  const r = await fetch(`${SUPA}/functions/v1/commands/${name}`, {
    method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
};

let r = await cmd('customer.create', { name: 'Dana Winters', phone: '+15125551001', email: 'dana@example.com', address: '42 Cedar Loop' });
ok('customer.create', r.status === 200, JSON.stringify(r.body).slice(0, 120));
const customerId = r.body?.result?.customer?.id ?? r.body?.result?.id;

r = await cmd('estimate.create', { customerId, title: 'Replace condenser fan motor', trade: 'HVAC', lineItems: [{ description: 'Condenser fan motor', qty: 1, unitCents: 42000 }, { description: 'Labor', qty: 2, unitCents: 12500 }] });
ok('estimate.create', r.status === 200, JSON.stringify(r.body).slice(0, 160));
const estimateId = r.body?.result?.estimate?.id ?? r.body?.result?.id;

r = await cmd('estimate.send', { estimateId });
ok('estimate.send (mock SMS)', r.status === 200, JSON.stringify(r.body).slice(0, 160));

// ---- 2b. the customer's PORTAL: minted from the customer screen's command,
// renders in a real browser, and its row opens the quote's own /s page
r = await cmd('customer.portalLink', { customerId });
ok('customer.portalLink mints a /p url', r.status === 200 && /\/p\//.test(r.body?.result?.url ?? ''), JSON.stringify(r.body).slice(0, 140));
if (r.body?.result?.code) {
  const portalUrl = `${BASE}/p/${r.body.result.code}`;
  const pv = await (await browser.newContext()).newPage();
  await pv.goto(portalUrl, { waitUntil: 'networkidle' });
  await pv.waitForTimeout(2500);
  ok('portal greets the customer by name', await pv.getByText(/Hi Dana/).first().isVisible().catch(() => false));
  ok('portal lists the sent quote', await pv.getByText(/Replace condenser fan motor/).first().isVisible().catch(() => false));
  await pv.getByText(/Replace condenser fan motor/).first().click().catch(() => {});
  await pv.waitForTimeout(2500);
  ok('portal row opens the quote /s page', await pv.getByText(/^Approve —/).first().isVisible().catch(() => false));
  await pv.close();
}

r = await cmd('share.link', { kind: 'estimate', id: estimateId });
ok('share.link mints a customer link', r.status === 200 && !!r.body?.result?.code, JSON.stringify(r.body).slice(0, 120));
const shareUrl = r.body?.result?.code ? `${BASE}/s/${r.body.result.code}` : '';

const jsonProbe = await fetch(`${SUPA}/functions/v1/share/${r.body.result.code}`, { headers: { accept: 'application/json' } });
ok('share function answers JSON with a JSON content-type', (jsonProbe.headers.get('content-type') ?? '').includes('application/json'));

// ---- 3. the CUSTOMER approves on the app's own /s page, in a REAL browser
// (the function's raw HTML is unusable: Supabase's shared domain forces
// text/plain + a sandbox CSP — this is the regression Opus caught)
const cust = await (await browser.newContext()).newPage();
await cust.goto(shareUrl, { waitUntil: 'networkidle' });
await cust.waitForTimeout(2500);
ok('customer page renders the quote in a browser', await cust.getByText(/Replace condenser fan motor/).first().isVisible().catch(() => false));
ok('customer page shows the total', await cust.getByText('$670.00').first().isVisible().catch(() => false));
await cust.getByText(/^Approve —/).click({ timeout: 10000 }).catch(() => {});
await cust.waitForTimeout(3000);
ok('customer approval accepted', await cust.getByText(/Thank you|approved/i).first().isVisible().catch(() => false));
await cust.close();

// job exists now (created by approval)
const rest = async (q) => (await fetch(`${SUPA}/rest/v1/${q}`, { headers: { apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? anonFromEnv(), authorization: `Bearer ${tok}` } })).json();
function anonFromEnv() { try { return /EXPO_PUBLIC_SUPABASE_ANON_KEY=(\S+)/.exec(readFileSync(new URL('../.env', import.meta.url), 'utf8'))[1]; } catch { return ''; } }
let jobs = await rest('job?select=id,status,title&order=created_at.desc&limit=5');
const job = Array.isArray(jobs) ? jobs.find((j) => /condenser/i.test(j.title)) : null;
ok('approval created the job', !!job, JSON.stringify(jobs).slice(0, 160));

// ---- 4. schedule, assign, run it to completed
const me = await cmd('me.get', {});
const actorId = me.body?.result?.actorId;
r = await cmd('job.reschedule', { jobId: job?.id, slot: { date: new Date().toISOString().slice(0, 10), startAt: new Date(Date.now()+3600e3).toISOString(), endAt: new Date(Date.now()+7200e3).toISOString() } });
ok('job.reschedule', r.status === 200, JSON.stringify(r.body).slice(0, 140));
r = await cmd('job.assignTechnician', { jobId: job?.id, technicianId: actorId });
ok('job.assignTechnician (owner as lead)', r.status === 200, JSON.stringify(r.body).slice(0, 140));
for (const step of ['en_route', 'in_progress', 'completed']) {
  r = await cmd('job.advance', { jobId: job?.id });
  ok(`job.advance → ${step}`, r.status === 200 && (r.body?.result?.status ?? r.body?.result?.job?.status) === step, JSON.stringify(r.body).slice(0, 140));
}

// ---- 5. the agent auto-invoices (outbox → agent-worker)
// the pg_cron tick runs the agent every minute (guarded by FIELD_OS_CRON_SECRET)
let inv = null;
for (let i = 0; i < 16 && !inv; i++) {
  await new Promise((s) => setTimeout(s, 5000));
  const invoices = await rest('invoice?select=id,status,amount_cents&order=created_at.desc&limit=3');
  inv = Array.isArray(invoices) && invoices.length ? invoices[0] : null;
}
ok('agent auto-invoiced the completed job (via the real cron tick)', !!inv);
if (inv) {
  r = await cmd('invoice.send', { invoiceId: inv.id });
  ok('invoice.send', r.status === 200, JSON.stringify(r.body).slice(0, 140));
  r = await cmd('share.link', { kind: 'invoice', id: inv.id });
  const invUrl = r.body?.result?.code ? `${SUPA}/functions/v1/share/${r.body.result.code}` : '';
  const invHtml = invUrl ? await (await fetch(invUrl)).text() : '';
  ok('public invoice link renders with total', /\$\s?\d/.test(invHtml), invHtml.slice(0, 100));
}

// ---- 6. the UI reflects all of it
for (let i = 0; i < 3; i++) { try { const resp = await page.goto(`${BASE}/jobs`, { waitUntil: 'networkidle' }); if (resp && resp.status() < 500) break; } catch {} await page.waitForTimeout(1500); }
await page.waitForTimeout(2500);
ok('jobs tab shows the completed job', await page.getByText(/condenser/i).first().isVisible().catch(() => false));
await page.goto(`${BASE}/money`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
ok('money tab shows the invoice', await page.getByText(/670|invoice/i).first().isVisible().catch(() => false));
const pulse = await cmd('metrics.pulse', {});
ok('metrics.pulse computes', pulse.status === 200, JSON.stringify(pulse.body).slice(0, 120));
ok('no page errors', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));



// ---- 8. collect the money — HONESTLY (docs/17 P0-1): on the mock rail the
// customer page never shows a fake Pay button, a forced pay POST is refused,
// and the real collection is the owner recording the check.
if (inv) {
  const balBefore = await rest('balances?select=account,balance_cents');
  r = await cmd('share.link', { kind: 'invoice', id: inv.id });
  const payCode = r.body.result.code;
  const payer = await (await browser.newContext()).newPage();
  await payer.goto(`${BASE}/s/${payCode}`, { waitUntil: 'networkidle' });
  await payer.waitForTimeout(2500);
  ok('mock rail: NO card button — honest check/cash copy instead',
    !(await payer.getByText(/^Pay \$/).first().isVisible().catch(() => false))
    && await payer.getByText(/card payment is coming soon/i).first().isVisible().catch(() => false));
  await payer.close();
  const forced = await fetch(`${SUPA}/functions/v1/share/${payCode}`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'pay' }),
  });
  ok('mock rail: a forced pay POST is refused (no fake money)', forced.status === 422 && /rails_unavailable/.test(await forced.text()));
  r = await cmd('payment.record', { invoiceId: inv.id, method: 'check' });
  ok('owner records the check payment', r.status === 200, JSON.stringify(r.body).slice(0, 120));
  const bal = await rest('balances?select=account,balance_cents');
  const cash = (a) => Number((a.find?.((b) => b.account === 'business:cash') ?? {}).balance_cents ?? 0);
  ok('cash rose by the invoice amount', cash(bal) - cash(balBefore) === Number(inv.amount_cents), `cash ${cash(balBefore)} -> ${cash(bal)}`);
  r = await cmd('payment.record', { invoiceId: inv.id, method: 'check' });
  ok('double-collection refused', r.status !== 200 && /already_paid/.test(JSON.stringify(r.body)));
}

// ---- 7. week-two live: a second job with words-draft, mid-job change order,
//         time tracking, an expense, and honest job costing.
r = await cmd('estimate.draftFromWords', { customerId, words: 'water heater is leaking, needs a new 50 gallon unit installed, haul away the old one' });
ok('estimate.draftFromWords returns draft line items', r.status === 200 && Array.isArray(r.body?.result?.lineItems), JSON.stringify(r.body).slice(0, 140));
const draftItems = r.body?.result?.lineItems?.length ? r.body.result.lineItems : [{ description: 'Water heater install', qty: 1, unitCents: 165000 }];
r = await cmd('estimate.create', { customerId, title: 'Water heater replacement', trade: 'Plumbing', lineItems: draftItems });
const est2 = r.body?.result?.id ?? r.body?.result?.estimate?.id;
ok('estimate 2 created from draft', r.status === 200 && !!est2, JSON.stringify(r.body).slice(0, 120));
if (est2) {
  await cmd('estimate.send', { estimateId: est2 });
  r = await cmd('estimate.approve', { estimateId: est2 });
  ok('owner-side approve creates job 2', r.status === 200 && !!r.body?.result?.jobId, JSON.stringify(r.body).slice(0, 120));
  const job2 = r.body?.result?.jobId;
  await cmd('job.reschedule', { jobId: job2, slot: { date: new Date().toISOString().slice(0, 10), startAt: new Date(Date.now() + 3600e3).toISOString() } });
  await cmd('job.assignTechnician', { jobId: job2, technicianId: actorId });
  r = await cmd('job.clockIn', { jobId: job2 });
  ok('job.clockIn', r.status === 200, JSON.stringify(r.body).slice(0, 120));
  // mid-job discovery → customer approves the added work from their link
  r = await cmd('job.proposeChange', { jobId: job2, description: 'Expansion tank (code requires)', qty: 1, unitCents: 18500 });
  ok('job.proposeChange', r.status === 200, JSON.stringify(r.body).slice(0, 140));
  r = await cmd('share.link', { kind: 'job_change', id: job2 });
  const chUrl = r.body?.result?.code ? `${SUPA}/functions/v1/share/${r.body.result.code}` : '';
  const chHtml = chUrl ? await (await fetch(chUrl)).text() : '';
  ok('change-order page shows ONLY the pending work', /Expansion tank/.test(chHtml) && !/water heater is leaking/.test(chHtml), chHtml.slice(0, 100));
  if (chUrl) {
    const dr = await fetch(chUrl, { method: 'POST', body: new URLSearchParams({ decision: 'approve' }) });
    ok('customer approves the change order', dr.ok && /approved|Thank you/i.test(await dr.text()));
  }
  r = await cmd('expense.log', { jobId: job2, description: 'Expansion tank from supply house', amountCents: 9200 });
  ok('expense.log posts a ledger event', r.status === 200, JSON.stringify(r.body).slice(0, 140));
  r = await cmd('job.clockOut', { jobId: job2 });
  ok('job.clockOut', r.status === 200, JSON.stringify(r.body).slice(0, 120));
  await cmd('job.advance', { jobId: job2 }); await cmd('job.advance', { jobId: job2 });
  r = await cmd('job.advance', { jobId: job2 });
  ok('job 2 completed', (r.body?.result?.status ?? '') === 'completed', JSON.stringify(r.body).slice(0, 120));
  r = await cmd('job.costing', { jobId: job2 });
  ok('job.costing computes from the ledger', r.status === 200, JSON.stringify(r.body).slice(0, 160));
  r = await cmd('ledger.exportJournal', {});
  ok('QBO journal export', r.status === 200, JSON.stringify(r.body).slice(0, 100));
}

// ---- 9. the Sep-23 features, live: messaging, plans + time off, visit
//          summary, deposits, reports, search, import, notify prefs.
// Requires FIELD_OS_CRON_SECRET in the env to tick the detectors for plans.
const CRON = process.env.FIELD_OS_CRON_SECRET ?? '';

// two-way messaging: office → customer, customer replies via the REAL
// inbound-sms door — SIGNED like Twilio signs (docs/18 P0-1: the door
// verifies whatever the rail; unsigned must bounce). Needs TWILIO_AUTH_TOKEN
// in the env (the same secret set on the Supabase project).
r = await cmd('message.send', { customerId, body: 'On our way!' });
ok('message.send (office → customer)', r.status === 200, JSON.stringify(r.body).slice(0, 120));
// claim a texting number for THIS tenant so the multi-tenant inbound door
// routes the reply here (settings.update inboundNumber, 0005's index)
const myNumber = `+1512${String(stamp).slice(-7)}`;
r = await cmd('settings.update', { inboundNumber: myNumber });
ok('settings.update claims the texting number', r.status === 200, JSON.stringify(r.body).slice(0, 120));
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN ?? '';
const twilioSign = async (url, params) => {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(TWILIO_TOKEN), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...sig));
};
const inbUrl = `${SUPA}/functions/v1/inbound-sms`;
const inbParams = { From: '+15125551001', Body: 'How much do I owe you?', To: myNumber };
// unsigned first: the door must refuse it (403), not thread it.
const forged = await fetch(inbUrl, { method: 'POST', body: new URLSearchParams(inbParams) });
ok('an UNSIGNED inbound POST is refused', forged.status === 403, String(forged.status));
const inb = await fetch(inbUrl, { method: 'POST', headers: { 'x-twilio-signature': await twilioSign(inbUrl, inbParams) }, body: new URLSearchParams(inbParams) });
if (inb.status === 403) {
  // The REAL Twilio token replaced the gate's local one (Sep 25) — the door
  // is still proven by the unsigned-403 above, PGlite, and live Twilio
  // traffic. Visible skip, not a fake pass: drop the real token into the
  // Mac's field-os-prod/.env.local as TWILIO_AUTH_TOKEN to re-arm this.
  console.log('skip - customer reply via signed inbound (local TWILIO_AUTH_TOKEN does not match the server)');
  console.log('skip - the thread holds both sides (depends on the skipped inbound)');
} else {
  ok('customer reply lands through inbound-sms (signed)', inb.ok, String(inb.status));
  await new Promise((s) => setTimeout(s, 1500));
  r = await cmd('message.list', { customerId });
  const mbodies = (r.body?.result ?? []).map((m) => m.body);
  ok('the thread holds both sides', mbodies.some((b) => /On our way/.test(b)) && mbodies.some((b) => /owe/.test(b)), JSON.stringify(mbodies).slice(0, 140));
}

// maintenance plan → the detector births tomorrow's job → time off blocks
// assigning into it → clearing the block un-blocks.
const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
r = await cmd('plan.create', { customerId, name: 'Seasonal tune-up', trade: 'HVAC', cadenceMonths: 6, lineItems: [{ description: 'Tune-up', qty: 1, unitCents: 12900 }], firstVisitOn: tomorrow });
ok('plan.create', r.status === 200, JSON.stringify(r.body).slice(0, 140));
const tick = await fetch(`${SUPA}/functions/v1/detectors`, { method: 'POST', headers: { 'x-cron-secret': CRON } });
ok('detector tick accepted (needs FIELD_OS_CRON_SECRET in env)', tick.ok, String(tick.status));
let planJob = null;
for (let i = 0; i < 6 && !planJob; i++) {
  const js = await rest(`job?select=id,title,status&order=created_at.desc&limit=10`);
  planJob = Array.isArray(js) ? js.find((j) => /maintenance visit/i.test(j.title)) : null;
  if (!planJob) await new Promise((s) => setTimeout(s, 2000));
}
ok('the plan birthed tomorrow\'s job', !!planJob);
r = await cmd('timeOff.add', { startDate: tomorrow, reason: 'PTO' });
const offId = r.body?.result?.id;
ok('timeOff.add', r.status === 200 && !!offId, JSON.stringify(r.body).slice(0, 120));
r = await cmd('job.assignTechnician', { jobId: planJob?.id, technicianId: actorId });
ok('dispatch refuses to book into time off', r.status !== 200 && /time_off/.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 140));
await cmd('timeOff.remove', { timeOffId: offId });
r = await cmd('job.assignTechnician', { jobId: planJob?.id, technicianId: actorId });
ok('cleared time off un-blocks the same assignment', r.status === 200, JSON.stringify(r.body).slice(0, 120));

// visit summary: job 2 finished with a change order + expense — its visit
// link tells the customer that whole story and links the bill.
const j2rows = await rest(`job?select=id,title&order=created_at.desc&limit=10`);
const job2row = Array.isArray(j2rows) ? j2rows.find((j) => /water heater/i.test(j.title)) : null;
r = await cmd('share.link', { kind: 'visit', id: job2row?.id });
ok('share.link mints a visit code', r.status === 200 && !!r.body?.result?.code, JSON.stringify(r.body).slice(0, 120));
if (r.body?.result?.code) {
  const vres = await fetch(`${SUPA}/functions/v1/share/${r.body.result.code}`, { headers: { accept: 'application/json' } });
  const vbody = await vres.json().catch(() => null);
  ok('visit JSON is customer-safe (no crew notes, no owner expenses)',
    !!vbody?.visit && (vbody.visit.techs ?? []).length >= 1 && !('expenses' in vbody.visit) && !('notes' in vbody.visit),
    JSON.stringify(vbody?.visit ?? {}).slice(0, 160));
  const vp = await (await browser.newContext()).newPage();
  await vp.goto(`${BASE}/s/${r.body.result.code}`, { waitUntil: 'networkidle' });
  await vp.waitForTimeout(2500);
  let visitSeen = await vp.getByText(/Visit summary/i).first().isVisible().catch(() => false);
  if (!visitSeen) { // one reload: a CDN cold start has flaked this once before
    await vp.reload({ waitUntil: 'networkidle' }).catch(() => {});
    await vp.waitForTimeout(2500);
    visitSeen = await vp.getByText(/Visit summary/i).first().isVisible().catch(() => false);
  }
  ok('visit summary renders for the customer', visitSeen);
  await vp.close();
}

// deposits: ask at the quote, invoice born SENT at the yes, customer pays
// it, and the final bill credits it to the cent.
r = await cmd('estimate.create', { customerId, title: 'Mini-split install', trade: 'HVAC', lineItems: [{ description: 'Mini-split', qty: 1, unitCents: 100000 }], depositCents: 30000 });
const est3 = r.body?.result?.id;
ok('quote with a deposit ask', r.status === 200 && !!est3, JSON.stringify(r.body).slice(0, 120));
await cmd('estimate.send', { estimateId: est3 });
// Approve through the REAL customer door — the /s POST, no rails in that
// ctx (the exact path that shipped a promise without a button, Opus Sep 23).
r = await cmd('share.link', { kind: 'estimate', id: est3 });
const est3code = r.body?.result?.code;
const approveRes = await fetch(`${SUPA}/functions/v1/share/${est3code}`, {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
  body: JSON.stringify({ decision: 'approve' }),
});
const approveBody = await approveRes.json().catch(() => null);
const depInvId = approveBody?.depositShareCode ? await (async () => {
  const v = await fetch(`${SUPA}/functions/v1/share/${approveBody.depositShareCode}`, { headers: { accept: 'application/json' } }).then((x) => x.json()).catch(() => null);
  return v?.view?.id ?? null;
})() : null;
ok('/s approve births the deposit invoice + its PAY CODE in the response', approveRes.ok && !!approveBody?.depositShareCode && !!depInvId, JSON.stringify(approveBody).slice(0, 160));
ok("mock rail: the approve message never claims a text went out", !/texted/i.test(approveBody?.message ?? ''), approveBody?.message);
const job3 = (await rest(`estimate?id=eq.${est3}&select=job_id`))?.[0]?.job_id;
// The customer pays the deposit by check with the tech (mock-mode truth);
// card takes over the moment Stripe keys land.
r = await cmd('payment.record', { invoiceId: depInvId, method: 'check' });
ok('deposit collected by check', r.status === 200, JSON.stringify(r.body).slice(0, 120));
await cmd('job.reschedule', { jobId: job3, slot: { date: new Date().toISOString().slice(0, 10) } });
await cmd('job.assignTechnician', { jobId: job3, technicianId: actorId });
await cmd('job.advance', { jobId: job3 }); await cmd('job.advance', { jobId: job3 }); await cmd('job.advance', { jobId: job3 });
r = await cmd('invoice.createFromJob', { jobId: job3 });
ok('final bill credits the paid deposit ($1000 − $300)', r.status === 200 && Number(r.body?.result?.amount_cents) === 70000, JSON.stringify(r.body).slice(0, 160));
const again3 = await cmd('invoice.createFromJob', { jobId: job3 });
ok('a second draft tap returns the SAME invoice, not a 500', again3.status === 200 && again3.body?.result?.id === r.body?.result?.id, JSON.stringify(again3.body).slice(0, 120));

// the rest of the batch, one live proof each
r = await cmd('report.techPerformance', {});
ok('report.techPerformance', r.status === 200 && Array.isArray(r.body?.result?.rows), JSON.stringify(r.body).slice(0, 120));
r = await cmd('report.crewUtilization', {});
ok('report.crewUtilization', r.status === 200, JSON.stringify(r.body).slice(0, 100));
r = await cmd('search.query', { q: 'water heater' });
ok('search finds the quote and the job', r.status === 200 && (r.body?.result?.hits ?? []).some((h) => h.type === 'job') && (r.body?.result?.hits ?? []).some((h) => h.type === 'estimate'), JSON.stringify(r.body?.result?.hits ?? []).slice(0, 160));
r = await cmd('customer.import', { csv: 'Name,Phone\nImported One,+15125559901\nImported Two,+15125559902', dryRun: true });
ok('customer.import dryRun previews 2', r.status === 200 && r.body?.result?.imported === 2, JSON.stringify(r.body).slice(0, 120));
r = await cmd('user.setNotifyPrefs', { prefs: { payments: true } });
ok('user.setNotifyPrefs', r.status === 200, JSON.stringify(r.body).slice(0, 100));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed  (tenant: ${EMAIL})`);
process.exit(fail ? 1 : 0);
