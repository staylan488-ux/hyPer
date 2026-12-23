import { describe, expect, it } from 'vitest';

import type { HistoryWorkout } from '@/lib/historyMonth';
import type { ActivitySession, WorkoutSet } from '@/types';

import {
  bestsOf, bestWords, closeSize, closeStage, keepPlace, monthCount, monthShelves, monthStops, monthTitle, shelfPieces, shelfSize, standingPlaces,
  stopGlass, stopUnder, stripCenter, stripDays, type Stop, type WorkoutStop,
} from '../native/src/lib/historyShelves';
import { loadNativeModule } from './helpers/loadNativeModule';

// History's month as pieces of glass (native/src/lib/historyShelves.ts):
// which there are, what they are made of and where each stands. Where a hand
// lets go of them is native/src/lib/historyMotion.ts.

const { flickTo, held } = loadNativeModule<{
  flickTo: (from: number, dragged: number, speed: number, first: number, last: number) => number;
  held: (at: number, first: number, last: number) => number;
}>('lib/historyMotion.ts', { 'react-native-reanimated': { withSpring: (value: number) => value } });

const month = new Date(2026, 10, 1);
const today = '2026-11-12';
const now = new Date('2026-11-12T20:00:00').getTime();

const sets = (exercise: string, count: number, weight = 100, done = count): WorkoutSet[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${exercise}-${index}`, exercise_id: exercise, exercise: { id: exercise, name: exercise === 'bench' ? 'Bench Press' : exercise }, set_number: index + 1,
    weight: weight + index * 5, reps: 8, completed: index < done, completed_at: index < done ? '2026-11-12T18:30:00' : null,
  }) as unknown as WorkoutSet);
const workout = (id: string, date: string, rows: WorkoutSet[], hour = 18) =>
  ({ id, date, created_at: `${date}T${hour}:00:00`, completed: true, completed_at: `${date}T${hour + 1}:00:00`, notes: null, split_day: null, sets: rows }) as unknown as HistoryWorkout;
const run = (id: string, date: string, minutes: number | null, hour = 7) =>
  ({ id, started_at: `${date}T${String(hour).padStart(2, '0')}:00:00`, duration_seconds: minutes === null ? null : minutes * 60, segments: [] }) as unknown as ActivitySession;

const ids = (stops: readonly Stop[]) => stops.map((stop) => stop.id);
const asWorkout = (stop: Stop) => stop as WorkoutStop;
const place = (stops: Stop[], width = 402) => standingPlaces(monthShelves(month, stops, today, false).weeks, month, { width, top: 200, strip: 700 });

describe('what a month holds', () => {
  const workouts = [workout('late', '2026-11-09', sets('bench', 3)), workout('early', '2026-11-03', sets('bench', 3)), workout('other', '2026-10-30', sets('bench', 3))];
  const runs = [run('run', '2026-11-09', 30)];

  it('is everything in it in the order it happened, and nothing of another month', () => {
    expect(ids(monthStops(month, workouts, runs))).toEqual(['early', 'run', 'late']);
  });

  it('keeps an empty day\'s place only while it is looked at, and only while it is empty', () => {
    expect(ids(monthStops(month, workouts, runs, null, '2026-11-05'))).toEqual(['early', '2026-11-05', 'run', 'late']);
    expect(ids(monthStops(month, workouts, runs, null, '2026-11-09'))).toEqual(['early', 'run', 'late']);
  });

  it('gives the running workout the sets it has now', () => {
    const [stop] = monthStops(month, [workout('w', today, sets('bench', 1))], [], { workoutId: 'w', sets: sets('bench', 4, 100, 2) });
    expect(asWorkout(stop).live).toBe(true);
    expect(asWorkout(stop).sets).toHaveLength(4);
  });

  it('counts its workouts, or its activities when it has only those', () => {
    expect(monthCount(monthStops(month, workouts, runs))).toBe('2 workouts');
    expect(monthCount(monthStops(month, [workouts[0]], []))).toBe('1 workout');
    expect(monthCount(monthStops(month, [], runs))).toBe('1 activity');
    expect(monthCount(monthStops(month, [], [], null, '2026-11-05'))).toBeNull();
  });

  it('names its year once that is another one', () => {
    expect(monthTitle(month, today)).toBe('November');
    expect(monthTitle(new Date(2025, 11, 1), today)).toBe('December 2025');
  });
});

describe('the bests on a piece', () => {
  const rows = [...sets('bench', 3, 175), ...sets('row', 3, 135)];
  const bench = { exerciseId: 'bench', kind: 'max' as const, set: { weight: 185, reps: 8 } };
  const pull = { exerciseId: 'row', kind: 'heaviest' as const, set: { weight: 145, reps: 8 } };

  it('puts how many first, then the first one trained', () => {
    expect(bestWords(bestsOf(rows, []))).toBeNull();
    expect(bestWords(bestsOf(rows, [bench]))).toBe('New best · Bench Press 185 lb × 8');
    expect(bestWords(bestsOf(rows, [pull, bench]))).toBe('2 bests · Bench Press 185 lb × 8');
  });

  it('drops one whose movement was taken out of the workout since', () => {
    expect(bestsOf(sets('row', 3), [bench])).toEqual([]);
  });

  it('lights the very layer it was set in, and that movement\'s one layer when small', () => {
    const stop = asWorkout(monthStops(month, [workout('w', '2026-11-03', rows)], [])[0]);
    const glass = stopGlass(stop, bestsOf(rows, [bench]), today, now);
    expect(glass.tones).toHaveLength(6);
    expect(glass.lit).toEqual([2]);
    expect(glass.smallLit).toEqual([glass.tones[2]]);
    expect(glass.small).toHaveLength(2);
    expect(stopGlass(stop, [], today, now)).toMatchObject({ lit: [], smallLit: [], warmth: 0 });
  });

  it('keeps only today\'s warm, the running one most', () => {
    const [stop] = monthStops(month, [workout('w', today, rows)], []);
    const warmth = stopGlass(asWorkout(stop), [], today, now).warmth;
    expect(warmth).toBeGreaterThanOrEqual(0.55);
    expect(warmth).toBeLessThanOrEqual(1);
    expect(stopGlass({ ...asWorkout(stop), live: true }, [], today, now).warmth).toBe(1);
  });
});

describe('where the pieces stand', () => {
  it('gives a week with something on it a shelf, and an empty one only its days', () => {
    const stops = monthStops(month, [workout('w', '2026-11-10', sets('bench', 3))], []);
    const { weeks, height } = monthShelves(month, stops, today, false);
    expect(weeks).toHaveLength(6);
    expect(weeks.map((week) => week.shelf !== null)).toEqual([false, false, true, false, false, false]);
    expect(weeks[0].days.filter(Boolean)).toHaveLength(1);
    expect(height).toBe(weeks[5].top + weeks[5].height);
    // While it is read, the weeks up to today keep their pieces' room, so nothing jumps.
    expect(monthShelves(month, [], today, true).weeks.map((week) => week.shelf !== null)).toEqual([true, true, true, false, false, false]);
    weeks.forEach((week) => expect(week.height).toBeGreaterThanOrEqual(44));
  });

  it('is taller for more sets and longer for more time, up to what a day has room for', () => {
    const [few, many, most] = monthStops(month, [workout('a', '2026-11-03', sets('bench', 4)), workout('b', '2026-11-04', sets('bench', 15)), workout('c', '2026-11-05', sets('bench', 60))], []);
    expect(shelfSize(few).height).toBeLessThan(shelfSize(many).height);
    expect(shelfSize(most).height).toBe(64);
    const [short, long, unknown] = monthStops(month, [], [run('a', '2026-11-03', 10), run('b', '2026-11-04', 90), run('c', '2026-11-05', null)]);
    expect(shelfSize(short).width).toBeLessThan(shelfSize(long).width);
    expect(shelfSize(unknown).width).toBeGreaterThan(18);
    expect(closeSize(many, 0.5).height).toBeCloseTo(closeSize(many, 1).height / 2);
  });

  it('keeps every piece of a day over that day, on the shelf, none on top of another but stones', () => {
    const day = '2026-11-10';
    const stops = monthStops(month, [workout('w', day, sets('bench', 12))], [run('r1', day, 40, 6), run('r2', day, 30, 8), run('r3', day, 20, 9)]);
    const places = place(stops), column = (402 - 32) / 7, left = 16 + column;
    const at = (id: string) => places.get(id)!.shelf;
    const foot = 200 + 88 + 70;
    for (const id of ids(stops)) {
      const [x, y, width, height] = at(id);
      expect(x).toBeGreaterThanOrEqual(left - 0.01);
      expect(x + width).toBeLessThanOrEqual(left + column + 0.01);
      expect(y).toBeGreaterThanOrEqual(foot - 64 - 0.01);
      expect(y + height).toBeLessThanOrEqual(foot + 0.01);
    }
    // The stones are one pile, the first at the bottom, and the workout stands beside it.
    expect(at('r2')[1]).toBeLessThan(at('r1')[1]);
    expect(at('r3')[1]).toBeLessThan(at('r2')[1]);
    expect(at('w')[0]).toBeGreaterThanOrEqual(Math.max(...['r1', 'r2', 'r3'].map((id) => at(id)[0] + at(id)[2])));
  });

  it('opens the piece under the finger when a day has several', () => {
    const day = '2026-11-10';
    const stops = monthStops(month, [workout('w', day, sets('bench', 12))], [run('r1', day, 40, 6), run('r2', day, 30, 8)]);
    const places = place(stops);
    for (const id of ids(stops)) {
      const [x, y, width, height] = places.get(id)!.shelf;
      expect(stopUnder(stops, places, x + width / 2, y + height / 2)?.id).toBe(id);
    }
    expect(stopUnder([], places, 0, 0)).toBeNull();
  });

  it('stands in the strip at its own day, which is named without another crowding it', () => {
    const stops = monthStops(month, [workout('w', '2026-11-10', sets('bench', 12))], []);
    const [x, y, width, height] = place(stops).get('w')!.strip;
    expect(x + width / 2).toBeCloseTo(stripCenter(10, month, 402));
    expect(y + height).toBeCloseTo(700);
    expect(stripDays(10, 30)).toEqual([1, 7, 10, 14, 21, 28]);
    expect(stripDays(15, 30)).toEqual([1, 7, 15, 21, 28]);
    expect(stripDays(null, 28)).toEqual([1, 7, 14, 21, 28]);
  });

  it('leaves an empty day a gap in the row up close, and draws nothing in it', () => {
    const stops = monthStops(month, [workout('a', '2026-11-03', sets('bench', 3)), workout('b', '2026-11-10', sets('bench', 3))], [], null, '2026-11-05');
    const pieces = shelfPieces(stops, place(stops), 4, 1, (stop) => stopGlass(stop, [], today, now));
    expect(pieces.map((piece) => [piece.id, piece.slot])).toEqual([['a', 4], ['b', 6]]);
  });
});

describe('up close', () => {
  it('sets the piece, its words and the month one above the other on every screen and text size', () => {
    for (const [screen, bottom] of [[667, 83], [667, 135], [874, 83], [956, 135]]) {
      for (const text of [1, 1.35, 1.9]) {
        const { floor, words, month: name, strip, fit } = closeStage(screen, 116, bottom, text);
        expect(floor).toBeLessThan(words);
        expect(words).toBeLessThan(name);
        expect(name).toBeLessThan(strip);
        expect(strip).toBeLessThan(screen - bottom);
        expect(fit).toBeGreaterThanOrEqual(0.35);
        expect(fit).toBeLessThanOrEqual(1);
      }
    }
  });

  it('keeps what is in front there when something is added or deleted, and moves on from what was deleted', () => {
    const slotOf = (id: string, base: number, list: string[]) => base + list.indexOf(id);
    const before = ['a', 'b', 'c', 'd'];
    for (const after of [['a', 'x', 'b', 'c', 'd'], ['b', 'c', 'd'], ['c', 'd', 'e']]) {
      expect(slotOf('c', keepPlace(before, 0, 2, after), after)).toBe(2);
    }
    expect(slotOf('d', keepPlace(before, 0, 2, ['a', 'b', 'd']), ['a', 'b', 'd'])).toBe(2);
    expect(slotOf('c', keepPlace(before, 0, 3, ['a', 'b', 'c']), ['a', 'b', 'c'])).toBe(3);
  });

  it('goes to the next piece on a flick, back on a nudge, and out of the month only past its end', () => {
    expect(flickTo(3, -20, 0, 0, 6)).toBe(3);
    expect(flickTo(3, -40, -900, 0, 6)).toBe(4);
    expect(flickTo(3, 40, 900, 0, 6)).toBe(2);
    expect(flickTo(3, -400, -200, 0, 6)).toBe(5);
    expect(flickTo(6, -60, 0, 0, 6)).toBe(6);
    expect(flickTo(6, -100, -900, 0, 6)).toBe(7);
    expect(flickTo(0, 100, 900, 0, 6)).toBe(-1);
  });

  it('gives a little past either end', () => {
    expect(held(3.5, 0, 6)).toBe(3.5);
    expect(held(-1, 0, 6)).toBeCloseTo(-0.42);
    expect(held(7, 0, 6)).toBeCloseTo(6.42);
  });
});
