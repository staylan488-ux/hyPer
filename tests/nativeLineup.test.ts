import { describe, expect, it } from 'vitest';

import type { Exercise, SplitDay } from '@/types';
import {
  dayBase, dayItems, differsFromDay, heldLineup, joiner, lineupSession, reordered, restOfDay, withAdded, withoutMovement, withSkip, withSwap,
  type Lineup,
} from '../native/src/lib/lineupModel';

// Changes made to a day on Train before it starts (native/src/lib/lineupModel).
// They are for the next time that day is trained and never touch the program.

const exercise = (id: string, name: string): Exercise => ({ id, name, muscle_group: 'back' }) as unknown as Exercise;
const planned = (id: string, name: string, order: number, sets = 3, group: string | null = null) => ({
  id: `entry-${id}`, split_day_id: 'upper', exercise_id: id, exercise_order: order, target_sets: sets, target_reps_min: 8, target_reps_max: 10,
  notes: null, superset_group_id: group, exercise: exercise(id, name),
});
const upper = (entries = [planned('row', 'Barbell Row', 1), planned('bench', 'Bench Press', 0, 4), planned('raise', 'Lateral Raise (Machine)', 2)]) =>
  ({ id: 'upper', split_id: 'split', day_of_week: 1, day_name: 'Upper A', day_order: 0, exercises: entries }) as unknown as SplitDay;

const day = upper();
const ids = (items: { exercise_id: string }[]) => items.map((item) => item.exercise_id);
const keep = (items: Lineup['items'], change: Partial<Lineup> = {}): Lineup =>
  ({ dayId: day.id, savedOn: '2026-12-21', base: dayBase(day), items, exercises: [], ...change });

describe('a day changed before it starts', () => {
  it('begins as the program day in its own order, each movement once', () => {
    expect(ids(dayItems(day))).toEqual(['bench', 'row', 'raise']);
    expect(ids(dayItems(upper([planned('bench', 'Bench Press', 0), planned('bench', 'Bench Press', 1), planned('row', 'Row', 2)])))).toEqual(['bench', 'row']);
    expect(differsFromDay(dayItems(day), day)).toBe(false);
  });

  it('counts as changed only while it would be trained differently', () => {
    const moved = reordered(dayItems(day), ['row', 'bench', 'raise']);
    expect(differsFromDay(moved, day)).toBe(true);
    expect(differsFromDay(reordered(moved, ['bench', 'row', 'raise']), day)).toBe(false);
    const skipped = withSkip(dayItems(day), 'row', true);
    expect(differsFromDay(skipped, day)).toBe(true);
    expect(differsFromDay(withSkip(skipped, 'row', false), day)).toBe(false);
  });

  it('puts the planned movement back as it was when it is chosen again after a swap', () => {
    const swapped = withSwap(dayItems(day), day, 'row', { id: 'cable', name: 'Seated Cable Row' });
    expect(ids(swapped)).toEqual(['bench', 'cable', 'raise']);
    expect(swapped[1].substitutes_for?.exercise_id).toBe('row');
    expect(withSwap(swapped, day, 'cable', { id: 'row', name: 'Barbell Row' })).toEqual(dayItems(day));
  });

  it('reserves a swap’s original and reconciles an older phone’s extra copy on Switch back', () => {
    const swapped = withSwap(dayItems(day), day, 'row', exercise('cable', 'Cable Row'));
    expect(() => withAdded(swapped, exercise('row', 'Row'))).toThrow('already');
    expect(() => withSwap(swapped, day, 'raise', exercise('row', 'Row'))).toThrow('already');
    const legacy = [...swapped, dayItems(day)[1]];
    const restored = withSwap(legacy, day, 'cable', exercise('row', 'Barbell Row'));
    expect(restored).toEqual(dayItems(day));
    const session = lineupSession(day, keep([...restored, restored[1]]), '2026-12-21');
    expect(session.movements.find((m) => m.exerciseId === 'row')?.sets.map((set) => set.set_number)).toEqual([1, 2, 3]);
  });

  it('invalidates prepared changes on a range or program cue change', () => {
    const prepared = keep(withSkip(dayItems(day), 'row', true));
    for (const notes of ['[set-range]{"min":2,"max":4}', 'Pause at the top']) {
      const edited = upper();
      edited.exercises[0].notes = notes;
      expect(heldLineup([prepared], edited, '2026-12-21')).toBeNull();
    }
  });

  it('adds a movement at the end, never twice, and takes it out again', () => {
    const added = withAdded(dayItems(day), { id: 'curl', name: 'Cable Curl' });
    expect(added.at(-1)).toMatchObject({ exercise_id: 'curl', order: 3, target_sets: 3 });
    expect(() => withAdded(added, { id: 'curl', name: 'Cable Curl' })).toThrow('already in this workout');
    expect(differsFromDay(withoutMovement(added, 'curl'), day)).toBe(false);
  });

  it('holds for under a week, and only while the program day is the one it was made from', () => {
    const lineup = keep(reordered(dayItems(day), ['row', 'bench', 'raise']));
    expect(heldLineup([lineup], day, '2026-12-21')).toBe(lineup);
    expect(heldLineup([lineup], day, '2026-12-27')).toBe(lineup);
    expect(heldLineup([lineup], day, '2026-12-28')).toBeNull();
    expect(heldLineup([lineup], upper([planned('bench', 'Bench Press', 0, 5), planned('row', 'Barbell Row', 1)]), '2026-12-21')).toBeNull();
    // A renamed exercise is still the same plan.
    expect(heldLineup([lineup], upper([planned('row', 'Pendlay Row', 1), planned('bench', 'Bench Press', 0, 4), planned('raise', 'Lateral Raise', 2)]), '2026-12-21')).toBe(lineup);
    expect(heldLineup([], day, '2026-12-21')).toBeNull();
  });
});

describe('the page before a workout', () => {
  it('opens on the first movement that is not skipped, with the rest named after it', () => {
    const asPlanned = lineupSession(day, null, '2026-12-21');
    expect(asPlanned.current?.movement.name).toBe('Bench Press');
    expect(asPlanned.current?.movement.sets).toHaveLength(4);
    expect(restOfDay(asPlanned)).toEqual({ then: ['Barbell Row', 'Lateral Raise'], skipped: [] });

    const skipped = lineupSession(day, keep(withSkip(dayItems(day), 'bench', true)), '2026-12-21');
    expect(skipped.current?.movement.name).toBe('Barbell Row');
    expect(restOfDay(skipped)).toEqual({ then: ['Lateral Raise'], skipped: ['Bench Press'] });
  });

  it('names a movement the program day does not carry', () => {
    const cable = exercise('cable', 'Seated Cable Row');
    const lineup = keep(withSwap(dayItems(day), day, 'bench', cable), { exercises: [cable] });
    expect(lineupSession(day, lineup, '2026-12-21').current?.movement.name).toBe('Seated Cable Row');
  });

  it('has nothing first when every movement is skipped', () => {
    const none = dayItems(day).reduce((items, item) => withSkip(items, item.exercise_id, true), dayItems(day));
    expect(lineupSession(day, keep(none), '2026-12-21').current).toBeNull();
  });

  it('keeps equipment in the sentence when the shortened names would collide', () => {
    const variations = upper([planned('bench', 'Bench', 0), planned('a', 'Row (Cable)', 1), planned('b', 'Row (Machine)', 2)]);
    expect(restOfDay(lineupSession(variations, null, '2026-12-21')).then).toEqual(['Row (Cable)', 'Row (Machine)']);
  });

  it('joins names as a sentence', () => {
    const join = (names: string[]) => names.map((name, index) => joiner(index, names.length) + name).join('');
    expect(join(['Row'])).toBe('Row');
    expect(join(['Row', 'Raise'])).toBe('Row and Raise');
    expect(join(['Row', 'Raise', 'Curl'])).toBe('Row, Raise and Curl');
  });
});
