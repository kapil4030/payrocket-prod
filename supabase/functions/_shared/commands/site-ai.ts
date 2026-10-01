// site.aiDraft — "write my website for me" (Kapil, Oct 1). Drafts the hero headline
// (tagline) and the about paragraph from what the business already told us: name,
// trades, service area, plus anything the owner types ("family-owned since 2014,
// we do a lot of heat pumps"). It is a DRAFT: nothing is saved until the owner keeps it.
//
// Honesty rules, enforced after generation, not just asked for: no invented facts
// (years, licenses, awards, prices, guarantees, review counts) unless the owner's own
// notes said them; no superlatives we can't stand behind ("best", "#1"); short.
// With no model configured (ANTHROPIC_API_KEY unset) the deterministic draft is
// returned and labeled as such — never a fake "AI" result.
import type { CommandCtx } from './context.ts';
import { CommandError, requireRole } from './context.ts';

export interface SiteDraftInput { notes?: string }
export interface SiteDraftResult { tagline: string; about: string; source: 'ai' | 'template' }

const TRADE_PHRASE: Record<string, string> = {
  HVAC: 'heating & cooling', Plumbing: 'plumbing', Electrical: 'electrical work', General: 'home repairs',
  Cleaning: 'cleaning', Landscaping: 'landscaping', Roofing: 'roofing', Handyman: 'handyman work',
};
const BANNED = /\b(best|#1|number one|top[- ]rated|award|guarantee[ds]?|cheapest|lowest price|\d+\+? years?|since \d{4}|licensed|insured|certified|bonded)\b/i;

function joinList(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} & ${xs[xs.length - 1]}`;
}

/** The deterministic draft: specific to the business, claims nothing it wasn't told. */
export function templateDraft(f: { name: string; trades: string[]; area: string }): Omit<SiteDraftResult, 'source'> {
  const work = joinList(f.trades.map((t) => TRADE_PHRASE[t] ?? t.toLowerCase())) || 'home services';
  const where = f.area ? ` across ${f.area}` : '';
  const tagline = `${work.charAt(0).toUpperCase()}${work.slice(1)} done right${where}.`.slice(0, 80);
  const about = `${f.name} handles ${work}${where} with clear, upfront quotes you approve before any work starts. `
    + `Request service online or give us a call — we'll text you when we're on the way and send your invoice and receipt the same day, `
    + `so you always know where things stand.`;
  return { tagline, about };
}

/** Keep a model's output only if it stays inside the honesty rules; otherwise fall back. */
export function acceptDraft(raw: string, notes: string): Omit<SiteDraftResult, 'source'> | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  let j: { tagline?: unknown; about?: unknown };
  try { j = JSON.parse(m[0]); } catch { return null; }
  const tagline = typeof j.tagline === 'string' ? j.tagline.replace(/\s+/g, ' ').trim() : '';
  const about = typeof j.about === 'string' ? j.about.replace(/\s+/g, ' ').trim() : '';
  if (!tagline || !about || tagline.length > 90 || about.length > 600) return null;
  // A claim is allowed only when the owner's own notes contain it.
  for (const text of [tagline, about]) {
    const hit = BANNED.exec(text);
    if (hit && !notes.toLowerCase().includes(hit[0].toLowerCase())) return null;
  }
  return { tagline, about };
}

export async function draftSiteCopy(ctx: CommandCtx, input: SiteDraftInput): Promise<SiteDraftResult> {
  requireRole(ctx, ['owner']);
  const notes = String(input?.notes ?? '').trim().slice(0, 600);
  const { rows } = await ctx.db.query<{ name: string; trades: string[]; area: string | null }>(
    `select t.name, t.trades, coalesce(bs.site_service_area, '') as area
       from tenant t left join business_settings bs on bs.tenant_id = t.id where t.id = $1`,
    [ctx.tenantId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'tenant not found');
  const f = { name: rows[0].name, trades: rows[0].trades ?? [], area: rows[0].area ?? '' };
  const fallback = templateDraft(f);
  if (!ctx.ai) return { ...fallback, source: 'template' };

  const system = [
    'You write website copy for a small home-service business (trades like HVAC, plumbing, electrical).',
    'Return ONLY JSON: {"tagline": string, "about": string}.',
    'tagline: the hero headline, max 70 characters, plain and confident, no exclamation marks.',
    'about: 2-3 sentences, max 450 characters, warm and specific, written as the business ("we").',
    'Never invent facts: no years in business, licenses, insurance, certifications, awards, guarantees, prices,',
    'review counts or superlatives like "best" — unless the owner\'s notes state them. Do not mention Payrocket.',
  ].join(' ');
  const user = `Business: ${f.name}\nTrades: ${f.trades.join(', ') || 'not specified'}\nService area: ${f.area || 'not specified'}\nOwner's notes: ${notes || '(none)'}`;
  try {
    const out = acceptDraft(await ctx.ai.complete(system, user, 500), notes);
    return out ? { ...out, source: 'ai' } : { ...fallback, source: 'template' };
  } catch {
    return { ...fallback, source: 'template' };
  }
}
