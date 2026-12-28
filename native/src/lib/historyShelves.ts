// History's month as pieces of glass: which there are, how big each is and where it stands,
// on its week's shelf, in the strip along the bottom and up close. HistoryShelves draws the words.
import { addDays, format, getDaysInMonth, parseISO, startOfMonth, startOfWeek } from 'date-fns';

import { getActivitySessionDateKey } from '@/lib/activitySessions';
import { shownName } from '@/lib/exerciseNames';
import { historyDayKey, type HistoryWorkout } from '@/lib/historyMonth';
import type { NewRecord } from '@/lib/movementHistory';
import type { ActivitySession, WorkoutSet } from '@/types';

import { warmthOf } from './bodyGlass';
import { formatSet } from './format';
import { dayEntries } from './historyDay';
import { pourOf } from './pourModel';

/** The workout running now, whose sets are ahead of what History last read. */
export type LiveSets = { workoutId: string; sets: readonly WorkoutSet[] };

export type WorkoutStop = { kind: 'workout'; id: string; day: string; workout: HistoryWorkout; sets: readonly WorkoutSet[]; live: boolean };
/** What can be looked at up close: something logged, or a day with nothing on it. */
export type Stop =
  | WorkoutStop
  | { kind: 'activity'; id: string; day: string; activity: ActivitySession }
  | { kind: 'empty'; id: string; day: string };

/**
 * Everything in a month in the order it happened, with `emptyDay` in its place
 * when it holds nothing.
 */
export function monthStops(month: Date, workouts: readonly HistoryWorkout[], activities: readonly ActivitySession[], live: LiveSets | null = null, emptyDay: string | null = null): Stop[] {
  const days = new Map<string, { workouts: HistoryWorkout[]; activities: ActivitySession[] }>();
  const on = (day: string) => days.get(day) ?? days.set(day, { workouts: [], activities: [] }).get(day)!;
  workouts.forEach((workout) => on(historyDayKey(workout)).workouts.push(workout));
  activities.forEach((activity) => on(getActivitySessionDateKey(activity)).activities.push(activity));
  if (emptyDay) on(emptyDay);
  const within = format(month, 'yyyy-MM');
  return [...days.keys()].filter((day) => day.startsWith(within)).sort().flatMap((day): Stop[] => {
    const entries = dayEntries(days.get(day)!.workouts, days.get(day)!.activities);
    if (entries.length === 0) return [{ kind: 'empty', id: day, day }];
    return entries.map((entry): Stop => {
      if (entry.kind === 'activity') return { kind: 'activity', id: entry.activity.id, day, activity: entry.activity };
      const running = live?.workoutId === entry.workout.id;
      return { kind: 'workout', id: entry.workout.id, day, workout: entry.workout, sets: running ? live.sets : entry.workout.sets, live: running };
    });
  });
}

// ── Bests ─────────────────────────────────────────────────────

export type UnnamedBest = Omit<NewRecord, 'name'>;

/** The bests a workout set on its day, with their names, in the order its movements were trained. */
export function bestsOf(sets: readonly WorkoutSet[], broken: readonly UnnamedBest[] = []): NewRecord[] {
  const byId = new Map(sets.map((set) => [set.id, set]));
  const order = [...new Set(pourOf({ sets, flexible: false }).sets.map((id) => byId.get(id)!.exercise_id))];
  return broken
    // A movement taken out of the workout since took its best with it.
    .filter(({ exerciseId }) => order.includes(exerciseId))
    .sort((a, b) => order.indexOf(a.exerciseId) - order.indexOf(b.exerciseId))
    .map((best) => ({ ...best, name: shownName(sets.find((set) => set.exercise_id === best.exerciseId)?.exercise) ?? 'Movement' }));
}

/** "New best · Leg press 360 lb × 10", or "2 bests · Bench press 185 lb × 6" with the first of them named. */
export function bestWords(bests: readonly NewRecord[]): string | null {
  if (bests.length === 0) return null;
  const [{ name, set }] = bests;
  return `${bests.length === 1 ? 'New best' : `${bests.length} bests`} · ${name} ${formatSet(set.weight, set.reps)}`;
}

// ── Glass ─────────────────────────────────────────────────────

/** A workout, a run or a swim in History, and everywhere it stands. In points; see HyperShelfModule. */
export type ShelfPiece = {
  id: string;
  /** Its place in the row of pieces up close. */
  slot: number;
  /** A run or a swim. */
  pebble: boolean;
  /** Left, top, width and height on its week's shelf, and in the month along the bottom. */
  shelf: number[];
  strip: number[];
  /** Width and height up close. */
  big: number[];
  /** Up close: a layer for each set logged, out of `total`, and the ones that were a best. */
  tones: number[];
  total: number;
  lit: number[];
  /** Small: a layer for each movement. */
  small: number[];
  smallLit: number[];
  /** 1 just trained, 0 cold. */
  warmth: number;
};

type Glass = Pick<ShelfPiece, 'tones' | 'total' | 'lit' | 'small' | 'smallLit' | 'warmth'>;

const isBest = (set: WorkoutSet, best: NewRecord) =>
  set.exercise_id === best.exerciseId && Number(set.weight ?? 0) === best.set.weight && Number(set.reps ?? 0) === best.set.reps;

/**
 * A workout's glass: a layer for each set logged, and small, one for each
 * movement. The running one keeps room for its sets to come.
 */
export function stopGlass({ day, sets, live }: WorkoutStop, bests: readonly NewRecord[], today: string, now: number): Glass {
  const pour = pourOf({ sets, flexible: false });
  const byId = new Map(sets.map((set) => [set.id, set]));
  const layers = pour.sets.map((id) => byId.get(id)!);
  const lit = bests.map((best) => layers.findIndex((set) => isBest(set, best))).filter((layer) => layer >= 0);
  const last = pour.pouredAt === null ? undefined : new Date(pour.pouredAt * 1000).toISOString();
  return {
    tones: pour.tones,
    total: live ? pour.total : Math.max(1, layers.length),
    lit,
    small: [...new Set(pour.tones)],
    smallLit: lit.map((layer) => pour.tones[layer]),
    // Today's keeps a glow until the day is out.
    warmth: live ? 1 : day === today ? 0.55 + 0.45 * warmthOf(last, now) : 0,
  };
}

const PEBBLE: Glass = { tones: [], total: 1, lit: [], small: [], smallLit: [], warmth: 0 };

// ── Sizes ─────────────────────────────────────────────────────

type Size = { width: number; height: number };

/** A run or swim is this long for how long it took, up to a morning's. */
const pebbleLength = (seconds: number | null | undefined) => (seconds && seconds > 0 ? Math.min(37, 18 + (seconds / 60) * 0.38) : 25);

/** Room for the tallest piece on a shelf. */
const TALL = 64;

/** How big a piece stands on its shelf: a workout taller for more sets, a run or swim longer for more time. */
export function shelfSize(stop: Stop): Size {
  if (stop.kind === 'workout') return { width: 32, height: Math.min(TALL, 20 + (stop.live ? stop.sets.length : stop.sets.filter((set) => set.completed).length) * 1.95) };
  if (stop.kind === 'activity') {
    const width = pebbleLength(stop.activity.duration_seconds);
    return { width, height: width * 0.62 };
  }
  return { width: 0, height: 0 };
}

const TALLEST = 292;

/** And up close, `fit` of its full size where the screen is short. */
export function closeSize(stop: Stop, fit: number): Size {
  const { width, height } = shelfSize(stop);
  if (stop.kind === 'workout') return { width: 176 * fit, height: (160 + (height - 20) * 3) * fit };
  const length = stop.kind === 'activity' ? (150 + width * 2.2) * fit : 0;
  return { width: length, height: length * 0.6 };
}

// ── The shelves ───────────────────────────────────────────────

/** A shelf's pieces stand this far under the top of its row, and its days are named under it. */
const SHELF = 70;
const ROW = 106;
/** A week with nothing on it is only its days, still tall enough to tap. */
const BARE = 44;
export const GUTTER = 16;

export type ShelfDay = { key: string; number: number; stops: Stop[] };
export type ShelfWeek = {
  key: string;
  top: number;
  height: number;
  /** The shelf, from the top of the row, or null for a week with nothing on it. */
  shelf: number | null;
  /** Monday first; null for a day of another month. */
  days: (ShelfDay | null)[];
};

/** The month's weeks, one under another. While it is still being read, the weeks so far keep the room their pieces will need. */
export function monthShelves(month: Date, stops: readonly Stop[], today: string, loading: boolean): { weeks: ShelfWeek[]; height: number } {
  const within = format(month, 'yyyy-MM');
  const weeks: ShelfWeek[] = [];
  let top = 0;
  for (let monday = startOfWeek(startOfMonth(month), { weekStartsOn: 1 }); format(monday, 'yyyy-MM') <= within; monday = addDays(monday, 7)) {
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = addDays(monday, index), key = format(date, 'yyyy-MM-dd');
      return key.startsWith(within) ? { key, number: date.getDate(), stops: stops.filter((stop) => stop.day === key && stop.kind !== 'empty') } : null;
    });
    const full = days.some((day) => day && (day.stops.length > 0 || (loading && day.key <= today)));
    const height = full ? ROW : BARE;
    weeks.push({ key: format(monday, 'yyyy-MM-dd'), top, height, shelf: full ? SHELF : null, days });
    top += height;
  }
  return { weeks, height: top };
}

/** Left, top, width and height. */
type Rect = number[];
export type Places = ReadonlyMap<string, { shelf: Rect; strip: Rect }>;

/** One of a day's pieces, before it has a place: a pebble can stand on another. */
type Loose = Size & { pebble: boolean };

/**
 * A day's pieces on `foot`, in the middle of `room`: workouts side by side, and
 * its runs and swims in one pile beside them, the first at the bottom. All of
 * them are smaller when they would not fit.
 */
function together(pieces: readonly Loose[], left: number, room: number, foot: number, tallest: number, gap: number): Rect[] {
  const columns: number[][] = [];
  let pile: number[] | null = null;
  pieces.forEach(({ pebble }, index) => {
    if (pebble && pile) pile.push(index);
    else columns.push(pebble ? (pile = [index]) : [index]);
  });
  const wide = columns.map((column) => Math.max(...column.map((index) => pieces[index].width)));
  const tall = Math.max(...columns.map((column) => column.reduce((sum, index) => sum + pieces[index].height, 0)));
  const gaps = gap * (columns.length - 1), across = wide.reduce((sum, width) => sum + width, 0);
  const fit = Math.min(1, (room - gaps) / across, tallest / tall);
  const rects: Rect[] = [];
  let x = left + (room - across * fit - gaps) / 2;
  columns.forEach((column, place) => {
    let y = foot;
    column.forEach((index) => {
      const width = pieces[index].width * fit, height = pieces[index].height * fit;
      rects[index] = [x + (wide[place] * fit - width) / 2, y - height, width, height];
      // Each settles a little into the one under it.
      y -= height * 0.93;
    });
    x += wide[place] * fit + gap;
  });
  return rects;
}

const stripDay = (month: Date, width: number) => (width - GUTTER * 2) / getDaysInMonth(month);
/** The middle of a day's place along the strip. */
export const stripCenter = (day: number, month: Date, width: number) => GUTTER + stripDay(month, width) * (day - 0.5);

/** Where every piece stands: on the shelves, whose weeks start `top` down their page, and in the strip, whose floor is `strip` down the screen. */
export function standingPlaces(weeks: readonly ShelfWeek[], month: Date, { width, top, strip }: { width: number; top: number; strip: number }): Places {
  const column = (width - GUTTER * 2) / 7, day = stripDay(month, width);
  const places = new Map<string, { shelf: Rect; strip: Rect }>();
  weeks.forEach((week) => week.days.forEach((cell, index) => {
    if (!cell || week.shelf === null) return;
    const sizes = cell.stops.map((stop): Loose => ({ ...shelfSize(stop), pebble: stop.kind === 'activity' }));
    const small = sizes.map(({ width: wide, height, pebble }): Loose => (pebble ? { width: wide * 0.34, height: wide * 0.24, pebble } : { width: 9.5, height: height * 0.46, pebble }));
    const shelf = together(sizes, GUTTER + column * index + 1, column - 2, top + week.top + week.shelf, TALL, 1.5);
    // Two of a day lean a little over the days beside it: any thinner and they would be lines.
    const lean = sizes.length > 1 ? 4 : 0;
    const along = together(small, GUTTER + day * (cell.number - 1) - lean, day + lean * 2, strip, TALL * 0.46, 0.5);
    cell.stops.forEach((stop, place) => places.set(stop.id, { shelf: shelf[place], strip: along[place] }));
  }));
  return places;
}

/** The days named under the strip: the weeks' marks, and the one in front, which nothing may crowd. */
export function stripDays(front: number | null, days: number): number[] {
  const marks = [1, 7, 14, 21, 28].filter((day) => day <= days && (front === null || Math.abs(day - front) > 1));
  return front === null ? marks : [...marks, front].sort((a, b) => a - b);
}

/** The pieces as the glass draws them. `base` is the slot of the first of them in the row up close. */
export function shelfPieces(stops: readonly Stop[], places: Places, base: number, fit: number, glass: (stop: WorkoutStop) => Glass): ShelfPiece[] {
  return stops.flatMap((stop, index) => {
    const place = places.get(stop.id);
    if (stop.kind === 'empty' || !place) return [];
    const { width, height } = closeSize(stop, fit);
    return [{ id: stop.id, slot: base + index, pebble: stop.kind === 'activity', ...place, big: [width, height], ...(stop.kind === 'workout' ? glass(stop) : PEBBLE) }];
  });
}

/** Which stop a tap on a day opens: the piece under the finger when the day holds several. */
export function stopUnder(stops: readonly Stop[], places: Places, x: number, y: number): Stop | null {
  const away = (stop: Stop) => {
    const [left, top, width, height] = places.get(stop.id)?.shelf ?? [0, 0, 0, 0];
    return Math.hypot(Math.max(left - x, x - left - width, 0), Math.max(top - y, y - top - height, 0));
  };
  return stops.reduce<Stop | null>((nearest, stop) => (!nearest || away(stop) < away(nearest) ? stop : nearest), null);
}

// ── Up close ──────────────────────────────────────────────────

/**
 * Where things stand on the screen up close, from its top: what the piece
 * stands on, where its words start, the month's name and its strip. `top` and
 * `bottom` are how much of the screen the bars cover; `text`, how much larger
 * than usual the words are.
 */
export function closeStage(screen: number, top: number, bottom: number, text: number) {
  const strip = screen - bottom - 39, month = strip - 70;
  const words = month - Math.round(118 * text);
  const floor = words - 58;
  return { floor, words, month, strip, fit: Math.max(0.35, Math.min(1, (floor - top - 34) / TALLEST)) };
}

/**
 * The slot the first stop takes after the list changed, so that what is in
 * front stays in front. When it was deleted, the one after it moves up.
 */
export function keepPlace(before: readonly string[], base: number, front: number, after: readonly string[]): number {
  const index = front - base;
  for (const id of [...before.slice(Math.max(0, index)), ...before.slice(0, Math.max(0, index)).reverse()]) {
    const now = after.indexOf(id);
    if (now >= 0) return front - now;
  }
  return front;
}

/** "11 workouts", or what else the month holds. */
export function monthCount(stops: readonly Stop[]): string | null {
  const count = (kind: Stop['kind']) => stops.filter((stop) => stop.kind === kind).length;
  const workouts = count('workout'), activities = count('activity');
  if (workouts > 0) return `${workouts} ${workouts === 1 ? 'workout' : 'workouts'}`;
  return activities > 0 ? `${activities} ${activities === 1 ? 'activity' : 'activities'}` : null;
}

/** "December", with its year once that is another one. */
export const monthTitle = (month: Date, today: string) => format(month, month.getFullYear() === parseISO(today).getFullYear() ? 'MMMM' : 'MMMM yyyy');
