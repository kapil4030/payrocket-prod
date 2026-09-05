// ledger.exportJournal — the books, in the shape an accountant's tool
// imports (QuickBooks Online journal-entry CSV: JournalNo, JournalDate,
// Memo, Account, Debit, Credit). Every ledger event becomes one balanced
// journal entry; postings become debit/credit lines by sign. No arithmetic
// happens here — amounts are the stored postings verbatim, only formatted.
import type { CommandCtx } from './context.ts';
import { requireRole } from './context.ts';

/** Our internal accounts → names an accountant recognizes on sight. */
const ACCOUNT_NAMES: Record<string, string> = {
  'business:cash': 'Payrocket Cash',
  'business:receivables': 'Accounts Receivable',
  'business:revenue': 'Service Revenue',
  'business:expenses': 'Job Expenses',
  'business:payroll_expense': 'Payroll Expenses',
  'business:tax_withheld': 'Payroll Tax Liability',
  'business:financing_liability': 'Working Capital Advances',
  'external:customer': 'Customer Clearing',
  'external:bank': 'Bank Clearing',
  'external:vendor': 'Vendor Clearing',
  'external:lender': 'Lender Clearing',
  'external:tax_authority': 'Tax Authority Clearing',
};

function accountName(account: string): string {
  if (ACCOUNT_NAMES[account]) return ACCOUNT_NAMES[account];
  const tech = account.match(/^tech:(.+):(card|payable)$/);
  if (tech) return tech[2] === 'card' ? `Tech Card — ${tech[1]}` : `Tech Payables — ${tech[1]}`;
  return account;
}

const dollars = (cents: number) => (cents / 100).toFixed(2);
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

export interface ExportJournalInput {
  /** inclusive YYYY-MM-DD bounds; omit for everything */
  from?: string;
  to?: string;
}

export interface ExportJournalResult {
  filename: string;
  csv: string;
  events: number;
}

export async function exportJournal(ctx: CommandCtx, input: ExportJournalInput = {}): Promise<ExportJournalResult> {
  requireRole(ctx, ['owner']);
  const { rows } = await ctx.db.query<{
    event_id: string; at: string | Date; memo: string; kind: string; account: string; delta_cents: string | number; seq: number;
  }>(
    `select e.id as event_id, e.at, e.memo, e.kind::text as kind, p.account, p.delta_cents, p.seq
     from ledger_event e join ledger_posting p on p.event_id = e.id
     where e.tenant_id = $1
       and ($2::date is null or e.at::date >= $2::date)
       and ($3::date is null or e.at::date <= $3::date)
     order by e.at, e.id, p.seq`,
    [ctx.tenantId, input.from ?? null, input.to ?? null],
  );

  const lines = ['JournalNo,JournalDate,Memo,Account,Debit,Credit'];
  const seen = new Set<string>();
  let journalNo = 0;
  const numbered = new Map<string, number>();
  for (const r of rows) {
    if (!numbered.has(r.event_id)) numbered.set(r.event_id, ++journalNo);
    seen.add(r.event_id);
    const date = (r.at instanceof Date ? r.at.toISOString() : new Date(r.at).toISOString()).slice(0, 10);
    const delta = Number(r.delta_cents);
    const memo = `${r.memo || r.kind} [${r.event_id}]`;
    lines.push([
      String(numbered.get(r.event_id)),
      date,
      csvCell(memo),
      csvCell(accountName(r.account)),
      delta > 0 ? dollars(delta) : '',
      delta < 0 ? dollars(-delta) : '',
    ].join(','));
  }

  const range = `${input.from ?? 'start'}-to-${input.to ?? 'today'}`;
  return { filename: `payrocket-journal-${range}.csv`, csv: lines.join('\n') + '\n', events: seen.size };
}
