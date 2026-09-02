/**
 * @field-os/scheduler — the week planner, production-grade port of the
 * prototype's Smart Schedule V1 heuristic (docs/15 Part 2; owner decision
 * Sep 1: CLUSTER-first is the default objective, compress is the explicit
 * alternative).
 *
 * Pure and deterministic on purpose: like the ledger, a plan must be
 * reproducible and explainable — same inputs, same proposal, and a dispatcher
 * can see WHY each job landed where it did (least added driving). The
 * distance function is injected; `heuristicDrive` (a deterministic
 * address-hash stand-in) ships until a real travel matrix does. The plan
 * shape never changes when the distance source improves.
 *
 * PINNED jobs are never moved — the optimizer routes around them. What counts
 * as pinned is the CALLER's decision (emergencies, promised arrival windows,
 * in-flight work); this package only honors the flag.
 */

export interface PlannerJob {
  id: string;
  /** Current scheduled day, YYYY-MM-DD. */
  date: string;
  address: string;
  /** On-site minutes this job takes. */
  durationMin: number;
  /** Never moved; routed around. */
  pinned: boolean;
}

export interface PlanMove {
  jobId: string;
  fromDate: string;
  toDate: string;
}

export interface WeekPlan {
  /** date → job ids in proposed visit order (pinned + moved, re-ordered). */
  days: Record<string, string[]>;
  moves: PlanMove[];
  /** Drive minutes across the window, before and after (same distance fn). */
  currentDrive: number;
  plannedDrive: number;
  /** Jobs that did not fit under the day cap — reported, never dropped. */
  unplacedIds: string[];
}

/** Drive minutes between two stops; `null` is the shop/depot. */
export type DriveFn = (from: string | null, to: string | null) => number;

export interface PlanOptions {
  mode?: 'cluster' | 'compress';
  /** In compress mode, only the first N of `dates` receive work. */
  compressDays?: number;
  /** Workable on-site minutes per day (default 8h). */
  dayCapacityMin?: number;
  drive?: DriveFn;
}

// ---------------------------------------------------------------- distance

/** Deterministic stand-in distance: hash each address onto a city-sized grid,
 * Euclidean distance → minutes. Same spirit as the prototype's geo model;
 * swapped for a real matrix without touching the planner. */
export const heuristicDrive: DriveFn = (from, to) => {
  if (from === to) return 0;
  const point = (addr: string | null): [number, number] => {
    if (addr === null) return [50, 50]; // the shop, center of town
    let h = 2166136261;
    for (let i = 0; i < addr.length; i++) {
      h ^= addr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const x = (h >>> 16) % 100;
    const y = h % 100;
    return [x, y];
  };
  const [ax, ay] = point(from);
  const [bx, by] = point(to);
  const dist = Math.hypot(ax - bx, ay - by);
  return Math.round(5 + dist * 0.45); // 5-min floor, ~50 min across town
};

// ---------------------------------------------------------------- routing

/** Total drive for an ordered day: shop → stops… → shop. */
export function routeDriveMinutes(addresses: string[], drive: DriveFn = heuristicDrive): number {
  if (addresses.length === 0) return 0;
  let total = drive(null, addresses[0]);
  for (let i = 1; i < addresses.length; i++) total += drive(addresses[i - 1], addresses[i]);
  total += drive(addresses[addresses.length - 1], null);
  return total;
}

/** Nearest-neighbour from the shop, then one 2-opt pass — good, fast, and
 * explainable, which is what a dispatcher wants. */
export function optimizeOrder<T extends { address: string }>(jobs: T[], drive: DriveFn = heuristicDrive): T[] {
  if (jobs.length < 2) return jobs.slice();
  // nearest neighbour
  const remaining = jobs.slice();
  const order: T[] = [];
  let prev: string | null = null;
  while (remaining.length) {
    let bi = 0;
    let bm = Infinity;
    remaining.forEach((j, i) => {
      const m = drive(prev, j.address);
      if (m < bm) { bm = m; bi = i; }
    });
    const next = remaining.splice(bi, 1)[0];
    order.push(next);
    prev = next.address;
  }
  // one 2-opt pass
  if (order.length < 4) return order;
  const cost = (o: T[]) => routeDriveMinutes(o.map((j) => j.address), drive);
  let best = order;
  let bestCost = cost(best);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const candidate = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        const c = cost(candidate);
        if (c < bestCost) { best = candidate; bestCost = c; improved = true; }
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- the plan

export function planWeek(jobs: PlannerJob[], dates: string[], opts: PlanOptions = {}): WeekPlan {
  const mode = opts.mode ?? 'cluster';
  const cap = opts.dayCapacityMin ?? 8 * 60;
  const drive = opts.drive ?? heuristicDrive;
  const candidateDates = mode === 'compress' ? dates.slice(0, Math.max(1, opts.compressDays ?? 3)) : dates;

  const inWindow = jobs.filter((j) => dates.includes(j.date));
  const pinned = inWindow.filter((j) => j.pinned);
  const movable = inWindow.filter((j) => !j.pinned);

  const days: Record<string, PlannerJob[]> = {};
  for (const d of dates) days[d] = pinned.filter((j) => j.date === d);

  const work = (set: PlannerJob[]) => set.reduce((s, j) => s + j.durationMin, 0);

  // Biggest jobs place first (they constrain the most), each onto the day
  // where it adds the least driving; ties prefer the job's own day so quiet
  // weeks produce zero churn.
  const queue = movable.slice().sort((a, b) => b.durationMin - a.durationMin || a.id.localeCompare(b.id));
  const unplacedIds: string[] = [];
  for (const job of queue) {
    let bestDate: string | null = null;
    let bestCost = Infinity;
    for (const d of candidateDates) {
      const set = days[d];
      if (work(set) + job.durationMin > cap) continue;
      const before = set.length ? routeDriveMinutes(optimizeOrder(set, drive).map((j) => j.address), drive) : 0;
      const after = routeDriveMinutes(optimizeOrder([...set, job], drive).map((j) => j.address), drive);
      const cost = after - before - (d === job.date ? 0.01 : 0);
      if (cost < bestCost) { bestCost = cost; bestDate = d; }
    }
    if (bestDate === null) { unplacedIds.push(job.id); continue; }
    days[bestDate].push(job);
  }

  for (const d of dates) days[d] = optimizeOrder(days[d], drive);

  const moves: PlanMove[] = [];
  for (const d of dates) {
    for (const j of days[d]) if (!j.pinned && j.date !== d) moves.push({ jobId: j.id, fromDate: j.date, toDate: d });
  }

  const currentDrive = dates.reduce((s, d) => {
    const set = inWindow.filter((j) => j.date === d);
    return s + (set.length ? routeDriveMinutes(set.map((j) => j.address), drive) : 0);
  }, 0);
  const plannedDrive = dates.reduce((s, d) => s + (days[d].length ? routeDriveMinutes(days[d].map((j) => j.address), drive) : 0), 0);

  return {
    days: Object.fromEntries(dates.map((d) => [d, days[d].map((j) => j.id)])),
    moves,
    currentDrive,
    plannedDrive,
    unplacedIds,
  };
}
