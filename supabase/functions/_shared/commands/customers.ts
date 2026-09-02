// customer.create / customer.update — spine step 0: someone to sell to.
// Owner or dispatcher; a technician never creates customers (prototype parity).

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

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
  return rows[0];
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
