import { describe, expect, it } from 'vitest';

import type { DraftExercise, DraftSplit } from '@/lib/splitDraft';
import type { FlexDayTemplate } from '@/types';

import {
  comingUp, dayHeight, GUTTER, placeDay, plannedGlass, planStage, programStops, quickStartStops, rowLine, rowPlaces, rowSlide, stopLine, wordsHeight,
} from '../native/src/lib/programDays';
import { targetWords } from '../native/src/lib/programTargets';

// A program's days as blocks of glass (native/src/lib/programDays.ts): what
// each is made of, when it comes next, and where it all stands.

const row = (id: string, sets: number, more: Partial<DraftExercise> = {}): DraftExercise => ({
  id: `row-${id}`, exercise_id: id, exercise: { id, name: id, muscle_group: 'chest' }, target_sets: sets, target_sets_min: sets, target_sets_max: sets,
  target_reps_min: 8, target_reps_max: 12, notes: null, superset_group_id: null, exercise_order: 0, ...more,
}) as unknown as DraftExercise;
const program = (...days: DraftExercise[][]): DraftSplit =>
  ({ id: 's', name: 'S', description: null, days_per_week: days.length, days: days.map((exercises, index) => ({ id: `d${index}`, day_name: index === 1 ? '' : `Day ${index}`, day_order: index, exercises })) });

describe('what a day is made of', () => {
  it('is a layer for every set planned, with its targets in words', () => {
    const [stop] = programStops(program([row('bench', 4, { target_reps_min: 6, target_reps_max: 8 }), row('curl', 1)]));
    expect(stop.sets).toBe(5);
    expect(stop.rows.map((each) => each.line)).toEqual(['4 sets of 6–8', '1 set of 8–12']);
    expect(targetWords('1 × 1', true)).toBe('1 set of 1 rep');
    expect(targetWords('4 × 8–10', true)).toBe('4 sets of 8–10 reps');
    expect(targetWords('4 sets', true)).toBe('4 sets');
    expect(targetWords('2–4 × 8–12')).toBe('2–4 sets of 8–12');
  });

  it('keeps a movement\'s layers through a save, which gives its row another id', () => {
    const keys = (rows: DraftExercise[]) => programStops(program(rows))[0].rows.map((each) => each.key);
    expect(keys([row('bench', 3), row('curl', 3)])).toEqual(keys([row('bench', 5, { id: 'new-1' }), row('curl', 3, { id: 'new-2' })]));
    expect(new Set(keys([row('bench', 3), row('bench', 2)])).size).toBe(2);
  });

  it('names a day without one, and the partner in a superset', () => {
    const [first, second] = programStops(program([row('bench', 3, { superset_group_id: 'g' }), row('row', 3, { superset_group_id: 'g' })], []));
    expect(first.rows.map((each) => each.partner)).toEqual(['row', 'bench']);
    expect(rowLine(first.rows[0])).toBe('Superset · 3 sets of 8–12');
    expect(second.name).toBe('Day 2');
    expect(stopLine(second, 'Friday')).toBe('Friday · No movements yet');
    expect(stopLine(first, null)).toBe('2 movements · 6 sets');
  });

  it('shows a quick start the same way, one set at least for each movement and none it left out', () => {
    const template = { id: 'q', user_id: 'u', label: 'Hotel', items: [
      { exercise_id: 'a', exercise_name: 'Press', order: 0, target_sets: 3, target_reps_min: 8, target_reps_max: 12 },
      { exercise_id: 'b', exercise_name: 'Plank', order: 1, target_sets: null },
      { exercise_id: 'c', exercise_name: 'Gone', order: 2, target_sets: 3, hidden: true },
    ] } as FlexDayTemplate;
    const [stop] = quickStartStops([template]);
    expect(stop.rows.map(({ name, sets, line }) => [name, sets, line])).toEqual([['Press', 3, '3 sets of 8–12'], ['Plank', 1, null]]);
  });
});

describe('when each day comes next', () => {
  const now = new Date(2026, 11, 22, 9);
  const every = (ids: (string | null)[]) => (date: Date) => {
    const id = ids[Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate(), 9).getTime() - now.getTime()) / 86_400_000) % ids.length];
    return id ? { id } : null;
  };

  it('is today, tomorrow or a weekday, whichever is first', () => {
    expect([...comingUp(3, every(['a', 'b', null, 'c', 'a']), now, now)]).toEqual([['a', 'Today'], ['b', 'Tomorrow'], ['c', 'Friday']]);
  });

  it('is a date from a week on, since the weekday alone would mean this one', () => {
    const later = new Date(2026, 11, 23, 9);
    // Today's is done: the same day next week is not "Tuesday".
    expect(comingUp(1, (date) => (date.getDay() === 2 ? { id: 'a' } : null), later, now).get('a')).toBe('Tue, Dec 29');
  });

  it('leaves out a day that is never planned', () => {
    expect(comingUp(2, every(['a']), now, now).has('b')).toBe(false);
  });
});

describe('where it stands', () => {
  const long = programStops(program(Array.from({ length: 11 }, (_, index) => row(`movement ${index}`, 3))))[0];
  const heights = (stop: typeof long) => stop.rows.map((each) => wordsHeight(each, 200, 1));

  it('fills the page when the words fit, and grows past it when they do not', () => {
    expect(planStage(640, 1, 200).height).toBe(640);
    expect(planStage(640, 1, 900).height).toBeGreaterThan(640);
  });

  it('gives a day as many layers\' height as it has sets, up to the room there is', () => {
    expect(dayHeight(4, 400)).toBeLessThan(dayHeight(12, 400));
    expect(dayHeight(40, 400)).toBe(400);
    expect(dayHeight(0, 400)).toBeGreaterThan(0);
  });

  it('keeps every movement\'s words clear of the next one\'s, and within the block\'s reach', () => {
    const tall = heights(long), { floor, head } = planStage(640, 1, tall.reduce((sum, each) => sum + each, 0));
    const { tops, bands, height } = placeDay(long, floor, head, tall, 1);
    tops.slice(1).forEach((top, index) => expect(top - tops[index]).toBeGreaterThanOrEqual(tall[index] - 0.5));
    expect(tops[0]).toBeGreaterThanOrEqual(head - 1);
    expect(bands[0].top).toBeGreaterThan(floor - height);
    expect(bands.at(-1)!.top + bands.at(-1)!.height).toBeLessThan(floor);
  });

  it('shares the row\'s width while every place has room for a finger', () => {
    for (const width of [375, 402, 440]) expect(rowPlaces(width, 5)).toMatchObject({ gap: (width - GUTTER * 2) / 5, over: 0 });
  });

  it('cuts a longer row through the middle of a place, and moves along to its end', () => {
    for (const width of [375, 402, 440]) {
      const { gap, over } = rowPlaces(width, 9), seen = (width - GUTTER * 2) / gap;
      expect(seen % 1).toBeCloseTo(0.5);
      expect(gap).toBeGreaterThanOrEqual(56);
      expect(rowSlide(0, gap, over, width)).toBe(0);
      expect(rowSlide(8, gap, over, width)).toBeCloseTo(over);
    }
  });

  it('tells the glass each day\'s layers by movement', () => {
    const [day] = JSON.parse(plannedGlass(programStops(program([row('bench', 4), row('curl', 2)])), 400));
    expect(day).toMatchObject({ id: 'd0', slot: 0, runs: [{ key: 'bench', count: 4 }, { key: 'curl', count: 2 }] });
  });
});
