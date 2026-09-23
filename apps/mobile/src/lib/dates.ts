/** "2026-10-07" (or an ISO timestamp) → "Oct 7", with the year only when it isn't this year.
 * Dates are calendar days, so parse at local noon to never slip a day across time zones. */
export function fmtDay(value: string | null | undefined, now: Date = new Date()): string {
  if (!value) return '';
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return value;
  const d = new Date(`${day}T12:00:00`);
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}
