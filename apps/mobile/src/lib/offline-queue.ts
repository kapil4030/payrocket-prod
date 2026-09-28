/**
 * Offline-tolerant tech flow, v1 (docs/19 #16): techs work in basements and
 * trucks with no signal. Scope is deliberately narrow — job status, the
 * checklist, and clock in/out — the handful of taps a tech makes mid-job
 * that must never just fail silently underground. Everything else (photos,
 * dispatch, money) stays online-only; queuing an upload or a payment is a
 * much bigger problem than this v1 takes on.
 *
 * Design: a small persisted FIFO of commands that failed for lack of a
 * network (FieldOSClient reports this as FieldOSError code 'network' —
 * anything else is a real server refusal and doesn't belong here, retrying
 * "forbidden" forever helps nobody). Each entry keeps the SAME idempotency
 * key it first tried under (@field-os/client's newIdempotencyKey), so a
 * replay after the client gave up but the request actually landed is a
 * no-op replay, not a second clock-in.
 *
 * Flushed in order, stopping at the first still-network failure (offline is
 * probably still offline; leave the rest queued rather than reordering a
 * tech's actions) but skipping past — and dropping — any entry that comes
 * back a real refusal, so one bad entry can't wedge the whole queue forever.
 *
 * This module is PURE and storage-injected (same shape and same reason as
 * session.ts's SessionStore): no React, no AsyncStorage, no notify() — so
 * offline-queue.test.ts can exercise it directly with an in-memory storage
 * and a fake command runner. The app's one real instance, its hooks, and
 * its notify()/refreshAll() wiring live in offline-queue-runtime.ts.
 */
import { FieldOSError, newIdempotencyKey } from '@field-os/client';
import type { CommandName } from '@field-os/client';

/** The only commands this v1 queues — see the module doc for why the list is short. */
export const QUEUEABLE_COMMANDS = ['job.advance', 'job.clockIn', 'job.clockOut', 'job.updateDetails'] as const;
export type QueueableCommand = (typeof QUEUEABLE_COMMANDS)[number];

export function isQueueable(name: CommandName): name is QueueableCommand {
  return (QUEUEABLE_COMMANDS as readonly string[]).includes(name);
}

/** A one-line, human label for the "queued while offline" notice/list. */
export function describeQueueable(name: QueueableCommand, input: unknown): string {
  switch (name) {
    case 'job.clockIn': return 'Clock in';
    case 'job.clockOut': return 'Clock out';
    case 'job.advance': return 'Job status update';
    case 'job.updateDetails': {
      const ops = (input as { patch?: { checklistOps?: unknown[]; notes?: string } })?.patch;
      if (ops?.checklistOps?.length) return 'Checklist update';
      if (typeof ops?.notes === 'string') return 'Job notes';
      return 'Job update';
    }
    default: return 'Update';
  }
}

/** Mint an id upfront so a caller can enqueue under the SAME key the first
 * attempt used. */
export function newQueueId(): string {
  return newIdempotencyKey();
}

export interface QueuedCommand {
  id: string; // the idempotency key — minted once, reused on every replay
  name: QueueableCommand;
  input: unknown;
  createdAt: string;
  /** A one-line description for the "N queued" UI (e.g. "Clock out"). */
  label: string;
}

/** The slice of AsyncStorage this needs — matches session.ts's SessionDeps
 * shape, so a test can hand it a trivial in-memory object. */
export interface QueueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface FlushOutcome {
  synced: number;
  /** Entries that came back a real (non-network) refusal — dropped from the
   * queue either way, since retrying them can't help. */
  failed: { label: string; message: string }[];
}

const STORAGE_KEY = 'field-os-offline-queue-v1';

export class OfflineQueueStore {
  private cache: QueuedCommand[] | null = null;
  private loading: Promise<QueuedCommand[]> | null = null;
  private flushing = false;
  private readonly listeners = new Set<() => void>();
  private readonly storage: QueueStorage;

  constructor(storage: QueueStorage) {
    this.storage = storage;
  }

  private async load(): Promise<QueuedCommand[]> {
    if (this.cache) return this.cache;
    if (!this.loading) {
      this.loading = this.storage.getItem(STORAGE_KEY)
        .then((raw) => {
          try {
            this.cache = raw ? (JSON.parse(raw) as QueuedCommand[]) : [];
          } catch {
            this.cache = []; // corrupt/old-shape data never blocks the app — start clean
          }
          return this.cache;
        })
        .catch(() => (this.cache = []));
    }
    return this.loading;
  }

  private async persist(next: QueuedCommand[]): Promise<void> {
    this.cache = next;
    this.listeners.forEach((l) => l());
    try {
      await this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* best-effort — worst case a queued action is lost on app kill before
       * the next successful write, not corrupted data */
    }
  }

  /** Queue one command under its already-minted idempotency key. */
  async enqueue(id: string, name: QueueableCommand, input: unknown, label: string): Promise<void> {
    const cur = await this.load();
    if (cur.some((c) => c.id === id)) return; // already queued (a double-tap raced the network failure)
    await this.persist([...cur, { id, name, input, createdAt: new Date().toISOString(), label }]);
  }

  async list(): Promise<QueuedCommand[]> {
    return this.load();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Replay the queue in order via `runCommand`, stopping at the first
   * FieldOSError code 'network' (still offline — leave it and everything
   * after it queued) and dropping any other failure (a real refusal can't
   * be fixed by retrying). Overlap-safe: a flush already running returns
   * `{ synced: 0, failed: [] }` immediately rather than racing itself.
   */
  async flush(runCommand: (name: QueueableCommand, input: unknown, idemKey: string) => Promise<unknown>): Promise<FlushOutcome> {
    if (this.flushing) return { synced: 0, failed: [] };
    this.flushing = true;
    try {
      const queue = await this.load();
      if (queue.length === 0) return { synced: 0, failed: [] };
      let synced = 0;
      const failed: { label: string; message: string }[] = [];
      const remaining: QueuedCommand[] = [];
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        try {
          await runCommand(item.name, item.input, item.id);
          synced++;
        } catch (e) {
          if (e instanceof FieldOSError && e.code === 'network') {
            remaining.push(item, ...queue.slice(i + 1));
            break;
          }
          failed.push({ label: item.label, message: e instanceof Error ? e.message : 'failed' });
        }
      }
      await this.persist(remaining);
      return { synced, failed };
    } finally {
      this.flushing = false;
    }
  }
}
