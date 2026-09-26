// customer.create / customer.update — spine step 0: someone to sell to.
// Owner or dispatcher; a technician never creates customers (prototype parity).

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { assertSmsAllowed } from '../optout.ts';
import { CommandError, logActivity, requireRole } from './context.ts';
import { createShareLink } from '../share.ts';

export interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  address: string;
  property_notes: string;
}

export interface CreateCustomerInput {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  propertyNotes?: string;
}

export async function createCustomer(ctx: CommandCtx, input: CreateCustomerInput): Promise<CustomerRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  const phone = input.phone?.trim();
  if (!name) throw new CommandError('invalid_customer', 'customer needs a name');
  if (!phone) throw new CommandError('invalid_customer', 'customer needs a phone');

  const id = newId();
  const { rows } = await ctx.db.query<CustomerRow>(
    `insert into customer (id, tenant_id, name, phone, email, address, property_notes)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id, name, phone, email, address, property_notes`,
    [id, ctx.tenantId, name, phone, input.email?.trim() || null, input.address?.trim() ?? '', input.propertyNotes?.trim() ?? ''],
  );
  await logActivity(ctx, 'customer_created', 'customer', id, `${name} added as a customer`);

  // Welcome text with their PORTAL link — the persistent "my stuff with this
  // business" page (/p/<code>), minted the moment the customer exists. Mock
  // rail logs it; Twilio sends it for real. Best-effort: a messaging failure
  // never fails the create.
  if (ctx.rails) {
    try {
      const link = await createShareLink(ctx.db, ctx.rails.shareSecret,
        { tenantId: ctx.tenantId, actorRole: ctx.actorRole, actorId: ctx.actorId }, 'portal', id);
      const { rows: t } = await ctx.db.query<{ name: string }>(`select name from tenant where id = $1`, [ctx.tenantId]);
      const url = `${ctx.rails.shareBaseUrl.replace(/\/s\/$/, '/p/')}${link.code}`;
      await assertSmsAllowed(ctx.db, ctx.tenantId, phone);
      await ctx.rails.sendSms(phone, `Hi ${name.split(' ')[0]}, here's your customer page with ${t[0]?.name ?? 'us'} (quotes, invoices, approvals, one tap to pay): ${url}`, { db: ctx.db, tenantId: ctx.tenantId });
    } catch { /* best-effort: never fail the create over messaging */ }
  }
  return rows[0];
}

/** The owner-side handle on a customer's portal: mint (or re-mint) the link
 * to copy/share from the customer screen. */
export async function customerPortalLink(ctx: CommandCtx, customerId: string): Promise<{ code: string; url: string | null; expiresAt: string }> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query(`select id from customer where tenant_id = $1 and id = $2`, [ctx.tenantId, customerId]);
  if (rows.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');
  const secret = ctx.rails?.shareSecret ?? '';
  if (!secret) throw new CommandError('rails_unavailable', 'link signing is not configured');
  const link = await createShareLink(ctx.db, secret, { tenantId: ctx.tenantId, actorRole: ctx.actorRole, actorId: ctx.actorId }, 'portal', customerId);
  const url = ctx.rails ? `${ctx.rails.shareBaseUrl.replace(/\/s\/$/, '/p/')}${link.code}` : null;
  return { code: link.code, url, expiresAt: link.expiresAt };
}

/** Kill every outstanding share link for this customer (docs/18 #4) —
 * "I texted it to the wrong person". Bumps the link_epoch (0017): every code
 * minted before this moment refuses at load; links minted afterwards (and
 * re-sent documents) work immediately. */
export async function revokeCustomerLinks(ctx: CommandCtx, customerId: string): Promise<{ linkEpoch: number }> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const { rows } = await ctx.db.query<{ link_epoch: number }>(
    `update customer set link_epoch = link_epoch + 1 where tenant_id = $1 and id = $2 returning link_epoch`,
    [ctx.tenantId, customerId],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');
  await logActivity(ctx, 'customer_updated', 'customer', customerId,
    'Turned off every previously sent link for this customer');
  return { linkEpoch: Number(rows[0].link_epoch) };
}

export interface UpdateCustomerInput {
  name?: string;
  phone?: string;
  email?: string | null;
  address?: string;
  propertyNotes?: string;
}

export async function updateCustomer(ctx: CommandCtx, customerId: string, patch: UpdateCustomerInput): Promise<CustomerRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  if (patch.name !== undefined && !patch.name.trim()) throw new CommandError('invalid_customer', 'name cannot be blank');
  if (patch.phone !== undefined && !patch.phone.trim()) throw new CommandError('invalid_customer', 'phone cannot be blank');

  const { rows } = await ctx.db.query<CustomerRow>(
    `update customer set
       name           = coalesce($3, name),
       phone          = coalesce($4, phone),
       email          = case when $5 then $6 else email end,
       address        = coalesce($7, address),
       property_notes = coalesce($8, property_notes)
     where tenant_id = $1 and id = $2
     returning id, name, phone, email, address, property_notes`,
    [
      ctx.tenantId,
      customerId,
      patch.name?.trim() ?? null,
      patch.phone?.trim() ?? null,
      patch.email !== undefined, // whether to touch email (it is nullable)
      patch.email === undefined ? null : patch.email?.trim() || null,
      patch.address?.trim() ?? null,
      patch.propertyNotes?.trim() ?? null,
    ],
  );
  if (rows.length === 0) throw new CommandError('not_found', 'no such customer in this tenant');
  return rows[0];
}
