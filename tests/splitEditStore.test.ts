import { beforeEach, describe, expect, it, vi } from 'vitest';

import { serializeSetRangeNotes } from '@/lib/setRangeNotes';
import type { Exercise, Split, SplitExercise } from '@/types';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import { useSplitEditStore } from '@/stores/splitEditStore';

function exercise(id: string): Exercise {
  return { id, name: id, muscle_group: 'chest', muscle_group_secondary: null, equipment: null, is_compound: false };
}

function row(id: string, dayId: string, order: number, overrides: Partial<SplitExercise> = {}): SplitExercise {
  return {
    id,
    split_day_id: dayId,
    exercise_id: `ex-${id}`,
    exercise: exercise(`ex-${id}`),
    target_sets: 3,
    target_reps_min: 8,
    target_reps_max: 12,
    exercise_order: order,
    notes: serializeSetRangeNotes(null, 2, 3, 4),
    superset_group_id: null,
    ...overrides,
  };
}

const split: Split = {
  id: 'split-1',
  user_id: 'user-1',
  name: 'Upper / Lower',
  description: 'Four days',
  days_per_week: 2,
  is_active: true,
  days: [
    {
      id: 'day-1',
      split_id: 'split-1',
      day_name: 'Upper',
      day_order: 0,
      exercises: [
        row('a', 'day-1', 0),
        row('b', 'day-1', 1, { superset_group_id: 'group-1' }),
        row('c', 'day-1', 2, { superset_group_id: 'group-1', target_reps_min: 6 }),
      ],
    },
    {
      id: 'day-2',
      split_id: 'split-1',
      day_name: 'Lower',
      day_order: 1,
      exercises: [row('d', 'day-2', 0)],
    },
  ],
};

const store = () => useSplitEditStore.getState();
const draftExercise = (dayId: string, exerciseId: string) =>
  store().draft!.days.find((day) => day.id === dayId)!.exercises.find((ex) => ex.id === exerciseId)!;

beforeEach(() => {
  store().cancelEdit();
  store().startEdit(split);
});

describe('splitEditStore.updateExerciseTargets', () => {
  it('leaves the draft untouched and clean when every value is unchanged', () => {
    const before = store().draft;
    const current = draftExercise('day-1', 'a');

    store().updateExerciseTargets('day-1', 'a', { target_sets_min: current.target_sets_min });
    store().updateExerciseTargets('day-1', 'a', { target_sets: current.target_sets });
    store().updateExerciseTargets('day-1', 'a', { target_sets_max: current.target_sets_max });
    store().updateExerciseTargets('day-1', 'a', { target_reps_min: current.target_reps_min });
    store().updateExerciseTargets('day-1', 'a', { target_reps_max: current.target_reps_max });
    store().updateExerciseTargets('day-1', 'b', {
      target_sets_min: draftExercise('day-1', 'b').target_sets_min,
      target_sets: draftExercise('day-1', 'b').target_sets,
      target_sets_max: draftExercise('day-1', 'b').target_sets_max,
    });

    expect(store().draft).toBe(before);
    expect(store().isDirty).toBe(false);
  });

  it('syncs a superset partner when sets change and marks the draft dirty', () => {
    store().updateExerciseTargets('day-1', 'b', { target_sets_min: 3, target_sets: 4, target_sets_max: 5 });

    expect(draftExercise('day-1', 'b')).toMatchObject({ target_sets_min: 3, target_sets: 4, target_sets_max: 5 });
    expect(draftExercise('day-1', 'c')).toMatchObject({ target_sets_min: 3, target_sets: 4, target_sets_max: 5 });
    expect(store().isDirty).toBe(true);
  });

  it('keeps a superset partner unchanged when only reps change', () => {
    const partnerBefore = draftExercise('day-1', 'c');

    store().updateExerciseTargets('day-1', 'b', { target_reps_min: 10 });

    expect(draftExercise('day-1', 'b').target_reps_min).toBe(10);
    expect(draftExercise('day-1', 'c')).toBe(partnerBefore);
    expect(store().isDirty).toBe(true);
  });

  it('still normalizes an out-of-order set range', () => {
    store().updateExerciseTargets('day-1', 'a', { target_sets_min: 6, target_sets: 1, target_sets_max: 4 });

    expect(draftExercise('day-1', 'a')).toMatchObject({ target_sets_min: 4, target_sets: 4, target_sets_max: 6 });
  });
});

// The editor memoizes DayCard and ExerciseRow on these identities.
describe('splitEditStore keeps untouched objects for memoized editor rows', () => {
  it('keeps the days array when renaming the program or editing its description', () => {
    const days = store().draft!.days;

    store().renameSplit('Renamed');
    expect(store().draft!.days).toBe(days);

    store().updateDescription('New description');
    expect(store().draft!.days).toBe(days);
  });

  it('replaces only the renamed day', () => {
    const [upper, lower] = store().draft!.days;

    store().renameDay('day-1', 'Upper A');

    const [nextUpper, nextLower] = store().draft!.days;
    expect(nextUpper).not.toBe(upper);
    expect(nextUpper.day_name).toBe('Upper A');
    expect(nextLower).toBe(lower);
  });

  it('replaces only the edited exercise row when targets change', () => {
    const [a, b, c] = store().draft!.days[0].exercises;
    const lower = store().draft!.days[1];

    store().updateExerciseTargets('day-1', 'a', { target_reps_max: 15 });

    const [nextA, nextB, nextC] = store().draft!.days[0].exercises;
    expect(nextA).not.toBe(a);
    expect(nextB).toBe(b);
    expect(nextC).toBe(c);
    expect(store().draft!.days[1]).toBe(lower);
  });
});

describe('splitEditStore.reorderExercise keeps supersets together', () => {
  const order = () => store().draft!.days[0].exercises.map((ex) => `${ex.id}${ex.exercise_order}`);

  it('steps a single exercise over a whole superset pair', () => {
    store().reorderExercise('day-1', 'a', 1);
    expect(order()).toEqual(['b0', 'c1', 'a2']);
  });

  it('moves a superset pair as one block from either member', () => {
    store().reorderExercise('day-1', 'c', -1);
    expect(order()).toEqual(['b0', 'c1', 'a2']);

    store().reorderExercise('day-1', 'b', 1);
    expect(order()).toEqual(['a0', 'b1', 'c2']);
  });

  it('leaves the day alone at either end', () => {
    const day = store().draft!.days[0];
    store().reorderExercise('day-1', 'a', -1);
    store().reorderExercise('day-1', 'c', 1);
    expect(store().draft!.days[0]).toBe(day);
  });
});

describe('splitEditStore removal undo', () => {
  it('unlinks both movements without removing or moving either one', () => {
    store().clearExerciseSuperset('day-1', 'c');
    expect(store().draft!.days[0].exercises.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(draftExercise('day-1', 'b').superset_group_id).toBeNull();
    expect(draftExercise('day-1', 'c').superset_group_id).toBeNull();
    expect(store().isDirty).toBe(true);
  });

  it('restores a removed exercise with its superset partner relinked', () => {
    const before = store().draft;
    store().removeExercise('day-1', 'b');

    expect(store().undo?.label).toBe('Removed ex-b');
    expect(draftExercise('day-1', 'c').exercise_order).toBe(1);
    expect(draftExercise('day-1', 'c').superset_group_id).toBeNull();

    store().undoRemoval();
    expect(store().draft).toBe(before);
    expect(store().undo).toBeNull();
    expect(store().isDirty).toBe(true);
  });

  it('restores a removed day', () => {
    store().removeDay('day-2');
    expect(store().draft!.days).toHaveLength(1);
    expect(store().undo?.label).toBe('Removed Lower');

    store().undoRemoval();
    expect(store().draft!.days.map((day) => day.id)).toEqual(['day-1', 'day-2']);
  });

  it('drops the undo once another edit is made', () => {
    store().removeExercise('day-1', 'a');
    store().renameDay('day-2', 'Legs');
    expect(store().undo).toBeNull();
  });
});

describe('splitEditStore drag reorder keeps supersets together', () => {
  const order = () => store().draft!.days[0].exercises.map((ex) => `${ex.id}${ex.exercise_order}`);

  it('drops a single exercise past a whole superset pair', () => {
    store().moveExerciseTo('day-1', 'a', 'c');
    expect(order()).toEqual(['b0', 'c1', 'a2']);
  });

  it('carries both superset members when either one is dragged', () => {
    store().moveExerciseTo('day-1', 'c', 'a');
    expect(order()).toEqual(['b0', 'c1', 'a2']);
    store().moveExerciseTo('day-1', 'b', 'a');
    expect(order()).toEqual(['a0', 'b1', 'c2']);
  });

  it('never lands inside a pair: dropping on a member uses the whole block', () => {
    store().addExercises('day-1', [exercise('ex-e')]);
    const added = store().draft!.days[0].exercises.at(-1)!.id;
    store().moveExerciseTo('day-1', added, 'c');
    const ids = store().draft!.days[0].exercises.map((ex) => ex.id);
    expect(ids).toEqual(['a', added, 'b', 'c']);
  });

  it('leaves the draft clean and untouched for a drop onto itself or its partner', () => {
    const before = store().draft;
    store().moveExerciseTo('day-1', 'b', 'c');
    store().moveExerciseTo('day-1', 'a', 'a');
    expect(store().draft).toBe(before);
    expect(store().isDirty).toBe(false);
  });

  it('keeps unmoved exercise objects for memoized rows', () => {
    store().addExercises('day-1', [exercise('ex-e')]);
    const [a, , , e] = store().draft!.days[0].exercises;
    const lower = store().draft!.days[1];
    store().moveExerciseTo('day-1', 'b', 'a');
    const next = store().draft!.days[0].exercises;
    expect(next.at(-1)).toBe(e);
    expect(next[2]).toMatchObject({ id: a.id, exercise_order: 2 });
    expect(store().draft!.days[1]).toBe(lower);
  });

  it('moves days by drag and renumbers them, keeping their exercises', () => {
    const lowerExercises = store().draft!.days[1].exercises;
    store().moveDay('day-2', 'day-1');
    expect(store().draft!.days.map((day) => [day.id, day.day_order])).toEqual([['day-2', 0], ['day-1', 1]]);
    expect(store().draft!.days[0].exercises).toBe(lowerExercises);
    store().reorderDays('day-2', 1);
    expect(store().draft!.days.map((day) => day.id)).toEqual(['day-1', 'day-2']);
  });
});

describe('splitEditStore.addExercises', () => {
  it('adds several picks in one edit, skipping ones already in the day', () => {
    const before = store().draft!.days[1];
    store().addExercises('day-1', [exercise('ex-x'), exercise('ex-a'), exercise('ex-y'), exercise('ex-x')]);
    const ids = store().draft!.days[0].exercises.map((ex) => ex.exercise_id);
    expect(ids).toEqual(['ex-a', 'ex-b', 'ex-c', 'ex-x', 'ex-y']);
    expect(store().draft!.days[0].exercises.slice(3).every((ex) => ex._isNew && ex.target_sets === 3)).toBe(true);
    expect(store().draft!.days[1]).toBe(before);
  });

  it('does not dirty the draft when every pick is already there', () => {
    store().addExercises('day-1', [exercise('ex-a')]);
    expect(store().isDirty).toBe(false);
  });
});
