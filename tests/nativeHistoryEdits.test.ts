import * as dateFns from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { deferred } from './helpers/deferred';
import { create } from 'zustand';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import { runWorkoutEdit } from '@/lib/workoutEdit';
import * as workoutNotes from '@/lib/workoutNotes';
import { moveHistoryMovement, orderHistoryMovements, withPastSet, type HistoryWorkout } from '@/lib/historyMonth';
import type { StoreApi, UseBoundStore } from 'zustand';
import type { ActivitySession, ActivitySessionInput, WorkoutDayPlan, WorkoutSet } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import * as keptMonths from '../native/src/lib/keptMonths';

// native/src/lib/history.ts as this test uses it. Written out here: importing
// its types would bring React Native's global types (its own fetch) into the
// test build and break other tests' fetch mocks.
type Best = { exerciseId: string; kind: string; set: { weight: number; reps: number } };
type History = {
  useHistoryStore: UseBoundStore<StoreApi<{
    month: Date;
    day: string;
    workouts: HistoryWorkout[];
    activities: ActivitySession[];
    plans: Record<string, WorkoutDayPlan | null>;
    loading: boolean;
    loaded: boolean;
    failed: boolean;
    bests: Record<string, Best[]>;
    bestsFailed: boolean;
    joined: Record<string, string>;
  }>>;
  resetHistory: () => void;
  loadHistoryMonth: (month?: Date) => Promise<void>;
  prepareHistoryNeighbours: (month: Date) => void;
  markChanged: (...ids: string[]) => void;
  selectHistoryDay: (date: Date) => void;
  showWorkoutInHistory: (workoutId: string, date: Date) => void;
  followToday: (now?: Date) => boolean;
  loadPlan: (workoutId: string) => Promise<void>;
  editPastWorkout: (workoutId: string, mutate: () => Promise<((workout: HistoryWorkout) => HistoryWorkout) | void>) => Promise<boolean>;
  savePastNote: (workoutId: string, exerciseId: string, text: string) => Promise<boolean>;
  removePastMovement: (workoutId: string, exerciseId: string) => Promise<boolean>;
  removePastSet: (workoutId: string, exerciseId: string, setId: string) => Promise<boolean>;
  movePastMovement: (workoutId: string, exerciseId: string, direction: -1 | 1) => Promise<void>;
  deletePastWorkout: (workoutId: string) => Promise<boolean>;
  saveActivity: (editing: ActivitySession | null, input: ActivitySessionInput, newId: string) => Promise<boolean>;
  attachStats: (workout: HistoryWorkout, activity: ActivitySession) => Promise<boolean>;
  detachStats: (workout: HistoryWorkout) => Promise<boolean>;
  mergeActivities: (chosen: ActivitySession[]) => Promise<boolean>;
  loadHistoryBests: (workouts: readonly HistoryWorkout[]) => Promise<void>;
  lookAtHistoryDay: (day: string) => void;
};

const set = (id: string, exerciseId: string, completed = true): WorkoutSet => ({
  id, workout_id: 'w1', exercise_id: exerciseId, set_number: 1, weight: 100, reps: 5, rpe: null, completed,
  completed_at: completed ? '2026-11-02T18:30:00.000Z' : null,
}) as WorkoutSet;
const workout = (id: string, sets: WorkoutSet[], extra: Partial<HistoryWorkout> = {}): HistoryWorkout => ({
  id, user_id: 'u1', date: '2026-11-02', created_at: '2026-11-02T18:00:00.000Z', completed: true, notes: null,
  split_day_id: null, sets, split_day: null, day_label: null, ...extra,
}) as HistoryWorkout;
const plan = (label: string): WorkoutDayPlan => ({ id: `plan-${label}`, workout_id: 'w1', day_label: label, items: [] }) as unknown as WorkoutDayPlan;

// What the server holds, which the store mock reads and writes.
let server: { notes: string | null; workouts: Map<string, HistoryWorkout> };
let reloadFails: boolean;
// Set while a reload reads the workout, so a plan read can tell it belongs to a reload.
let reloading = false;
let planRead: (options?: { throwOnError?: boolean }, inReload?: boolean) => Promise<WorkoutDayPlan | null>;
// Every workout write anywhere in the app, the live workout's included.
let workoutWrites = 0;
let monthRead: Mock<(...args: unknown[]) => unknown>;
let bump: ReturnType<typeof vi.fn>;
let setsRead: Mock<(...args: unknown[]) => Promise<unknown[]>>;
let bestsFound: Map<string, Best[]>;
let history: History;
let savedPlan: WorkoutDayPlan;

const store = {
  fetchWorkoutById: vi.fn(async (id: string) => {
    reloading = true;
    return reloadFails ? null : { ...server.workouts.get(id)!, notes: server.notes };
  }),
  fetchWorkoutDayPlanByWorkoutId: vi.fn((_id: string, options?: { throwOnError?: boolean }) => {
    const inReload = reloading;
    reloading = false;
    return planRead(options, inReload);
  }),
  syncWorkoutCompletion: vi.fn(async (id: string) => {
    const row = server.workouts.get(id)!;
    const completed = row.completed || row.sets.every((entry) => entry.completed);
    server.workouts.set(id, { ...row, completed });
    return { totalSets: row.sets.length, completedSets: row.sets.filter((entry) => entry.completed).length, completed };
  }),
  updateWorkoutNotes: vi.fn(async (_id: string, notes: string | null) => { server.notes = notes; }),
  calculateWeeklyVolume: vi.fn(async () => {}),
  deleteWorkout: vi.fn(async (id: string) => { server.workouts.delete(id); }),
  createActivitySession: vi.fn(async (input: ActivitySessionInput & { id?: string }) => ({ ...input, id: input.id ?? 'server-generated' })),
  mergeActivitySessions: vi.fn(async (): Promise<ActivitySession | null> => null),
  attachWhoopToWorkout: vi.fn(async (): Promise<HistoryWorkout> => { throw new Error('Could not finish attaching the WHOOP stats. Try again.'); }),
  detachWhoopFromWorkout: vi.fn(async (row: HistoryWorkout) => {
    const cleared = { ...server.workouts.get(row.id)!, whoop_session_id: null } as HistoryWorkout;
    server.workouts.set(row.id, cleared);
    return cleared;
  }),
  addSetToWorkout: vi.fn(async (id: string, exerciseId: string) => {
    const row = server.workouts.get(id)!;
    const added = set(`added-${row.sets.length}`, exerciseId, false);
    server.workouts.set(id, { ...row, sets: [...row.sets, added] });
    return added;
  }),
  reorderWorkoutExercises: vi.fn(async (_id: string, ids: string[]) => {
    const items = [...savedPlan.items].sort((a, b) => ids.indexOf(a.exercise_id) - ids.indexOf(b.exercise_id));
    savedPlan = { ...savedPlan, items: items.map((item, order) => ({ ...item, order })) };
  }),
  removeExerciseFromWorkout: vi.fn(async (id: string, exerciseId: string) => {
    const row = server.workouts.get(id)!;
    server.workouts.set(id, { ...row, sets: row.sets.filter((entry) => entry.exercise_id !== exerciseId) });
  }),
  removeSetFromWorkout: vi.fn(async (id: string, _exerciseId: string, setId: string) => {
    const row = server.workouts.get(id)!;
    server.workouts.set(id, { ...row, sets: row.sets.filter((entry) => entry.id !== setId) });
  }),
  updateSet: vi.fn(async (setId: string, updates: Partial<WorkoutSet>) => {
    server.workouts.forEach((row, id) => {
      server.workouts.set(id, { ...row, sets: row.sets.map((entry) => (entry.id === setId ? { ...entry, ...updates } : entry)) });
    });
  }),
};

const supabase = {
  from: (table: string) => {
    expect(table).toBe('workouts');
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: { notes: server.notes }, error: null }),
    };
    return chain;
  },
};

function load(): History {
  return loadNativeModule<History>('lib/history.ts', {
    './keptMonths': keptMonths,
    'date-fns': dateFns,
    'react-native': { Alert: { alert: vi.fn() } },
    zustand: { create },
    '@/lib/accountScope': { captureAccountScope },
    '@/lib/activitySessions': { guardActivityEdit: (input: unknown) => input, resolveActivityTitle: () => 'Run' },
    '@/lib/historyMonth': {
      fetchHistoryMonth: (...args: unknown[]) => monthRead(...args),
      historyDayKey: (row: HistoryWorkout) => row.date,
      moveHistoryMovement,
      orderHistoryMovements,
    },
    '@/lib/movementHistory': { getMovementCacheVersion: () => workoutWrites, fetchMovementSets: (...args: unknown[]) => setsRead(...args), recordsOnTheDay: (rows: unknown[]) => (rows.length > 0 ? bestsFound : new Map()) },
    '@/lib/supabase': { supabase },
    '@/lib/whoopStatus': { whoopSyncMessage: () => '' },
    '@/lib/workoutEdit': { runWorkoutEdit },
    '@/lib/workoutNotes': workoutNotes,
    '@/stores/appStore': { useAppStore: { getState: () => store } },
    './accountData': { useWorkoutsRevision: { getState: () => ({ bump }) } },
    './haptics': { haptics: { success: vi.fn(), error: vi.fn() } },
  });
}

/** Puts these workouts on screen (and on the server) as a finished month read would. */
async function show(...rows: HistoryWorkout[]) {
  rows.forEach((row) => server.workouts.set(row.id, row));
  monthRead.mockResolvedValueOnce({ workouts: rows, activities: [] });
  await history.loadHistoryMonth();
}

const shown = (id: string) => history.useHistoryStore.getState().workouts.find((row) => row.id === id);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invalidateAccountScope();
  server = { notes: null, workouts: new Map() };
  setsRead = vi.fn(async () => [{}]);
  bestsFound = new Map();
  reloadFails = false;
  reloading = false;
  workoutWrites = 0;
  planRead = async () => null;
  monthRead = vi.fn<(...args: unknown[]) => unknown>();
  bump = vi.fn();
  Object.values(store).forEach((mock) => mock.mockClear());
  history = load();
  history.resetHistory();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what History knows about an empty date', () => {
  it('requires a clean read, retains it after refresh failure and starts fresh on month change', async () => {
    const state = history.useHistoryStore.getState;
    monthRead.mockRejectedValueOnce(new Error('offline'));
    await history.loadHistoryMonth();
    expect(state()).toMatchObject({ loaded: false, loading: false, failed: true });
    const waiting = deferred<{ workouts: never[]; activities: never[] }>();
    monthRead.mockReturnValueOnce(waiting.promise);
    const retry = history.loadHistoryMonth();
    expect(state()).toMatchObject({ loaded: false, loading: true, failed: false });
    waiting.resolve({ workouts: [], activities: [] });
    await retry;
    expect(state()).toMatchObject({ loaded: true, loading: false, failed: false });
    monthRead.mockRejectedValue(new Error('offline'));
    await history.loadHistoryMonth();
    expect(state()).toMatchObject({ loaded: true, loading: false, failed: true });
    await history.loadHistoryMonth(dateFns.subMonths(state().month, 1));
    expect(state()).toMatchObject({ loaded: false, loading: false, failed: true });
  });
});

describe('past workout notes', () => {
  it('keeps the other movements’ notes when the reload after a note failed', async () => {
    await show(workout('w1', [set('s1', 'bench'), set('s2', 'row')]));

    reloadFails = true;
    await expect(history.savePastNote('w1', 'bench', 'Pause at the chest')).resolves.toBe(true);
    reloadFails = false;
    await expect(history.savePastNote('w1', 'row', 'Straps next time')).resolves.toBe(true);

    expect(workoutNotes.parseWorkoutNotes(server.notes).movementNotes).toEqual({ bench: 'Pause at the chest', row: 'Straps next time' });
    expect(workoutNotes.parseWorkoutNotes(shown('w1')!.notes).movementNotes).toEqual({ bench: 'Pause at the chest', row: 'Straps next time' });
  });

  it('shows a saved note even when the reload after it fails', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    reloadFails = true;
    await history.savePastNote('w1', 'bench', 'Felt quick');
    expect(workoutNotes.parseWorkoutNotes(shown('w1')!.notes).movementNotes).toEqual({ bench: 'Felt quick' });
  });
});

describe('a month read that answers late', () => {
  it('keeps a set added after the read started', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    const late = deferred<{ workouts: HistoryWorkout[]; activities: [] }>();
    monthRead.mockReturnValueOnce(late.promise);
    const reading = history.loadHistoryMonth();

    await history.editPastWorkout('w1', async () => { await store.addSetToWorkout('w1', 'bench'); });
    expect(shown('w1')!.sets).toHaveLength(2);

    late.resolve({ workouts: [workout('w1', [set('s1', 'bench')])], activities: [] });
    await reading;
    expect(shown('w1')!.sets.map((entry) => entry.id)).toEqual(['s1', 'added-1']);
  });

  it('does not bring back a workout deleted after the read started', async () => {
    await show(workout('w1', [set('s1', 'bench')]), workout('w2', [set('s9', 'squat')]));
    const late = deferred<{ workouts: HistoryWorkout[]; activities: [] }>();
    monthRead.mockReturnValueOnce(late.promise);
    const reading = history.loadHistoryMonth();

    await expect(history.deletePastWorkout('w2')).resolves.toBe(true);
    late.resolve({ workouts: [workout('w1', [set('s1', 'bench')]), workout('w2', [set('s9', 'squat')])], activities: [] });
    await reading;
    expect(history.useHistoryStore.getState().workouts.map((row) => row.id)).toEqual(['w1']);
  });

  it('keeps a workout whose edit landed while its month was briefly off screen', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    const slowEdit = deferred<void>();
    const editing = history.editPastWorkout('w1', () => slowEdit.promise);

    // Over to October and straight back to November while the edit runs.
    monthRead.mockResolvedValueOnce({ workouts: [], activities: [] });
    await history.loadHistoryMonth(new Date(2026, 9, 1));
    const back = deferred<{ workouts: HistoryWorkout[]; activities: [] }>();
    monthRead.mockReturnValueOnce(back.promise);
    const reading = history.loadHistoryMonth(new Date(2026, 10, 1));

    slowEdit.resolve();
    await editing;
    back.resolve({ workouts: [workout('w1', [set('s1', 'bench')])], activities: [] });
    await reading;
    expect(history.useHistoryStore.getState().workouts.map((row) => row.id)).toEqual(['w1']);
  });

  it('still takes rows nothing changed since it started', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    await history.editPastWorkout('w1', async () => {});
    monthRead.mockResolvedValueOnce({ workouts: [workout('w1', [set('s1', 'bench'), set('s2', 'bench')])], activities: [] });
    await history.loadHistoryMonth();
    expect(shown('w1')!.sets).toHaveLength(2);
  });
});

describe('Today and Train follow History', () => {
  it('tells them when a workout is deleted', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    await history.deletePastWorkout('w1');
    expect(bump).toHaveBeenCalledTimes(1);
  });

  it('tells them when an edit finishes an unfinished workout, and not for other edits', async () => {
    await show(workout('w1', [set('s1', 'bench'), set('s2', 'bench', false)], { completed: false }));
    await history.editPastWorkout('w1', async () => { await store.addSetToWorkout('w1', 'bench'); });
    expect(bump).not.toHaveBeenCalled();

    await history.editPastWorkout('w1', async () => { await store.updateSet('s2', { completed: true }); });
    expect(bump).not.toHaveBeenCalled();
    await history.editPastWorkout('w1', async () => { await store.updateSet('added-2', { completed: true }); });
    expect(bump).toHaveBeenCalledTimes(1);
  });
});

it('uses the open form’s identity when saving a new activity to History', async () => {
  const date = dateFns.format(history.useHistoryStore.getState().month, 'yyyy-MM-dd');
  const activity = { activity_type: 'run', date } as const;
  await history.saveActivity(null, activity, 'one-run');
  await history.saveActivity(null, { ...activity, title: 'Morning run' }, 'one-run');
  expect(history.useHistoryStore.getState().activities).toMatchObject([{ id: 'one-run', title: 'Morning run' }]);
});

describe('joining two entries', () => {
  const [early, late] = ['a1', 'a2'].map((id) => ({ id, date: '2026-11-02', source: 'whoop', activity_type: 'swim' }) as unknown as ActivitySession);
  const load = async (workouts: HistoryWorkout[]) => {
    monthRead.mockResolvedValueOnce({ workouts, activities: [early, late] });
    await history.loadHistoryMonth();
  };

  it('says which activity took the other in, so the page can stay on it', async () => {
    await load([]);
    const merged = { ...early, title: 'Swimming' } as ActivitySession;
    store.mergeActivitySessions.mockResolvedValueOnce(merged);
    await expect(history.mergeActivities([late, early])).resolves.toBe(true);
    expect(history.useHistoryStore.getState()).toMatchObject({ activities: [merged], joined: { a2: 'a1' } });
  });

  it('says nothing was joined when the merge did not save', async () => {
    await load([]);
    await expect(history.mergeActivities([late, early])).resolves.toBe(false);
    expect(history.useHistoryStore.getState()).toMatchObject({ activities: [early, late], joined: {} });
  });

  it('says which workout took an activity in', async () => {
    const lift = workout('w1', [set('s1', 'bench')]);
    await load([lift]);
    store.attachWhoopToWorkout.mockResolvedValueOnce({ ...lift, whoop_session_id: 'a1' } as HistoryWorkout);
    await expect(history.attachStats(lift, early)).resolves.toBe(true);
    expect(history.useHistoryStore.getState()).toMatchObject({ activities: [late], joined: { a1: 'w1' } });
  });
});

describe('deleting a workout with WHOOP stats', () => {
  const whoopRun = { id: 'a1', date: '2026-11-02', source: 'whoop', activity_type: 'run' } as ActivitySession;

  it('reads the month again, so the activity whose stats it carried is back on its day', async () => {
    await show(workout('w1', [set('s1', 'bench')], { whoop_session_id: 'a1' }));
    // The store brings the activity back as it deletes the workout.
    monthRead.mockResolvedValueOnce({ workouts: [], activities: [whoopRun] });

    await expect(history.deletePastWorkout('w1')).resolves.toBe(true);
    await vi.waitFor(() => expect(history.useHistoryStore.getState().activities).toEqual([whoopRun]));
    expect(shown('w1')).toBeUndefined();
  });

  it('keeps the activity on its day when attaching its stats did not finish', async () => {
    const lift = workout('w1', [set('s1', 'bench')]);
    server.workouts.set('w1', lift);
    monthRead.mockResolvedValueOnce({ workouts: [lift], activities: [whoopRun] });
    await history.loadHistoryMonth();

    await expect(history.attachStats(lift, whoopRun)).resolves.toBe(false);
    expect(history.useHistoryStore.getState().activities).toEqual([whoopRun]);
    expect(shown('w1')!.whoop_session_id).toBeUndefined();
  });

  it('reads the month again when attaching half-finished, so History shows the stats that landed', async () => {
    const lift = workout('w1', [set('s1', 'bench')]);
    server.workouts.set('w1', lift);
    monthRead.mockResolvedValueOnce({ workouts: [lift], activities: [whoopRun] });
    await history.loadHistoryMonth();
    // The workout took the stats; hiding the activity and taking them back off both failed.
    const withStats = { ...lift, whoop_session_id: 'a1', strain: 8.2 } as HistoryWorkout;
    monthRead.mockResolvedValueOnce({ workouts: [withStats], activities: [whoopRun] });

    await expect(history.attachStats(lift, whoopRun)).resolves.toBe(false);
    await vi.waitFor(() => expect(shown('w1')!.whoop_session_id).toBe('a1'));
    expect(history.useHistoryStore.getState().activities).toEqual([whoopRun]);
    expect(history.useHistoryStore.getState().failed).toBe(false);
  });

  it('reads nothing again when attaching fails after a sign-out', async () => {
    const lift = workout('w1', [set('s1', 'bench')]);
    monthRead.mockResolvedValueOnce({ workouts: [lift], activities: [whoopRun] });
    await history.loadHistoryMonth();
    monthRead.mockClear();
    store.attachWhoopToWorkout.mockImplementationOnce(async () => {
      invalidateAccountScope();
      throw new Error('Could not finish attaching the WHOOP stats. Try again.');
    });

    await expect(history.attachStats(lift, whoopRun)).resolves.toBe(false);
    expect(monthRead).not.toHaveBeenCalled();
  });

  it('reads nothing again for a workout without WHOOP stats', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    monthRead.mockClear();
    await history.deletePastWorkout('w1');
    expect(monthRead).not.toHaveBeenCalled();
  });
});

describe('a past workout’s plan', () => {
  it('keeps the plan shown when the reload’s plan read fails', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    planRead = async () => plan('Push');
    await history.loadPlan('w1');
    expect(history.useHistoryStore.getState().plans.w1?.day_label).toBe('Push');

    planRead = async (options) => {
      if (options?.throwOnError) throw new Error('offline');
      return null;
    };
    await history.editPastWorkout('w1', async () => {});
    expect(history.useHistoryStore.getState().plans.w1?.day_label).toBe('Push');
  });

  it('reads the plan again each time the workout opens, and retries after a failed read', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    planRead = async (options) => {
      if (options?.throwOnError) throw new Error('offline');
      return null;
    };
    await history.loadPlan('w1');
    expect('w1' in history.useHistoryStore.getState().plans).toBe(false);

    planRead = async () => plan('Push');
    await history.loadPlan('w1');
    expect(history.useHistoryStore.getState().plans.w1?.day_label).toBe('Push');
    planRead = async () => plan('Push B');
    await history.loadPlan('w1');
    expect(history.useHistoryStore.getState().plans.w1?.day_label).toBe('Push B');
  });

  it('drops an open’s plan read that an edit’s reload overtook', async () => {
    await show(workout('w1', [set('s1', 'bench')]));
    const slow = deferred<WorkoutDayPlan | null>();
    planRead = () => slow.promise;
    const opening = history.loadPlan('w1');
    planRead = async () => plan('After edit');
    await history.editPastWorkout('w1', async () => {});
    slow.resolve(plan('Before edit'));
    await opening;
    expect(history.useHistoryStore.getState().plans.w1?.day_label).toBe('After edit');
  });
});

describe('History’s day', () => {
  it('moves on to the new today when it was left on today past midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 22, 0));
    history.resetHistory();
    monthRead.mockResolvedValue({ workouts: [], activities: [] });
    await history.loadHistoryMonth();
    expect(history.useHistoryStore.getState().day).toBe('2026-11-30');

    vi.setSystemTime(new Date(2026, 11, 1, 7, 0));
    expect(history.followToday()).toBe(true);
    expect(history.useHistoryStore.getState()).toMatchObject({ day: '2026-12-01' });
    expect(dateFns.format(history.useHistoryStore.getState().month, 'yyyy-MM')).toBe('2026-12');
    expect(monthRead).toHaveBeenLastCalledWith(new Date(2026, 11, 1));
    expect(history.followToday()).toBe(false);
  });

  it('stays on a day the person picked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 20, 22, 0));
    history.resetHistory();
    monthRead.mockResolvedValue({ workouts: [], activities: [] });
    history.selectHistoryDay(new Date(2026, 10, 12));
    vi.setSystemTime(new Date(2026, 10, 21, 7, 0));
    expect(history.followToday()).toBe(false);
    expect(history.useHistoryStore.getState().day).toBe('2026-11-12');
  });
});

describe('an edit that shows what it saved', () => {
  const finished = { completed_at: '2026-11-02T19:00:00.000Z' };
  const bench = set('s1', 'bench');
  const correct = (reps: number) => async () => {
    await store.updateSet('s1', { reps });
    return withPastSet(bench, { reps });
  };
  const reps = () => shown('w1')!.sets.map((entry) => entry.reps);
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  /** Holds every reload until it is released. */
  const holdReload = () => {
    const held = deferred<void>();
    store.fetchWorkoutById.mockImplementation(async (id: string) => {
      const row = server.workouts.get(id)!;
      await held.promise;
      return { ...row, notes: server.notes };
    });
    return held;
  };
  const reloadNow = store.fetchWorkoutById.getMockImplementation()!;
  afterEach(() => { store.fetchWorkoutById.mockImplementation(reloadNow); });

  it('answers once a finished workout’s set is saved, with the reload behind it', async () => {
    await show(workout('w1', [bench], finished));
    const reload = holdReload();
    await expect(history.editPastWorkout('w1', correct(9))).resolves.toBe(true);
    expect(reps()).toEqual([9]);
    expect(store.fetchWorkoutById).toHaveBeenCalledTimes(1);
    // An edit never un-finishes a workout: nothing to read for that.
    expect(store.syncWorkoutCompletion).not.toHaveBeenCalled();

    // The reload still decides (another phone had added a set).
    server.workouts.set('w1', workout('w1', [set('s1', 'bench'), set('s2', 'bench')], finished));
    store.fetchWorkoutById.mockImplementation(reloadNow);
    reload.resolve();
    await history.editPastWorkout('w1', async () => {});
    expect(shown('w1')!.sets.map((entry) => entry.id)).toEqual(['s1', 's2']);
  });

  it('starts the next edit only once that reload is in', async () => {
    await show(workout('w1', [bench], finished));
    const reload = holdReload();
    await history.editPastWorkout('w1', correct(9));
    const next = history.editPastWorkout('w1', correct(10));
    await settle();
    expect(store.updateSet).toHaveBeenCalledTimes(1);
    reload.resolve();
    await expect(next).resolves.toBe(true);
    expect(reps()).toEqual([10]);
  });

  it.each([
    ['not finished', { completed: false }],
    ['finished with no time', { completed_at: null }],
  ])('waits for the sync and the reload of a workout %s', async (_name, state) => {
    await show(workout('w1', [bench, set('s2', 'bench', false)], state));
    const reload = holdReload();
    let answer: boolean | null = null;
    const edit = history.editPastWorkout('w1', correct(9)).then((saved) => { answer = saved; });
    await settle();
    expect(reps()[0]).toBe(9);
    expect(store.syncWorkoutCompletion).toHaveBeenCalledTimes(1);
    expect(answer).toBeNull();
    reload.resolve();
    await edit;
    expect(answer).toBe(true);
  });

  it('says a failed save failed, and shows what the server holds', async () => {
    await show(workout('w1', [bench], finished));
    await expect(history.editPastWorkout('w1', async () => { throw new Error('offline'); })).resolves.toBe(false);
    expect(reps()).toEqual([5]);
    expect(store.fetchWorkoutById).toHaveBeenCalledTimes(1);
  });

  it('keeps the corrected numbers when the reload fails', async () => {
    await show(workout('w1', [bench], finished));
    reloadFails = true;
    await expect(history.editPastWorkout('w1', correct(9))).resolves.toBe(true);
    await settle();
    expect(reps()).toEqual([9]);
  });

  it('shows an added set beside the others', async () => {
    await show(workout('w1', [bench], finished));
    holdReload();
    const add = async () => withPastSet(await store.addSetToWorkout('w1', 'bench'), { reps: 7, completed: true });
    await expect(history.editPastWorkout('w1', add)).resolves.toBe(true);
    expect(shown('w1')!.sets).toMatchObject([{ id: 's1', reps: 5 }, { id: 'added-1', reps: 7, completed: true }]);
  });

  it('is not undone by a month read that left before it', async () => {
    await show(workout('w1', [bench], finished));
    const month = deferred<unknown>();
    monthRead.mockReturnValueOnce(month.promise);
    const reading = history.loadHistoryMonth();
    holdReload();
    await history.editPastWorkout('w1', correct(9));
    month.resolve({ workouts: [workout('w1', [bench], finished)], activities: [] });
    await reading;
    expect(reps()).toEqual([9]);
  });

  it('does not bring back a set deleted while its correction was saving', async () => {
    await show(workout('w1', [bench, set('s2', 'row')], finished));
    const reload = holdReload();
    const saving = deferred<void>();
    const edit = history.editPastWorkout('w1', async () => { await saving.promise; return correct(9)(); });
    const removal = history.removePastSet('w1', 'bench', 's1');
    saving.resolve();
    await edit;
    expect(shown('w1')!.sets.map((entry) => entry.id)).toEqual(['s2']);
    reload.resolve();
    await expect(removal).resolves.toBe(true);
    expect(shown('w1')!.sets.map((entry) => entry.id)).toEqual(['s2']);
  });

  it('answers once a note is saved, and once a movement is removed', async () => {
    await show(workout('w1', [bench, set('s2', 'row')], finished));
    const reload = holdReload();
    await expect(history.savePastNote('w1', 'bench', 'Felt quick')).resolves.toBe(true);
    expect(workoutNotes.parseWorkoutNotes(shown('w1')!.notes).movementNotes).toEqual({ bench: 'Felt quick' });
    reload.resolve();
    await settle();

    const second = holdReload();
    await expect(history.removePastMovement('w1', 'row')).resolves.toBe(true);
    expect(shown('w1')!.sets.map((entry) => entry.exercise_id)).toEqual(['bench']);
    second.resolve();
  });

  describe('stats added right after', () => {
    const run = { id: 'a1', date: '2026-11-02', source: 'whoop', activity_type: 'run' } as ActivitySession;
    const attached = () => store.attachWhoopToWorkout.mockImplementationOnce(async () => {
      const row = { ...server.workouts.get('w1')!, whoop_session_id: 'a1' } as HistoryWorkout;
      server.workouts.set('w1', row);
      return row;
    });

    it('stay when the edit’s slower reload answers', async () => {
      await show(workout('w1', [bench], finished));
      const reload = holdReload();
      await history.editPastWorkout('w1', correct(9));
      attached();
      const adding = history.attachStats(shown('w1')!, run);
      await settle();
      reload.resolve();
      await expect(adding).resolves.toBe(true);
      await settle();
      expect(shown('w1')).toMatchObject({ whoop_session_id: 'a1', sets: [{ id: 's1', reps: 9 }] });
    });

    it('do not bring back a set deleted while they saved', async () => {
      await show(workout('w1', [bench, set('s2', 'row')], finished));
      attached();
      const adding = history.attachStats(shown('w1')!, run);
      const removal = history.removePastSet('w1', 'row', 's2');
      await expect(adding).resolves.toBe(true);
      expect(shown('w1')!.sets.map((entry) => entry.id)).toEqual(['s1']);
      await expect(removal).resolves.toBe(true);
    });

    it('are not replaced by a second activity picked meanwhile', async () => {
      await show(workout('w1', [bench], finished));
      attached();
      const before = shown('w1')!;
      const first = history.attachStats(before, run);
      const second = history.attachStats(before, { ...run, id: 'a2' });
      await expect(first).resolves.toBe(true);
      await expect(second).resolves.toBe(false);
      expect(store.attachWhoopToWorkout).toHaveBeenCalledTimes(1);
      expect(shown('w1')).toMatchObject({ whoop_session_id: 'a1' });
    });

    it('come off without holding the next edit up for the month', async () => {
      await show(workout('w1', [bench], { ...finished, whoop_session_id: 'a1' }));
      const month = deferred<unknown>();
      monthRead.mockReturnValueOnce(month.promise);
      const removing = history.detachStats(shown('w1')!);
      await expect(history.editPastWorkout('w1', correct(9))).resolves.toBe(true);
      expect(shown('w1')).toMatchObject({ whoop_session_id: null, sets: [{ reps: 9 }] });
      month.resolve({ workouts: [], activities: [run] });
      await expect(removing).resolves.toBe(true);
      expect(history.useHistoryStore.getState().activities).toEqual([run]);
    });

    it('are not added for the next account', async () => {
      await show(workout('w1', [bench], finished));
      const reload = holdReload();
      await history.editPastWorkout('w1', correct(9));
      store.attachWhoopToWorkout.mockClear();
      const adding = history.attachStats(shown('w1')!, run);
      invalidateAccountScope();
      reload.resolve();
      await expect(adding).resolves.toBe(false);
      expect(store.attachWhoopToWorkout).not.toHaveBeenCalled();
    });
  });

  it('leaves the next account’s screen alone when signed out during the save', async () => {
    await show(workout('w1', [bench], finished));
    const edit = history.editPastWorkout('w1', async () => {
      const show = await correct(9)();
      invalidateAccountScope();
      return show;
    });
    await expect(edit).resolves.toBe(false);
    expect(reps()).toEqual([5]);
    expect(store.fetchWorkoutById).not.toHaveBeenCalled();
  });
});

describe('moving a past movement', () => {
  const planned = (ids: string[]): WorkoutDayPlan => ({
    id: 'plan-1', workout_id: 'w1', day_label: 'Push',
    items: ids.map((exercise_id, order) => ({ exercise_id, exercise_name: exercise_id, order, target_sets: 1, hidden: false })),
  }) as unknown as WorkoutDayPlan;
  const order = () => savedPlan.items.map((item) => item.exercise_id);

  it('builds a second move on the first, even when the first one’s reload missed the plan', async () => {
    savedPlan = planned(['a', 'b', 'c']);
    planRead = async () => savedPlan;
    await show(workout('w1', [set('s1', 'a'), set('s2', 'b'), set('s3', 'c')]));
    await history.loadPlan('w1');

    // The reload after each move cannot read the plan; the moves still read it.
    planRead = async (_options, inReload) => {
      if (inReload) throw new Error('offline');
      return savedPlan;
    };
    const first = history.editPastWorkout('w1', () => history.movePastMovement('w1', 'c', -1));
    const second = history.editPastWorkout('w1', () => history.movePastMovement('w1', 'c', -1));
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(order()).toEqual(['c', 'a', 'b']);
  });

  it('leaves the order alone when the movement is already at the end', async () => {
    savedPlan = planned(['a', 'b']);
    planRead = async () => savedPlan;
    await show(workout('w1', [set('s1', 'a'), set('s2', 'b')]));
    await history.editPastWorkout('w1', () => history.movePastMovement('w1', 'a', -1));
    expect(store.reorderWorkoutExercises).not.toHaveBeenCalled();
  });
});

describe('opening a workout from a movement\'s history', () => {
  it('reads the month on screen when it does not hold the workout yet', async () => {
    const today = new Date();
    const day = new Date(today.getFullYear(), today.getMonth(), 1);
    monthRead.mockResolvedValueOnce({ workouts: [workout('w1', [set('s1', 'a')])], activities: [] });
    history.showWorkoutInHistory('w1', day);
    await vi.waitFor(() => expect(shown('w1')).toBeDefined());
    expect(monthRead).toHaveBeenCalledTimes(1);
  });

  it('reads nothing again when the month on screen already holds it', async () => {
    await show(workout('w1', [set('s1', 'a')]));
    const today = new Date();
    history.showWorkoutInHistory('w1', new Date(today.getFullYear(), today.getMonth(), 1));
    expect(monthRead).toHaveBeenCalledTimes(1);
  });

  it('moves to another month once, as choosing its day does', async () => {
    const today = new Date();
    monthRead.mockResolvedValueOnce({ workouts: [], activities: [] });
    history.showWorkoutInHistory('old', new Date(today.getFullYear() - 1, 0, 15));
    expect(monthRead).toHaveBeenCalledTimes(1);
    expect(history.useHistoryStore.getState().month.getFullYear()).toBe(today.getFullYear() - 1);
  });
});

describe('the month\'s bests', () => {
  const best: Best = { exerciseId: 'bench', kind: 'max', set: { weight: 225, reps: 5 } };
  const bests = () => history.useHistoryStore.getState().bests;

  it('come from every movement the month trained, once each', async () => {
    bestsFound = new Map([['w1', [best]]]);
    await show(workout('w1', [set('a', 'bench'), set('b', 'bench'), set('c', 'row')]), workout('w2', [set('d', 'row')]));
    await history.loadHistoryBests(history.useHistoryStore.getState().workouts);
    expect(setsRead).toHaveBeenCalledTimes(1);
    expect([...(setsRead.mock.calls[0][0] as string[])].sort()).toEqual(['bench', 'row']);
    expect(bests().w1).toEqual([best]);
    expect(bests().w2 ?? []).toEqual([]);
  });

  it('are none when they cannot be read: it never guesses', async () => {
    bestsFound = new Map([['w1', [best]]]);
    const row = workout('w1', [set('a', 'bench')]);
    await history.loadHistoryBests([row]);
    setsRead.mockRejectedValueOnce(new Error('offline'));
    await history.loadHistoryBests([row]);
    expect(bests()).toEqual({});
    // Said so, to be read again with the signal back.
    expect(history.useHistoryStore.getState().bestsFailed).toBe(true);
    await history.loadHistoryBests([row]);
    expect(bests().w1).toEqual([best]);
    expect(history.useHistoryStore.getState().bestsFailed).toBe(false);
  });

  it('leave with the account, even when they were still being read', async () => {
    const reading = deferred<unknown[]>();
    setsRead.mockReturnValueOnce(reading.promise);
    bestsFound = new Map([['w1', [best]]]);
    const read = history.loadHistoryBests([workout('w1', [set('a', 'bench')])]);
    history.resetHistory();
    reading.resolve([{}]);
    await read;
    expect(bests()).toEqual({});
  });
});

describe('months already read', () => {
  type Rows = { workouts: HistoryWorkout[]; activities: ActivitySession[] };
  const DEC = new Date(2026, 11, 1), NOV = new Date(2026, 10, 1), OCT = new Date(2026, 9, 1);
  const rows = (...ids: string[]): Rows => ({ workouts: ids.map((id) => workout(id, [set(`${id}-s`, 'bench')])), activities: [] });
  const state = () => {
    const { month, workouts, loaded, loading, failed } = history.useHistoryStore.getState();
    return { month: dateFns.format(month, 'yyyy-MM'), ids: workouts.map((row) => row.id), loaded, loading, failed };
  };
  /** Reads a month answered when the test says. */
  const hold = () => {
    const read = deferred<Rows>();
    monthRead.mockReturnValueOnce(read.promise);
    return async (value: Rows) => { read.resolve(value); await flush(); };
  };
  const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T10:00:00'));
    monthRead.mockResolvedValueOnce(rows('dec')).mockResolvedValueOnce(rows('nov'));
    await history.loadHistoryMonth(DEC);
    await history.loadHistoryMonth(NOV);
    expect(state()).toEqual({ month: '2026-11', ids: ['nov'], loaded: true, loading: false, failed: false });
  });

  it('shows at once on the way back, then what a new read finds', async () => {
    const land = hold();
    void history.loadHistoryMonth(DEC);
    expect(state()).toEqual({ month: '2026-12', ids: ['dec'], loaded: true, loading: false, failed: false });
    await land(rows('dec', 'elsewhere'));
    expect(state().ids).toEqual(['dec', 'elsewhere']);
  });

  it('stays, saying it could not refresh, when there is no signal', async () => {
    monthRead.mockRejectedValue(new Error('offline'));
    await history.loadHistoryMonth(DEC);
    expect(state()).toEqual({ month: '2026-12', ids: ['dec'], loaded: true, loading: false, failed: true });
    await history.loadHistoryMonth(OCT);
    expect(state()).toEqual({ month: '2026-10', ids: [], loaded: false, loading: false, failed: true });
  });

  it('is not shown from before an edit in History or a set logged in the live workout', async () => {
    hold();
    await history.deletePastWorkout('nov');
    void history.loadHistoryMonth(DEC);
    expect(state()).toMatchObject({ ids: [], loading: true });

    history.resetHistory();
    monthRead.mockResolvedValueOnce(rows('dec')).mockResolvedValueOnce(rows('nov'));
    await history.loadHistoryMonth(DEC);
    await history.loadHistoryMonth(NOV);
    workoutWrites += 1;
    hold();
    void history.loadHistoryMonth(DEC);
    expect(state()).toMatchObject({ ids: [], loading: true });
  });

  it('waits for a run just saved on its own page, which the kept month lacks', () => {
    hold();
    history.markChanged('run');
    history.selectHistoryDay(new Date(2026, 11, 20));
    expect(state()).toMatchObject({ month: '2026-12', ids: [], loading: true });
  });

  it('reads the months beside again only after a few minutes, however many changes were made', async () => {
    monthRead.mockClear();
    monthRead.mockResolvedValue(rows('beside'));
    for (let edit = 0; edit < 4; edit += 1) {
      history.markChanged('dec');
      history.prepareHistoryNeighbours(DEC);
      await flush();
    }
    expect(monthRead.mock.calls).toEqual([[NOV]]);
    vi.setSystemTime(new Date('2026-12-20T10:05:00'));
    history.prepareHistoryNeighbours(DEC);
    expect(monthRead).toHaveBeenCalledTimes(2);
  });

  it('tries the month beside again at once after a failed read', async () => {
    monthRead.mockClear();
    monthRead.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(rows('oct'));
    history.prepareHistoryNeighbours(NOV);
    await flush();
    history.prepareHistoryNeighbours(NOV);
    expect(monthRead).toHaveBeenCalledTimes(2);
  });

  it('is not kept when it was read before a change', async () => {
    await history.deletePastWorkout('nov');
    monthRead.mockResolvedValueOnce(rows('dec'));
    await history.loadHistoryMonth(DEC);
    hold();
    void history.loadHistoryMonth(NOV);
    expect(state()).toMatchObject({ ids: [], loading: true });
  });

  it('is not kept when a set was logged in the live workout while it was read', async () => {
    const land = hold();
    void history.loadHistoryMonth();
    workoutWrites += 1;
    await land(rows('nov'));
    monthRead.mockResolvedValueOnce(rows('dec'));
    await history.loadHistoryMonth(DEC);
    hold();
    void history.loadHistoryMonth(NOV);
    expect(state()).toMatchObject({ ids: [], loading: true });
  });

  it('goes back and forth at once, however quickly', () => {
    for (const [month, id] of [[DEC, 'dec'], [NOV, 'nov'], [DEC, 'dec'], [NOV, 'nov']] as const) {
      hold();
      void history.loadHistoryMonth(month);
      expect(state()).toMatchObject({ ids: [id], loading: false });
    }
  });

  it('leaves nothing for the next account', async () => {
    history.resetHistory();
    invalidateAccountScope();
    hold();
    void history.loadHistoryMonth(NOV);
    expect(state().ids).toEqual([]);
  });

  it('keeps an edit made while a kept month is read again', async () => {
    const land = hold();
    void history.loadHistoryMonth(DEC);
    await history.deletePastWorkout('dec');
    expect(state().ids).toEqual([]);
    await land(rows('dec'));
    expect(state().ids).toEqual([]);
  });

  it('reads the months beside this one ahead, never one to come, and once', async () => {
    monthRead.mockClear();
    monthRead.mockResolvedValueOnce(rows('oct'));
    history.prepareHistoryNeighbours(NOV); // December is still kept.
    history.prepareHistoryNeighbours(NOV);
    await flush();
    history.prepareHistoryNeighbours(NOV);
    expect(monthRead.mock.calls).toEqual([[OCT]]);
    hold();
    void history.loadHistoryMonth(OCT);
    expect(state()).toEqual({ month: '2026-10', ids: ['oct'], loaded: true, loading: false, failed: false });

    monthRead.mockClear();
    history.prepareHistoryNeighbours(DEC); // November is kept, January has not come.
    expect(monthRead).not.toHaveBeenCalled();
  });

  it('shows one read ahead when it lands, unless another month was turned to', async () => {
    const ahead = hold();
    history.prepareHistoryNeighbours(NOV);
    hold();
    void history.loadHistoryMonth(OCT);
    expect(state()).toMatchObject({ month: '2026-10', loading: true });
    await ahead(rows('oct'));
    expect(state()).toEqual({ month: '2026-10', ids: ['oct'], loaded: true, loading: false, failed: false });

    history.resetHistory();
    const late = hold();
    hold();
    history.prepareHistoryNeighbours(OCT); // September, then November.
    hold();
    void history.loadHistoryMonth(new Date(2026, 8, 1));
    hold();
    void history.loadHistoryMonth(new Date(2026, 5, 1));
    await late(rows('sep'));
    expect(state()).toMatchObject({ month: '2026-06', ids: [], loading: true });
  });

  it('waits for a workout the kept month has never held instead of saying it is gone', async () => {
    const land = hold();
    history.showWorkoutInHistory('elsewhere', new Date(2026, 11, 5));
    expect(state()).toMatchObject({ month: '2026-12', ids: [], loading: true });
    await land(rows('dec', 'elsewhere'));
    expect(state().ids).toEqual(['dec', 'elsewhere']);
    hold();
    history.showWorkoutInHistory('nov', new Date(2026, 10, 2));
    expect(state()).toMatchObject({ month: '2026-11', ids: ['nov'], loading: false });
  });
});
