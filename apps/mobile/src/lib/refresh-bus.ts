/** Tiny pub/sub so a mutation (a command, an offline-queue flush) can tell
 * every live reader to refetch. Split out of data.ts so the offline queue
 * (docs/19 #16) can use it without a circular import (data.ts -> useCommand
 * -> offline-queue.ts -> [this], not -> data.ts). */
const listeners = new Set<() => void>();

export function onRefresh(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Ask every mounted reader to refetch. */
export function refreshAll(): void {
  listeners.forEach((l) => l());
}
