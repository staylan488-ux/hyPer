import { describe, expect, it } from 'vitest';

import { planExerciseSubstitution } from '@/lib/exerciseSubstitution';
import type { Exercise, FlexiblePlanItem, Split, SplitExercise, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

import { isLateNightTime, mealForTime, usesLiveClockForDay } from '../native/src/lib/meals';
import { afterLoggedSet, buildSessionModel, isLiveWorkout, movementLine, sessionModelCache, skippedLine, type Movement } from '../native/src/lib/sessionModel';

// The native app's live-workout model decides which set "Log set" saves to.

const exercise = (id: string, name: string): Exercise => ({
  id,
  name,
  muscle_group: 'chest',
  muscle_group_secondary: null,
  equipment: null,
  is_compound: true,
});

const bench = exercise('bench', 'Barbell Bench Press');
const row = exercise('row', 'Barbell Row');
const incline = exercise('incline', 'Incline Dumbbell Press');

const plan = (exerciseRow: Exercise, order: number): SplitExercise => ({
  id: `plan-${exerciseRow.id}`,
  split_day_id: 'day-1',
  exercise_id: exerciseRow.id,
  exercise: exerciseRow,
  target_sets: 3,
  target_reps_min: 8,
  target_reps_max: 10,
  exercise_order: order,
  notes: null,
});

const split: Split = {
  id: 'split-1',
  user_id: 'user-1',
  name: 'Upper / Lower',
  description: null,
  days_per_week: 4,
  is_active: true,
  days: [{ id: 'day-1', split_id: 'split-1', day_name: 'Upper A', day_order: 1, exercises: [plan(bench, 1), plan(row, 2), plan(incline, 3)] }],
};

const set = (exerciseRow: Exercise, setNumber: number, completed: boolean): WorkoutSet => ({
  id: `${exerciseRow.id}-${setNumber}`,
  workout_id: 'workout-1',
  exercise_id: exerciseRow.id,
  exercise: exerciseRow,
  set_number: setNumber,
  weight: 80,
  reps: 10,
  rpe: null,
  completed,
  completed_at: completed ? '2026-10-26T16:00:00.000Z' : null,
});

const workout = (sets: WorkoutSet[], overrides: Partial<Workout> = {}): Workout => ({
  id: 'workout-1',
  user_id: 'user-1',
  split_day_id: 'day-1',
  date: '2026-10-26',
  notes: null,
  completed: false,
  created_at: '2026-10-26T15:37:00.000Z',
  sets,
  ...overrides,
});

// Bench done; row and incline untouched. Listed out of program order on purpose.
const midSession = () =>
  workout([
    set(incline, 1, false),
    set(incline, 2, false),
    set(row, 2, false),
    set(row, 1, false),
    set(bench, 1, true),
    set(bench, 2, true),
    set(bench, 3, true),
    set(row, 3, false),
    set(incline, 3, false),
  ]);

describe('buildSessionModel', () => {
  it('orders movements by the program and points at the first unlogged set', () => {
    const model = buildSessionModel(midSession(), { split }, null);
    expect(model?.dayName).toBe('Upper A');
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench', 'row', 'incline']);
    expect(model?.sets.map((entry) => entry.id)).toEqual([
      'bench-1', 'bench-2', 'bench-3', 'row-1', 'row-2', 'row-3', 'incline-1', 'incline-2', 'incline-3',
    ]);
    expect(model?.doneCount).toBe(3);
    expect(model?.current?.set.id).toBe('row-1');
    expect(model?.current?.setNumber).toBe(1);
    expect(model?.current?.index).toBe(3);
  });

  it('logs the movement the person chose while it has sets left', () => {
    const model = buildSessionModel(midSession(), { split }, 'incline');
    expect(model?.current?.set.id).toBe('incline-1');
    expect(model?.current?.index).toBe(6);
  });

  it('falls back to the first unfinished movement when the chosen one is finished', () => {
    const model = buildSessionModel(midSession(), { split }, 'bench');
    expect(model?.current?.set.id).toBe('row-1');
  });

  it('picks the lowest unlogged set number when sets were logged out of order', () => {
    const model = buildSessionModel(workout([set(row, 1, false), set(row, 2, true), set(row, 3, false)]), { split }, null);
    expect(model?.current?.set.id).toBe('row-1');
    expect(model?.current?.setNumber).toBe(1);
  });

  it('has no current set once everything is logged, and no model for a finished workout', () => {
    const allDone = workout([set(bench, 1, true), set(row, 1, true)]);
    expect(buildSessionModel(allDone, { split }, null)?.current).toBeNull();
    expect(buildSessionModel({ ...allDone, completed: true }, { split }, null)).toBeNull();
    expect(buildSessionModel(null, { split }, null)).toBeNull();
  });

  it('keeps movements without a plan after planned ones, in the order they appear', () => {
    const curl = exercise('curl', 'Dumbbell Curl');
    const lateral = exercise('lateral', 'Lateral Raise');
    const model = buildSessionModel(
      workout([set(lateral, 1, false), set(row, 1, false), set(curl, 1, false)]),
      { split },
      null,
    );
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['row', 'lateral', 'curl']);
  });

  it('keeps the day of a session whose program is no longer the active one', () => {
    // Another program was set active (or created) during the session.
    const other: Split = { ...split, id: 'split-2', name: 'Full body', is_active: true, days: [{ ...split.days[0], id: 'day-9', day_name: 'Full A' }] };
    const model = buildSessionModel(midSession(), { split: other, splits: [other, { ...split, is_active: false }] }, null);
    expect(model?.dayName).toBe('Upper A');
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench', 'row', 'incline']);
    expect(model?.movements[1].plan).toMatchObject({ target_sets: 3, target_reps_min: 8, target_reps_max: 10 });
  });

  it('names an unplanned session "Workout"', () => {
    const model = buildSessionModel(workout([set(row, 1, false)], { split_day_id: null }), { split }, null);
    expect(model?.dayName).toBe('Workout');
  });
});

describe('sessionModelCache', () => {
  // Every screen showing the live workout reads the same store values, so
  // they share one build per change instead of each building its own.
  it('builds once for the same inputs and gives each screen the same model', () => {
    const shared = sessionModelCache();
    const live = midSession();
    const skips = {};
    const first = shared(live, { split, plan: null, skips }, null);
    expect(first).toEqual(buildSessionModel(live, { split, plan: null, skips }, null));
    expect(shared(live, { split, plan: null, skips }, null)).toBe(first);
  });

  it('builds again when the workout, the program, the plan, a skip or the chosen movement changes', () => {
    const shared = sessionModelCache();
    const live = midSession();
    const skips = {};
    const first = shared(live, { split, plan: null, skips }, null);

    const logged = { ...live, sets: live.sets.map((entry) => (entry.id === 'row-1' ? { ...entry, completed: true } : entry)) };
    const afterLog = shared(logged, { split, plan: null, skips }, null);
    expect(afterLog).not.toBe(first);
    expect(afterLog?.current?.set.id).toBe('row-2');

    const chosen = shared(logged, { split, plan: null, skips }, 'incline');
    expect(chosen?.current?.set.id).toBe('incline-1');

    const skipping = { row: true };
    expect(shared(logged, { split, plan: null, skips: skipping }, 'incline')?.movements.find((entry) => entry.exerciseId === 'row')?.skipped).toBe(true);
    expect(shared(logged, { split: { ...split }, plan: null, skips: skipping }, 'incline')).not.toBe(chosen);
  });

  it('has no model while no workout is live', () => {
    const shared = sessionModelCache();
    const finished = { ...midSession(), completed: true };
    expect(shared(null, { split }, null)).toBeNull();
    expect(shared(finished, { split }, null)).toBeNull();
    expect(isLiveWorkout(null)).toBe(false);
    expect(isLiveWorkout(finished)).toBe(false);
    expect(isLiveWorkout(midSession())).toBe(true);
  });
});

describe('a set already being worked on', () => {
  const sets = [set(bench, 1, false), set(bench, 2, false), set(row, 1, false)];
  const upNow = (rows: WorkoutSet[], held: string | null, focused: string | null = null) =>
    buildSessionModel(workout(rows), { split, held }, focused)?.current?.set.id;

  it('stays up when an earlier set turns out not to have saved, until it is logged itself', () => {
    expect(upNow(sets, null)).toBe('bench-1');
    expect(upNow(sets, 'bench-2')).toBe('bench-2');
    expect(upNow(sets, 'row-1', 'bench')).toBe('row-1');
    expect(upNow([sets[0], set(bench, 2, true), sets[2]], 'bench-2')).toBe('bench-1');
    expect(upNow(sets, 'not-in-this-workout')).toBe('bench-1');
  });

  it('gives way when its movement is skipped', () => {
    expect(buildSessionModel(workout(sets), { split, held: 'bench-2', skips: { bench: true } }, null)?.current?.set.id).toBe('row-1');
  });
});

describe('buildSessionModel with the session plan', () => {
  const pulldown = exercise('pulldown', 'Lat Pulldown');
  const item = (exerciseRow: Exercise, order: number, extra: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
    exercise_id: exerciseRow.id,
    exercise_name: exerciseRow.name,
    order,
    target_sets: 3,
    target_reps_min: 8,
    target_reps_max: 10,
    notes: null,
    hidden: false,
    ...extra,
  });
  const dayPlan = (items: FlexiblePlanItem[], overrides: Partial<WorkoutDayPlan> = {}): WorkoutDayPlan => ({
    id: 'plan-1',
    workout_id: 'workout-1',
    day_label: 'Upper A',
    items,
    ...overrides,
  });

  it('follows the session plan order', () => {
    const plan = dayPlan([item(incline, 0), item(bench, 1), item(row, 2)]);
    const model = buildSessionModel(midSession(), { split, plan }, null);
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['incline', 'bench', 'row']);
    expect(model?.current?.set.id).toBe('incline-1');
  });

  it('ignores a plan that belongs to another workout', () => {
    const plan = dayPlan([item(incline, 0), item(bench, 1), item(row, 2)], { workout_id: 'other' });
    const model = buildSessionModel(midSession(), { split, plan }, null);
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench', 'row', 'incline']);
  });

  it('keeps a swap in the slot it replaced, with the swap marker and a 1 to 10 set range', () => {
    const plan = dayPlan([
      item(bench, 0),
      item(pulldown, 1, {
        target_sets: 2,
        notes: '[set-range]{"min":1,"max":10}',
        substitutes_for: { exercise_id: 'row', exercise_name: 'Barbell Row', notes: null },
      }),
      item(incline, 2),
    ]);
    const swapped = workout([
      set(bench, 1, true),
      set(incline, 1, false),
      set(pulldown, 1, false),
      set(pulldown, 2, false),
    ]);
    const model = buildSessionModel(swapped, { split, plan }, null);
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench', 'pulldown', 'incline']);
    const replacement = model?.movements[1];
    expect(replacement?.substitutesFor?.exercise_name).toBe('Barbell Row');
    expect(replacement?.range).toMatchObject({ minSets: 1, maxSets: 10 });
    expect(replacement?.canAddSet).toBe(true);
    expect(replacement?.canRemoveSet).toBe(true);
    expect(model?.current?.set.id).toBe('pulldown-1');
  });

  it('changes the set count past a fixed program count, 1 to 12 sets, removing only unfinished sets', () => {
    const fixed = buildSessionModel(midSession(), { split }, null)?.movements.find((movement) => movement.exerciseId === 'row');
    expect(fixed?.range).toMatchObject({ minSets: 3, maxSets: 3 });
    expect(fixed?.canAddSet).toBe(true);
    expect(fixed?.canRemoveSet).toBe(true);

    const twelve = workout(Array.from({ length: 12 }, (_, index) => set(row, index + 1, false)));
    expect(buildSessionModel(twelve, { split }, null)?.movements[0].canAddSet).toBe(false);

    const one = workout([set(row, 1, false)]);
    expect(buildSessionModel(one, { split }, null)?.movements[0].canRemoveSet).toBe(false);

    const allLogged = workout([set(row, 1, true), set(row, 2, true), set(row, 3, true)]);
    expect(buildSessionModel(allLogged, { split }, null)?.movements[0].canRemoveSet).toBe(false);
  });

  it('reads each movement\'s saved note', () => {
    const noted = { ...midSession(), notes: JSON.stringify({ movementNotes: { row: 'Seat at 4' } }) };
    const model = buildSessionModel(noted, { split }, null);
    expect(model?.movements.find((movement) => movement.exerciseId === 'row')?.note).toBe('Seat at 4');
    expect(model?.movements.find((movement) => movement.exerciseId === 'bench')?.note).toBe('');
  });

  it('names a flexible session by its plan label', () => {
    const flexible = workout([set(row, 1, false)], { split_day_id: null });
    const model = buildSessionModel(flexible, { split, plan: dayPlan([item(row, 0)], { day_label: 'Push day' }) }, null);
    expect(model?.dayName).toBe('Push day');
  });
});

describe('buildSessionModel with supersets and flexible sessions', () => {
  const curl = exercise('curl', 'Dumbbell Curl');
  const item = (exerciseRow: Exercise, order: number, extra: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
    exercise_id: exerciseRow.id,
    exercise_name: exerciseRow.name,
    order,
    target_sets: 2,
    notes: null,
    hidden: false,
    ...extra,
  });
  const flexPlan = (items: FlexiblePlanItem[]): WorkoutDayPlan => ({ id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items });
  const paired = flexPlan([item(bench, 0, { superset_group_id: 'g1' }), item(row, 1, { superset_group_id: 'g1' }), item(curl, 2)]);
  const flexWorkout = (sets: WorkoutSet[]) => workout(sets, { split_day_id: null });

  it('shows the quick start cue without set metadata and lets a workout edit take priority', () => {
    const plan = flexPlan([item(row, 0, { notes: 'Seat at 4\n[set-range]{"min":1,"max":4}' })]);
    const current = flexWorkout([set(row, 1, false)]);
    expect(buildSessionModel(current, { split, plan }, null)?.current?.movement.note).toBe('Seat at 4');
    const edited = { ...current, notes: JSON.stringify({ movementNotes: { row: 'Seat at 6' } }) };
    expect(buildSessionModel(edited, { split, plan }, null)?.current?.movement.note).toBe('Seat at 6');
  });

  it('marks a flexible session and its superset pair', () => {
    const model = buildSessionModel(flexWorkout([set(bench, 1, false), set(row, 1, false), set(curl, 1, false)]), { split, plan: paired }, null);
    expect(model?.flexible).toBe(true);
    expect(model?.movements[0].superset).toEqual({ groupId: 'g1', role: 'A', partnerId: 'row', partnerName: 'Barbell Row' });
    expect(model?.movements[1].superset?.role).toBe('B');
    expect(model?.movements[2].superset).toBeNull();
    expect(buildSessionModel(midSession(), { split }, null)?.flexible).toBe(false);
  });

  it('goes A1, B1, A2 and rests only after B', () => {
    const sets = [set(bench, 1, true), set(bench, 2, false), set(row, 1, false), set(row, 2, false)];
    const model = buildSessionModel(flexWorkout(sets), { split, plan: paired }, null);
    // Without a choice, B1 is next: A2 waits for it.
    expect(model?.current?.set.id).toBe('row-1');
    expect(model?.current?.blocked).toBeNull();
    expect(afterLoggedSet(model!, set(bench, 1, true), sets)).toEqual({ nextExerciseId: 'row', rest: false });
    const afterB = [set(bench, 1, true), set(bench, 2, false), set(row, 1, true), set(row, 2, false)];
    expect(afterLoggedSet(model!, set(row, 1, true), afterB)).toEqual({ nextExerciseId: 'bench', rest: true });
  });

  it('explains why a chosen superset set has to wait', () => {
    const sets = [set(bench, 1, true), set(bench, 2, false), set(row, 1, false), set(row, 2, false)];
    const model = buildSessionModel(flexWorkout(sets), { split, plan: paired }, 'bench');
    expect(model?.current?.set.id).toBe('bench-2');
    expect(model?.current?.blocked).toBe('Complete B1 before starting A2.');
  });

  // Logs whatever is up next until nothing is, and lists the order; a blocked set stops it.
  const logThrough = (sets: WorkoutSet[], dayPlan: WorkoutDayPlan) => {
    const logged: string[] = [];
    let current = sets;
    for (let step = 0; step < 20; step += 1) {
      const next = buildSessionModel(flexWorkout(current), { split, plan: dayPlan }, null)?.current;
      if (!next) return logged;
      if (next.blocked) return [...logged, `blocked: ${next.blocked}`];
      logged.push(next.set.id);
      current = current.map((candidate) => (candidate.id === next.set.id ? { ...candidate, completed: true } : candidate));
    }
    return logged;
  };

  it('carries on through a pair after B is swapped part way through', () => {
    const pullup = exercise('pullup', 'Pull-Up');
    const pair = flexPlan([item(bench, 0, { superset_group_id: 'g1', target_sets: 3 }), item(row, 1, { superset_group_id: 'g1', target_sets: 3 })]);
    const before = [set(bench, 1, true), set(bench, 2, false), set(bench, 3, false), set(row, 1, true), set(row, 2, false), set(row, 3, false)];
    const swap = planExerciseSubstitution({ items: pair.items, sets: before, sourceId: 'row', replacement: pullup, splitSession: false });
    const after = [...before.filter((candidate) => candidate.exercise_id !== 'row' || candidate.completed), ...swap.setNumbers.map((n) => set(pullup, n, false))];
    expect(logThrough(after, flexPlan(swap.items))).toEqual(['bench-2', 'pullup-2', 'bench-3', 'pullup-3']);
  });

  it('carries on through a pair after A is swapped between A1 and B1', () => {
    const pullup = exercise('pullup', 'Pull-Up');
    const pair = flexPlan([item(bench, 0, { superset_group_id: 'g1', target_sets: 3 }), item(row, 1, { superset_group_id: 'g1', target_sets: 3 })]);
    const before = [set(bench, 1, true), set(bench, 2, false), set(bench, 3, false), set(row, 1, false), set(row, 2, false), set(row, 3, false)];
    const swap = planExerciseSubstitution({ items: pair.items, sets: before, sourceId: 'bench', replacement: pullup, splitSession: false });
    const after = [...before.filter((candidate) => candidate.exercise_id !== 'bench' || candidate.completed), ...swap.setNumbers.map((n) => set(pullup, n, false))];
    expect(logThrough(after, flexPlan(swap.items))).toEqual(['row-1', 'pullup-2', 'row-2', 'pullup-3', 'row-3']);
  });

  it('finishes the extra sets of an uneven pair', () => {
    const sets = [set(bench, 1, false), set(bench, 2, false), set(row, 1, false), set(row, 2, false), set(row, 3, false)];
    expect(logThrough(sets, paired)).toEqual(['bench-1', 'row-1', 'bench-2', 'row-2', 'row-3']);
  });

  it('leaves a removed movement out of the list but keeps its logged sets in the totals', () => {
    const plan = flexPlan([item(bench, 0), item(curl, 1, { hidden: true })]);
    const model = buildSessionModel(flexWorkout([set(bench, 1, false), set(curl, 1, true)]), { split, plan }, null);
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench']);
    expect(model?.doneCount).toBe(1);
    expect(model?.sets).toHaveLength(2);
  });

  it('starts empty when nothing has been added yet', () => {
    const model = buildSessionModel(flexWorkout([]), { split, plan: flexPlan([]) }, null);
    expect(model?.movements).toEqual([]);
    expect(model?.current).toBeNull();
  });
});

describe('buildSessionModel with skipped movements', () => {
  const curl = exercise('curl', 'Dumbbell Curl');
  const item = (exerciseRow: Exercise, order: number, extra: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
    exercise_id: exerciseRow.id,
    exercise_name: exerciseRow.name,
    order,
    target_sets: 3,
    target_reps_min: 8,
    target_reps_max: 10,
    notes: null,
    hidden: false,
    ...extra,
  });
  const dayPlan = (items: FlexiblePlanItem[]): WorkoutDayPlan => ({ id: 'plan-1', workout_id: 'workout-1', day_label: 'Upper A', items });
  // Bench done, row and incline to go; row skipped.
  const rowSkipped = dayPlan([item(bench, 0), item(row, 1, { skipped: true }), item(incline, 2)]);

  it('keeps a skipped movement in the list, moves on, and leaves its unlogged sets out of the count', () => {
    const model = buildSessionModel(midSession(), { split, plan: rowSkipped }, null);
    expect(model?.movements.map((movement) => [movement.exerciseId, movement.skipped])).toEqual([
      ['bench', false],
      ['row', true],
      ['incline', false],
    ]);
    expect(model?.current?.set.id).toBe('incline-1');
    // 3 bench (logged) and 3 incline; row's 3 are out.
    expect(model?.sets.map((set) => set.id)).toEqual(['bench-1', 'bench-2', 'bench-3', 'incline-1', 'incline-2', 'incline-3']);
    expect(model?.doneCount).toBe(3);
    expect(model?.current?.index).toBe(3);
  });

  it('keeps the logged sets of a movement skipped part way through', () => {
    const partly = workout([set(bench, 1, true), set(bench, 2, false), set(row, 1, false)]);
    const model = buildSessionModel(partly, { split, plan: dayPlan([item(bench, 0, { skipped: true }), item(row, 1)]) }, null);
    expect(model?.movements[0]).toMatchObject({ skipped: true, done: 1 });
    expect(model?.sets.map((set) => set.id)).toEqual(['bench-1', 'row-1']);
    expect(model?.current?.set.id).toBe('row-1');
  });

  it('treats a skipped movement with every set logged as done', () => {
    const finished = workout([set(bench, 1, true), set(row, 1, false)]);
    const model = buildSessionModel(finished, { split, plan: dayPlan([item(bench, 0, { skipped: true }), item(row, 1)]) }, null);
    expect(model?.movements[0].skipped).toBe(false);
    expect(model?.sets).toHaveLength(2);
  });

  it('shows a skip or a bring-back still saving over the saved plan', () => {
    const skipping = buildSessionModel(midSession(), { split, skips: { row: true } }, null);
    expect(skipping?.movements.find((movement) => movement.exerciseId === 'row')?.skipped).toBe(true);
    expect(skipping?.current?.set.id).toBe('incline-1');

    const bringing = buildSessionModel(midSession(), { split, plan: rowSkipped, skips: { row: false } }, null);
    expect(bringing?.movements.find((movement) => movement.exerciseId === 'row')?.skipped).toBe(false);
    expect(bringing?.current?.set.id).toBe('row-1');
  });

  it('never brings up a skipped movement, even one chosen before', () => {
    const model = buildSessionModel(midSession(), { split, plan: rowSkipped }, 'row');
    expect(model?.current?.movement.exerciseId).toBe('incline');
    const logged = set(incline, 3, true);
    const sets = midSession().sets.map((entry) => (entry.exercise_id === 'incline' ? { ...entry, completed: true } : entry));
    expect(afterLoggedSet(model!, logged, sets).nextExerciseId).toBeNull();
  });

  it('starts no rest after the workout\'s last set, except in a flexible session', () => {
    const model = buildSessionModel(midSession(), { split }, null);
    const allDone = midSession().sets.map((entry) => ({ ...entry, completed: true }));
    const last = allDone[allDone.length - 1];
    expect(afterLoggedSet(model!, last, allDone)).toEqual({ nextExerciseId: null, rest: false });
    expect(afterLoggedSet({ ...model!, flexible: true }, last, allDone)).toEqual({ nextExerciseId: null, rest: true });
    // One set left anywhere still rests.
    const oneLeft = allDone.map((entry, index) => (index === 0 ? { ...entry, completed: false } : entry));
    expect(afterLoggedSet(model!, last, oneLeft).rest).toBe(true);
  });

  it('has nothing up once the rest is skipped', () => {
    const plan = dayPlan([item(bench, 0), item(row, 1, { skipped: true }), item(incline, 2, { skipped: true })]);
    const model = buildSessionModel(midSession(), { split, plan }, null);
    expect(model?.current).toBeNull();
    expect(model?.sets).toHaveLength(3);
    expect(model?.doneCount).toBe(3);
  });

  it('leaves a skipped superset partner\'s pair as a movement of its own', () => {
    const paired = dayPlan([
      item(bench, 0, { superset_group_id: 'g1', skipped: true }),
      item(row, 1, { superset_group_id: 'g1' }),
      item(curl, 2),
    ]);
    const sets = [set(bench, 1, false), set(row, 1, false), set(row, 2, false), set(curl, 1, false)];
    const model = buildSessionModel(workout(sets, { split_day_id: null }), { split, plan: paired }, 'row');
    expect(model?.movements.map((movement) => movement.superset)).toEqual([null, null, null]);
    expect(model?.current?.set.id).toBe('row-1');
    expect(model?.current?.blocked).toBeNull();
    expect(afterLoggedSet(model!, set(row, 1, true), sets)).toEqual({ nextExerciseId: 'row', rest: true });
  });

  it('names the skipped movements for Finish', () => {
    const named = (ids: string[]) =>
      skippedLine({ movements: ids.map((id) => ({ name: id, skipped: true })) as never });
    expect(skippedLine({ movements: [] })).toBeNull();
    expect(named(['Row'])).toBe('Skipped Row.');
    expect(named(['Row', 'Curl'])).toBe('Skipped Row and Curl.');
    expect(named(['Row', 'Curl', 'Dip'])).toBe('Skipped 3 movements.');
  });

  it('ends a movement early when it is skipped after 2 of 3 sets, keeping and counting the logged ones', () => {
    const partly = workout([set(bench, 1, true), set(bench, 2, true), set(bench, 3, false), set(row, 1, false)]);
    const model = buildSessionModel(partly, { split, plan: dayPlan([item(bench, 0, { skipped: true }), item(row, 1)]) }, null);
    expect(model?.movements[0]).toMatchObject({ skipped: true, endedEarly: true, done: 2 });
    // Both logged bench sets count; the third leaves the count and never comes up.
    expect(model?.sets.map((entry) => entry.id)).toEqual(['bench-1', 'bench-2', 'row-1']);
    expect(model?.doneCount).toBe(2);
    expect(model?.current?.set.id).toBe('row-1');
    expect(skippedLine(model!)).toBe('Ended Barbell Bench Press early.');
  });

  it('keeps a skip with nothing logged as skipped', () => {
    const model = buildSessionModel(midSession(), { split, plan: rowSkipped }, null);
    const skippedRow = model?.movements.find((movement) => movement.exerciseId === 'row');
    expect(skippedRow).toMatchObject({ skipped: true, endedEarly: false, done: 0 });
    expect(skippedLine(model!)).toBe('Skipped Barbell Row.');
  });

  it('shows an ended-early movement at once while the skip is still saving', () => {
    const partly = workout([set(bench, 1, true), set(bench, 2, false), set(row, 1, false)]);
    const model = buildSessionModel(partly, { split, skips: { bench: true } }, null);
    expect(model?.movements[0]).toMatchObject({ skipped: true, endedEarly: true });
    expect(model?.current?.set.id).toBe('row-1');
  });

  it('ends one of a superset early and leaves its partner to finish on its own', () => {
    const paired = dayPlan([
      item(bench, 0, { superset_group_id: 'g1', skipped: true }),
      item(row, 1, { superset_group_id: 'g1' }),
      item(curl, 2),
    ]);
    const sets = [set(bench, 1, true), set(bench, 2, false), set(row, 1, true), set(row, 2, false), set(curl, 1, false)];
    const model = buildSessionModel(workout(sets, { split_day_id: null }), { split, plan: paired }, null);
    expect(model?.movements[0]).toMatchObject({ skipped: true, endedEarly: true, done: 1 });
    expect(model?.movements.map((movement) => movement.superset)).toEqual([null, null, null]);
    expect(model?.current?.set.id).toBe('row-2');
    expect(model?.current?.blocked).toBeNull();
    expect(model?.sets.map((entry) => entry.id)).toEqual(['bench-1', 'row-1', 'row-2', 'curl-1']);
  });

  it('names skipped and ended-early movements apart for Finish', () => {
    const line = skippedLine({
      movements: [
        { name: 'Row', skipped: true, endedEarly: false },
        { name: 'Lat Pulldown', skipped: true, endedEarly: true },
        { name: 'Curl', skipped: true, endedEarly: true },
        { name: 'Dip', skipped: false, endedEarly: false },
      ] as never,
    });
    expect(line).toBe('Skipped Row. Ended Lat Pulldown and Curl early.');
  });
});

describe('buildSessionModel with a movement added to a planned session', () => {
  const curl = exercise('curl', 'Dumbbell Curl');
  const item = (exerciseRow: Exercise, order: number, extra: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
    exercise_id: exerciseRow.id,
    exercise_name: exerciseRow.name,
    order,
    target_sets: 3,
    target_reps_min: 8,
    target_reps_max: 12,
    notes: null,
    hidden: false,
    ...extra,
  });
  const dayPlan = (items: FlexiblePlanItem[]): WorkoutDayPlan => ({ id: 'plan-1', workout_id: 'workout-1', day_label: 'Upper A', items });
  const planned = [item(bench, 0), item(row, 1), item(incline, 2)];

  it('lists the added movement last, marked as added, with zero-weight sets that log like any other', () => {
    const sets = [...midSession().sets, { ...set(curl, 1, false), weight: 0, reps: 0 }, set(curl, 2, false), set(curl, 3, false)];
    const model = buildSessionModel(workout(sets), { split, plan: dayPlan([...planned, item(curl, 3)]) }, null);
    expect(model?.flexible).toBe(false);
    expect(model?.movements.map((movement) => [movement.exerciseId, movement.added])).toEqual([
      ['bench', false],
      ['row', false],
      ['incline', false],
      ['curl', true],
    ]);
    expect(model?.sets).toHaveLength(12);
    expect(model?.current?.set.id).toBe('row-1');
    // Chosen to do next, it is up now.
    expect(buildSessionModel(workout(sets), { split, plan: dayPlan([...planned, item(curl, 3)]) }, 'curl')?.current?.set.id).toBe('curl-1');
  });

  it('never marks a swap or a program movement as added', () => {
    const swapped = planExerciseSubstitution({
      items: planned,
      sets: midSession().sets,
      sourceId: 'row',
      replacement: curl,
      splitSession: true,
    }).items;
    const sets = [...midSession().sets.filter((entry) => entry.exercise_id !== 'row'), set(curl, 1, false), set(curl, 2, false)];
    const model = buildSessionModel(workout(sets), { split, plan: dayPlan(swapped) }, null);
    expect(model?.movements.find((movement) => movement.exerciseId === 'curl')).toMatchObject({ added: false, substitutesFor: { exercise_id: 'row' } });
    expect(model?.movements.every((movement) => !movement.added)).toBe(true);
  });

  it('leaves an added movement taken out of the list, keeping its logged sets in the totals', () => {
    const sets = [...midSession().sets, set(curl, 1, true)];
    const model = buildSessionModel(workout(sets), { split, plan: dayPlan([...planned, item(curl, 3, { hidden: true })]) }, null);
    expect(model?.movements.map((movement) => movement.exerciseId)).toEqual(['bench', 'row', 'incline']);
    expect(model?.doneCount).toBe(4);
  });
});

describe('mealForTime', () => {
  const at = (hours: number, minutes: number, day = 26) => new Date(2026, 9, day, hours, minutes);

  it('splits the day into no meal (small hours), breakfast, lunch and dinner', () => {
    expect(mealForTime(at(0, 0))).toBeNull();
    expect(mealForTime(at(3, 59))).toBeNull();
    expect(mealForTime(at(4, 0))).toBe('breakfast');
    expect(mealForTime(at(10, 59))).toBe('breakfast');
    expect(mealForTime(at(11, 0))).toBe('lunch');
    expect(mealForTime(at(15, 59))).toBe('lunch');
    expect(mealForTime(at(16, 0))).toBe('dinner');
    expect(mealForTime(at(23, 59))).toBe('dinner');
  });

  it('uses the live clock on today and on yesterday during small hours only', () => {
    expect(isLateNightTime(at(0, 0, 28))).toBe(true);
    expect(isLateNightTime(at(3, 59, 28))).toBe(true);
    expect(isLateNightTime(at(4, 0, 28))).toBe(false);

    // At 1:35 AM on the 28th: today and yesterday (27th) take the live clock; 26th does not.
    const lateNight = at(1, 35, 28);
    expect(usesLiveClockForDay(at(12, 0, 28), lateNight)).toBe(true);
    expect(usesLiveClockForDay(at(12, 0, 27), lateNight)).toBe(true);
    expect(usesLiveClockForDay(at(12, 0, 26), lateNight)).toBe(false);

    // At 4:00 AM on the 28th: only today takes the live clock.
    const morning = at(4, 0, 28);
    expect(usesLiveClockForDay(at(12, 0, 28), morning)).toBe(true);
    expect(usesLiveClockForDay(at(12, 0, 27), morning)).toBe(false);
  });
});

describe('the movement sheet line', () => {
  const movement = (extra: Partial<Movement> = {}) => ({
    exerciseId: 'row', name: 'Barbell Row', sets: [{}, {}, {}], done: 0,
    plan: { target_reps_min: 8, target_reps_max: 10 }, substitutesFor: null, superset: null,
    skipped: false, endedEarly: false, ...extra,
  }) as unknown as Movement;

  it('keeps the rep target beside a superset or a swap', () => {
    expect(movementLine(movement())).toBe('8–10 reps');
    expect(movementLine(movement({ superset: { groupId: 'g1', role: 'A', partnerId: 'curl', partnerName: 'Hammer Curl' } }))).toBe('Superset A with Hammer Curl · 8–10 reps');
    expect(movementLine(movement({ substitutesFor: { exercise_id: 'bench', exercise_name: 'Bench Press', notes: null } }))).toBe('Instead of Bench Press · 8–10 reps');
  });

  it('counts the sets when there is no target, and says how a skip ended', () => {
    expect(movementLine(movement({ plan: null }))).toBe('3 sets');
    expect(movementLine(movement({ plan: null, superset: { groupId: 'g1', role: 'B', partnerId: 'curl', partnerName: 'Hammer Curl' } }))).toBe('Superset B with Hammer Curl');
    expect(movementLine(movement({ skipped: true }))).toBe('Skipped for this workout');
    expect(movementLine(movement({ skipped: true, endedEarly: true, done: 1 }))).toBe('Ended early · 1 of 3 sets');
  });
});
