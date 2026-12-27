import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Split, Workout, WorkoutSet } from '@/types';

import { answer, backend, flush, hold, supabase } from './helpers/queuedSupabase';

vi.mock('@/lib/supabase', () => import('./helpers/queuedSupabase'));

import { resetAppData, useAppStore } from '@/stores/appStore';

const callsTo = (table: string) => backend.calls.filter((name) => name === table).length;

function split(name: string): Split {
  return {
    id: 'split-1', user_id: 'user-1', name, days_per_week: 3, is_active: true,
    created_at: '2026-09-01T00:00:00.000Z', days: [],
  } as unknown as Split;
}

const openSet: WorkoutSet = {
  id: 'set-1', workout_id: 'workout-1', exercise_id: 'exercise-1', set_number: 1,
  weight: null, reps: null, rpe: null, completed: false, completed_at: null,
};
const livePlan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Arms', items: [] };

function workoutWith(set: WorkoutSet): Workout {
  return {
    id: 'workout-1', user_id: 'user-1', split_day_id: null, date: '2026-09-30',
    notes: null, completed: false, created_at: new Date().toISOString(), sets: [set],
  };
}

beforeEach(() => {
  backend.reset();
  resetAppData();
  useAppStore.setState({ workoutMode: 'split' });
});

describe('shared store reads', () => {
  it('does not save a captured workout template into the account returned after a reset', async () => {
    useAppStore.setState({
      currentWorkout: workoutWith(openSet),
      currentWorkoutDayPlan: { id: 'plan', workout_id: 'workout-1', day_label: 'Arms', items: [] },
    });
    let release!: (result: Awaited<ReturnType<typeof supabase.auth.getSession>>) => void;
    supabase.auth.getSession.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const save = useAppStore.getState().saveFlexibleTemplateFromCurrentWorkout();
    resetAppData();
    release({ data: { session: { user: { id: 'user-2' } } }, error: null });
    await save;
    expect(backend.calls).toEqual([]);
  });

  it('ignores an old set-write echo after the same account signs back in', async () => {
    useAppStore.setState({ currentWorkout: workoutWith(openSet) });
    const release = hold('sets');
    const save = useAppStore.getState().updateSet(openSet.id, { weight: 50 });
    await flush();
    resetAppData();
    useAppStore.setState({ currentWorkout: workoutWith({ ...openSet, weight: 100 }) });
    release({ data: null, error: null });
    await save;
    expect(useAppStore.getState().currentWorkout?.sets[0].weight).toBe(100);
  });

  it.each(['fetchSplits', 'fetchWorkoutMode', 'fetchFlexTemplates'] as const)(
    'invalidates %s even when reset happens before its session lookup resolves', async (action) => {
      let release!: (result: Awaited<ReturnType<typeof supabase.auth.getSession>>) => void;
      supabase.auth.getSession.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
      const stale = useAppStore.getState()[action]();
      resetAppData();
      release({ data: { session: { user: { id: 'user-1' } } }, error: null });
      await stale;
      expect(backend.calls).toEqual([]);
      expect(useAppStore.getState().hydratedForUserId).toBeNull();
    },
  );

  it('makes one splits request for concurrent callers', async () => {
    answer('splits', [split('Upper Lower')]);

    await Promise.all([
      useAppStore.getState().fetchSplits(),
      useAppStore.getState().fetchSplits(),
      useAppStore.getState().fetchSplits(),
    ]);

    expect(callsTo('splits')).toBe(1);
    expect(useAppStore.getState().activeSplit?.name).toBe('Upper Lower');
  });

  it('updates splits locally on delete, and a read from before it cannot restore the deleted split', async () => {
    const existing = split('Old name');
    useAppStore.setState({ splits: [existing], activeSplit: existing });
    const releaseOld = hold('splits');
    const mountRead = useAppStore.getState().fetchSplits();
    await flush();

    answer('splits', null); // the delete
    await expect(useAppStore.getState().deleteSplit('split-1')).resolves.toEqual({ ok: true });
    expect(useAppStore.getState().splits).toEqual([]);
    expect(useAppStore.getState().activeSplit).toBeNull();

    releaseOld({ data: [split('Old name')], error: null });
    await mountRead;

    expect(callsTo('splits')).toBe(2);
    expect(useAppStore.getState().splits).toEqual([]);
    expect(useAppStore.getState().activeSplit).toBeNull();
  });

  it('reads splits again on a forced fetch, and an older in-flight read cannot overwrite it', async () => {
    const releaseOld = hold('splits');
    const mountRead = useAppStore.getState().fetchSplits();
    await flush();

    answer('splits', [split('Renamed')]);
    await useAppStore.getState().fetchSplits({ force: true });
    expect(useAppStore.getState().activeSplit?.name).toBe('Renamed');

    releaseOld({ data: [split('Old name')], error: null });
    await mountRead;

    expect(callsTo('splits')).toBe(2);
    expect(useAppStore.getState().activeSplit?.name).toBe('Renamed');
  });

  it('does not reuse a failed read', async () => {
    answer('splits', null, { message: 'offline' });
    await useAppStore.getState().fetchSplits();
    answer('splits', [split('Upper Lower')]);
    await useAppStore.getState().fetchSplits();

    expect(callsTo('splits')).toBe(2);
    expect(useAppStore.getState().activeSplit?.name).toBe('Upper Lower');
  });

  it('makes one live workout and one day plan request for concurrent callers', async () => {
    answer('workouts', workoutWith(openSet));
    answer('workout_day_plans', livePlan);
    answer('workout_day_plans', livePlan);

    await Promise.all([
      useAppStore.getState().fetchCurrentWorkout(),
      useAppStore.getState().fetchCurrentWorkout(),
    ]);
    await Promise.all([
      useAppStore.getState().fetchCurrentWorkoutDayPlan('workout-1'),
      useAppStore.getState().fetchCurrentWorkoutDayPlan('workout-1'),
    ]);

    expect(callsTo('workouts')).toBe(1);
    expect(callsTo('workout_day_plans')).toBe(2); // one inside the workout read, one shared pair
    expect(useAppStore.getState().currentWorkout?.id).toBe('workout-1');
  });

  it('does not join a live workout read that started before a set was logged', async () => {
    useAppStore.setState({ currentWorkout: workoutWith(openSet) });
    const releaseOld = hold('workouts');
    const oldRead = useAppStore.getState().fetchCurrentWorkout();
    await flush();

    const logged = { ...openSet, weight: 100, reps: 8, rpe: 8, completed: true, completed_at: '2026-09-30T10:00:00.000Z' };
    answer('sets', logged, null, 200);
    await useAppStore.getState().logSet('set-1', 100, 8, 8);

    answer('workouts', workoutWith(logged));
    answer('workout_day_plans', livePlan);
    await useAppStore.getState().fetchCurrentWorkout();
    releaseOld({ data: workoutWith(openSet), error: null });
    await oldRead;

    expect(callsTo('workouts')).toBe(2);
    expect(useAppStore.getState().currentWorkout?.sets[0].completed).toBe(true);
  });

  it('shares the mode read, and a mode switch made meanwhile wins', async () => {
    const release = hold('program_preferences');
    const reads = Promise.all([
      useAppStore.getState().fetchWorkoutMode(),
      useAppStore.getState().fetchWorkoutMode(),
    ]);
    await flush();

    answer('program_preferences', null);
    await useAppStore.getState().setWorkoutMode('flexible');
    release({ data: { workout_mode: 'split' }, error: null });
    await reads;

    expect(callsTo('program_preferences')).toBe(2); // one shared read, one save
    expect(useAppStore.getState().workoutMode).toBe('flexible');
  });

  it('shares the templates read and updates locally on delete without a redundant reload', async () => {
    const template = { id: 'template-1', user_id: 'user-1', label: 'Arms', items: [] };
    const kept = { ...template, id: 'template-2', label: 'Legs' };
    answer('flex_day_templates', [template, kept]);
    await Promise.all([
      useAppStore.getState().fetchFlexTemplates(),
      useAppStore.getState().fetchFlexTemplates(),
    ]);
    expect(callsTo('flex_day_templates')).toBe(1);

    const releaseOld = hold('flex_day_templates');
    const staleRead = useAppStore.getState().fetchFlexTemplates();
    await flush();

    answer('flex_day_templates', null); // the delete
    await useAppStore.getState().deleteFlexTemplate('template-1');

    releaseOld({ data: [template, kept], error: null });
    await staleRead;

    expect(callsTo('flex_day_templates')).toBe(3); // initial read, stale in-flight read, delete (no post-delete reload)
    // Program's swipe reads success from the list. Only the deleted quick start should leave it.
    expect(useAppStore.getState().flexTemplates).toEqual([kept]);
  });

  it('replaces the confirmed quick start by its identity even when the spelling changes case', async () => {
    const target = { id: 'target', user_id: 'user-1', label: 'Push', items: [] };
    const source = { ...target, id: 'source', label: 'Legs', items: [{ exercise_id: 'squat', order: 0, target_sets: 3, notes: null }] };
    useAppStore.setState({ flexTemplates: [source, target] });
    const { renameFlexTemplate } = useAppStore.getState();

    expect(await renameFlexTemplate(source.id, ' push ')).toEqual({ ok: false, conflictLabel: 'Push' });
    expect(backend.writes).toHaveLength(0);
    answer('flex_day_templates', { id: target.id });
    answer('flex_day_templates', null);
    expect(await renameFlexTemplate(source.id, ' push ', true)).toEqual({ ok: true });

    // Matching the new spelling by name would insert another row alongside "Push".
    expect(backend.writes).toMatchObject([
      { op: 'update', filters: expect.arrayContaining([['id', target.id], ['user_id', 'user-1']]), payload: { label: 'push', items: source.items } },
      { op: 'delete', filters: expect.arrayContaining([['id', source.id]]) },
    ]);
    expect(useAppStore.getState().flexTemplates).toEqual([{ ...source, id: target.id, label: 'push' }]);
  });

  it('keeps the original quick start if its replacement disappeared before confirmation', async () => {
    const target = { id: 'target', user_id: 'user-1', label: 'Push', items: [] };
    const source = { ...target, id: 'source', label: 'Legs' };
    useAppStore.setState({ flexTemplates: [source, target] });
    answer('flex_day_templates', null);
    expect(await useAppStore.getState().renameFlexTemplate(source.id, 'push', true)).toMatchObject({ ok: false });
    expect(backend.writes).toHaveLength(1);
    expect(useAppStore.getState().flexTemplates).toContain(source);
  });

  it('keeps a quick start whose delete failed', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const template = { id: 'template-1', user_id: 'user-1', label: 'Arms', items: [] };
    useAppStore.setState({ flexTemplates: [template] });

    answer('flex_day_templates', null, { message: 'offline' });
    await useAppStore.getState().deleteFlexTemplate('template-1');

    expect(useAppStore.getState().flexTemplates).toEqual([template]);
    expect(callsTo('flex_day_templates')).toBe(1);
    quiet.mockRestore();
  });
});

describe('hydratedForUserId', () => {
  const loadAll = (store = useAppStore.getState()) => Promise.all([
    store.fetchSplits(),
    store.fetchCurrentWorkout(),
    store.fetchWorkoutMode(),
  ]);

  it('names the account once splits, the live workout and the mode have all loaded', async () => {
    answer('splits', [split('Upper Lower')]);
    answer('workouts', null);
    const releaseMode = hold('program_preferences');
    const loading = loadAll();
    await flush();
    expect(useAppStore.getState().hydratedForUserId).toBeNull();
    expect(useAppStore.getState().workoutLoadedForUserId).toBe('user-1');

    releaseMode({ data: { workout_mode: 'split' }, error: null });
    await loading;

    expect(useAppStore.getState().hydratedForUserId).toBe('user-1');
  });

  it('stays unset while one of the reads keeps failing', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer('splits', [split('Upper Lower')]);
    answer('workouts', null, { message: 'offline' });
    answer('program_preferences', null);
    await loadAll();
    quiet.mockRestore();

    expect(useAppStore.getState().hydratedForUserId).toBeNull();
  });

  it('is cleared by a reset, and a read still running from before it cannot restore it', async () => {
    answer('splits', [split('Upper Lower')]);
    answer('workouts', null);
    answer('program_preferences', null);
    await loadAll();
    expect(useAppStore.getState().hydratedForUserId).toBe('user-1');

    const releaseSplits = hold('splits');
    const releaseWorkout = hold('workouts');
    const releaseMode = hold('program_preferences');
    const stale = loadAll();
    await flush();

    resetAppData();
    releaseSplits({ data: [split('Previous account')], error: null });
    releaseWorkout({ data: { ...workoutWith(openSet), workout_day_plans: livePlan }, error: null });
    releaseMode({ data: { workout_mode: 'flexible' }, error: null });
    await stale;

    const state = useAppStore.getState();
    expect(state.hydratedForUserId).toBeNull();
    expect(state.workoutLoadedForUserId).toBeNull();
    expect(state.splits).toEqual([]);
    expect(state.currentWorkout).toBeNull();
    expect(state.currentWorkoutDayPlan).toBeNull();
    expect(state.workoutMode).toBe('split');
  });
});

describe('independent snapshot readiness', () => {
  it.each([
    ['workouts', 'fetchCurrentWorkout', 'workoutLoadedForUserId'],
    ['macro_targets', 'fetchMacroTarget', 'macroTargetLoadedForUserId'],
    ['nutrition_profiles', 'fetchNutritionProfile', 'nutritionProfileLoadedForUserId'],
  ] as const)('%s distinguishes an unread value from a successful empty read', async (table, action, marker) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer(table, null, { message: 'offline' });
    await useAppStore.getState()[action]();
    expect(useAppStore.getState()[marker]).toBeNull();

    answer(table, null);
    await useAppStore.getState()[action]();
    expect(useAppStore.getState()[marker]).toBe('user-1');

    answer(table, null, { message: 'offline' });
    await useAppStore.getState()[action]();
    expect(useAppStore.getState()[marker]).toBe('user-1');
    resetAppData();
    expect(useAppStore.getState()[marker]).toBeNull();
    quiet.mockRestore();
  });

  it('does not let old nutrition reads mark the next account ready', async () => {
    const releaseTarget = hold('macro_targets');
    const releaseProfile = hold('nutrition_profiles');
    const reading = Promise.all([useAppStore.getState().fetchMacroTarget(), useAppStore.getState().fetchNutritionProfile()]);
    await flush();
    resetAppData();
    releaseTarget({ data: null, error: null });
    releaseProfile({ data: null, error: null });
    await reading;
    expect(useAppStore.getState().macroTargetLoadedForUserId).toBeNull();
    expect(useAppStore.getState().nutritionProfileLoadedForUserId).toBeNull();
  });
});
