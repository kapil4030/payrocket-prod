// Pure helpers shared by /messages and /thread (no JSX, so node:test can import it).
export function threadHref(t: { customerId?: string | null; techUserId?: string | null }): string {
  return t.customerId
    ? `/thread?customerId=${encodeURIComponent(t.customerId)}`
    : `/thread?techUserId=${encodeURIComponent(t.techUserId ?? '')}`;
}

export function when(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';
}

/** Whose side a row is on, from the viewer's seat. Directions are stored from
 * the OFFICE's seat ('out' left the office), so a technician's own words are 'in'. */
export function isMine(direction: 'in' | 'out', viewerIsTech: boolean): boolean {
  return viewerIsTech ? direction === 'in' : direction === 'out';
}
