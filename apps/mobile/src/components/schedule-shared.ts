/**
 * Schedule/availability helpers shared by the AvailabilityGrid component and
 * the job-detail Dispatch section. Standard slots ported from the
 * prototype's utils/scheduling.ts (STANDARD_TIME_SLOTS); everything else
 * here is new — converting a slot label + calendar day into the full ISO
 * timestamps job.reschedule/job.assignTechnician now require (SlotIn:
 * {date, startAt, endAt} — assertValidSlot on the server rejects anything
 * that doesn't parse as a real Date).
 */

export const STANDARD_TIME_SLOTS = [
  '7:30 AM', '8:00 AM', '9:00 AM', '10:00 AM', '11:00 AM',
  '1:00 PM', '2:00 PM', '3:00 PM',
] as const;

/** No end time on a job (or on a slot with nothing after it): assume a
 * 2-hour visit — same fallback the prototype's grid uses for overlap math. */
export const DEFAULT_VISIT_MINUTES = 120;

export function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDaysStr(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return ymd(d);
}

export function formatDayLabel(dateStr: string): string {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** "2:00 PM" -> {h: 14, m: 0} */
function parseSlotLabel(label: string): { h: number; m: number } {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(label.trim());
  if (!m) return { h: 9, m: 0 };
  let h = parseInt(m[1], 10) % 12;
  if (/pm/i.test(m[3])) h += 12;
  return { h, m: parseInt(m[2], 10) };
}

/** A slot label on a given YYYY-MM-DD day -> a full ISO timestamp (local time). */
export function slotToIso(dateStr: string, label: string): string {
  const { h, m } = parseSlotLabel(label);
  const d = new Date(`${dateStr}T00:00:00`);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

export function addMinutesIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

/** The end of a slot: the next slot's start, or DEFAULT_VISIT_MINUTES after
 * the last one — same rule the prototype's jobAt() uses. */
export function slotEndIso(dateStr: string, slots: readonly string[], label: string): string {
  const start = slotToIso(dateStr, label);
  const idx = slots.indexOf(label);
  if (idx >= 0 && idx < slots.length - 1) return slotToIso(dateStr, slots[idx + 1]);
  return addMinutesIso(start, DEFAULT_VISIT_MINUTES);
}

export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return new Date(aStart).getTime() < new Date(bEnd).getTime() && new Date(bStart).getTime() < new Date(aEnd).getTime();
}
