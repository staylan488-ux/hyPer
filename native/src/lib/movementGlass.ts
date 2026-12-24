// One movement's sessions as the lift page's glass draws them. Pure, so the
// root test suite covers it (tests/nativeMovementGlass.test.ts).
import { differenceInCalendarDays, parseISO } from 'date-fns';

import type { MovementHistory } from '@/lib/movementHistory';

import { sparklineDomain } from './weightChartScale';

/** Where across the glass the newest session is: what HyperTrendModule.swift passes as `ends`. */
export const TREND_ENDS = 0.9;

/** A place along the glass without a session of its own. */
const NONE = -1;
/** The most places one draw takes (`most` in HyperTrendModule.swift), and the fewest that look smooth. */
const MOST = 240;
const FEWEST = 60;
/** Level glass before the first session, as a part of the line, so it does not sit on the screen's edge. */
const LEAD = 0.07;
/**
 * The days between two sessions as room on the glass. Two on one day stay
 * apart, and a long break does not press everything after it into the edge.
 */
const LEAST_GAP = 2;
const MOST_GAP = 21;
/** Past this many the points would run together into a second line. */
const MOST_MARKS = 60;
/**
 * Sessions closer together than this part of the line (about 12 points) would
 * make a saw of it, so the line settles into its trend, over this much of it at
 * the most. Body weight's glass is a trend with its readings on it in the same way.
 */
const CLOSE = 0.034;
const SETTLE = 0.02;

export type MovementGlass = {
  /** Height along the glass, 0 at the lowest to 1 at the highest. */
  line: number[];
  /** Each session's own height at its place, or -1. */
  marks: number[];
  /** Where each trend point is along the line, 0 to 1, oldest first. */
  positions: number[];
  /** Where the all-time best is along the line, or -1 when there is nothing to compare it with. */
  peak: number;
  /** Which trend point that is, or -1. */
  best: number;
};

/** The slope at each point of a curve that never rises past its points (Fritsch–Carlson). */
function slopes(x: number[], y: number[]): number[] {
  const last = x.length - 1;
  const steps = Array.from({ length: last }, (_, index) => (y[index + 1] - y[index]) / (x[index + 1] - x[index]));
  return x.map((_, index) => {
    // The first session leaves the level glass before it, and the last meets the level glass after it.
    if (index === 0 || index === last) return 0;
    const before = steps[index - 1];
    const after = steps[index];
    if (before * after <= 0) return 0;
    const near = x[index] - x[index - 1];
    const far = x[index + 1] - x[index];
    const a = 2 * far + near;
    const b = far + 2 * near;
    return (a + b) / (a / before + b / after);
  });
}

const bell = (distance: number, width: number) => Math.exp(-0.5 * (distance / width) ** 2);

/** The line with what is narrower than `width` places taken out of it. */
function settle(line: number[], width: number): number[] {
  const wide = Math.ceil(width * 3);
  const last = line.length - 1;
  return line.map((_, slot) => {
    let sum = 0;
    let weight = 0;
    for (let step = -wide; step <= wide; step += 1) {
      const share = bell(step, width);
      sum += share * line[Math.min(last, Math.max(0, slot + step))];
      weight += share;
    }
    return sum / weight;
  });
}

/** Which trend point holds the all-time best, or -1. */
export function bestPoint({ trend, records, mode }: Pick<MovementHistory, 'trend' | 'records' | 'mode'>): number {
  const best = mode === 'load' ? records.estMax : records.mostReps;
  return best ? trend.findIndex((point) => point.workoutId === best.workoutId) : -1;
}

/**
 * The sessions as one smooth top for the glass: through every one of them,
 * spaced by the days between, and level before the first and past the last.
 * Every session is in its range, a mis-logged one too, so it can be found.
 * Dozens of them are drawn as their trend, which still meets the best and the
 * latest exactly. With one session, and with none, it lies level.
 */
export function movementGlass(history: Pick<MovementHistory, 'trend' | 'records' | 'mode'>): MovementGlass {
  const { trend, mode } = history;
  if (trend.length === 0) return { line: [0.5], marks: [NONE], positions: [], peak: NONE, best: NONE };
  if (trend.length === 1) return { line: [0.5], marks: [0.5], positions: [1], peak: NONE, best: bestPoint(history) };

  const values = trend.map((point) => point.value);
  const [low, high] = sparklineDomain(values, mode === 'load' ? 10 : 2);
  const levels = values.map((value) => Math.min(1, Math.max(0, (value - low) / (high - low))));

  const days = trend.map((point) => parseISO(point.day));
  const reach = [0];
  for (let index = 1; index < trend.length; index += 1) {
    const gap = differenceInCalendarDays(days[index], days[index - 1]);
    reach.push(reach[index - 1] + Math.min(MOST_GAP, Math.max(LEAST_GAP, gap)));
  }
  const whole = reach[reach.length - 1];
  const exact = reach.map((at) => LEAD + (1 - LEAD) * (at / whole));

  const count = Math.min(MOST, Math.max(FEWEST, Math.ceil(whole / (1 - LEAD)) + 1));
  const last = count - 1;
  // A session stands on a place of its own, so its point is on the line and not beside it.
  const slots = exact.map((at) => Math.round(at * last));
  for (let index = 1; index < slots.length; index += 1) slots[index] = Math.max(slots[index], slots[index - 1] + 1);
  for (let index = slots.length - 1, most = last; index >= 0; index -= 1, most -= 1) slots[index] = Math.max(0, Math.min(slots[index], most));
  // More sessions than places: only then do neighbours share one.
  const crowded = trend.length > count;
  const x = crowded ? exact.map((at) => at * last) : slots;

  const slope = slopes(x, levels);
  let line: number[] = [];
  let index = 0;
  for (let slot = 0; slot < count; slot += 1) {
    if (slot <= x[0]) {
      line.push(levels[0]);
      continue;
    }
    while (index < x.length - 2 && slot > x[index + 1]) index += 1;
    const wide = x[index + 1] - x[index];
    const t = Math.min(1, (slot - x[index]) / wide);
    const eased = t * t * (3 - 2 * t);
    const lean = t * (1 - t);
    line.push(levels[index] + (levels[index + 1] - levels[index]) * eased + wide * lean * (slope[index] * (1 - t) - slope[index + 1] * t));
  }

  const best = bestPoint(history);
  const newest = levels.length - 1;
  const newestPlace = Math.round(x[newest]);
  let bestPlace = best >= 0 ? Math.round(x[best]) : -1;
  // In a long history (> 240 sessions), the all-time best and latest can round to the same slot; keep them distinct.
  const separated = best >= 0 && best !== newest && bestPlace === newestPlace;
  if (separated) bestPlace = newestPlace > 0 ? newestPlace - 1 : Math.min(last, newestPlace + 1);

  const close = (1 - LEAD) / (trend.length - 1);
  if (close < CLOSE) {
    const width = Math.max(0.3, Math.sqrt(1 - close / CLOSE) * SETTLE * last);
    line = settle(line, width);
    // Bent back to the best and the latest. The two can be neighbours, so neither reaches far
    // enough to lift the other, and what little it does is taken back by going over them again.
    const kept: Array<{ point: number; place: number }> = best < 0 || best === newest
      ? [{ point: newest, place: newestPlace }]
      : [{ point: best, place: bestPlace }, { point: newest, place: newestPlace }];
    const bend = kept.length > 1 ? Math.min(width * 1.2, Math.max(0.45, Math.abs(newestPlace - bestPlace) / 2.4)) : width * 1.2;
    for (let pass = 0; pass < 4; pass += 1) {
      for (const { point, place } of kept) {
        const off = levels[point] - line[place];
        line = line.map((level, slot) => level + off * bell(slot - place, bend));
      }
    }
    // Pin exact heights at their reserved slots so adjacent cliffs never flatten the peak.
    for (const { point, place } of kept) line[place] = levels[point];
  } else if (separated) {
    line[bestPlace] = levels[best];
    line[newestPlace] = levels[newest];
  }
  line = line.map((level) => Math.min(1, Math.max(0, level)));

  const marks = new Array<number>(count).fill(NONE);
  if (trend.length <= MOST_MARKS) slots.forEach((slot, point) => { marks[slot] = levels[point]; });
  const positions = x.map((at) => at / last);
  if (separated) positions[best] = bestPlace / last;
  return { line, marks, positions, peak: best < 0 ? NONE : positions[best], best };
}

/** The session nearest to a finger `x` points into a glass `width` points wide, or -1. */
export function sessionAt(positions: number[], x: number, width: number): number {
  if (positions.length === 0 || !(width > 0) || !Number.isFinite(x)) return -1;
  const at = x / (width * TREND_ENDS);
  let nearest = 0;
  for (let index = 1; index < positions.length; index += 1) {
    if (Math.abs(positions[index] - at) <= Math.abs(positions[nearest] - at)) nearest = index;
  }
  return nearest;
}
