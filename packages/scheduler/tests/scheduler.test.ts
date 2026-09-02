/** The planner's promises: deterministic, explainable, pinned-respecting,
 * capacity-honest — proven with a synthetic grid distance so geometry is
 * exact, plus the shipped heuristic for determinism. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heuristicDrive, optimizeOrder, planWeek, routeDriveMinutes } from '../src/index.ts';
import type { DriveFn, PlannerJob } from '../src/index.ts';

// A readable synthetic town: "A1".."Z99" → (letter, number). Shop at (0,0).
const grid: DriveFn = (from, to) => {
  const pt = (a: string | null): [number, number] => (a === null ? [0, 0] : [a.charCodeAt(0) - 65, parseInt(a.slice(1), 10)]);
  const [ax, ay] = pt(from);
  const [bx, by] = pt(to);
  return Math.abs(ax - bx) * 10 + Math.abs(ay - by) * 10;
};

const J = (id: string, date: string, address: string, durationMin = 60, pinned = false): PlannerJob =>
  ({ id, date, address, durationMin, pinned });

const WEEK = ['2026-09-07', '2026-09-08', '2026-09-09'];

test('clustering: near jobs gather onto the same day, far ones separate — drive drops', () => {
  // Two neighborhoods, scattered across days: A-side and Z-side. 150-min jobs
  // so a day holds three — the capacity forces two days, and the geometry
  // decides who shares: neighborhoods, not strangers.
  const jobs = [
    J('a1', WEEK[0], 'A1', 150), J('z1', WEEK[0], 'Z1', 150),
    J('a2', WEEK[1], 'A2', 150), J('z2', WEEK[1], 'Z2', 150),
    J('a3', WEEK[2], 'A3', 150), J('z3', WEEK[2], 'Z3', 150),
  ];
  const plan = planWeek(jobs, WEEK, { drive: grid });
  assert.ok(plan.plannedDrive < plan.currentDrive, 'the plan drives less than the status quo');
  // Each neighborhood ends up together.
  const dayOf = (id: string) => WEEK.find((d) => plan.days[d].includes(id));
  assert.equal(dayOf('a1'), dayOf('a2'));
  assert.equal(dayOf('a2'), dayOf('a3'));
  assert.equal(dayOf('z1'), dayOf('z2'));
  assert.notEqual(dayOf('a1'), dayOf('z1'), 'the two neighborhoods do not share a day');
});

test('pinned jobs never move; the optimizer routes around them', () => {
  const jobs = [
    J('pin', WEEK[2], 'A1', 60, true), // customer was promised Wednesday
    J('a2', WEEK[0], 'A2'),
    J('a3', WEEK[1], 'A3'),
  ];
  const plan = planWeek(jobs, WEEK, { drive: grid });
  assert.ok(plan.days[WEEK[2]].includes('pin'), 'pinned stays on its day');
  assert.ok(plan.moves.every((m) => m.jobId !== 'pin'));
  // The flexible A-side jobs cluster onto the pinned job's day (least driving).
  assert.ok(plan.days[WEEK[2]].includes('a2') && plan.days[WEEK[2]].includes('a3'));
});

test('compress mode packs the first N days, respects the cap, and never drops silently', () => {
  const jobs = [
    J('j1', WEEK[0], 'A1', 300), J('j2', WEEK[1], 'A2', 300),
    J('j3', WEEK[2], 'A3', 300), J('j4', WEEK[2], 'B1', 300),
    J('j5', WEEK[1], 'B2', 300),
  ];
  // 5 × 300min into 2 days of 480min → 1 job per... 480/300=1 per day fits one;
  // second won't fit (600>480): 2 placed, 3 unplaced.
  const plan = planWeek(jobs, WEEK, { mode: 'compress', compressDays: 2, drive: grid });
  assert.equal(plan.days[WEEK[2]].length, 0, 'the freed day is empty');
  const placed = plan.days[WEEK[0]].length + plan.days[WEEK[1]].length;
  assert.equal(placed, 2);
  assert.equal(plan.unplacedIds.length, 3, 'what does not fit is reported');
});

test('a quiet week produces zero churn: lone job keeps its day; full days cannot poach', () => {
  // A single job costs the same round trip on any day — the tiebreak keeps
  // the day the customer already expects.
  const lone = planWeek([J('a1', WEEK[1], 'A1')], WEEK, { drive: grid });
  assert.equal(lone.moves.length, 0);
  assert.ok(lone.days[WEEK[1]].includes('a1'));

  // Days too full to absorb each other stay put (capacity blocks the merge
  // that pure geometry would otherwise prefer).
  const full = planWeek([J('a', WEEK[0], 'A1', 400), J('z', WEEK[1], 'Z1', 400)], WEEK, { drive: grid });
  assert.equal(full.moves.length, 0);
});

test('route ordering: 2-opt untangles a crossed route', () => {
  const stops = [{ address: 'A1' }, { address: 'Z1' }, { address: 'A2' }, { address: 'Z2' }];
  const ordered = optimizeOrder(stops, grid);
  const naive = routeDriveMinutes(stops.map((s) => s.address), grid);
  const optimized = routeDriveMinutes(ordered.map((s) => s.address), grid);
  assert.ok(optimized < naive, `expected ${optimized} < ${naive}`);
});

test('deterministic: same inputs, same plan — with the shipped heuristic too', () => {
  const jobs = [
    J('a', WEEK[0], '100 Maple Grove Dr'), J('b', WEEK[1], '58 Riverside Dr'),
    J('c', WEEK[2], '9 Pecan Hollow'), J('d', WEEK[1], '14 Birchwood Ln'),
  ];
  const p1 = planWeek(jobs, WEEK);
  const p2 = planWeek(jobs.slice(), WEEK);
  assert.deepEqual(p1, p2);
  assert.equal(heuristicDrive('100 Maple Grove Dr', '58 Riverside Dr'), heuristicDrive('100 Maple Grove Dr', '58 Riverside Dr'));
  assert.equal(heuristicDrive('x', 'x'), 0);
});
