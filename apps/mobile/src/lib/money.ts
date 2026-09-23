/** Display + input helpers for integer cents. No arithmetic on money here —
 * totals always come from the server (CLAUDE.md rule 3); these only format
 * server cents for the eye and parse a typed price into cents for a command. */
export function fmtCents(cents: string | number | null | undefined): string {
  const n = Number(cents ?? 0);
  // Sign before the currency symbol: "-$1,000.00", never "$-1,000.00" (a credited deposit line).
  return `${n < 0 ? '-' : ''}$${(Math.abs(n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "89", "89.5", "$1,250.00" → integer cents; null when not a price. */
export function parseCents(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  return Math.round(parseFloat(clean) * 100);
}
