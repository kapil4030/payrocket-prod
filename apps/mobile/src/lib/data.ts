/**
 * The app's data layer: one tiny read hook over PostgREST (RLS scopes every
 * row to the signed-in user's tenant — migration 0004) and a command runner
 * that refreshes readers afterward. No client-side caches to go stale: a
 * mutation tells every live reader to refetch.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { FieldOSError } from '@field-os/client';
import type { CommandInput, CommandName, CommandResult } from '@field-os/client';

import { describeQueueable, enqueueCommand, isQueueable, newQueueId } from './offline-queue-runtime';
import { notify } from './notice';
import { onRefresh, refreshAll } from './refresh-bus';
import { useSession, useSessionStore } from './session-context';

export { refreshAll };

// ---------------------------------------------------------------- reads

export interface Reader<T> {
  rows: T[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/** Live rows from a table or view, tenant-scoped by RLS. `query` is a
 * PostgREST querystring (`order=created_at.desc&status=eq.new`). */
export function useSelect<T = Record<string, unknown>>(relation: string, query = ''): Reader<T> {
  const store = useSessionStore();
  // Reads must wait for session hydration: on a cold load of a deep URL the
  // screens mount while the persisted token is still being restored, and an
  // empty bearer is a 401, not an empty list. Gating on status also re-fires
  // every reader the moment hydration lands.
  const { status } = useSession();
  const [rows, setRows] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const gen = useRef(0);

  const load = useCallback(() => {
    const g = ++gen.current;
    setLoading(true);
    store
      .client()
      .select<T>(relation, query)
      .then((r) => {
        if (gen.current !== g) return;
        setRows(r);
        setError(null);
      })
      .catch((e: unknown) => {
        if (gen.current !== g) return;
        setError(e instanceof Error ? e.message : 'Failed to load');
      })
      .finally(() => {
        if (gen.current === g) setLoading(false);
      });
  }, [store, relation, query]);

  useEffect(() => {
    if (status !== 'signed_in') return;
    load();
    const off = onRefresh(load);
    return () => {
      off();
      gen.current++; // cancel in-flight
    };
  }, [load, status]);

  return { rows, loading, error, refresh: load };
}

// ---------------------------------------------------------------- writes

export interface CommandRunner {
  /** Run a command; on success every live reader refetches. Returns null on failure and exposes the message. */
  run: <N extends CommandName>(name: N, input: CommandInput<N>) => Promise<CommandResult<N> | null>;
  busy: boolean;
  error: string | null;
  clearError: () => void;
}

export function useCommand(): CommandRunner {
  const store = useSessionStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async <N extends CommandName>(name: N, input: CommandInput<N>): Promise<CommandResult<N> | null> => {
      setBusy(true);
      setError(null);
      // A queueable action (docs/19 #16) gets its idempotency key minted up
      // front: if the request never reaches the server, the queue replays
      // under this SAME key later rather than risking a second execution.
      const idemKey = isQueueable(name) ? newQueueId() : undefined;
      try {
        const result = await store.client().command(name, input, idemKey);
        refreshAll();
        return result;
      } catch (e) {
        if (isQueueable(name) && idemKey && e instanceof FieldOSError && e.code === 'network') {
          await enqueueCommand(idemKey, name, input, describeQueueable(name, input));
          notify("Saved — you're offline. It'll send once you're back online.");
          return null; // every call site already treats a null result as "nothing changed yet"
        }
        setError(e instanceof FieldOSError ? e.message : e instanceof Error ? e.message : 'Request failed');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [store],
  );

  return { run, busy, error, clearError: () => setError(null) };
}
