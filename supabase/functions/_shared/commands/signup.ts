// tenant.signup — a LOGIN with no Payrocket identity creates its business.
// The one command that runs before resolveActor: the Edge wrapper special-
// cases it (a verified auth uid is still required — this is self-serve
// onboarding, not an open door). Creates tenant + owner + default operating
// rules atomically; every later request resolves through the new app_user.

import { newId } from '@field-os/types';

import type { Q } from './context.ts';
import { CommandError } from './context.ts';

export interface SignupInput {
  businessName: string;
  ownerName: string;
  phone: string;
  email?: string;
}

export interface SignupResult {
  tenantId: string;
  actorId: string;
  slug: string;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'business';
}

/**
 * Slugs a signup may NOT take (docs/18 #9): our own brand, official-sounding
 * prefixes, and generic route-looking words. The name appears in every
 * customer text and public page, so "payrocket-support" must not be a shop.
 * Matching is on the slugified base: exact or as a leading word.
 */
const BRAND_SLUGS = ['payrocket', 'fieldos', 'field-os', 'stripe', 'twilio']; // exact OR as a leading word
const GENERIC_SLUGS = [ // exact only — "Support Plumbing Co" stays a valid business name
  'admin', 'support', 'help', 'billing', 'security', 'official', 'verify', 'verified',
  'api', 'app', 'www', 'ops', 'status', 'mail', 'email', 'sms', 'noreply', 'no-reply',
  'login', 'signin', 'sign-in', 'signup', 'sign-up', 'account', 'accounts', 'settings',
  'site', 'share', 'portal', 'invoice', 'invoices', 'pay', 'payments', 'test', 'demo', 'sitemap', 'robots',
];
export function isReservedSlug(base: string): boolean {
  return BRAND_SLUGS.some((r) => base === r || base.startsWith(`${r}-`)) || GENERIC_SLUGS.includes(base);
}

export async function signupTenant(db: Q, authUserId: string, input: SignupInput): Promise<SignupResult> {
  const businessName = input.businessName?.trim();
  const ownerName = input.ownerName?.trim();
  const phone = input.phone?.trim();
  if (!businessName) throw new CommandError('invalid_signup', 'the business needs a name');
  if (!ownerName) throw new CommandError('invalid_signup', 'tell us your name');
  if (!phone) throw new CommandError('invalid_signup', 'a phone number is required');

  const { rows: existing } = await db.query<{ id: string }>(
    `select id from app_user where auth_user_id = $1 limit 1`,
    [authUserId],
  );
  if (existing.length > 0) throw new CommandError('already_registered', 'this login already belongs to a business');

  // Unique slug: base, then base-2, base-3, … Reserved names refuse first
  // (docs/18 #9): the slug and name front every customer text and page.
  const base = slugify(businessName);
  if (isReservedSlug(base)) {
    throw new CommandError('reserved_name', 'that business name is reserved — pick a different one');
  }
  const { rows: taken } = await db.query<{ slug: string }>(
    `select slug from tenant where slug = $1 or slug like $2`,
    [base, `${base}-%`],
  );
  const have = new Set(taken.map((r) => r.slug));
  let slug = base;
  for (let n = 2; have.has(slug); n++) slug = `${base}-${n}`;

  const tenantId = newId();
  const actorId = newId();
  await db.query(`insert into tenant (id, name, slug) values ($1, $2, $3)`, [tenantId, businessName, slug]);
  await db.query(
    `insert into app_user (id, tenant_id, role, name, phone, email, auth_user_id) values ($1, $2, 'owner', $3, $4, $5, $6)`,
    [actorId, tenantId, ownerName, phone, input.email?.trim() || null, authUserId],
  );
  await db.query(`insert into business_settings (tenant_id) values ($1)`, [tenantId]); // by-hours, lead-only

  return { tenantId, actorId, slug };
}
