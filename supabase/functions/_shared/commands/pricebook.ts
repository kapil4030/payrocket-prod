// pricebook.save — the owner's price list, the raw material the agent's
// quote drafter assembles estimates from (docs/12 reduction #5). One upsert
// command: create with a fresh id, edit by id, deactivate with active=false
// (items are referenced by history — never deleted). Prices are integer
// cents; the only arithmetic anywhere is qty × cents (rule 3).

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

export interface PriceBookItemRow {
  id: string;
  name: string;
  description: string;
  trade: string;
  unit: string;
  unit_price_cents: string | number;
  active: boolean;
}

const RETURNING = 'id, name, description, trade, unit, unit_price_cents, active';

export interface SavePriceBookItemInput {
  /** omit to create */
  id?: string;
  name: string;
  description?: string;
  /** '' = offered on any trade */
  trade?: string;
  unit?: string;
  unitCents: number;
  active?: boolean;
}

export async function savePriceBookItem(ctx: CommandCtx, input: SavePriceBookItemInput): Promise<PriceBookItemRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  if (!name) throw new CommandError('invalid_item', 'a price book item needs a name');
  if (!Number.isInteger(input.unitCents) || input.unitCents < 0) {
    throw new CommandError('invalid_item', 'unitCents must be non-negative integer cents');
  }
  const id = input.id ?? newId();
  const { rows } = await ctx.db.query<PriceBookItemRow>(
    `insert into price_book_item (tenant_id, id, name, description, trade, unit, unit_price_cents, active)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (tenant_id, id) do update set
       name = excluded.name, description = excluded.description, trade = excluded.trade,
       unit = excluded.unit, unit_price_cents = excluded.unit_price_cents, active = excluded.active
     returning ${RETURNING}`,
    [ctx.tenantId, id, name, input.description?.trim() ?? '', input.trade?.trim() ?? '',
     input.unit?.trim() || 'each', input.unitCents, input.active ?? true],
  );
  await logActivity(ctx, 'pricebook_updated', 'pricebook', id,
    `Price book: ${name} @ $${(input.unitCents / 100).toFixed(2)}${input.active === false ? ' (deactivated)' : ''}`);
  return rows[0];
}
