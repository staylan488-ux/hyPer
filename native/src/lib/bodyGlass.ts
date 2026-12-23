// Progress's glass body: how solid and how warm each muscle is, and which one
// a touch on it lands on.
import { isSameDay } from 'date-fns';

import type { MuscleGroup, MuscleVolume } from '@/types';

import { BODY_MUSCLES, FIGURE, GLASS_FIGURE, regionAt } from './anatomy';

const HALF = FIGURE.right - 50 + GLASS_FIGURE.margin;
/** The two figures side by side, in figure units, as HyperBody lays them out. */
export const BODY_BOX = { width: 4 * HALF + GLASS_FIGURE.gap, height: FIGURE.bottom - FIGURE.top + 2 * GLASS_FIGURE.margin };
/** A muscle reaches at least this far from its edge to the finger, in points. */
const REACH = 12;

/**
 * How solid a muscle's glass is, 0 to 1: the share of its planned sets done.
 * With nothing planned for it there is no full to reach, so each set adds a
 * little less than the one before.
 */
export function glassShare(done: number, planned: number | null): number {
  if (!(done > 0)) return 0;
  return planned && planned > 0 ? Math.min(1, done / planned) : 1 - Math.exp(-done / 4);
}

const HOUR = 3_600_000;
/** The glow today's muscles keep until the day is out. */
const EMBER = 0.3;

/** Whether a muscle's last live set was trained on the same local calendar day as `now`. */
export function trainedToday(lastSetAt: string | undefined, now: number): boolean {
  const at = lastSetAt ? Date.parse(lastSetAt) : NaN;
  return !Number.isNaN(at) && isSameDay(at, now);
}

/** How warm a muscle still is, 0 to 1: hot after its last set, cooling over ten hours, and cold by the next day. */
export function warmthOf(lastSetAt: string | undefined, now: number): number {
  if (!trainedToday(lastSetAt, now)) return 0;
  const at = Date.parse(lastSetAt!);
  const cooled = Math.min(1, Math.max(0, (now - at) / HOUR - 0.5) / 9.5);
  return Math.max(EMBER, 1 - cooled * cooled * (3 - 2 * cooled));
}

/** The body's muscles in the order the glass numbers them. */
export function bodyGlass(volume: readonly MuscleVolume[], planned: ReadonlyMap<string, number> | null, now: number) {
  const trained = new Map(volume.map((entry) => [entry.muscle_group, entry]));
  return {
    shares: BODY_MUSCLES.map((muscle) => glassShare(trained.get(muscle)?.weekly_sets ?? 0, planned?.get(muscle) ?? null)),
    warmth: BODY_MUSCLES.map((muscle) => warmthOf(trained.get(muscle)?.last_set_at, now)),
  };
}

/** The muscle under a touch on the glass body, or the nearest within a fingertip. */
export function bodyMuscleAt(px: number, py: number, width: number, height: number): MuscleGroup | null {
  if (width <= 0 || height <= 0) return null;
  const scale = Math.min(width / BODY_BOX.width, height / BODY_BOX.height);
  const across = (px - width / 2) / scale;
  const front = across < 0;
  const x = across + (front ? 1 : -1) * (GLASS_FIGURE.gap / 2 + HALF) + 50;
  const y = (py - (height - BODY_BOX.height * scale) / 2) / scale + FIGURE.top - GLASS_FIGURE.margin;
  return regionAt(x, y, front ? 'front' : 'back', REACH / scale);
}
