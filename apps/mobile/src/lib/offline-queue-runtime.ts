/**
 * The app's one OfflineQueueStore instance, plus its React/notify/refreshAll
 * wiring — split from offline-queue.ts (docs/19 #16) the same way
 * session-context.tsx is split from session.ts, so the pure queue logic
 * stays Node-testable and this glue (untestable outside RN) stays thin.
 */
import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { FieldOSClient } from '@field-os/client';

import { OfflineQueueStore } from './offline-queue';
import type { QueueableCommand } from './offline-queue';
import { notify } from './notice';
import { refreshAll } from './refresh-bus';
import { t } from './i18n';
import type { TKey } from './i18n';

export { isQueueable, describeQueueable, newQueueId } from './offline-queue';

const queue = new OfflineQueueStore(AsyncStorage);

// describeQueueable() (offline-queue.ts) returns a stable English label —
// it's Node-tested and asserts exact English strings, so it stays untranslated
// there. This maps that same label to the translated string ONLY at the
// point it actually reaches a person (the notify() calls below).
const LABEL_KEYS: Record<string, TKey> = {
  'Clock in': 'offline.label.clockIn',
  'Clock out': 'offline.label.clockOut',
  'Job status update': 'offline.label.jobStatus',
  'Checklist update': 'offline.label.checklist',
  'Job notes': 'offline.label.jobNotes',
  'Job update': 'offline.label.jobUpdate',
  'Update': 'offline.label.update',
};
function displayLabel(label: string): string {
  const key = LABEL_KEYS[label];
  return key ? t(key) : label;
}

export async function enqueueCommand(id: string, name: QueueableCommand, input: unknown, label: string): Promise<void> {
  return queue.enqueue(id, name, input, label);
}

export function useOfflineQueueCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let mounted = true;
    const refresh = () => { void queue.list().then((q) => { if (mounted) setCount(q.length); }); };
    refresh();
    const off = queue.subscribe(refresh);
    return () => { mounted = false; off(); };
  }, []);
  return count;
}

/**
 * Try to drain the queue against a live client, surfacing the result the
 * same way every other mutation does (notify() + refreshAll()). Call
 * opportunistically — on reconnect, on app foreground/sign-in.
 */
export async function flushOfflineQueue(client: FieldOSClient): Promise<void> {
  const untypedCommand = client.command.bind(client) as (name: string, input: unknown, idemKey?: string) => Promise<unknown>;
  const { synced, failed } = await queue.flush(untypedCommand);
  for (const f of failed) {
    notify(t('offline.syncFailed', { label: displayLabel(f.label), message: f.message }));
  }
  if (synced > 0) {
    notify(synced === 1 ? t('offline.syncedOne') : t('offline.syncedMany', { n: synced }));
    refreshAll();
  }
}

/** Wires flush-on-reconnect and flush-on-foreground. Mount once, high up
 * (the (tabs) layout — every signed-in role benefits, not staff-only). */
export function useOfflineQueueFlush(signedIn: boolean, client: FieldOSClient | null): void {
  const clientRef = useRef(client);
  clientRef.current = client;

  useEffect(() => {
    if (!signedIn || !clientRef.current) return;
    void flushOfflineQueue(clientRef.current); // try once on mount/sign-in

    let unsub: (() => void) | undefined;
    void import('@react-native-community/netinfo').then((NetInfo) => {
      unsub = NetInfo.default.addEventListener((state) => {
        if (state.isConnected && clientRef.current) void flushOfflineQueue(clientRef.current);
      });
    }).catch(() => { /* web / no native module — foreground-flush above still applies */ });

    return () => unsub?.();
  }, [signedIn]);
}
