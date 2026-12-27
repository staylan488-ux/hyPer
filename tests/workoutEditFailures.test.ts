import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Exercise, FlexiblePlanItem, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

const backend = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } }));
vi.mock('@/lib/supabase', () => ({ supabase: backend }));
import { useAppStore } from '@/stores/appStore';
import { runWorkoutEdit } from '@/lib/workoutEdit';

type Result = { data: unknown; error: unknown };
function query(result: Result) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'neq', 'in', 'order', 'limit', 'insert', 'update', 'delete']) chain[method] = vi.fn(() => chain);
  chain.single = vi.fn(async () => result);
  chain.maybeSingle = vi.fn(async () => result);
  chain.then = (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}
const item = (id: string): FlexiblePlanItem => ({ exercise_id: id, order: 0, target_sets: 2, notes: null });
const makeWorkout = (): Workout => ({ id: 'workout', user_id: 'user', split_day_id: null, notes: null, completed: false, date: '2026-10-04', created_at: new Date().toISOString(), sets: [] });
const makePlan = (): WorkoutDayPlan => ({ id: 'plan', workout_id: 'workout', day_label: 'Pull', items: [item('row')] });
const row: Exercise = { id: 'row', name: 'Row', muscle_group: 'back', muscle_group_secondary: null, equipment: 'cable', is_compound: true };
const makeSet = (number: number, completed = true): WorkoutSet => ({ id: `s${number}`, workout_id: 'workout', exercise_id: 'row', set_number: number, weight: completed ? 50 : null, reps: completed ? 8 : null, rpe: null, completed, completed_at: completed ? '2026-10-04T10:00:00Z' : null });
const actions = { ...useAppStore.getState() };

beforeEach(() => {
  backend.from.mockReset();
  backend.rpc.mockReset().mockResolvedValue({ data: true, error: null });
  backend.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user' } } } });
  useAppStore.setState({ ...actions, currentWorkout: null, currentWorkoutDayPlan: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('History edit failure and retry', () => {
  it('does not finish a workout after a failed superset set insert, and syncs completion once sets are added', async () => {
    const workout = makeWorkout();
    workout.sets = [makeSet(1), makeSet(2)];
    const plan = makePlan();
    const curl: Exercise = { ...row, id: 'curl', name: 'Curl' };
    let failInsert = true;
    backend.from.mockImplementation((table: string) => {
      if (table === 'workout_day_plans') {
        const chain = query({ data: plan, error: null });
        chain.update = vi.fn((patch: { items: FlexiblePlanItem[] }) => { plan.items = patch.items; return chain; });
        return chain;
      }
      if (table === 'sets') {
        let exerciseFilter: string | null = null;
        const chain = query({ data: workout.sets, error: null });
        chain.eq = vi.fn((column: string, value: unknown) => {
          if (column === 'exercise_id') exerciseFilter = String(value);
          return chain;
        });
        chain.then = (resolve: (value: Result) => unknown) => {
          const data = exerciseFilter
            ? workout.sets.filter((entry) => entry.exercise_id === exerciseFilter)
            : workout.sets;
          return Promise.resolve({ data, error: null }).then(resolve);
        };
        chain.insert = vi.fn((input: { exercise_id: string; set_number: number } | Array<{ exercise_id: string; set_number: number }>) => {
          if (failInsert) return query({ data: null, error: { message: 'offline' } });
          const rows = Array.isArray(input) ? input : [input];
          const created = rows.map((entry) => ({
            ...makeSet(entry.set_number, false),
            id: `${entry.exercise_id}-${entry.set_number}`,
            exercise_id: entry.exercise_id,
          }));
          workout.sets.push(...created);
          return query({ data: Array.isArray(input) ? created : created[0], error: null });
        });
        return chain;
      }
      if (table === 'workouts') {
        const chain = query({ data: workout, error: null });
        chain.update = vi.fn((patch: Partial<Workout>) => { Object.assign(workout, patch); return chain; });
        return chain;
      }
      throw new Error(table);
    });
    const refresh = vi.fn(async (syncCompletion: boolean) => {
      if (syncCompletion) await useAppStore.getState().syncWorkoutCompletion(workout.id);
      await useAppStore.getState().fetchWorkoutById(workout.id);
    });

    expect(await runWorkoutEdit(() => useAppStore.getState().addSupersetToWorkout(workout.id, 'row', curl), refresh)).toBe(false);
    expect(refresh).toHaveBeenLastCalledWith(false);
    expect(plan.items.map((entry) => entry.exercise_id)).toEqual(['row', 'curl']);
    expect(workout.sets).toHaveLength(2);
    expect(workout.completed).toBe(false);

    failInsert = false;
    expect(await runWorkoutEdit(async () => {
      await useAppStore.getState().addSetToWorkout(workout.id, 'curl');
    }, refresh)).toBe(true);
    expect(refresh).toHaveBeenLastCalledWith(true);
    expect(workout.sets.filter((set) => set.exercise_id === 'curl').map((set) => [set.set_number, set.completed])).toEqual([[1, false]]);
    expect(workout.completed).toBe(false);
  });

  it.each(['addSupersetToWorkout', 'clearWorkoutSuperset'] as const)('%s rejects a failed plan write before touching sets', async (action) => {
    const plan = makePlan();
    plan.items[0].superset_group_id = action === 'clearWorkoutSuperset' ? 'group' : null;
    const chain = query({ data: plan, error: null });
    chain.single = vi.fn(async () => ({ data: null, error: { message: 'plan update failed' } }));
    backend.from.mockImplementation((table: string) => {
      if (table !== 'workout_day_plans') throw new Error(`Unexpected write/read to ${table}`);
      return chain;
    });
    const store = useAppStore.getState();
    const request = action === 'addSupersetToWorkout'
      ? store.addSupersetToWorkout('workout', 'row', { ...row, id: 'curl', name: 'Curl' })
      : store.clearWorkoutSuperset('workout', 'row');
    await expect(request).rejects.toThrow('Could not save the workout plan');
    expect(backend.from.mock.calls.every(([table]) => table === 'workout_day_plans')).toBe(true);
  });

  it('never constructs a replacement plan from a failed plan read', async () => {
    backend.from.mockReturnValue(query({ data: null, error: { message: 'read failed' } }));
    await expect(useAppStore.getState().ensureWorkoutDayPlan('workout')).rejects.toThrow('Could not load the workout plan');
    expect(backend.from.mock.calls.map(([table]) => table)).toEqual(['workout_day_plans']);
  });
});

describe('flexible start recovery', () => {
  it.each([true, false])('rolls back a missing initial plan (server error: %s)', async (hasError) => {
    const workout = makeWorkout();
    const plans = query({ data: null, error: hasError ? { message: 'plan failed' } : null });
    let workoutCalls = 0;
    backend.from.mockImplementation((table: string) => {
      if (table === 'workout_day_plans') return plans;
      if (table === 'workouts') {
        workoutCalls++;
        return query({ data: workoutCalls === 1 ? null : workout, error: null });
      }
      throw new Error(table);
    });
    await expect(useAppStore.getState().startFlexibleWorkout('Pull')).rejects.toThrow("Couldn't start the workout");
    expect(backend.rpc).toHaveBeenCalledExactlyOnceWith('discard_empty_workout', { p_workout_id: workout.id, p_split_day_id: null });
    expect(useAppStore.getState().currentWorkout).toBeNull();
    expect(useAppStore.getState().currentWorkoutDayPlan).toBeNull();
  });

  it('replaces an empty orphan and creates a usable new plan', async () => {
    const orphan = { ...makeWorkout(), id: 'orphan' };
    const created = makeWorkout();
    const plan = makePlan();
    let workoutCalls = 0;
    let planCalls = 0;
    backend.from.mockImplementation((table: string) => {
      if (table === 'workouts') {
        workoutCalls++;
        if (workoutCalls === 1) return query({ data: orphan, error: null });
        return query({ data: created, error: null });
      }
      if (table === 'workout_day_plans') return query({ data: ++planCalls === 1 ? null : plan, error: null });
      throw new Error(table);
    });
    expect(await useAppStore.getState().startFlexibleWorkout('Pull')).toEqual(created);
    expect(backend.rpc).toHaveBeenCalledExactlyOnceWith('discard_empty_workout', { p_workout_id: orphan.id, p_split_day_id: null });
    expect(useAppStore.getState().currentWorkoutDayPlan?.id).toBe('plan');
  });

  it('starts the chosen program day after a flexible start saved only an empty workout', async () => {
    const orphan = { ...makeWorkout(), id: 'orphan', workout_day_plans: [] };
    const created = { ...makeWorkout(), split_day_id: 'day' };
    const workouts = [query({ data: orphan, error: null }), query({ data: created, error: null })];
    backend.from.mockImplementation((table: string) => {
      if (table === 'workouts') return workouts.shift();
      if (table === 'split_exercises') return query({ data: [{ exercise_id: 'row', target_sets: 1 }], error: null });
      if (table === 'sets') return query({ data: [makeSet(1, false)], error: null });
      throw new Error(table);
    });
    const saved = await useAppStore.getState().startWorkout('day');
    expect(saved).toEqual({ ...created, sets: [makeSet(1, false)] });
    expect(backend.rpc).toHaveBeenCalledExactlyOnceWith('discard_empty_workout', { p_workout_id: orphan.id, p_split_day_id: null });
    expect(useAppStore.getState().currentWorkout).toEqual(saved);
  });

  it.each([
    ['program', 'notes'], ['program', 'sets'], ['flexible', 'sets'], ['flexible', 'plan'], ['split', 'notes'], ['split', 'sets'],
  ])('resumes the second phone’s %s workout when it saved %s after the empty read', async (route, added) => {
    const orphan = { ...makeWorkout(), split_day_id: route === 'split' ? 'day' : null, workout_day_plans: [] };
    const refreshed = {
      ...orphan, notes: added === 'notes' ? 'New note from the other phone' : null,
      sets: added === 'sets' ? [makeSet(1)] : [], workout_day_plans: added === 'plan' ? [makePlan()] : [],
    };
    let checked = false;
    backend.rpc.mockImplementation(async () => {
      checked = true;
      return { data: false, error: null };
    });
    const writes = vi.fn();
    backend.from.mockImplementation((table: string) => {
      const data = table === 'workouts' ? checked ? refreshed : orphan
        : table === 'sets' ? refreshed.sets : table === 'split_exercises' ? [] : null;
      const builder = query({ data, error: null });
      if (table === 'workouts') builder.insert = builder.delete = writes;
      if (table === 'workout_day_plans') builder.insert = vi.fn(() => query({ data: makePlan(), error: null }));
      return builder;
    });
    const store = useAppStore.getState();
    const result = route === 'flexible' ? await store.startFlexibleWorkout('Pull') : await store.startWorkout('day');
    expect(backend.rpc).toHaveBeenCalledExactlyOnceWith('discard_empty_workout', {
      p_workout_id: orphan.id, p_split_day_id: orphan.split_day_id,
    });
    expect(writes).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id: orphan.id, notes: refreshed.notes, sets: refreshed.sets });
    expect(useAppStore.getState().currentWorkout).toEqual(result);
    if (route !== 'split') expect(useAppStore.getState().currentWorkoutDayPlan).toMatchObject({ id: 'plan' });
  });

  it.each([{ data: null, error: { message: 'offline' } }, { data: null, error: null }, { data: false, error: null }])(
    'never removes a workout or starts a duplicate when the final check is inconclusive', async answer => {
      const empty = query({ data: { ...makeWorkout(), workout_day_plans: [] }, error: null });
      backend.from.mockReturnValue(empty);
      backend.rpc.mockResolvedValueOnce(answer);
      await expect(useAppStore.getState().startFlexibleWorkout('Pull')).rejects.toThrow("Couldn't start");
      expect(empty.delete).not.toHaveBeenCalled();
      expect(empty.insert).not.toHaveBeenCalled();
      expect(useAppStore.getState().currentWorkout).toBeNull();
    });

  it('does not mistake an unreadable flexible plan for an empty start on the way to a program day', async () => {
    const open = query({ data: makeWorkout(), error: null });
    backend.from.mockImplementation((table: string) => table === 'workouts' ? open
      : query({ data: null, error: { message: 'offline' } }));
    await expect(useAppStore.getState().startWorkout('day')).rejects.toThrow('Could not load the workout plan');
    expect(open.delete).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentWorkout).toBeNull();
  });

  it('keeps a valid flexible workout even before its first exercise is added', async () => {
    const existing = makeWorkout();
    const plan = { ...makePlan(), items: [] };
    const open = query({ data: { ...existing, workout_day_plans: [plan] }, error: null });
    backend.from.mockImplementation((table: string) => table === 'workouts' ? open : query({ data: [], error: null }));
    expect(await useAppStore.getState().startWorkout('day')).toEqual(existing);
    expect(useAppStore.getState().currentWorkoutDayPlan).toEqual(plan);
    expect(open.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['flexible', 'sets'], ['program', 'sets'], ['program', 'notes'],
  ])('repairs a missing plan on %s start without discarding saved %s', async (route, content) => {
    const existing = { ...makeWorkout(), sets: content === 'sets' ? [makeSet(1)] : [], notes: content === 'notes' ? 'Left shoulder' : null };
    let recovered: WorkoutDayPlan | null = null;
    const deletion = vi.fn();
    backend.from.mockImplementation((table: string) => {
      const chain = query({ data: table === 'workouts' ? existing : table === 'sets' ? existing.sets : null, error: null });
      chain.delete = deletion;
      if (table === 'workout_day_plans') {
        chain.insert = vi.fn((input: Omit<WorkoutDayPlan, 'id'>) => {
          recovered = { id: 'repaired', ...input };
          return query({ data: recovered, error: null });
        });
      }
      return chain;
    });
    const store = useAppStore.getState();
    expect(await (route === 'program' ? store.startWorkout('day') : store.startFlexibleWorkout('Recovered'))).toEqual(existing);
    expect(deletion).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentWorkout).toEqual(existing);
    expect(useAppStore.getState().currentWorkoutDayPlan).toMatchObject({
      id: 'repaired', day_label: route === 'program' ? 'Flexible workout' : 'Recovered',
      items: content === 'sets' ? [{ exercise_id: 'row', target_sets: 1 }] : [],
    });
  });
});
