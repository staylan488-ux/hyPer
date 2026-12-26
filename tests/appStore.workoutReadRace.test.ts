import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Workout, WorkoutSet } from '@/types';

import { answer, backend, flush, hold } from './helpers/queuedSupabase';

vi.mock('@/lib/supabase', () => import('./helpers/queuedSupabase'));

import { prepareWorkoutFinish } from '@/lib/workoutFinish';
import { resetAppData, useAppStore } from '@/stores/appStore';

const openSet: WorkoutSet = {
  id: 'set-1', workout_id: 'workout-1', exercise_id: 'exercise-1', set_number: 1,
  weight: null, reps: null, rpe: null, completed: false, completed_at: null,
};

const loggedSet: WorkoutSet = {
  ...openSet, weight: 100, reps: 8, rpe: 8, completed: true, completed_at: '2026-09-30T10:00:00.000Z',
};

function workoutWith(set: WorkoutSet): Workout {
  return {
    id: 'workout-1', user_id: 'user-1', split_day_id: null, date: '2026-09-30',
    notes: null, completed: false, created_at: new Date().toISOString(), sets: [set],
  };
}

beforeEach(() => {
  backend.reset();
  useAppStore.setState({
    currentWorkout: workoutWith(openSet),
    currentWorkoutDayPlan: null,
    calculateWeeklyVolume: async () => {},
  });
});

describe('fetchCurrentWorkout against overlapping workout writes', () => {
  it('tracks a store set correction through a Finish confirmation', async () => {
    useAppStore.setState({ currentWorkout: workoutWith(loggedSet) });
    const releaseSave = hold('sets');
    const save = useAppStore.getState().logSet('set-1', 110, 8, 8);
    const confirm = prepareWorkoutFinish('workout-1', () => {
      const workout = useAppStore.getState().currentWorkout;
      return workout ? { workoutId: workout.id, weight: workout.sets[0].weight } : null;
    });
    releaseSave({ data: { ...loggedSet, weight: 110 }, error: null, status: 200 });
    await save;
    expect(await confirm()).toEqual({ kind: 'ready', session: { workoutId: 'workout-1', weight: 110 } });
  });

  it('retains a failed store save until its already-open Finish confirmation resolves', async () => {
    const releaseSave = hold('sets');
    const save = useAppStore.getState().logSet('set-1', 100, 8, 8).catch(() => undefined);
    const confirm = prepareWorkoutFinish('workout-1', () => ({ workoutId: 'workout-1' }));
    releaseSave({ data: null, error: new Error('offline'), status: 400 });
    await save;
    expect(await confirm()).toEqual({ kind: 'save-failed' });
  });

  it('keeps a set logged while an older read was in flight', async () => {
    const releaseRead = hold('workouts');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    answer('sets', loggedSet, null, 200);
    await useAppStore.getState().logSet('set-1', 100, 8, 8);
    expect(useAppStore.getState().currentWorkout?.sets[0].completed).toBe(true);

    // The read saw the row from before the save.
    releaseRead({ data: workoutWith(openSet), error: null });
    await read;

    expect(useAppStore.getState().currentWorkout?.sets[0]).toMatchObject({ completed: true, weight: 100, reps: 8 });
    expect(backend.calls).not.toContain('workout_day_plans');
  });

  it('drops a read that started while the set was saving and answered after it', async () => {
    const releaseSave = hold('sets');
    const save = useAppStore.getState().logSet('set-1', 100, 8, 8);
    await flush();

    const releaseRead = hold('workouts');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    releaseSave({ data: loggedSet, error: null, status: 200 });
    await save;
    releaseRead({ data: workoutWith(openSet), error: null });
    await read;

    expect(useAppStore.getState().currentWorkout?.sets[0].completed).toBe(true);
  });

  it('does not bring a finished workout back as active', async () => {
    const releaseRead = hold('workouts');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    answer('workouts', null, null, 204);
    await useAppStore.getState().completeWorkout();
    expect(useAppStore.getState().currentWorkout).toBeNull();

    // The read saw the workout before completion committed.
    releaseRead({ data: workoutWith(loggedSet), error: null });
    await read;

    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('replaces the store and loads the day plan when nothing was written meanwhile', async () => {
    const serverWorkout = workoutWith(loggedSet);
    answer('workouts', serverWorkout);
    answer('workout_day_plans', { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [] });

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toEqual(serverWorkout);
    expect(useAppStore.getState().currentWorkoutDayPlan).toMatchObject({ id: 'plan-1', day_label: 'Push' });
  });

  it('clears the store when the server has no active workout', async () => {
    answer('workouts', null);

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toBeNull();
  });

  it('keeps a day plan edit made while the plan read was in flight', async () => {
    const plan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [] };
    useAppStore.setState({ currentWorkoutDayPlan: plan });
    const releaseRead = hold('workout_day_plans');
    const read = useAppStore.getState().fetchCurrentWorkoutDayPlan('workout-1');
    await flush();

    answer('workout_day_plans', { ...plan, day_label: 'Pull' });
    await useAppStore.getState().setFlexibleWorkoutLabel('Pull');
    expect(useAppStore.getState().currentWorkoutDayPlan?.day_label).toBe('Pull');

    releaseRead({ data: plan, error: null });
    await read;

    expect(useAppStore.getState().currentWorkoutDayPlan?.day_label).toBe('Pull');
  });
});

describe('restoring flexible sessions with their required plan', () => {
  const plan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [] };

  it('does not expose a cold session until its plan is available', async () => {
    useAppStore.setState({ currentWorkout: null });
    answer('workouts', workoutWith(openSet));
    const releasePlan = hold('workout_day_plans');

    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();
    expect(useAppStore.getState().currentWorkout).toBeNull();

    releasePlan({ data: plan, error: null });
    await read;

    expect(useAppStore.getState().currentWorkout?.id).toBe('workout-1');
    expect(useAppStore.getState().currentWorkoutDayPlan).toEqual(plan);
    expect(backend.mutations).toEqual([]);
  });

  it.each([
    ['missing', null],
    ['unreadable', { message: 'offline' }],
  ])('leaves Start available when a cold session has a %s plan', async (_label, error) => {
    const loggedError = vi.spyOn(console, 'error').mockImplementation(() => {});
    useAppStore.setState({ currentWorkout: null });
    answer('workouts', workoutWith(openSet));
    answer('workout_day_plans', null, error);

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
    expect(backend.mutations).toEqual([]);
    loggedError.mockRestore();
  });

  it.each([
    ['missing', null],
    ['unreadable', { message: 'offline' }],
  ])('preserves a usable warm session when its refreshed plan is %s', async (_label, error) => {
    const loggedError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warmWorkout = workoutWith(loggedSet);
    useAppStore.setState({ currentWorkout: warmWorkout, currentWorkoutDayPlan: plan });
    answer('workouts', workoutWith(openSet));
    answer('workout_day_plans', null, error);

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toBe(warmWorkout);
    expect(useAppStore.getState().currentWorkoutDayPlan).toBe(plan);
    expect(backend.mutations).toEqual([]);
    loggedError.mockRestore();
  });

  it('does not treat a cached plan for another workout as a usable session', async () => {
    useAppStore.setState({ currentWorkoutDayPlan: { ...plan, workout_id: 'another-workout' } });
    answer('workouts', workoutWith(openSet));
    answer('workout_day_plans', null);

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('continues to restore a split session without a day plan', async () => {
    const splitWorkout = { ...workoutWith(openSet), split_day_id: 'split-day-1' };
    answer('workouts', splitWorkout);
    answer('workout_day_plans', null);

    await useAppStore.getState().fetchCurrentWorkout();

    expect(useAppStore.getState().currentWorkout).toEqual(splitWorkout);
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('does not restore a session finished while its required plan was loading', async () => {
    answer('workouts', workoutWith(loggedSet));
    const releasePlan = hold('workout_day_plans');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    answer('workouts', null, null, 204);
    await useAppStore.getState().completeWorkout();
    releasePlan({ data: plan, error: null });
    await read;

    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('does not restore an old account session after its required plan finishes loading', async () => {
    answer('workouts', workoutWith(loggedSet));
    const releasePlan = hold('workout_day_plans');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    resetAppData();
    releasePlan({ data: plan, error: null });
    await read;

    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it.each([
    ['object', plan],
    ['array', [plan]],
  ])('restores an embedded %s day plan in one roundtrip without querying workout_day_plans', async (_shape, embedded) => {
    useAppStore.setState({ currentWorkout: null, currentWorkoutDayPlan: null });
    const base = workoutWith(loggedSet);
    answer('workouts', { ...base, workout_day_plans: embedded });

    await useAppStore.getState().fetchCurrentWorkout();

    expect(backend.calls).toEqual(['workouts']);
    expect(useAppStore.getState().currentWorkout).toEqual(base);
    expect(useAppStore.getState().currentWorkoutDayPlan).toEqual(plan);
  });

  it('restores a split workout with embedded null day plan in one roundtrip', async () => {
    useAppStore.setState({ currentWorkout: null, currentWorkoutDayPlan: plan });
    const splitWorkout = { ...workoutWith(openSet), split_day_id: 'split-day-1' };
    answer('workouts', { ...splitWorkout, workout_day_plans: null });

    await useAppStore.getState().fetchCurrentWorkout();

    expect(backend.calls).toEqual(['workouts']);
    expect(useAppStore.getState().currentWorkout).toEqual(splitWorkout);
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('leaves Start available when a flexible workout embeds workout_day_plans: null', async () => {
    useAppStore.setState({ currentWorkout: null, currentWorkoutDayPlan: null });
    answer('workouts', { ...workoutWith(openSet), workout_day_plans: null });

    await useAppStore.getState().fetchCurrentWorkout();

    expect(backend.calls).toEqual(['workouts']);
    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });
});

describe('starting and finishing a session', () => {
  it('ignores a late restore across starting and finishing a quick start', async () => {
    useAppStore.setState({ currentWorkout: null });
    const releaseRead = hold('workouts');
    const read = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    // Train: no open workout, the insert, then the finish.
    answer('workouts', null);
    answer('workouts', { ...workoutWith(openSet), sets: undefined });
    const plan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [] };
    answer('workout_day_plans', plan);
    await useAppStore.getState().startFlexibleWorkout('Push');
    expect(useAppStore.getState().currentWorkout?.id).toBe('workout-1');
    answer('workouts', null, null, 204);
    await useAppStore.getState().completeWorkout();
    releaseRead({ data: { ...workoutWith(openSet), workout_day_plans: [plan] }, error: null });
    await read;
    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });
});
