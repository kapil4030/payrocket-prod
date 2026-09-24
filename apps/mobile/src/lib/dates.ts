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

/** A visit's slot for the customer: "Wed, Sep 3 · 9:00–11:00 AM" in the viewer's
 * time zone; "Time to be confirmed" when unscheduled. */
export function fmtVisitWhen(startAt: string | null | undefined, endAt?: string | null, timeZone?: string): string {
  if (!startAt) return 'Time to be confirmed';
  const s = new Date(startAt);
  if (Number.isNaN(s.getTime())) return 'Time to be confirmed';
  const day = s.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone });
  // Browsers put a narrow no-break space before AM/PM; normalize so the split below is stable.
  const t = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).replace(/[\u202f\u00a0]/g, ' ');
  const e = endAt ? new Date(endAt) : null;
  if (!e || Number.isNaN(e.getTime())) return `${day} · ${t(s)}`;
  const [sT, sP] = t(s).split(' ');
  const [eT, eP] = t(e).split(' ');
  return sP === eP ? `${day} · ${sT}–${eT} ${eP}` : `${day} · ${t(s)}–${t(e)}`;
}
