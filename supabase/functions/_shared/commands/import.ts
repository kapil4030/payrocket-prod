// customer.import — the switching shop's first hour. They export customers
// from Jobber/Housecall/spreadsheet as CSV and paste it; we guess the
// columns from the header row (Name / First+Last, Phone, Email, Address),
// skip duplicates by phone or email, and insert directly — importing 500
// customers must never text 500 people, so this deliberately bypasses
// createCustomer's welcome/portal SMS. dryRun gives the preview the UI
// shows before anyone commits.

import { newId } from '@field-os/types';

import type { CommandCtx } from './context.ts';
import { CommandError, logActivity, requireRole } from './context.ts';

const MAX_ROWS = 2000;
const MAX_BYTES = 1_000_000;

/** RFC-4180-enough CSV: quoted fields, embedded commas/quotes/newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const push = () => { row.push(field); field = ''; };
  const pushRow = () => { push(); if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') push();
    else if (ch === '\n') pushRow();
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length > 0) pushRow();
  return rows;
}

interface ColumnMap { name: number | null; first: number | null; last: number | null; phone: number | null; email: number | null; address: number | null }

export function guessColumns(headers: string[]): ColumnMap {
  const h = headers.map((x) => x.trim().toLowerCase());
  const find = (...needles: string[]) => {
    for (const n of needles) { const i = h.findIndex((x) => x.includes(n)); if (i >= 0) return i; }
    return null;
  };
  const first = find('first name', 'firstname', 'first');
  const last = find('last name', 'lastname', 'last');
  // "name" must not match "first name"/"company name of contact" already taken.
  const name = h.findIndex((x, i) => x.includes('name') && i !== first && i !== last);
  return {
    name: name >= 0 ? name : null,
    first, last,
    phone: find('mobile', 'phone', 'cell'),
    email: find('email'),
    address: find('street', 'address'),
  };
}

const digits = (p: string) => p.replace(/\D/g, '');

export interface ImportCustomersInput {
  csv: string;
  /** true = preview only: same counts, nothing written. */
  dryRun?: boolean;
}

export interface ImportCustomersResult {
  totalRows: number;
  imported: number;
  skippedDuplicates: number;
  skippedInvalid: number;
  dryRun: boolean;
  /** Up to 5 examples of why rows were skipped, for the preview screen. */
  skippedExamples: string[];
}

export async function importCustomers(ctx: CommandCtx, input: ImportCustomersInput): Promise<ImportCustomersResult> {
  requireRole(ctx, ['owner', 'dispatcher']);
  const csv = input.csv ?? '';
  if (!csv.trim()) throw new CommandError('invalid_csv', 'paste CSV text with a header row');
  if (csv.length > MAX_BYTES) throw new CommandError('invalid_csv', 'that file is too big — split it and import in parts');

  const rows = parseCsv(csv);
  if (rows.length < 2) throw new CommandError('invalid_csv', 'need a header row and at least one customer row');
  const cols = guessColumns(rows[0]);
  if (cols.name === null && cols.first === null) {
    throw new CommandError('invalid_csv', 'could not find a Name column in the header row');
  }
  const data = rows.slice(1);
  if (data.length > MAX_ROWS) throw new CommandError('invalid_csv', `at most ${MAX_ROWS} rows per import — split the file`);

  // Existing contact points, once.
  const { rows: existing } = await ctx.db.query<{ phone: string; email: string | null }>(
    `select phone, email from customer where tenant_id = $1`,
    [ctx.tenantId],
  );
  const seenPhones = new Set(existing.map((e) => digits(e.phone)).filter(Boolean));
  const seenEmails = new Set(existing.map((e) => (e.email ?? '').trim().toLowerCase()).filter(Boolean));

  let imported = 0, dup = 0, invalid = 0;
  const examples: string[] = [];
  const note = (s: string) => { if (examples.length < 5) examples.push(s); };

  for (const r of data) {
    const cell = (i: number | null) => (i === null ? '' : (r[i] ?? '').trim());
    const name = cols.name !== null ? cell(cols.name) : [cell(cols.first), cell(cols.last)].filter(Boolean).join(' ');
    if (!name) { invalid++; note('a row with no name'); continue; }
    const phone = cell(cols.phone);
    const email = cell(cols.email).toLowerCase();
    const address = cell(cols.address);
    const pd = digits(phone);
    if (pd && seenPhones.has(pd)) { dup++; note(`${name} — phone already in your book`); continue; }
    if (email && seenEmails.has(email)) { dup++; note(`${name} — email already in your book`); continue; }
    if (pd) seenPhones.add(pd);
    if (email) seenEmails.add(email);

    if (!input.dryRun) {
      await ctx.db.query(
        `insert into customer (id, tenant_id, name, phone, email, address) values ($1, $2, $3, $4, $5, $6)`,
        [newId(), ctx.tenantId, name, phone, email || null, address],
      );
    }
    imported++;
  }

  if (!input.dryRun && imported > 0) {
    await logActivity(ctx, 'customer_created', 'tenant', ctx.tenantId,
      `Imported ${imported} customer${imported === 1 ? '' : 's'} from CSV (${dup} duplicate${dup === 1 ? '' : 's'} skipped)`);
  }
  return { totalRows: data.length, imported, skippedDuplicates: dup, skippedInvalid: invalid, dryRun: input.dryRun === true, skippedExamples: examples };
}
