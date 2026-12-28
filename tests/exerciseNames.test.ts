import { afterEach, describe, expect, it, vi } from 'vitest';

import { exerciseName, knownExerciseNames, learnExerciseNames, onExerciseNames, savedMovementName, shownName } from '@/lib/exerciseNames';
import { searchExercises } from '@/lib/exerciseSearch';
import { planExerciseSubstitution } from '@/lib/exerciseSubstitution';
import { startFromRelatives } from '@/lib/firstTimeTargets';
import { historyWorkoutTitle, orderHistoryMovements, type HistoryWorkout } from '@/lib/historyMonth';
import { buildLiftSummaries, findNewRecords, type AllMovementSetRow } from '@/lib/movementHistory';
import { daySummary, newDraftExercise, type DraftSplit } from '@/lib/splitDraft';
import { computeWeeklyVolume } from '@/lib/weeklyVolume';
import { buildAddedExercisePlanItems, buildAddedSupersetPlanItems, buildDayPlanItems } from '@/lib/workoutMutations';
import type { Exercise, FlexDayTemplate, SplitDay, WorkoutDayPlan, WorkoutSet } from '@/types';
import { bestsOf } from '../native/src/lib/historyShelves';
import { dayItems, withAdded, withSwap } from '../native/src/lib/lineupModel';
import { programStops, quickStartStops } from '../native/src/lib/programDays';
import { buildSessionModel } from '../native/src/lib/sessionModel';
import { sampleSession } from './helpers/sampleSession';
import { seededLibrary } from './helpers/seededLibrary';

// A movement is called the same thing in the picker, the workout, the program
// and History (src/lib/exerciseNames.ts). What is stored never changes.

const library = seededLibrary();
const named = (name: string): Exercise => {
  const found = library.find((exercise) => exercise.name === name);
  if (!found) throw new Error(`${name} is not in the seeded library`);
  return found;
};
const calf = named('Calf Raise');
const raise = named('Lateral Raise');
const thrust = named('Hip Thrust');

const RENAMED = {
  'Pec Deck / Machine Fly': 'Pec Deck',
  'One-Arm Chest-Supported Machine Row': 'One-Arm Machine Row',
  'Lateral Raise': 'Dumbbell Lateral Raise',
  'Front Raise': 'Dumbbell Front Raise',
  'Rear Delt Fly': 'Dumbbell Rear Delt Fly',
  'Preacher Curl': 'Barbell Preacher Curl',
  'Tricep Pushdown': 'Straight-Bar Triceps Pushdown',
  'Rope Pushdown': 'Rope Triceps Pushdown',
  'Tricep Kickback': 'Dumbbell Triceps Kickback',
  'Overhead Tricep Extension': 'Overhead Dumbbell Triceps Extension',
  'Cable Overhead Tricep Extension': 'Overhead Cable Triceps Extension',
  'Skull Crushers': 'Barbell Skull Crushers',
  'Hip Thrust': 'Barbell Hip Thrust',
  'Calf Raise': 'Standing Machine Calf Raise',
  'Standing Calf Raise': 'Standing Dumbbell Calf Raise',
};

const loggedSet = (exercise: Exercise, more: Partial<WorkoutSet> = {}): WorkoutSet => ({
  id: `${exercise.id}-1`, workout_id: 'w1', exercise_id: exercise.id, set_number: 1, weight: 100, reps: 8, rpe: null,
  completed: true, completed_at: '2026-12-20T18:00:00.000Z', exercise, ...more,
}) as WorkoutSet;

/** What nobody should read any more, wherever the movement turns up. */
const oldNames = new RegExp(`"(?:${Object.keys(RENAMED).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})"`);

afterEach(() => vi.restoreAllMocks());

describe('the fifteen clearer names', () => {
  it('are the only shared movements shown under another name than the stored one, each still unique', () => {
    const changed = library.filter((exercise) => exerciseName(exercise) !== exercise.name);
    expect(Object.fromEntries(changed.map((exercise) => [exercise.name, exerciseName(exercise)]))).toEqual(RENAMED);
    expect(new Set(library.map((exercise) => exerciseName(exercise).toLowerCase())).size).toBe(library.length);
  });

  it('leave alone a person’s own movement, one whose owner is unknown, and other equipment', () => {
    expect(exerciseName({ ...calf, user_id: 'owner' })).toBe('Calf Raise');
    expect(exerciseName({ name: 'Calf Raise', equipment: 'machine' })).toBe('Calf Raise');
    expect(exerciseName({ ...calf, equipment: 'bodyweight' })).toBe('Calf Raise');
    expect(exerciseName({ ...calf, equipment: null })).toBe('Calf Raise');
    // The library writes this equipment two ways.
    expect(exerciseName({ ...raise, equipment: 'Dumbbell' })).toBe('Dumbbell Lateral Raise');
  });

  it('say nothing for a row that is missing or has no name', () => {
    expect(shownName(null)).toBeNull();
    expect(shownName({ name: '  ' })).toBeNull();
    expect(shownName({ ...calf, name: ' Calf Raise ' })).toBe('Standing Machine Calf Raise');
  });
});

describe('a movement in a saved plan', () => {
  it('goes by its saved name until the library is read, then by its row', () => {
    const saved = { exercise_id: 'saved-calf', exercise_name: 'Calf Raise' };
    expect(savedMovementName(saved)).toBe('Calf Raise');
    const heard = vi.fn();
    const stop = onExerciseNames(heard);
    learnExerciseNames([{ ...calf, id: 'saved-calf' }]);
    expect(heard).toHaveBeenCalledOnce();
    expect(savedMovementName(saved)).toBe('Standing Machine Calf Raise');
    // The same library again is not news, and one that has lost the row takes nothing back.
    const names = knownExerciseNames();
    learnExerciseNames([{ ...calf, id: 'saved-calf' }]);
    learnExerciseNames([]);
    expect(knownExerciseNames()).toBe(names);
    expect(heard).toHaveBeenCalledOnce();
    stop();
    learnExerciseNames([{ ...raise, id: 'another' }]);
    expect(heard).toHaveBeenCalledOnce();
  });

  it('has no name when none was saved', () => {
    expect(savedMovementName({ exercise_id: 'nowhere', exercise_name: ' ' })).toBeNull();
    expect(savedMovementName({ exercise_id: 'nowhere' })).toBeNull();
  });
});

describe('the same name after it is picked', () => {
  const source = { id: 'day-calf', split_day_id: 'day', exercise_id: calf.id, target_sets: 3, target_reps_min: 8, target_reps_max: 12, notes: null, exercise_order: 0, superset_group_id: null, exercise: calf };
  const day = { id: 'day', split_id: 's', day_name: 'Legs', day_of_week: 1, day_order: 0, exercises: [source] } as unknown as SplitDay;

  it('in the live workout, with a swap named by the program’s own row', () => {
    const { split, set, workout } = sampleSession([calf, raise], { date: '2026-12-21', start: '10:00', name: 'Plan', days: 1, reps: [8, 10] });
    const sets = [set(calf, 1, 80, 10, false), set(raise, 1, 10, 12, false)];
    const model = buildSessionModel(workout(sets), { split }, null);
    expect(model?.movements.map((movement) => movement.name)).toEqual(['Standing Machine Calf Raise', 'Dumbbell Lateral Raise']);

    const items = [{ exercise_id: thrust.id, exercise_name: 'Hip Thrust', order: 0, target_sets: 3, substitutes_for: { exercise_id: calf.id, exercise_name: 'Calf Raise' } }];
    const plan = { id: 'p', workout_id: 'workout-1', day_label: null, items } as unknown as WorkoutDayPlan;
    const swapped = buildSessionModel(workout([set(thrust, 1, 100, 8, false)]), { split, plan }, null);
    expect(swapped?.movements.find((entry) => entry.exerciseId === thrust.id)).toMatchObject({
      name: 'Barbell Hip Thrust', substitutesFor: { exercise_id: calf.id, exercise_name: 'Standing Machine Calf Raise' },
    });
  });

  it('in a day changed before it starts, saving the same ids', () => {
    const items = dayItems(day);
    expect(items.map((item) => item.exercise_name)).toEqual(['Standing Machine Calf Raise']);
    const added = withAdded(items, raise);
    expect(added.map((item) => [item.exercise_id, item.exercise_name])).toEqual([[calf.id, 'Standing Machine Calf Raise'], [raise.id, 'Dumbbell Lateral Raise']]);
    const swapped = withSwap(items, day, calf.id, thrust);
    expect(swapped[0]).toMatchObject({ exercise_id: thrust.id, exercise_name: 'Barbell Hip Thrust', substitutes_for: { exercise_id: calf.id } });
  });

  it('in the plan a workout keeps, saving the same ids', () => {
    const items = buildDayPlanItems([source], [{ exercise_id: raise.id, exercise: raise }]);
    expect(items.map((item) => [item.exercise_id, item.exercise_name])).toEqual([[calf.id, 'Standing Machine Calf Raise'], [raise.id, 'Dumbbell Lateral Raise']]);
    const more = buildAddedExercisePlanItems(items, thrust, 3);
    expect(JSON.stringify(more)).not.toMatch(oldNames);
    expect(JSON.stringify(buildAddedSupersetPlanItems(items, calf.id, thrust, 3))).not.toMatch(oldNames);
    const swap = planExerciseSubstitution({
      items, sets: [loggedSet(calf, { completed: false })], sourceId: calf.id, sourceName: exerciseName(calf), replacement: thrust, splitSession: true,
    });
    expect(swap.items.find((item) => item.exercise_id === thrust.id)?.exercise_name).toBe('Barbell Hip Thrust');
    expect(JSON.stringify(swap.items)).not.toMatch(oldNames);
  });

  it('in the program and quick starts', () => {
    const rows = [newDraftExercise(calf, 0), newDraftExercise(raise, 1)];
    rows.forEach((row) => { row.superset_group_id = 'pair'; });
    const program: DraftSplit = { id: 'p', name: 'Plan', description: null, days_per_week: 1, days: [{ id: 'd', day_name: 'Legs', day_order: 0, exercises: rows }] };
    expect(daySummary(program.days[0])).toBe('Standing Machine Calf Raise · Dumbbell Lateral Raise');
    const [stop] = programStops(program);
    expect(stop.rows.map((row) => [row.name, row.partner])).toEqual([
      ['Standing Machine Calf Raise', 'Dumbbell Lateral Raise'],
      ['Dumbbell Lateral Raise', 'Standing Machine Calf Raise'],
    ]);

    // An old quick start holds the old names: the library puts them right.
    const template = { id: 'q', user_id: 'u', label: 'Hotel', items: [
      { exercise_id: 'old-calf', exercise_name: 'Calf Raise', order: 0, target_sets: 3, superset_group_id: 'g' },
      { exercise_id: 'old-raise', exercise_name: 'Lateral Raise', order: 1, target_sets: 3, superset_group_id: 'g' },
      { exercise_id: 'old-gone', exercise_name: 'Sled Push', order: 2, target_sets: 3 },
    ] } as unknown as FlexDayTemplate;
    const names = new Map([['old-calf', exerciseName(calf)], ['old-raise', exerciseName(raise)]]);
    expect(quickStartStops([template], new Map())[0].rows.map((row) => row.name)).toEqual(['Calf Raise', 'Lateral Raise', 'Sled Push']);
    const shown = quickStartStops([template], names)[0].rows;
    expect(shown.map((row) => row.name)).toEqual(['Standing Machine Calf Raise', 'Dumbbell Lateral Raise', 'Sled Push']);
    expect(shown[0].partner).toBe('Dumbbell Lateral Raise');
  });

  it('in History, also for a workout saved under the old names', () => {
    const plan = { id: 'p', workout_id: 'w1', day_label: null, items: [
      { exercise_id: calf.id, exercise_name: 'Calf Raise', order: 0, target_sets: 3, superset_group_id: 'g' },
      { exercise_id: raise.id, exercise_name: 'Lateral Raise', order: 1, target_sets: 3, superset_group_id: 'g' },
    ] } as unknown as WorkoutDayPlan;
    const sets = [loggedSet(calf), loggedSet(raise)];
    const movements = orderHistoryMovements(sets, plan);
    expect(movements.map((movement) => [movement.exerciseId, movement.name, movement.partnerName])).toEqual([
      [calf.id, 'Standing Machine Calf Raise', 'Dumbbell Lateral Raise'],
      [raise.id, 'Dumbbell Lateral Raise', 'Standing Machine Calf Raise'],
    ]);
    const swap = { ...plan, items: [{ exercise_id: raise.id, exercise_name: 'Lateral Raise', order: 0, substitutes_for: { exercise_id: 'long-gone', exercise_name: 'Sled Push' } }] } as unknown as WorkoutDayPlan;
    expect(orderHistoryMovements([loggedSet(raise)], swap)[0].substitutesFor).toMatchObject({ exercise_id: 'long-gone', exercise_name: 'Sled Push' });
    expect(historyWorkoutTitle({ id: 'w1', date: '2026-12-20', sets: [loggedSet(calf)] } as unknown as HistoryWorkout)).toBe('Standing Machine Calf Raise');
    const before = { weight: 50, reps: 8, day: '2026-12-01', workoutId: 'w0' };
    const records = findNewRecords([loggedSet(raise)], { [raise.id]: { estMax: { ...before, value: 60 }, heaviest: before, mostReps: null } });
    expect(records.map((record) => [record.exerciseId, record.name])).toEqual([[raise.id, 'Dumbbell Lateral Raise']]);
    expect(bestsOf(sets, records)[0].name).toBe('Dumbbell Lateral Raise');
  });

  it('in Lifts, where the old name, the new one and the nicknames all still find it', () => {
    const logged = (exercise: Exercise): AllMovementSetRow => ({
      exercise_id: exercise.id, set_number: 1, weight: 100, reps: 8, exercise,
      workout: { id: 'w1', date: '2026-12-20', created_at: null, completed: true },
    }) as unknown as AllMovementSetRow;
    const pushdown = named('Rope Pushdown');
    const lifts = buildLiftSummaries([logged(pushdown), logged(calf)]);
    const summary = lifts.find((lift) => lift.exerciseId === pushdown.id)!;
    expect(summary).toMatchObject({ name: 'Rope Triceps Pushdown', libraryName: 'Rope Pushdown' });
    for (const query of ['Rope Pushdown', 'Rope Triceps Pushdown', 'rope triceps extension', 'pressdown']) {
      expect(searchExercises(lifts, query)[0], query).toBe(summary);
    }
  });

  it('in this week’s muscles, with the counts as they were', () => {
    const sets = [{ completed: true, completed_at: '2026-12-20T18:00:00.000Z', exercise: raise }];
    const [volume] = computeWeeklyVolume([{ date: '2026-12-20', sets }]);
    expect(volume).toMatchObject({ muscle_group: 'side_delts', weekly_sets: 1 });
    expect(JSON.stringify(volume)).not.toMatch(oldNames);
  });

  it('in the line that says which movement a first weight came from', () => {
    const history = [{ workoutId: 'w1', date: '2026-12-10', sets: [{ weight: 100, reps: 10 }] }];
    expect(startFromRelatives({ range: { min: 8, max: 12 }, today: '2026-12-20', relatives: [{ exercise: thrust, history }] })).toMatchObject({ from: 'Barbell Hip Thrust' });
  });
});
