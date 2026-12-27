import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FlexiblePlanItem, Workout } from '@/types';

import { answer, backend, flush, hold, supabase } from './helpers/queuedSupabase';

vi.mock('@/lib/supabase', () => import('./helpers/queuedSupabase'));

const { rpc } = supabase;

import { resetAppData, useAppStore } from '@/stores/appStore';

const workout: Workout = { id: 'workout-1', user_id: 'user-1', split_day_id: null, date: '2026-11-03', notes: null, completed: false, sets: [] };
const plan = { id: 'plan-1', workout_id: workout.id, day_label: 'Pull', items: [] };

beforeEach(() => {
  resetAppData();
  backend.reset();
});

describe('all workout Start routes coordinate', () => {
  it('creates one workout for concurrent flexible, quick-start and program starts', async () => {
    const releaseExisting = hold('workouts');
    answer('workouts', workout);
    answer('workout_day_plans', plan);
    const store = useAppStore.getState();
    const flexible = store.startFlexibleWorkout('Pull');
    await flush();
    const quickStart = store.startFlexibleWorkout('Push', 'Push');
    const program = store.startWorkout('split-day-1');
    releaseExisting({ data: null, error: null });
    expect(await Promise.all([flexible, quickStart, program])).toEqual([workout, workout, workout]);
    expect(backend.mutations).toEqual(['workouts.insert', 'workout_day_plans.insert']);
    expect(useAppStore.getState().currentWorkout).toEqual(workout);
  });

  it('preserves the flexible-start refusal when a program start wins', async () => {
    const releaseExisting = hold('workouts');
    const programWorkout = { ...workout, split_day_id: 'split-day-1' };
    answer('workouts', programWorkout);
    answer('split_exercises', []);
    const program = useAppStore.getState().startWorkout('split-day-1');
    await flush();
    const flexible = useAppStore.getState().startFlexibleWorkout('Pull');
    releaseExisting({ data: null, error: null });
    expect(await program).toEqual(programWorkout);
    expect(await flexible).toBeNull();
    expect(backend.mutations).toEqual(['workouts.insert']);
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
    answer('workout_day_plans', plan);
    expect(await useAppStore.getState().startFlexibleWorkout('Pull')).toEqual(workout);
    expect(backend.mutations.filter((write) => write === 'workouts.insert')).toHaveLength(1);
    quiet.mockRestore();
  });

  it('does not make a new account join the previous account’s start', async () => {
    const releaseOld = hold('workouts');
    const old = useAppStore.getState().startFlexibleWorkout('Old');
    const oldResult = old.catch((error: unknown) => error);
    await flush();
    resetAppData();
    supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-2' } } }, error: null });
    const nextWorkout = { ...workout, id: 'workout-2', user_id: 'user-2' };
    answer('workouts', null);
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

  const saved = { ...plan, day_label: 'Workout', items };
  const sets = ['row', 'bench'].flatMap(exercise_id => [1, 2].map(set_number => ({
    id: `${exercise_id}-${set_number}`, workout_id: started.id, exercise_id, set_number, completed: false,
  })));
  it('saves the customized plan with its sets and never reads the program day', async () => {
    answer('workouts', null);
    answer('workouts', started);
    rpc.mockResolvedValueOnce({ data: { plan: saved, sets }, error: null });
    expect(await useAppStore.getState().startWorkout('split-day-1', items)).toEqual({ ...started, sets });
    expect(backend.mutations).toEqual(['workouts.insert']);
    expect(backend.calls).not.toContain('split_exercises');
    expect(rpc).toHaveBeenCalledExactlyOnceWith('start_planned_workout', {
      p_workout_id: started.id, p_day_label: 'Workout', p_items: items,
    });
    expect(useAppStore.getState().currentWorkoutDayPlan?.items.map((entry) => [entry.exercise_id, Boolean(entry.skipped)])).toEqual([['row', false], ['bench', true]]);
  });

  it('waits for the customized plan and its sets and acknowledges only the created workout', async () => {
    answer('workouts', null);
    answer('workouts', started);
    let release!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const created = vi.fn();
    const starting = useAppStore.getState().startWorkout('split-day-1', [...items, items[0]], created);
    await flush();
    expect(rpc.mock.calls[0][1].p_items).toHaveLength(2);
    expect(created).not.toHaveBeenCalled();
    release({ data: { plan: saved, sets }, error: null });
    await starting;
    expect(created).toHaveBeenCalledWith(started.id);
    expect(useAppStore.getState().currentWorkout?.sets).toHaveLength(4);
    expect(useAppStore.getState().currentWorkoutDayPlan?.items).toHaveLength(2);
  });

  it('resumes the saved plan and sets when the first confirmation went missing', async () => {
    answer('workouts', null);
    answer('workouts', started);
    rpc.mockResolvedValueOnce({ data: null, error: new Error('lost response') }).mockResolvedValueOnce({ data: false, error: null });
    await expect(useAppStore.getState().startWorkout('split-day-1', items)).rejects.toThrow();
    answer('workouts', { ...started, sets, created_at: new Date().toISOString(), workout_day_plans: saved });
    expect((await useAppStore.getState().startWorkout('split-day-1', items))?.sets).toEqual(sets);
    expect(backend.mutations).toEqual(['workouts.insert']);
    expect(rpc.mock.calls.map(call => call[0])).toEqual(['start_planned_workout', 'discard_empty_workout']);
  });

  it('never consumes a local plan when resuming another device’s session', async () => {
    const created = vi.fn();
    answer('workouts', { ...started, created_at: new Date().toISOString(), sets: [{ id: 'saved' }] });
    await useAppStore.getState().startWorkout('split-day-1', items, created);
    expect(created).not.toHaveBeenCalled();
    expect(backend.mutations).toEqual([]);
  });

  it('leaves no workout behind when the changes cannot be saved', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer('workouts', null);
    answer('workouts', started);
    rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') }).mockResolvedValueOnce({ data: true, error: null });
    await expect(useAppStore.getState().startWorkout('split-day-1', items)).rejects.toThrow();
    expect(rpc).toHaveBeenLastCalledWith('discard_empty_workout', { p_workout_id: started.id, p_split_day_id: 'split-day-1' });
    expect(backend.mutations).not.toContain('workouts.delete');
    expect(backend.mutations).not.toContain('sets.insert');
    expect(useAppStore.getState().currentWorkout).toBeNull();
    quiet.mockRestore();
  });

  it('starts from the program day, with no plan of its own, when nothing was changed', async () => {
    answer('workouts', null);
    answer('workouts', started);
    answer('split_exercises', [{ exercise_id: 'bench', target_sets: 1 }]);
    answer('sets', []);
    await useAppStore.getState().startWorkout('split-day-1');
    expect(backend.calls).toContain('split_exercises');
    expect(backend.mutations).toEqual(['workouts.insert', 'sets.insert']);
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });
});
