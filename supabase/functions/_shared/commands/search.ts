// search.query — one box that finds anything: customers, leads, quotes,
// jobs, invoices, by name/title/phone/address fragment. Tenant-scoped,
// case-insensitive, capped per type, newest first within a type; phone
// queries match on digits so "(512) 220" finds "+15122201145". Reads only —
// the UI routes each hit to its own screen.

import type { CommandCtx } from './context.ts';
import { CommandError, requireRole } from './context.ts';

export interface SearchHit {
  type: 'customer' | 'lead' | 'estimate' | 'job' | 'invoice';
  id: string;
  title: string;
  subtitle: string;
  status: string;
}

export interface SearchResult { q: string; hits: SearchHit[] }

const PER_TYPE = 5;

export async function searchQuery(ctx: CommandCtx, input: { q?: string }): Promise<SearchResult> {
  requireRole(ctx, ['owner', 'dispatcher', 'technician']);
  const q = (input.q ?? '').trim();
  if (q.length < 2) throw new CommandError('invalid_query', 'type at least two characters');
  if (q.length > 80) throw new CommandError('invalid_query', 'that query is too long');

  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const qDigits = q.replace(/\D/g, '');
  const phoneLike = qDigits.length >= 4 ? `%${qDigits}%` : null;

  const hits: SearchHit[] = [];

  const { rows: customers } = await ctx.db.query<{ id: string; name: string; phone: string; address: string }>(
    `select id, name, phone, address from customer
     where tenant_id = $1 and (name ilike $2 or address ilike $2 or email ilike $2
       or ($3::text is not null and regexp_replace(phone, '\\D', '', 'g') like $3))
     order by created_at desc limit ${PER_TYPE}`,
    [ctx.tenantId, like, phoneLike],
  );
  for (const c of customers) hits.push({ type: 'customer', id: c.id, title: c.name, subtitle: c.address || c.phone, status: '' });

  const { rows: leads } = await ctx.db.query<{ id: string; name: string; message: string; status: string }>(
    `select id, name, message, status::text as status from lead
     where tenant_id = $1 and status in ('new', 'contacted') and (name ilike $2 or message ilike $2
       or ($3::text is not null and regexp_replace(coalesce(phone, ''), '\\D', '', 'g') like $3))
     order by created_at desc limit ${PER_TYPE}`,
    [ctx.tenantId, like, phoneLike],
  );
  for (const l of leads) hits.push({ type: 'lead', id: l.id, title: l.name, subtitle: l.message.slice(0, 60), status: l.status });

  const { rows: ests } = await ctx.db.query<{ id: string; title: string; status: string; customer_name: string }>(
    `select e.id, e.title, e.status::text as status, c.name as customer_name
     from estimate e join customer c on c.tenant_id = e.tenant_id and c.id = e.customer_id
     where e.tenant_id = $1 and (e.title ilike $2 or c.name ilike $2)
     order by e.created_at desc limit ${PER_TYPE}`,
    [ctx.tenantId, like],
  );
  for (const e of ests) hits.push({ type: 'estimate', id: e.id, title: e.title, subtitle: e.customer_name, status: e.status });

  const { rows: jobs } = await ctx.db.query<{ id: string; title: string; status: string; customer_name: string; date: string | null }>(
    `select j.id, j.title, j.status::text as status, c.name as customer_name, j.date::text as date
     from job j join customer c on c.tenant_id = j.tenant_id and c.id = j.customer_id
     where j.tenant_id = $1 and (j.title ilike $2 or c.name ilike $2 or j.address ilike $2)
     order by j.created_at desc limit ${PER_TYPE}`,
    [ctx.tenantId, like],
  );
  for (const j of jobs) hits.push({ type: 'job', id: j.id, title: j.title, subtitle: `${j.customer_name}${j.date ? ` · ${j.date.slice(0, 10)}` : ''}`, status: j.status });

  const { rows: invs } = await ctx.db.query<{ id: string; title: string; status: string; customer_name: string; amount_cents: string | number }>(
    `select i.id, i.title, i.status::text as status, c.name as customer_name, i.amount_cents
     from invoice i join customer c on c.tenant_id = i.tenant_id and c.id = i.customer_id
     where i.tenant_id = $1 and i.status <> 'void' and (i.title ilike $2 or c.name ilike $2)
     order by i.created_at desc limit ${PER_TYPE}`,
    [ctx.tenantId, like],
  );
  for (const i of invs) hits.push({ type: 'invoice', id: i.id, title: i.title, subtitle: `${i.customer_name} · $${(Number(i.amount_cents) / 100).toFixed(2)}`, status: i.status });

  return { q, hits };
}
