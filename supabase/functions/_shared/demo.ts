// DEMO SHOP RESEED (docs/19 #25) — a spotless sales demo every Monday, no migration.
// The demo LOGIN (an ordinary Supabase auth user, FIELD_OS_DEMO_AUTH_USER) always points at
// this week's shop. Each new ISO week: last week's tenant is archived (slug + name renamed, the
// login released) and left intact — the ledger is append-only, nothing is ever deleted — and a
// fresh tenant is created and seeded with a full week of a real-looking business (seedDemoStory,
// not the thin seedExamples() a brand-new signup gets), published, and given a WA-style tax
// rate so quotes show tax. Same week = no-op.
//
// The slug 'payrocket-demo' is reserved at signup (brand prefix), so only this job can hold it.

import { newId } from '@field-os/types';

import type { CommandCtx, Q } from './commands/context.ts';
import { seedDemoStory } from './commands/seed-demo.ts';

export const DEMO_SLUG = 'payrocket-demo';
export const DEMO_NAME = 'Summit Heating & Air (demo)';

/** ISO-8601 week key, e.g. '2026-W40' (weeks start Monday). */
export function isoWeek(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - day + 3); // Thursday of this week decides the year
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThu.getTime()) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export interface ReseedResult {
  action: 'created' | 'reseeded' | 'fresh';
  tenantId: string;
  archivedTenantId: string | null;
}

export async function reseedDemo(db: Q, opts: { authUserId: string; now: string; phone?: string }): Promise<ReseedResult> {
  const week = isoWeek(opts.now);
  const { rows: cur } = await db.query<{ tenant_id: string; created_at: string }>(
    `select u.tenant_id, t.created_at::text as created_at from app_user u join tenant t on t.id = u.tenant_id
     where u.auth_user_id = $1 limit 1`,
    [opts.authUserId],
  );
  if (cur.length > 0 && isoWeek(cur[0].created_at) === week) {
    return { action: 'fresh', tenantId: cur[0].tenant_id, archivedTenantId: null };
  }

  let archivedTenantId: string | null = null;
  if (cur.length > 0) {
    archivedTenantId = cur[0].tenant_id;
    await db.query(`update app_user set auth_user_id = null where auth_user_id = $1`, [opts.authUserId]);
    await db.query(
      `update tenant set slug = $2, name = name || ' (archived ' || $3 || ')' where id = $1`,
      [archivedTenantId, `${DEMO_SLUG}-archived-${week.toLowerCase()}-${archivedTenantId.slice(-6).toLowerCase()}`, week],
    );
  }
  // A stray tenant still holding the slug (e.g. a manual run) is archived the same way.
  await db.query(
    `update tenant set slug = slug || '-archived-' || $2 where slug = $1`,
    [DEMO_SLUG, `${week.toLowerCase()}-${newId().slice(-6).toLowerCase()}`],
  );

  const tenantId = newId();
  const ownerId = newId();
  await db.query(`insert into tenant (id, name, slug, trades) values ($1, $2, $3, $4)`, [tenantId, DEMO_NAME, DEMO_SLUG, ['HVAC', 'plumbing']]);
  await db.query(
    `insert into app_user (id, tenant_id, role, name, phone, auth_user_id) values ($1, $2, 'owner', 'Demo Owner', $3, $4)`,
    [ownerId, tenantId, opts.phone ?? '+15550100000', opts.authUserId],
  );
  await db.query(
    `insert into business_settings (tenant_id, site_published, site_tagline, site_phone, site_service_area, tax_rate_bps)
     values ($1, true, 'Licensed & insured · upfront pricing · same-week service', '(555) 010-0000', 'Greater Seattle', 1025)`,
    [tenantId],
  );
  const ctx: CommandCtx = { db, tenantId, actorId: ownerId, actorRole: 'owner', now: () => opts.now };
  await seedDemoStory(ctx);
  return { action: archivedTenantId ? 'reseeded' : 'created', tenantId, archivedTenantId };
}
