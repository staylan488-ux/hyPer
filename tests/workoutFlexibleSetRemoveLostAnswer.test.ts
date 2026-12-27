import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlexiblePlanItem, Workout, WorkoutSet } from '@/types';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn<typeof fetch>() }));

vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return {
    supabase: createClient('https://flexible-set-remove.test', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchMock },
    }),
  };
});

import { resetAppData, useAppStore } from '@/stores/appStore';

// In a flexible session the movement sheet's − lowers the movement's target
// sets (updateFlexibleExerciseMeta), which deletes the unlogged sets above it.
// On weak signal the server can delete a set while the phone hears only an
// error; the next − must still clear that set from the workout.

const makeSet = (number: number): WorkoutSet => ({
  id: `set-${number}`, workout_id: 'workout-1', exercise_id: 'bench', set_number: number,
  weight: null, reps: null, rpe: null, completed: false, completed_at: null,
});
const plan: FlexiblePlanItem = {
  exercise_id: 'bench', exercise_name: 'Bench', order: 0, target_sets: 3,
  target_reps_min: 8, target_reps_max: 12, notes: null, hidden: false, superset_group_id: null,
};
const makeWorkout = (sets: WorkoutSet[]): Workout => ({
  id: 'workout-1', user_id: 'user-1', split_day_id: null, date: '2026-11-04', notes: null, completed: false, sets,
});

let rows: WorkoutSet[];
let loseAddAnswer: boolean;
let loseDeleteAnswer: boolean;
let rejectDelete: boolean;
let readError: boolean;

const ids = (url: URL) => (url.searchParams.get('id') ?? '').replace(/^in\.\(|\)$/g, '').split(',').map((id) => id.replace(/"/g, ''));

beforeEach(() => {
  fetchMock.mockReset();
  resetAppData();
  loseAddAnswer = false;
  loseDeleteAnswer = false;
  rejectDelete = false;
  readError = false;
  rows = [{ ...makeSet(1), completed: true, weight: 100, reps: 8 }, { ...makeSet(2), completed: true, weight: 100, reps: 8 }, makeSet(3)];
  useAppStore.setState({
    currentWorkout: makeWorkout(rows.map((row) => ({ ...row }))),
    currentWorkoutDayPlan: { id: 'plan-1', workout_id: 'workout-1', day_label: 'Flex', items: [plan] },
  });

  // The plan row echoes what was written; the sets table honours the id and completed filters.
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (url.pathname === '/rest/v1/workout_day_plans' && method === 'PATCH') {
      const { items } = JSON.parse(String(init?.body)) as { items: FlexiblePlanItem[] };
      return Response.json({ id: 'plan-1', workout_id: 'workout-1', day_label: 'Flex', items });
    }
    if (url.pathname === '/rest/v1/sets' && method === 'POST') {
      const created = (JSON.parse(String(init?.body)) as WorkoutSet[]).map((row, i) => ({ ...row, id: row.id ?? `new-${rows.length + i}` }));
      if (created.some(next => rows.some(saved => saved.id === next.id))) {
        return Response.json({ code: '23505', message: 'Already saved' }, { status: 409 });
      }
      rows.push(...created);
      if (loseAddAnswer) {
        loseAddAnswer = false;
        throw new TypeError('Reply lost after commit');
      }
      return Response.json(created);
    }
    if (url.pathname !== '/rest/v1/sets' || !['DELETE', 'GET'].includes(method)) throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    const wanted = ids(url);
    if (method === 'GET') {
      if (readError) return Response.json({ message: 'offline' }, { status: 500 });
      return Response.json(rows.filter((row) => wanted.includes(row.id)));
    }
    const onlyUnlogged = url.searchParams.get('completed') === 'eq.false';
    if (rejectDelete) return Response.json({ message: 'offline' }, { status: 400 });
    const deleted = rows.filter((row) => wanted.includes(row.id) && (!onlyUnlogged || !row.completed));
    rows = rows.filter((row) => !deleted.includes(row));
    if (loseDeleteAnswer) {
      // The server committed the delete, but its answer never reached the phone.
      loseDeleteAnswer = false;
      throw new TypeError('Network request failed');
    }
    return Response.json(deleted.map((row) => ({ id: row.id })));
  });
});

afterEach(() => vi.restoreAllMocks());

const shownIds = () => useAppStore.getState().currentWorkout?.sets.map((set) => set.id);
const lower = () => useAppStore.getState().updateFlexibleExerciseMeta('bench', { target_sets: 2 });

describe('adding sets in a flexible workout', () => {
  it('adds only the missing set when the retry asks for two and the first was saved', async () => {
    const change = (target: number) => useAppStore.getState().updateFlexibleExerciseMeta('bench', { target_sets: target });
    loseAddAnswer = true;
    await expect(change(4)).rejects.toThrow('Could not add');
    const fourth = rows[3].id;
    await change(5);
    expect(rows.map(row => row.set_number)).toEqual([1, 2, 3, 4, 5]);
    expect(shownIds()).toEqual(rows.map(row => row.id));
    expect(shownIds()![3]).toBe(fourth);
  });

  it.each([false, true])('recognizes an earlier + and keeps what another phone logged (superset: %s)', async (pair) => {
    const items = [{ ...plan, superset_group_id: pair ? 'pair' : null }];
    if (pair) {
      rows.push(...rows.map(row => ({ ...row, exercise_id: 'row', id: 'row-' + row.id })));
      items.push({ ...items[0], order: 1, exercise_id: 'row' });
    }
    useAppStore.setState({
      currentWorkout: makeWorkout(structuredClone(rows)),
      currentWorkoutDayPlan: { id: 'plan-1', workout_id: 'workout-1', day_label: 'Flex', items },
    });
    const change = (target: number) => useAppStore.getState().updateFlexibleExerciseMeta('bench', { target_sets: target });
    loseAddAnswer = true;
    await expect(change(4)).rejects.toThrow('Could not add');
    const added = rows.find(row => row.set_number === 4 && row.exercise_id === 'bench')!;
    Object.assign(added, { weight: 95, reps: 8, completed: true });
    await change(4);
    expect(rows).toHaveLength(4 * items.length);
    expect(useAppStore.getState().currentWorkout?.sets).toContainEqual(added);
    await change(5);
    expect(rows).toHaveLength(5 * items.length);
    expect(shownIds()).toEqual(rows.map(row => row.id));
  });
});

describe('lowering a flexible movement\'s sets', () => {
  it.each(['failed', 'reply lost'])('shows the new superset row after the partner removal (%s)', async (failure) => {
    rows.push({ ...makeSet(1), exercise_id: 'row', id: 'row-1' });
    const bench = { ...plan, superset_group_id: 'pair' };
    const row = { ...bench, exercise_id: 'row', exercise_name: 'Row', order: 1, target_sets: 1 };
    useAppStore.setState({
      currentWorkout: makeWorkout([...rows]),
      currentWorkoutDayPlan: { id: 'plan-1', workout_id: 'workout-1', day_label: 'Flex', items: [bench, row] },
    });
    const pair = (target: number) => useAppStore.getState().updateFlexibleExerciseMeta('row', { target_sets: target });
    const plus = () => pair(useAppStore.getState().currentWorkout!.sets.filter((set) => set.exercise_id === 'row').length + 1);
    rejectDelete = failure === 'failed';
    loseDeleteAnswer = !rejectDelete;
    await expect(plus()).rejects.toThrow();
    const added = rows.find((set) => set.exercise_id === 'row' && set.set_number === 2);
    expect(added).toBeDefined();
    expect(shownIds()).toContain(added?.id);
    expect(useAppStore.getState().currentWorkoutDayPlan?.items.map((item) => item.target_sets)).toEqual([2, 2]);
    if (rejectDelete) {
      rejectDelete = false;
      await plus();
      expect(rows.filter((set) => set.exercise_id === 'row').map((set) => set.set_number)).toEqual([1, 2, 3]);
    } else {
      await pair(2);
      expect(rows.filter((set) => set.exercise_id === 'row').map((set) => set.set_number)).toEqual([1, 2]);
    }
    expect(shownIds()).toEqual(rows.map((set) => set.id));
  });

  it('removes an unlogged set from the server and the workout', async () => {
    await lower();

    expect(rows.map((row) => row.id)).toEqual(['set-1', 'set-2']);
    expect(shownIds()).toEqual(['set-1', 'set-2']);
  });

  it('clears a set an earlier attempt already deleted when its answer was lost', async () => {
    loseDeleteAnswer = true;

    // The phone heard nothing back, so it still shows set 3; the sheet says "Set not removed".
    await expect(lower()).rejects.toThrow('Could not remove the workout sets');
    expect(rows.map((row) => row.id)).toEqual(['set-1', 'set-2']);
    expect(shownIds()).toEqual(['set-1', 'set-2', 'set-3']);

    // − again: nothing left to delete, and the read finds set 3 gone.
    await lower();
    expect(shownIds()).toEqual(['set-1', 'set-2']);
  });

  it('keeps a set logged meanwhile when the delete removes nothing', async () => {
    // Log set for set 3 landed on the server; its save has not returned yet.
    rows = rows.map((row) => (row.id === 'set-3' ? { ...row, completed: true, weight: 100, reps: 7 } : row));

    await lower();

    expect(rows.find((row) => row.id === 'set-3')).toMatchObject({ completed: true, reps: 7 });
    expect(shownIds()).toEqual(['set-1', 'set-2', 'set-3']);
  });

  it('keeps the set when nothing was deleted and it cannot be read back', async () => {
    rows = rows.filter((row) => row.id !== 'set-3');
    readError = true;

    await lower();

    expect(shownIds()).toEqual(['set-1', 'set-2', 'set-3']);
  });
});
