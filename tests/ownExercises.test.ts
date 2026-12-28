import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; changes: Record<string, unknown>; id: unknown }>,
  answer: { data: null, error: null } as { data: unknown; error: { code?: string; message: string } | null },
  library: [] as unknown[],
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      select: () => ({ order: async () => ({ data: api.library, error: null }) }),
      update: (changes: Record<string, unknown>) => ({
        eq: (_column: string, id: unknown) => ({
          select: () => ({ maybeSingle: async () => { api.calls.push({ table, changes, id }); return api.answer; } }),
        }),
      }),
    }),
  },
}));

import { suggestAdds } from '@/lib/addSuggestions';
import { getExerciseLibrary, invalidateExerciseLibrary, onExerciseLibraryEdit, peekExerciseLibrary, replaceInExerciseLibrary } from '@/lib/exerciseLibrary';
import { savedMovementName } from '@/lib/exerciseNames';
import { offeredInPicker, pickerList, programCandidates } from '@/lib/exerciseSearch';
import { orderHistoryMovements } from '@/lib/historyMonth';
import {
  detailsOf, equipmentLabel, exerciseChanges, exerciseDetailLine, exerciseNameProblem, ownExercises, pastEffect, saveExerciseDetails, secondMuscles, setExerciseHidden, withMainMuscle,
} from '@/lib/ownExercises';
import { newDraftExercise, withExerciseRow, type DraftSplit } from '@/lib/splitDraft';
import { defaultBarFor, isBarbellMovement } from '@/lib/warmupPlates';
import { computeWeeklyVolume } from '@/lib/weeklyVolume';
import type { Exercise, WorkoutDayPlan, WorkoutSet } from '@/types';
import { seededLibrary } from './helpers/seededLibrary';

const own = (id: string, name: string, more: Partial<Exercise> = {}): Exercise => ({
  id, name, user_id: 'owner', muscle_group: 'quads', muscle_group_secondary: null, equipment: null, is_compound: false, retired_at: null, ...more,
});
const squat = own('squat', 'Pendulum Squat Machine');
const hidden = own('old', 'Cable Kick', { retired_at: '2026-12-01T00:00:00Z' });
const shared = seededLibrary();
const library = [...shared, squat, hidden];

beforeEach(() => {
  api.calls.length = 0;
  api.answer = { data: null, error: null };
  api.library = library;
  invalidateExerciseLibrary();
});

describe('what can be changed on an exercise of one’s own', () => {
  it('lists the person’s own only, the hidden ones apart', () => {
    expect(ownExercises(library)).toEqual({ current: [squat], hidden: [hidden] });
    expect(ownExercises(shared)).toEqual({ current: [], hidden: [] });
  });

  it('never offers a second muscle the main one already counts', () => {
    expect(secondMuscles('shoulders')).not.toContain('front_delts');
    expect(secondMuscles('quads')).not.toContain('quads');
    expect(secondMuscles('quads')).toContain('glutes');
    const details = { ...detailsOf(squat), muscle_group_secondary: 'glutes' as const };
    expect(withMainMuscle(details, 'glutes')).toMatchObject({ muscle_group: 'glutes', muscle_group_secondary: null });
    expect(withMainMuscle(details, 'hamstrings')).toMatchObject({ muscle_group: 'hamstrings', muscle_group_secondary: 'glutes' });
  });

  it('saves only what changed', () => {
    expect(exerciseChanges(squat, detailsOf(squat))).toEqual({});
    expect(exerciseChanges(squat, { ...detailsOf(squat), name: '  Pendulum   Squat Machine ' })).toEqual({});
    expect(exerciseChanges(squat, { ...detailsOf(squat), name: ' Pendulum  V2 ', equipment: 'machine' })).toEqual({ name: 'Pendulum V2', equipment: 'machine' });
    // Other spellings of the library's words are the same equipment, not a change.
    const old = own('x', 'X', { equipment: 'Dumbbell' });
    expect(exerciseChanges(old, detailsOf(old))).toEqual({});
  });

  it('says where a muscle change reaches, and that logged sets stay', () => {
    expect(pastEffect({ muscle_group: 'glutes' })).toContain('counted again');
    expect(pastEffect({ muscle_group_secondary: null })).toContain('logged sets stay');
    expect(pastEffect({ name: 'New' })).not.toContain('counted again');
  });

  it('describes one in a line', () => {
    expect(exerciseDetailLine(squat)).toBe('Quadriceps');
    expect(exerciseDetailLine({ ...squat, muscle_group_secondary: 'glutes', equipment: 'smith machine' })).toBe('Quadriceps · Also glutes · Smith machine');
    expect(equipmentLabel('dumbbell')).toBe('Dumbbells');
    expect(equipmentLabel('sled')).toBe('sled');
    expect(equipmentLabel(' ')).toBeNull();
  });

  it('uses the words the rest of the app reads equipment by', () => {
    const bar = { ...squat, equipment: 'barbell' };
    expect(isBarbellMovement(bar)).toBe(true);
    expect(defaultBarFor(bar)).toBe(defaultBarFor(shared.find((row) => row.name === 'Barbell Back Squat')!));
    const known = new Set(shared.map((row) => equipmentLabel(row.equipment)));
    for (const label of known) expect(['Barbell', 'Dumbbells', 'Cable', 'Machine', 'Smith machine', 'Kettlebell', 'Bodyweight']).toContain(label);
  });
});

describe('a new name', () => {
  const problem = (name: string) => exerciseNameProblem(squat, name, library);

  it('is needed, and cannot be one already in use', () => {
    expect(problem('  ')).toBe('Give the exercise a name.');
    expect(problem('…')).toBe('Give the exercise a name.');
    expect(problem('leg press')).toBe('“Leg Press” is already in the list. Choose another name.');
    // Under the name on screen as well as the stored one.
    expect(problem('Standing Machine Calf Raise')).toContain('already in the list');
    expect(problem('Calf Raise')).toContain('already in the list');
    expect(problem('cable-kick')).toBe('You already have “Cable Kick”, hidden. Show that one again, or choose another name.');
    expect(exerciseNameProblem(hidden, 'Pendulum squat machine', library)).toBe('You already have “Pendulum Squat Machine”. Choose another name.');
  });

  it('may stay, or change only its capitals, even beside a shared namesake', () => {
    expect(problem('Pendulum squat machine')).toBeNull();
    expect(problem('Pendulum Squat V2')).toBeNull();
    const twin = own('twin', 'Leg Press');
    expect(exerciseNameProblem(twin, 'Leg Press', [...library, twin])).toBeNull();
    expect(exerciseNameProblem(twin, 'Leg press', [...library, twin])).toBeNull();
  });
});

describe('saving', () => {
  it('sends the change for that row and answers with it as saved', async () => {
    api.answer = { data: { ...squat, name: 'V2' }, error: null };
    await expect(saveExerciseDetails('squat', { name: 'V2' })).resolves.toMatchObject({ id: 'squat', name: 'V2' });
    expect(api.calls).toEqual([{ table: 'exercises', changes: { name: 'V2' }, id: 'squat' }]);
  });

  it('hides with a date and shows again without one, touching nothing else', async () => {
    api.answer = { data: squat, error: null };
    await setExerciseHidden('squat', true);
    await setExerciseHidden('squat', false);
    expect(api.calls.map((call) => Object.keys(call.changes))).toEqual([['retired_at'], ['retired_at']]);
    expect(Number.isNaN(Date.parse(String(api.calls[0].changes.retired_at)))).toBe(false);
    expect(api.calls[1].changes.retired_at).toBeNull();
  });

  it('never reports a save the database refused, as it does before the permission is there', async () => {
    // Without the permission the update matches no row and is no error.
    await expect(saveExerciseDetails('squat', { name: 'V2' })).rejects.toThrow('can’t be changed right now');
    api.answer = { data: null, error: { code: '42501', message: 'permission denied' } };
    await expect(setExerciseHidden('squat', true)).rejects.toThrow('can’t be changed right now');
    api.answer = { data: null, error: { code: '23505', message: 'duplicate key' } };
    await expect(saveExerciseDetails('squat', { name: 'V2' })).rejects.toThrow('already have an exercise with that name');
    api.answer = { data: null, error: { message: 'Failed to fetch' } };
    await expect(saveExerciseDetails('squat', { name: 'V2' })).rejects.toThrow('Check your connection');
  });
});

describe('an edit on the screens already open', () => {
  it('replaces the row in the kept library, tells the lists, and outlives a read that began before it', async () => {
    await getExerciseLibrary();
    const heard = vi.fn();
    const stop = onExerciseLibraryEdit(heard);
    const before = getExerciseLibrary({ force: true });
    replaceInExerciseLibrary({ ...squat, name: 'V2' });
    await before;
    expect(heard).toHaveBeenCalledOnce();
    expect(peekExerciseLibrary()?.find((row) => row.id === 'squat')?.name).toBe('V2');
    expect(peekExerciseLibrary()).toHaveLength(library.length);
    // A saved plan or quick start that only kept the old name says the new one.
    expect(savedMovementName({ exercise_id: 'squat', exercise_name: 'Pendulum Squat Machine' })).toBe('V2');
    stop();
    replaceInExerciseLibrary(squat);
    expect(heard).toHaveBeenCalledOnce();
  });

  it('renews the row in a program and leaves its targets, its order and other programs alone', () => {
    const entry = { ...newDraftExercise(squat, 0), target_sets: 5, notes: 'Slow' };
    const program: DraftSplit = { id: 'p', name: 'Plan', description: null, days_per_week: 2, days: [
      { id: 'a', day_name: 'Legs', day_order: 0, exercises: [entry, newDraftExercise(shared[0], 1)] },
      { id: 'b', day_name: 'Upper', day_order: 1, exercises: [newDraftExercise(shared[1], 0)] },
    ] };
    const row = { ...squat, name: 'V2', muscle_group: 'glutes' as const };
    const renewed = withExerciseRow(program, row);
    expect(renewed.days[0].exercises[0]).toEqual({ ...entry, exercise: row });
    expect(renewed.days[0].exercises[1]).toBe(program.days[0].exercises[1]);
    expect(renewed.days[1]).toBe(program.days[1]);
    expect(withExerciseRow(program, hidden)).toBe(program);
  });
});

describe('a hidden exercise', () => {
  it('leaves the lists, suggestions and new programs, and is still found by its whole name', () => {
    expect(offeredInPicker(hidden, '')).toBe(false);
    expect(offeredInPicker(hidden, 'cable ki')).toBe(false);
    expect(pickerList(library, { duplicates: new Set() }).gym).not.toContain(hidden);
    expect(pickerList(library, { query: 'cable kick', duplicates: new Set() }).gym).toContain(hidden);
    expect(programCandidates([hidden, squat])).toEqual([squat]);
    const offered = suggestAdds({ library: [hidden], session: [], flexible: true, elsewhere: new Map(), planned: null, programExerciseIds: new Set(['old']) });
    expect(offered).toEqual([]);
  });

  it('keeps its name and its sets in past workouts and weekly counts', () => {
    const set = { id: 's', workout_id: 'w', exercise_id: 'old', set_number: 1, weight: 20, reps: 12, completed: true, exercise: hidden } as unknown as WorkoutSet;
    const plan = { id: 'p', workout_id: 'w', day_label: null, items: [{ exercise_id: 'old', exercise_name: 'Cable Kick', order: 0, target_sets: 1 }] } as unknown as WorkoutDayPlan;
    expect(orderHistoryMovements([set], plan)).toMatchObject([{ exerciseId: 'old', name: 'Cable Kick' }]);
    expect(computeWeeklyVolume([{ sets: [{ completed: true, exercise: hidden }] }])).toMatchObject([{ muscle_group: 'quads', weekly_sets: 1 }]);
  });
});

describe('the permission in the database', () => {
  const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
  const squash = (text: string) => text.replace(/public\./g, '').replace(/\s+/g, ' ');
  const migration = squash(read('supabase/migrations/20261227120000_edit_own_exercises.sql'));
  const schema = squash(read('supabase/schema.sql'));

  // Who may do what is exercised in tests/sql/ownExercises.mjs.
  it('is the same in the reference schema, for the columns the app saves and no delete', () => {
    const policy = migration.match(/CREATE POLICY "Users can update own exercises"[^;]*;/)![0];
    const grant = migration.match(/GRANT UPDATE \([^)]*\)[^;]*;/)![0];
    expect(schema).toContain(policy);
    expect(schema).toContain(grant);
    expect(grant.match(/\(([^)]*)\)/)![1].split(', ').sort()).toEqual([...Object.keys(detailsOf(squat)), 'retired_at'].sort());
    expect(migration).not.toMatch(/FOR (DELETE|ALL)|GRANT DELETE/);
  });
});
