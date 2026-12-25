import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Exercise, FlexiblePlanItem, Split, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

// The first swap, reorder, skip or added movement in a program workout gives it
// a plan of its own. The phone already shows everything that plan needs, so
// nothing is read first, and a swap saves its new sets and its plan together.

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { code?: string; message: string } | null; status?: number };

const server = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  /** Each request in the order it left, with the trip it left in. */
  log: [] as { trip: number; request: string }[],
  trip: 1,
  /** Answers instead of the table, by request; `landed` also runs it (a lost answer). */
  answers: {} as Record<string, { error: { message: string }; landed?: boolean } | undefined>,
  /** Requests that find no signal, every time they are sent. */
  offline: (() => false) as (request: string) => boolean,
}));

vi.mock('@/lib/supabase', () => {
  const run = (table: string, verb: string, patch: Row[], filters: ((row: Row) => boolean)[]): Answer => {
    const rows = (server.tables[table] ??= []);
    const hit = rows.filter((row) => filters.every((filter) => filter(row)));
    if (verb === 'insert') {
      if (table === 'workout_day_plans' && rows.some((row) => patch.some((next) => next.workout_id === row.workout_id))) {
        return { data: null, error: { code: '23505', message: 'duplicate key value' } };
      }
      const added = patch.map((row, index) => ({ id: `${table}-${rows.length + index}`, ...row }));
      rows.push(...added);
      return { data: added, error: null };
    }
    if (verb === 'update') hit.forEach((row) => Object.assign(row, patch[0]));
    if (verb === 'delete') server.tables[table] = rows.filter((row) => !hit.includes(row));
    return { data: hit, error: null };
  };
  const from = (table: string) => {
    let verb = 'select';
    let patch: Row[] = [];
    let one = false;
    const filters: ((row: Row) => boolean)[] = [];
    const send = async (): Promise<Answer> => {
      const request = `${verb} ${table}`;
      const { trip } = server;
      server.log.push({ trip, request });
      if (server.offline(request)) return { data: null, error: { message: 'Network request failed' }, status: 0 };
      const planned = server.answers[request];
      delete server.answers[request];
      const answer = planned && !planned.landed ? null : run(table, verb, patch, filters);
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      server.trip = Math.max(server.trip, trip + 1);
      if (planned) return { data: null, error: planned.error };
      const { data, error } = answer!;
      return { data: structuredClone(one ? (data as Row[] | null)?.[0] ?? null : data), error };
    };
    const chain = {
      select: () => chain,
      order: () => chain,
      limit: () => chain,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return chain; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return chain; },
      insert: (rows: Row | Row[]) => { verb = 'insert'; patch = [rows].flat(); return chain; },
      update: (row: Row) => { verb = 'update'; patch = [row]; return chain; },
      delete: () => { verb = 'delete'; return chain; },
      single: () => { one = true; return chain; },
      maybeSingle: () => { one = true; return chain; },
      abortSignal: () => chain,
      then: (resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) => send().then(resolve, reject),
    };
    return chain;
  };
  return { supabase: { from, auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) } } };
});

import { useAppStore } from '@/stores/appStore';

const exercise = (id: string, name: string): Exercise => ({ id, name, muscle_group: 'back', muscle_group_secondary: null, equipment: 'cable', is_compound: true });
const row = exercise('row', 'Row');
const curl = exercise('curl', 'Curl');
const pullUp = exercise('pull-up', 'Pull-Up');
const dip = exercise('dip', 'Dip');

const planned = (movement: Exercise, order: number, more: Row = {}) => ({
  id: `se-${movement.id}`, split_day_id: 'day', exercise_id: movement.id, exercise: movement,
  target_sets: 2, target_reps_min: 6, target_reps_max: 10, exercise_order: order, notes: null, superset_group_id: null, ...more,
});
const day = { id: 'day', split_id: 'split', day_name: 'Pull', day_order: 0, exercises: [planned(row, 0, { notes: 'Slow' }), planned(curl, 1, { superset_group_id: 'pair' })] };
const split = { id: 'split', user_id: 'user', name: 'PPL', description: null, days_per_week: 3, is_active: true, days: [day] } as unknown as Split;
const set = (movement: Exercise, number: number, completed = false): WorkoutSet => ({
  id: `${movement.id}-${number}`, workout_id: 'workout', exercise_id: movement.id, exercise: movement, set_number: number,
  weight: completed ? 50 : null, reps: completed ? 8 : null, rpe: null, completed, completed_at: completed ? '2026-12-25T10:00:00Z' : null,
});
const makeWorkout = (): Workout => ({
  id: 'workout', user_id: 'user', split_day_id: 'day', notes: null, completed: false, date: '2026-12-25',
  created_at: new Date().toISOString(), sets: [set(row, 1, true), set(row, 2), set(curl, 1), set(curl, 2)],
});

const app = () => useAppStore.getState();
const actions = { ...app() };
const requests = () => server.log.map(({ trip, request }) => `${trip} ${request}`);
const plans = () => server.tables.workout_day_plans as unknown as WorkoutDayPlan[];
const setsOnServer = () => server.tables.sets.map((entry) => `${entry.exercise_id} ${entry.set_number}${entry.completed ? ' done' : ''}`).sort();
const setsOnScreen = () => app().currentWorkout!.sets.map((entry) => `${entry.exercise_id} ${entry.set_number}${entry.completed ? ' done' : ''}`).sort();
const order = (items: readonly FlexiblePlanItem[]) => items.map((item) => item.exercise_id);
const otherDevicePlan = (): Row => ({
  id: 'theirs', workout_id: 'workout', day_label: 'Pull',
  items: [{ exercise_id: 'curl', order: 0, target_sets: 2 }, { exercise_id: 'row', order: 1, target_sets: 2 }],
});

beforeEach(() => {
  const workout = makeWorkout();
  server.tables = {
    workouts: [{ id: 'workout', user_id: 'user', split_day_id: 'day' }],
    sets: structuredClone(workout.sets) as unknown as Row[],
    workout_day_plans: [],
    split_days: [{ id: 'day', day_name: 'Pull' }],
    split_exercises: structuredClone(day.exercises) as Row[],
  };
  server.log = [];
  server.trip = 1;
  server.answers = {};
  server.offline = () => false;
  useAppStore.setState({ ...actions, activeSplit: split, splits: [split], currentWorkout: workout, currentWorkoutDayPlan: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the first swap in a program workout', () => {
  it('reads nothing, saves the new sets and the plan together, then takes the old sets out', async () => {
    await app().substituteWorkoutExercise('row', pullUp);

    expect(requests()).toEqual(['1 insert sets', '1 insert workout_day_plans', '2 delete sets']);
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    expect(setsOnScreen()).toEqual(setsOnServer());
    const [saved] = plans();
    expect(saved).toMatchObject({ workout_id: 'workout', day_label: 'Pull' });
    expect(order(saved.items)).toEqual(['row', 'pull-up', 'curl']);
    expect(saved.items[1]).toMatchObject({ target_sets: 1, target_reps_min: 6, target_reps_max: 10, substitutes_for: { exercise_id: 'row', exercise_name: 'Row', notes: 'Slow' } });
    expect(app().currentWorkoutDayPlan).toMatchObject({ id: saved.id, items: saved.items });
  });

  it('takes two trips again for the next one, in the plan it made', async () => {
    await app().substituteWorkoutExercise('row', pullUp);
    server.log = [];
    server.trip = 1;
    await app().substituteWorkoutExercise('curl', dip);

    expect(requests()).toEqual(['1 insert sets', '1 update workout_day_plans', '2 delete sets']);
    expect(plans()).toHaveLength(1);
    expect(order(plans()[0].items)).toEqual(['row', 'pull-up', 'dip']);
    expect(setsOnServer()).toEqual(['dip 1', 'dip 2', 'pull-up 1', 'row 1 done']);
  });

  it('keeps the old sets until both the new sets and the plan are in', async () => {
    for (const request of ['insert sets', 'insert workout_day_plans']) {
      server.log = [];
      server.answers = { [request]: { error: { message: 'offline' } } };
      await expect(app().substituteWorkoutExercise('row', pullUp)).rejects.toThrow('Please try again');
      expect(setsOnServer(), request).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
      expect(setsOnScreen(), request).toEqual(setsOnServer());
      expect(plans().flatMap((plan) => order(plan.items)), request).not.toContain('pull-up');
    }
    // and the next try goes through
    await app().substituteWorkoutExercise('row', pullUp);
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
  });

  it.each(['insert sets', 'insert workout_day_plans'])('undoes a %s whose answer was lost', async (request) => {
    server.answers = { [request]: { error: { message: 'timed out' }, landed: true } };
    await expect(app().substituteWorkoutExercise('row', pullUp)).rejects.toThrow('Please try again');
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
    expect(plans().flatMap((plan) => order(plan.items))).toEqual(['row', 'curl']);

    await app().substituteWorkoutExercise('row', pullUp);
    expect(plans()).toHaveLength(1);
    expect(order(plans()[0].items)).toEqual(['row', 'pull-up', 'curl']);
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
  });

  describe('without a signal', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const swap = async () => {
      const result = app().substituteWorkoutExercise('row', pullUp).then(() => 'saved', (error: Error) => error.message);
      await vi.runAllTimersAsync();
      return result;
    };

    it('says to try again, not that half of it saved, and leaves everything as it was', async () => {
      const refresh = vi.fn();
      useAppStore.setState({ fetchCurrentWorkout: refresh });
      server.offline = () => true;
      expect(await swap()).toBe('Could not add the replacement. Please try again.');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
      expect(setsOnScreen()).toEqual(setsOnServer());
      expect(plans()).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();

      server.offline = () => false;
      expect(await swap()).toBe('saved');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    });

    it.each(['insert sets', 'insert workout_day_plans'])('says it only partly saved when it goes with just the %s in', async (saved) => {
      const refresh = vi.fn();
      useAppStore.setState({ fetchCurrentWorkout: refresh });
      server.offline = (request) => request !== saved;
      expect(await swap()).toContain('only partly saved');
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('undoes what saved once a short gap closes', async () => {
      let tries = 0;
      server.offline = (request) => request === 'insert workout_day_plans' || (request === 'delete sets' && (tries += 1) === 1);
      expect(await swap()).toBe('Could not swap the exercise. Please try again.');
      expect(tries).toBe(2);
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
    });

    it('does not start over in another device\'s plan while its own sets may still be in', async () => {
      useAppStore.setState({ fetchCurrentWorkout: vi.fn() });
      server.tables.workout_day_plans = [otherDevicePlan()];
      server.answers = { 'insert sets': { error: { message: 'timed out' }, landed: true } };
      server.offline = (request) => request === 'delete sets';
      expect(await swap()).toBe('Could not add the replacement. Please try again.');
      expect(server.log.filter(({ request }) => request === 'insert sets')).toHaveLength(1);
    });
  });

  it('swaps within a plan another device made, never over it', async () => {
    server.tables.workout_day_plans = [otherDevicePlan()];
    await app().substituteWorkoutExercise('row', pullUp);

    expect(plans()).toHaveLength(1);
    expect(plans()[0].id).toBe('theirs');
    expect(order(plans()[0].items)).toEqual(['curl', 'row', 'pull-up']);
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    expect(app().currentWorkoutDayPlan).toMatchObject({ id: 'theirs' });
    expect(setsOnScreen()).toEqual(setsOnServer());
  });

  it('reads the program day when the phone does not have it, and saves the same plan', async () => {
    await app().substituteWorkoutExercise('row', pullUp);
    const [fromPhone] = plans();

    server.tables.workout_day_plans = [];
    server.tables.sets = structuredClone(makeWorkout().sets) as unknown as Row[];
    useAppStore.setState({ activeSplit: null, splits: [], currentWorkout: makeWorkout(), currentWorkoutDayPlan: null });
    server.log = [];
    await app().substituteWorkoutExercise('row', pullUp);
    expect(requests().join()).toContain('select split_exercises');
    expect(plans()[0].items).toEqual(fromPhone.items);
    expect(plans()[0].day_label).toBe(fromPhone.day_label);
  });
});

describe('the first change of another kind', () => {
  it('reorders in two trips', async () => {
    await app().reorderWorkoutExercises('workout', ['curl', 'row']);
    expect(requests()).toEqual(['1 insert workout_day_plans', '2 update workout_day_plans']);
    expect(order(plans()[0].items)).toEqual(['curl', 'row']);
    expect(order(app().currentWorkoutDayPlan!.items)).toEqual(['curl', 'row']);
  });

  it('skips in two trips, in the plan another device made when there is one', async () => {
    await app().skipWorkoutExercise('workout', 'curl', true);
    expect(requests()).toEqual(['1 insert workout_day_plans', '2 update workout_day_plans']);
    expect(plans()[0].items.map((item) => Boolean(item.skipped))).toEqual([false, true]);

    server.tables.workout_day_plans = [otherDevicePlan()];
    useAppStore.setState({ currentWorkoutDayPlan: null });
    await app().skipWorkoutExercise('workout', 'row', true);
    expect(plans()).toHaveLength(1);
    expect(plans()[0].items.map((item) => [item.exercise_id, Boolean(item.skipped)])).toEqual([['curl', false], ['row', true]]);
  });

  it('says so when the plan cannot be saved, and changes nothing', async () => {
    server.answers = { 'insert workout_day_plans': { error: { message: 'offline' } } };
    await expect(app().reorderWorkoutExercises('workout', ['curl', 'row'])).rejects.toThrow('Could not create the workout plan');
    expect(requests()).toEqual(['1 insert workout_day_plans']);
    expect(app().currentWorkoutDayPlan).toBeNull();
  });

  it('still reads a past workout, whose program day may have changed since, with another workout live', async () => {
    useAppStore.setState({ currentWorkout: { ...makeWorkout(), id: 'live' } });
    await app().ensureWorkoutDayPlan('workout');
    expect(requests()[0]).toBe('1 select workout_day_plans');
    expect(order(plans()[0].items)).toEqual(['row', 'curl']);
  });

  it('leaves a finished workout, one with a plan, and a day the phone has empty to the server', async () => {
    const program = { ...split, days: [{ ...day, exercises: [] }] } as unknown as Split;
    for (const state of [
      { currentWorkout: { ...makeWorkout(), completed: true } },
      { currentWorkoutDayPlan: { ...otherDevicePlan(), id: 'mine' } as unknown as WorkoutDayPlan },
      { activeSplit: program, splits: [program] },
    ]) {
      server.log = [];
      server.trip = 1;
      server.tables.workout_day_plans = [];
      useAppStore.setState({ activeSplit: split, splits: [split], currentWorkout: makeWorkout(), currentWorkoutDayPlan: null, ...state });
      await app().ensureWorkoutDayPlan('workout');
      expect(requests()[0]).toBe('1 select workout_day_plans');
      expect(order(plans()[0].items)).toEqual(['row', 'curl']);
    }
  });
});
