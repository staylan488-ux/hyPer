import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FlexiblePlanItem, Workout } from '@/types';

type Result = { data: unknown; error: unknown };
const backend = vi.hoisted(() => {
  const queues = new Map<string, Array<() => Promise<Result>>>();
  const writes: string[] = [];
  const reads: string[] = [];
  const inserted: Record<string, unknown> = {};
  const client = {
    auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null })) },
    from: (table: string) => {
      reads.push(table);
      let result: Promise<Result> | undefined;
      const settle = () => result ??= queues.get(table)?.shift()?.() ?? Promise.resolve({ data: null, error: null });
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'limit', 'insert', 'delete']) {
        query[method] = (value: unknown) => {
          if (method === 'insert' || method === 'delete') writes.push(`${table}.${method}`);
          if (method === 'insert') inserted[table] = value;
          return query;
        };
      }
      query.single = settle;
      query.maybeSingle = settle;
      query.then = (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) => settle().then(resolve, reject);
      return query;
    },
  };
  return { queues, writes, reads, inserted, client };
});
vi.mock('@/lib/supabase', () => ({ supabase: backend.client }));

import { resetAppData, useAppStore } from '@/stores/appStore';

function answer(table: string, data: unknown, error: unknown = null) {
  const queue = backend.queues.get(table) ?? [];
  queue.push(() => Promise.resolve({ data, error }));
  backend.queues.set(table, queue);
}
function hold(table: string) {
  let release!: (result: Result) => void;
  const promise = new Promise<Result>((resolve) => { release = resolve; });
  const queue = backend.queues.get(table) ?? [];
  queue.push(() => promise);
  backend.queues.set(table, queue);
  return release;
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const workout: Workout = { id: 'workout-1', user_id: 'user-1', split_day_id: null, date: '2026-11-03', notes: null, completed: false, sets: [] };
const plan = { id: 'plan-1', workout_id: workout.id, day_label: 'Pull', items: [] };

beforeEach(() => {
  resetAppData();
  backend.queues.clear();
  backend.writes.length = 0;
  backend.reads.length = 0;
  backend.client.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } }, error: null });
});

describe('all workout Start routes coordinate', () => {
  it('creates one workout for concurrent flexible, quick-start and program starts', async () => {
    const releaseExisting = hold('workouts');
    answer('workouts', workout);
    answer('workouts', workout);
    answer('workout_day_plans', plan);
    const store = useAppStore.getState();
    const flexible = store.startFlexibleWorkout('Pull');
    await flush();
    const quickStart = store.startFlexibleWorkoutFromTemplate('Push');
    const program = store.startWorkout('split-day-1');
    releaseExisting({ data: null, error: null });
    expect(await Promise.all([flexible, quickStart, program])).toEqual([workout, workout, workout]);
    expect(backend.writes).toEqual(['workouts.insert', 'workout_day_plans.insert']);
    expect(useAppStore.getState().currentWorkout).toEqual(workout);
  });

  it('preserves the flexible-start refusal when a program start wins', async () => {
    const releaseExisting = hold('workouts');
    const programWorkout = { ...workout, split_day_id: 'split-day-1' };
    answer('workouts', programWorkout);
    answer('workouts', programWorkout);
    answer('split_exercises', []);
    const program = useAppStore.getState().startWorkout('split-day-1');
    await flush();
    const flexible = useAppStore.getState().startFlexibleWorkout('Pull');
    releaseExisting({ data: null, error: null });
    expect(await program).toEqual(programWorkout);
    expect(await flexible).toBeNull();
    expect(backend.writes).toEqual(['workouts.insert']);
  });

  it('releases a failed shared attempt so either route can retry', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const releaseExisting = hold('workouts');
    const first = useAppStore.getState().startFlexibleWorkout('Pull');
    const second = useAppStore.getState().startWorkout('split-day-1');
    const failed = Promise.allSettled([first, second]);
    releaseExisting({ data: null, error: new Error('offline') });
    expect((await failed).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    answer('workouts', null);
    answer('workouts', workout);
    answer('workouts', workout);
    answer('workout_day_plans', plan);
    expect(await useAppStore.getState().startFlexibleWorkout('Pull')).toEqual(workout);
    expect(backend.writes.filter((write) => write === 'workouts.insert')).toHaveLength(1);
    quiet.mockRestore();
  });

  it('does not make a new account join the previous account’s start', async () => {
    const releaseOld = hold('workouts');
    const old = useAppStore.getState().startFlexibleWorkout('Old');
    const oldResult = old.catch((error: unknown) => error);
    await flush();
    resetAppData();
    backend.client.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-2' } } }, error: null });
    const nextWorkout = { ...workout, id: 'workout-2', user_id: 'user-2' };
    answer('workouts', null);
    answer('workouts', nextWorkout);
    answer('workouts', nextWorkout);
    answer('workout_day_plans', { ...plan, workout_id: nextWorkout.id });
    expect(await useAppStore.getState().startFlexibleWorkout('New')).toEqual(nextWorkout);
    releaseOld({ data: null, error: null });
    expect(await oldResult).toBeInstanceOf(Error);
    expect(useAppStore.getState().currentWorkout).toEqual(nextWorkout);
  });
});

describe('starting a program day changed before it started', () => {
  const started = { ...workout, split_day_id: 'split-day-1' };
  const item = (exercise_id: string, order: number, more: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
    exercise_id, exercise_name: exercise_id, order, target_sets: 2, target_reps_min: 8, target_reps_max: 10, notes: null, hidden: false, superset_group_id: null, ...more,
  });
  const items = [item('row', 0), item('bench', 1, { skipped: true })];

  it('saves its sets and its own plan together, and never reads the program day', async () => {
    const saved = { id: 'plan-1', workout_id: started.id, day_label: 'Workout', items };
    answer('workouts', null);
    answer('workouts', started);
    answer('sets', []);
    answer('workout_day_plans', saved);
    expect(await useAppStore.getState().startWorkout('split-day-1', items)).toEqual(started);
    expect(backend.writes).toEqual(['workouts.insert', 'workout_day_plans.insert', 'sets.insert']);
    expect(backend.reads).not.toContain('split_exercises');
    expect(backend.inserted.sets).toEqual([
      ...[1, 2].map((set_number) => expect.objectContaining({ exercise_id: 'row', set_number })),
      ...[1, 2].map((set_number) => expect.objectContaining({ exercise_id: 'bench', set_number })),
    ]);
    expect(backend.inserted.workout_day_plans).toMatchObject({ workout_id: started.id, items: [{ exercise_id: 'row' }, { exercise_id: 'bench', skipped: true }] });
    expect(useAppStore.getState().currentWorkoutDayPlan?.items.map((entry) => [entry.exercise_id, Boolean(entry.skipped)])).toEqual([['row', false], ['bench', true]]);
  });

  it('waits for the customized plan before creating sets and acknowledges only the created workout', async () => {
    answer('workouts', null);
    answer('workouts', started);
    const release = hold('workout_day_plans');
    answer('sets', []);
    const created = vi.fn();
    const starting = useAppStore.getState().startWorkout('split-day-1', [...items, items[0]], created);
    await flush();
    expect(backend.writes).toEqual(['workouts.insert', 'workout_day_plans.insert']);
    expect(created).not.toHaveBeenCalled();
    release({ data: { ...plan, items }, error: null });
    await starting;
    expect(created).toHaveBeenCalledWith(started.id);
    expect(backend.inserted.sets).toHaveLength(4);
    expect(useAppStore.getState().currentWorkoutDayPlan?.items).toHaveLength(2);
  });

  it('never consumes a local plan when resuming another device’s session', async () => {
    const created = vi.fn();
    answer('workouts', { ...started, created_at: new Date().toISOString(), sets: [{ id: 'saved' }] });
    await useAppStore.getState().startWorkout('split-day-1', items, created);
    expect(created).not.toHaveBeenCalled();
    expect(backend.writes).toEqual([]);
  });

  it('leaves no workout behind when the changes cannot be saved', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer('workouts', null);
    answer('workouts', started);
    answer('sets', []);
    answer('workout_day_plans', null, new Error('offline'));
    await expect(useAppStore.getState().startWorkout('split-day-1', items)).rejects.toThrow();
    expect(backend.writes).toContain('workouts.delete');
    expect(backend.writes).not.toContain('sets.insert');
    expect(useAppStore.getState().currentWorkout).toBeNull();
    quiet.mockRestore();
  });

  it('starts from the program day, with no plan of its own, when nothing was changed', async () => {
    answer('workouts', null);
    answer('workouts', started);
    answer('split_exercises', [{ exercise_id: 'bench', target_sets: 1 }]);
    answer('sets', []);
    await useAppStore.getState().startWorkout('split-day-1');
    expect(backend.reads).toContain('split_exercises');
    expect(backend.writes).toEqual(['workouts.insert', 'sets.insert']);
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });
});
