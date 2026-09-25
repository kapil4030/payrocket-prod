// Job templates (docs/19 #17) — one-tap quotes for the jobs a shop runs over
// and over ("Furnace tune-up"). Deliberately thin: line_items is stored in
// exactly the shape estimate.create already accepts (LineItemIn[]), so the
// "one tap" itself needs no new command — the client reads a template's
// line_items (useSelect, RLS-scoped, same as price_book_item) and calls the
// existing estimate.create with them pre-filled. This file only covers
// authoring the template, same upsert shape as pricebook.ts's savePriceBookItem.

import { newId } from '@field-os/types';

import type { CommandCtx, LineItemIn } from './context.ts';
import { CommandError, logActivity, normalizeLineItems, requireRole } from './context.ts';

export interface JobTemplateRow {
  id: string;
  name: string;
  trade: string;
  line_items: { description: string; qty: number; unit_cents: number }[];
  active: boolean;
}

const RETURNING = 'id, name, trade, line_items, active';

export interface SaveJobTemplateInput {
  /** omit to create */
  id?: string;
  name: string;
  /** '' = any trade */
  trade?: string;
  lineItems?: LineItemIn[];
  active?: boolean;
}

export async function saveJobTemplate(ctx: CommandCtx, input: SaveJobTemplateInput): Promise<JobTemplateRow> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const name = input.name?.trim();
  if (!name) throw new CommandError('invalid_template', 'a job template needs a name');
  const { rows: items } = normalizeLineItems(input.lineItems);
  if (items.length === 0) throw new CommandError('invalid_template', 'a job template needs at least one line item');
  const id = input.id ?? newId();
  const { rows } = await ctx.db.query<JobTemplateRow>(
    `insert into job_template (tenant_id, id, name, trade, line_items, active)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (tenant_id, id) do update set
       name = excluded.name, trade = excluded.trade, line_items = excluded.line_items, active = excluded.active,
       updated_at = now()
     returning ${RETURNING}`,
    [ctx.tenantId, id, name, input.trade?.trim() ?? '', JSON.stringify(items), input.active ?? true],
  );
  await logActivity(ctx, 'job_template_saved', 'job_template', id,
    `Job template: ${name}${input.active === false ? ' (deactivated)' : ''}`);
  return rows[0];
}
