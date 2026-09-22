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

r = await cmd('share.link', { kind: 'estimate', id: estimateId });
ok('share.link mints a customer link', r.status === 200 && !!r.body?.result?.code, JSON.stringify(r.body).slice(0, 120));
const shareUrl = r.body?.result?.code ? `${SUPA}/functions/v1/share/${r.body.result.code}` : '';

// ---- 3. the CUSTOMER approves from the public page (no auth)
let shareHtml = shareUrl ? await (await fetch(shareUrl)).text() : '';
ok('public share page renders the quote', /Replace condenser fan motor/.test(shareHtml), shareHtml.slice(0, 120));
if (shareUrl) {
  const fd = new URLSearchParams({ decision: 'approve' });
  const dr = await fetch(shareUrl, { method: 'POST', body: fd });
  const dh = await dr.text();
  ok('customer approval accepted', dr.ok && /approved|Thank you/i.test(dh));
}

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
await fetch(`${SUPA}/functions/v1/agent-worker`, { method: 'POST' });
await new Promise((s) => setTimeout(s, 3000));
let invoices = await rest('invoice?select=id,status,amount_cents&order=created_at.desc&limit=3');
let inv = Array.isArray(invoices) ? invoices[0] : null;
ok('agent auto-invoiced the completed job', !!inv, JSON.stringify(invoices).slice(0, 160));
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

await browser.close();
console.log(`\n${pass} passed, ${fail} failed  (tenant: ${EMAIL})`);
process.exit(fail ? 1 : 0);
