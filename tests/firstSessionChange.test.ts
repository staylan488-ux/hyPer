import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAccountScope } from '@/lib/accountScope';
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
  /** Requests held on their way to the server, once, until released. */
  hold: {} as Record<string, Promise<void> | undefined>,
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
      const held = server.hold[request];
      delete server.hold[request];
      await held;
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
// Each test has its own workout, as what a failed swap leaves behind is per workout.
let ID = '';
let tests = 0;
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
  id: `${movement.id}-${number}`, workout_id: ID, exercise_id: movement.id, exercise: movement, set_number: number,
  weight: completed ? 50 : null, reps: completed ? 8 : null, rpe: null, completed, completed_at: completed ? '2026-12-25T10:00:00Z' : null,
});
const makeWorkout = (): Workout => ({
  id: ID, user_id: 'user', split_day_id: 'day', notes: null, completed: false, date: '2026-12-25',
  created_at: new Date().toISOString(), sets: [set(row, 1, true), set(row, 2), set(curl, 1), set(curl, 2)],
});

const app = () => useAppStore.getState();
const actions = { ...app() };
const requests = () => server.log.map(({ trip, request }) => `${trip} ${request}`);
const plans = () => server.tables.workout_day_plans as unknown as WorkoutDayPlan[];
const setsOnServer = () => server.tables.sets.map((entry) => `${entry.exercise_id} ${entry.set_number}${entry.completed ? ' done' : ''}`).sort();
const setsOnScreen = () => app().currentWorkout!.sets.map((entry) => `${entry.exercise_id} ${entry.set_number}${entry.completed ? ' done' : ''}`).sort();
/** Waits for the old sets to be taken out, which happens behind the screen. */
const cleaned = async () => {
  await vi.waitFor(() => expect(server.log.at(-1)?.request).toBe('delete sets'));
  await new Promise((resolve) => { setTimeout(resolve, 5); });
};
const order = (items: readonly FlexiblePlanItem[]) => items.map((item) => item.exercise_id);
const otherDevicePlan = (): Row => ({
  id: 'theirs', workout_id: ID, day_label: 'Pull',
  items: [{ exercise_id: 'curl', order: 0, target_sets: 2 }, { exercise_id: 'row', order: 1, target_sets: 2 }],
});

beforeEach(async () => {
  // Lets the last test's old sets go first.
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  tests += 1;
  ID = `workout-${tests}`;
  const workout = makeWorkout();
  server.tables = {
    workouts: [{
      id: ID, user_id: 'user', split_day_id: 'day', completed: false, date: '2026-12-25', created_at: workout.created_at,
      get sets() { return server.tables.sets; },
      get workout_day_plans() { return server.tables.workout_day_plans; },
    }],
    sets: structuredClone(workout.sets) as unknown as Row[],
    workout_day_plans: [],
    split_days: [{ id: 'day', day_name: 'Pull' }],
    split_exercises: structuredClone(day.exercises) as Row[],
  };
  server.log = [];
  server.trip = 1;
  server.answers = {};
  server.hold = {};
  server.offline = () => false;
  useAppStore.setState({ ...actions, activeSplit: split, splits: [split], currentWorkout: workout, currentWorkoutDayPlan: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the first swap in a program workout', () => {
  it('reads nothing, shows once the new sets and the plan are in, then takes the old sets out', async () => {
    await app().substituteWorkoutExercise('row', pullUp);
    expect(setsOnScreen()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    expect(server.trip, 'only the first trip is back').toBe(2);
    await cleaned();

    expect(requests()).toEqual(['1 insert sets', '1 insert workout_day_plans', '2 delete sets']);
    expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    expect(setsOnScreen()).toEqual(setsOnServer());
    const [saved] = plans();
    expect(saved).toMatchObject({ workout_id: ID, day_label: 'Pull' });
    expect(order(saved.items)).toEqual(['row', 'pull-up', 'curl']);
    expect(saved.items[1]).toMatchObject({ target_sets: 1, target_reps_min: 6, target_reps_max: 10, substitutes_for: { exercise_id: 'row', exercise_name: 'Row', notes: 'Slow' } });
    expect(app().currentWorkoutDayPlan).toMatchObject({ id: saved.id, items: saved.items });
  });

  it('takes one trip again for the next one, in the plan it made', async () => {
    await app().substituteWorkoutExercise('row', pullUp);
    await cleaned();
    server.log = [];
    server.trip = 1;
    await app().substituteWorkoutExercise('curl', dip);
    await cleaned();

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
    const swap = async (from = 'row', to = pullUp) => {
      const result = app().substituteWorkoutExercise(from, to).then(() => 'saved', (error: Error) => error.message);
      await vi.runAllTimersAsync();
      return result;
    };

    /** The app reads the live workout again, as on a return to it. */
    const read = async () => {
      const reading = app().fetchCurrentWorkout();
      await vi.runAllTimersAsync();
      await reading;
    };
    const curlItem = { target_sets: 2, target_reps_min: 6, target_reps_max: 10, superset_group_id: 'pair' };

    it('says to try again, and leaves everything as it was', async () => {
      server.offline = () => true;
      expect(await swap()).toBe('Could not add the replacement. Please try again.');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
      expect(setsOnScreen()).toEqual(setsOnServer());
      expect(plans()).toEqual([]);

      server.offline = () => false;
      expect(await swap()).toBe('saved');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    });

    it.each(['insert sets', 'insert workout_day_plans'])('takes back a swap that went with just the %s in before the workout is read again', async (saved) => {
      server.offline = (request) => request !== saved;
      expect(await swap('curl', dip)).toContain('Please try again.');
      expect(setsOnScreen()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);

      server.offline = () => false;
      await read();
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
      expect(setsOnScreen()).toEqual(setsOnServer());
      expect(plans().flatMap((plan) => order(plan.items))).not.toContain('dip');

      expect(await swap('curl', dip)).toBe('saved');
      expect(plans()).toHaveLength(1);
      expect(order(plans()[0].items)).toEqual(['row', 'dip']);
      expect(plans()[0].items[1]).toMatchObject(curlItem);
    });

    it('puts the plan back even when a read showed the failed swap’s own', async () => {
      // The plan lands, the sets do not, and only reads get through for a while.
      server.offline = (request) => ['insert sets', 'delete sets', 'update workout_day_plans'].includes(request);
      expect(await swap('curl', dip)).toContain('Please try again.');
      await read();
      expect(order(app().currentWorkoutDayPlan!.items)).toEqual(['row', 'dip']);

      server.offline = () => false;
      await read();
      expect(plans()[0].items[1]).toMatchObject({ exercise_id: 'curl', ...curlItem });
      expect(app().currentWorkoutDayPlan!.items).toEqual(plans()[0].items);
    });

    it('swaps from the plan as it was when only the failed swap’s own is on the phone', async () => {
      server.offline = (request) => ['insert sets', 'delete sets', 'update workout_day_plans'].includes(request);
      await swap('curl', dip);
      await read();
      server.offline = () => false;
      expect(await swap('curl', dip)).toBe('saved');
      // As planned: the place, the target and the superset of the movement it replaces.
      expect(order(plans()[0].items)).toEqual(['row', 'dip']);
      expect(plans()[0].items[1]).toMatchObject(curlItem);
      expect(app().currentWorkoutDayPlan!.items).toEqual(plans()[0].items);
      expect(setsOnServer()).toEqual(['dip 1', 'dip 2', 'row 1 done', 'row 2']);
    });

    it('keeps a skip made in the failed swap’s own plan', async () => {
      server.offline = (request) => ['insert sets', 'delete sets', 'update workout_day_plans'].includes(request);
      await swap('curl', dip);
      await read();
      server.offline = (request) => request === 'delete sets';
      const skip = app().skipWorkoutExercise(ID, 'row', true);
      await vi.runAllTimersAsync();
      await skip;
      server.offline = () => false;
      await read();
      expect(app().currentWorkoutDayPlan!.items.find((item) => item.exercise_id === 'row')).toMatchObject({ skipped: true });
    });

    it('takes it back before a reorder makes the workout’s plan', async () => {
      server.offline = (request) => request !== 'insert workout_day_plans';
      await swap('curl', dip);
      server.offline = () => false;
      const reorder = app().reorderWorkoutExercises(ID, ['curl', 'row']);
      await vi.runAllTimersAsync();
      await reorder;
      expect(order(plans()[0].items)).toEqual(['curl', 'row']);
    });

    it('leaves another account alone', async () => {
      server.offline = () => true;
      await swap();
      server.offline = () => false;
      server.log = [];
      invalidateAccountScope();
      await read();
      expect(server.log.map(({ request }) => request)).toEqual(['select workouts']);
    });

    it('undoes what saved once a short gap closes', async () => {
      let tries = 0;
      server.offline = (request) => request === 'insert workout_day_plans' || (request === 'delete sets' && (tries += 1) === 1);
      expect(await swap()).toBe('Could not swap the exercise. Please try again.');
      expect(tries).toBe(2);
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
    });

    it('takes back what may have landed before the next try, so nothing is there twice', async () => {
      // Both saves land, both answers are lost, and the signal is gone for the undo too.
      const lost = { error: { message: 'Network request failed' }, landed: true };
      server.answers = { 'insert sets': lost, 'insert workout_day_plans': lost };
      server.offline = (request) => request === 'delete sets' || request === 'update workout_day_plans';
      expect(await swap()).toBe('Could not add the replacement. Please try again.');
      expect(setsOnServer()).toContain('pull-up 1');

      // Still no signal: nothing is added on top.
      server.offline = () => true;
      server.log = [];
      expect(await swap()).toBe('Could not add the replacement. Please try again.');
      expect(server.log.map(({ request }) => request)).not.toContain('insert sets');

      server.offline = () => false;
      expect(await swap()).toBe('saved');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
      expect(order(plans()[0].items)).toEqual(['row', 'pull-up', 'curl']);
      expect(plans()[0].items[1]).toMatchObject({ target_sets: 1, target_reps_min: 6, target_reps_max: 10 });
      expect(setsOnScreen()).toEqual(setsOnServer());
    });

    it('keeps a plan changed since, and still takes back sets the phone never saw', async () => {
      await swap('curl', dip);
      server.answers = { 'insert sets': { error: { message: 'Network request failed' }, landed: true } };
      server.offline = (request) => ['delete sets', 'update workout_day_plans'].includes(request);
      expect(await swap()).toContain('Please try again');
      expect(setsOnServer()).toContain('pull-up 1');

      server.offline = () => false;
      const skipped = { ...app().currentWorkoutDayPlan!, items: app().currentWorkoutDayPlan!.items.map((item) => (item.exercise_id === 'dip' ? { ...item, hidden: true } : item)) };
      Object.assign(server.tables.workout_day_plans[0], { items: structuredClone(skipped.items) });
      useAppStore.setState({ currentWorkoutDayPlan: skipped });
      server.log = [];
      expect(await swap()).toBe('saved');
      // One plan write: the new swap's. Going back to the older plan would drop the change if this one failed.
      expect(server.log.map(({ request }) => request)).toEqual(['delete sets', 'insert sets', 'update workout_day_plans', 'delete sets']);
      expect(setsOnServer()).toEqual(['dip 1', 'dip 2', 'pull-up 1', 'row 1 done']);
      expect(plans()[0].items.find((item) => item.exercise_id === 'dip')).toMatchObject({ hidden: true });
    });

    it('never takes back a set logged in the meantime', async () => {
      // The insert lands late: another phone shows it and logs it before the undo gets through.
      server.answers = { 'insert sets': { error: { message: 'Network request failed' }, landed: true } };
      let tries = 0;
      server.offline = (request) => {
        if (request !== 'delete sets' || (tries += 1) > 1) return false;
        server.tables.sets = server.tables.sets.map((entry) => (entry.exercise_id === 'pull-up' ? { ...entry, completed: true } : entry));
        return true;
      };
      await swap();
      expect(setsOnServer()).toContain('pull-up 1 done');
    });

    it('leaves the swap standing once one of its sets was logged on another phone', async () => {
      server.answers = { 'insert sets': { error: { message: 'Network request failed' }, landed: true } };
      server.offline = (request) => request === 'delete sets';
      expect(await swap('curl', dip)).toContain('Please try again.');
      Object.assign(server.tables.sets.find((entry) => entry.exercise_id === 'dip')!, { completed: true });
      await read();
      expect(setsOnScreen()).toContain('dip 1 done');

      server.offline = () => false;
      server.log = [];
      await read();
      expect(server.log.map(({ request }) => request)).toEqual(['select workouts']);
      expect(setsOnScreen()).toEqual(['curl 1', 'curl 2', 'dip 1 done', 'dip 2', 'row 1 done', 'row 2']);
    });

    describe('with a read during the save', () => {
      /** Reads the workout while one of the swap's saves is still on its way. */
      const swapAround = async (held: string, from: string, to: Exercise) => {
        let release!: () => void;
        server.hold = { [held]: new Promise((resolve) => { release = resolve; }) };
        const result = app().substituteWorkoutExercise(from, to).then(() => 'saved', (error: Error) => error.message);
        await vi.runAllTimersAsync();
        await read();
        const seen = setsOnScreen();
        release();
        await vi.runAllTimersAsync();
        return { result: await result, seen };
      };

      it('takes back sets the read showed when the plan does not save', async () => {
        server.answers = { 'insert workout_day_plans': { error: { message: 'timed out' } } };
        const { result, seen } = await swapAround('insert workout_day_plans', 'curl', dip);
        expect(seen).toContain('dip 1');
        expect(result).toBe('Could not swap the exercise. Please try again.');
        expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'row 1 done', 'row 2']);
        expect(setsOnScreen()).toEqual(setsOnServer());

        expect(await swap('curl', dip)).toBe('saved');
        expect(setsOnServer()).toEqual(['dip 1', 'dip 2', 'row 1 done', 'row 2']);
      });

      it('puts back the plan the read showed when only the new one lands', async () => {
        const skip = app().skipWorkoutExercise(ID, 'row', true);
        await vi.runAllTimersAsync();
        await skip;
        server.answers = { 'insert sets': { error: { message: 'timed out' } } };
        const before = app().currentWorkoutDayPlan;
        const { result } = await swapAround('update workout_day_plans', 'curl', dip);
        expect(app().currentWorkoutDayPlan).not.toBe(before);
        expect(result).toBe('Could not add the replacement. Please try again.');
        expect(plans()[0].items).toEqual(before!.items);
        await read();
        expect(app().currentWorkoutDayPlan!.items[1]).toMatchObject({ exercise_id: 'curl', ...curlItem });
      });
    });

    it('refuses a skip while a failed swap’s plan may still be the workout’s', async () => {
      server.offline = (request) => request !== 'insert workout_day_plans';
      await swap('curl', dip);
      // Signal for all but taking the swap back.
      server.offline = (request) => ['delete sets', 'update workout_day_plans'].includes(request);
      const skip = app().skipWorkoutExercise(ID, 'row', true).then(() => 'saved', (error: Error) => error.message);
      await vi.runAllTimersAsync();
      expect(await skip).toContain('Try again.');

      server.offline = () => false;
      const again = app().skipWorkoutExercise(ID, 'row', true);
      await vi.runAllTimersAsync();
      await again;
      expect(plans()[0].items).toMatchObject([{ exercise_id: 'row', skipped: true }, { exercise_id: 'curl', ...curlItem }]);
    });

    it('keeps old sets that could not be taken out yet off the screen', async () => {
      server.offline = (request) => request === 'delete sets';
      expect(await swap('curl', dip)).toBe('saved');
      await read();
      expect(setsOnServer()).toContain('curl 1');
      expect(setsOnScreen()).toEqual(['dip 1', 'dip 2', 'row 1 done', 'row 2']);
    });

    it.each([
      ['its answer was lost', true],
      ['it never arrived', false],
    ])('keeps a saved swap when the old sets’ delete fails, and takes them out before the next read (%s)', async (_name, landed) => {
      server.offline = (request) => {
        if (request !== 'delete sets') return false;
        if (landed) server.tables.sets = server.tables.sets.filter((entry) => entry.id !== 'row-2');
        return true;
      };
      expect(await swap()).toBe('saved');
      const swapped = ['curl 1', 'curl 2', 'pull-up 1', 'row 1 done'];
      expect(setsOnScreen()).toEqual(swapped);
      expect(setsOnServer()).toEqual(landed ? swapped : [...swapped, 'row 2']);

      server.offline = () => false;
      await read();
      expect(setsOnServer()).toEqual(swapped);
      expect(setsOnScreen()).toEqual(swapped);
      expect(order(plans()[0].items)).toEqual(['row', 'pull-up', 'curl']);
    });

    it('takes the old sets out at the second try when the first was missed', async () => {
      let tries = 0;
      server.offline = (request) => request === 'delete sets' && (tries += 1) === 1;
      expect(await swap()).toBe('saved');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
    });

    it('never takes out an old set logged elsewhere, nor the new ones after a switch back', async () => {
      server.offline = (request) => request === 'delete sets';
      expect(await swap('curl', dip)).toBe('saved');
      Object.assign(server.tables.sets.find((entry) => entry.id === 'curl-1')!, { completed: true });
      server.offline = () => false;
      expect(await swap('dip', curl)).toBe('saved');
      expect(setsOnServer()).toEqual(['curl 1', 'curl 1 done', 'curl 2', 'row 1 done', 'row 2']);
      expect(server.tables.sets.filter((entry) => entry.exercise_id === 'curl' && !entry.completed).map((entry) => entry.id)).not.toContain('curl-2');
    });

    it('does not start over in another device\'s plan while its own sets may still be in', async () => {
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

  it('shows the new sets once when a read brought them during the save', async () => {
    const insert = app().substituteWorkoutExercise('row', pullUp);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const added = server.tables.sets.filter((entry) => entry.exercise_id === 'pull-up') as unknown as WorkoutSet[];
    expect(added).toHaveLength(1);
    useAppStore.setState({ currentWorkout: { ...app().currentWorkout!, sets: [...app().currentWorkout!.sets, ...added] } });
    await insert;
    expect(setsOnScreen()).toEqual(['curl 1', 'curl 2', 'pull-up 1', 'row 1 done']);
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
    await app().reorderWorkoutExercises(ID, ['curl', 'row']);
    expect(requests()).toEqual(['1 insert workout_day_plans', '2 update workout_day_plans']);
    expect(order(plans()[0].items)).toEqual(['curl', 'row']);
    expect(order(app().currentWorkoutDayPlan!.items)).toEqual(['curl', 'row']);
  });

  it('skips in two trips, in the plan another device made when there is one', async () => {
    await app().skipWorkoutExercise(ID, 'curl', true);
    expect(requests()).toEqual(['1 insert workout_day_plans', '2 update workout_day_plans']);
    expect(plans()[0].items.map((item) => Boolean(item.skipped))).toEqual([false, true]);

    server.tables.workout_day_plans = [otherDevicePlan()];
    useAppStore.setState({ currentWorkoutDayPlan: null });
    await app().skipWorkoutExercise(ID, 'row', true);
    expect(plans()).toHaveLength(1);
    expect(plans()[0].items.map((item) => [item.exercise_id, Boolean(item.skipped)])).toEqual([['curl', false], ['row', true]]);
  });

  it('says so when the plan cannot be saved, and changes nothing', async () => {
    server.answers = { 'insert workout_day_plans': { error: { message: 'offline' } } };
    await expect(app().reorderWorkoutExercises(ID, ['curl', 'row'])).rejects.toThrow('Could not create the workout plan');
    expect(requests()).toEqual(['1 insert workout_day_plans']);
    expect(app().currentWorkoutDayPlan).toBeNull();
  });

  it('still reads a past workout, whose program day may have changed since, with another workout live', async () => {
    useAppStore.setState({ currentWorkout: { ...makeWorkout(), id: 'live' } });
    await app().ensureWorkoutDayPlan(ID);
    expect(requests()[0]).toBe('1 select workout_day_plans');
    expect(order(plans()[0].items)).toEqual(['row', 'curl']);
  });

  it('leaves a finished workout, one with a plan, and a day the phone has empty or out of date to the server', async () => {
    const program = { ...split, days: [{ ...day, exercises: [] }] } as unknown as Split;
    // Edited on another phone: the workout started from the new day, this copy is the old one.
    const older = { ...split, days: [{ ...day, exercises: [planned(row, 0), planned(dip, 1)] }] } as unknown as Split;
    const shorter = { ...split, days: [{ ...day, exercises: [planned(row, 0)] }] } as unknown as Split;
    const longer = { ...split, days: [{ ...day, exercises: [...day.exercises, planned(dip, 2)] }] } as unknown as Split;
    for (const state of [
      { currentWorkout: { ...makeWorkout(), completed: true } },
      { currentWorkoutDayPlan: { ...otherDevicePlan(), id: 'mine' } as unknown as WorkoutDayPlan },
      { activeSplit: program, splits: [program] },
      { activeSplit: older, splits: [older] },
      { activeSplit: shorter, splits: [shorter] },
      { activeSplit: longer, splits: [longer] },
    ]) {
      server.log = [];
      server.trip = 1;
      server.tables.workout_day_plans = [];
      useAppStore.setState({ activeSplit: split, splits: [split], currentWorkout: makeWorkout(), currentWorkoutDayPlan: null, ...state });
      await app().ensureWorkoutDayPlan(ID);
      expect(requests()[0]).toBe('1 select workout_day_plans');
      expect(order(plans()[0].items)).toEqual(['row', 'curl']);
    }
  });
});
