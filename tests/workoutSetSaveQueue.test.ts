import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Exercise, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

type Row = Record<string, unknown>;
type Fault = 'refuse' | 'hang' | null;

// A small server with travel time in both directions, so answers and writes can
// overlap, arrive out of order, be refused at once or never come back.
const server = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    travel: () => 30,
    fault: (_op: string): Fault => { void _op; return null; },
    writes: [] as Row[],
  };
  const send = (op: string, run: () => unknown, signal?: AbortSignal) => new Promise<{ data: unknown; error: unknown; status: number }>((resolve) => {
    const fault = state.fault(op);
    if (fault === 'refuse') return void setTimeout(() => resolve({ data: null, error: { message: 'Network request failed' }, status: 0 }), 5);
    if (fault === 'hang') return void signal?.addEventListener('abort', () => resolve({ data: null, error: { message: 'AbortError' }, status: 0 }));
    setTimeout(() => {
      const data = structuredClone(run());
      setTimeout(() => resolve({ data, error: null, status: 200 }), state.travel());
    }, state.travel());
  });
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let values: Row | null = null;
    let signal: AbortSignal | undefined;
    const run = () => {
      const rows = (state.tables[table] ?? []).filter((row) => filters.every(([column, value]) => row[column] === value));
      if (values) {
        state.writes.push({ ...values });
        rows.forEach((row) => Object.assign(row, values));
      }
      return table === 'workouts' ? rows.map((row) => ({ ...row, sets: state.tables.sets })) : rows;
    };
    const answer = () => send(`${values ? 'update' : 'read'} ${table}`, () => run()[0] ?? null, signal);
    const query: Row = {};
    for (const method of ['select', 'order', 'limit']) query[method] = () => query;
    query.eq = (column: string, value: unknown) => { filters.push([column, value]); return query; };
    query.update = (next: Row) => { values = next; return query; };
    query.abortSignal = (next: AbortSignal) => { signal = next; return query; };
    query.single = answer;
    query.maybeSingle = answer;
    return query;
  };
  const auth = {
    getSession: async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null }),
    refreshSession: async () => ({ data: {}, error: null }),
    startAutoRefresh: async () => {},
    stopAutoRefresh: async () => {},
  };
  return { state, client: { from, auth } };
});
vi.mock('@/lib/supabase', () => ({ supabase: server.client }));

import { invalidateAccountScope } from '@/lib/accountScope';
import * as keptSets from '@/lib/keptSets';
import { SET_SAVE_RETRY_PAUSE_MS, SET_SAVE_TIMEOUT_MS } from '@/lib/saveWorkoutSet';
import * as workoutFinish from '@/lib/workoutFinish';
import { resetAppData, useAppStore } from '@/stores/appStore';
import { isSetSaving, SET_SAVE_SLOW_MS } from '@/stores/workoutSlice';
import { loadNativeModule } from './helpers/loadNativeModule';

const { hasPendingSetSaves } = workoutFinish;
const { readKeptSets } = keptSets;
const START = new Date('2026-12-24T18:00:00.000Z');
const NOT_LOGGED = { weight: null, reps: null, rpe: null, completed: false, completed_at: null };
const app = () => useAppStore.getState();
const shown = (id = 'a') => app().currentWorkout!.sets.find((set) => set.id === id)!;
const stored = (id = 'a') => server.state.tables.sets.find((set) => set.id === id)!;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Whether the save in the end landed, without leaving a rejection unhandled. */
const outcome = (save: Promise<void>) => save.then(() => 'saved', () => 'failed');

function freshWorkout() {
  const sets = ['a', 'b', 'c', 'd'].map((id, index) => ({
    id, workout_id: 'workout-1', exercise_id: 'bench', set_number: index + 1, ...NOT_LOGGED,
  })) as WorkoutSet[];
  const workout = {
    id: 'workout-1', user_id: 'user-1', split_day_id: 'day-1', date: '2026-12-24', notes: null,
    completed: false, created_at: START.toISOString(), workout_day_plans: null,
  };
  server.state.tables = { workouts: [workout], sets: structuredClone(sets) as unknown as Row[] };
  server.state.writes = [];
  useAppStore.setState({ currentWorkout: { ...workout, sets } as unknown as Workout, currentWorkoutDayPlan: null, unsavedSets: {} });
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  server.state.travel = () => 30;
  server.state.fault = () => null;
  freshWorkout();
});
afterEach(async () => {
  await pass(60_000);
  vi.useRealTimers();
});

describe('a set logged before its save lands', () => {
  it('shows the set logged at the tap, and the server has it one round trip later', async () => {
    const save = outcome(app().logSet('a', 185, 8, 9));
    expect(shown()).toMatchObject({ weight: 185, reps: 8, rpe: 9, completed: true, completed_at: START.toISOString() });
    expect(stored().completed).toBe(false);
    expect(hasPendingSetSaves('workout-1')).toBe(true);
    await pass(60);
    expect(await save).toBe('saved');
    expect(stored()).toMatchObject({ weight: 185, reps: 8, completed_at: START.toISOString() });
    expect(hasPendingSetSaves('workout-1')).toBe(false);
  });

  it('writes a correction made meanwhile after the first save, and skips the numbers in between', async () => {
    // The first write would otherwise arrive last and win.
    const trips = [400, 400, 5, 5];
    server.state.travel = () => trips.shift() ?? 5;
    const saves: Promise<string>[] = [];
    for (const weight of [185, 190, 195]) {
      saves.push(outcome(app().logSet('a', weight, 8)));
      expect(shown().weight).toBe(weight);
      await pass(10);
    }
    await pass(2_000);
    expect(await Promise.all(saves)).toEqual(['saved', 'saved', 'saved']);
    expect(server.state.writes.map((write) => write.weight)).toEqual([185, 195]);
    expect([stored().weight, shown().weight]).toEqual([195, 195]);
  });

  it('goes back to the numbers the server has when only the correction fails', async () => {
    const first = outcome(app().logSet('a', 185, 8));
    await pass(10);
    server.state.fault = () => 'refuse';
    const correction = outcome(app().logSet('a', 195, 6));
    await pass(5_000);
    expect(await Promise.all([first, correction])).toEqual(['saved', 'failed']);
    expect(shown()).toMatchObject({ weight: 185, reps: 8, completed: true });
    expect(app().unsavedSets.a).toBeUndefined();
  });

  it('counts a set as saved once its correction lands, though the first try failed', async () => {
    server.state.fault = () => 'refuse';
    const first = outcome(app().logSet('a', 185, 8));
    await pass(500);
    const correction = outcome(app().logSet('a', 195, 6));
    await pass(510);
    server.state.fault = () => null;
    await pass(5_000);
    expect(await Promise.all([first, correction])).toEqual(['saved', 'saved']);
    expect(stored()).toMatchObject({ weight: 195, reps: 6, completed_at: START.toISOString() });
    expect(shown()).toMatchObject({ weight: 195, completed: true });
    expect(app().unsavedSets.a).toBeUndefined();
  });

  it('puts the set back when the save fails, keeping what was logged and when for Retry', async () => {
    server.state.fault = () => 'refuse';
    const save = outcome(app().logSet('a', 185, 8, 9));
    await pass(SET_SAVE_RETRY_PAUSE_MS + 10);
    expect(await save).toBe('failed');
    expect(shown()).toMatchObject(NOT_LOGGED);
    expect(app().unsavedSets.a).toEqual({ weight: 185, reps: 8, rpe: 9, completed: true, completed_at: START.toISOString(), failed: true });

    await pass(90_000);
    server.state.fault = () => null;
    const retry = outcome(app().logSet('a', 185, 8, 9));
    await pass(60);
    expect(await retry).toBe('saved');
    expect(stored()).toMatchObject({ completed: true, completed_at: START.toISOString() });
    expect(app().unsavedSets.a).toBeUndefined();
  });

  it('says a save is slow only after a couple of seconds, and stops once it lands', async () => {
    server.state.travel = () => 1_500;
    const save = outcome(app().logSet('a', 185, 8));
    await pass(SET_SAVE_SLOW_MS - 1);
    expect(app().unsavedSets.a).toBeUndefined();
    await pass(1);
    expect(app().unsavedSets.a).toMatchObject({ weight: 185, failed: false });
    expect(shown().completed).toBe(true);
    await pass(1_000);
    expect(await save).toBe('saved');
    expect(app().unsavedSets.a).toBeUndefined();
  });

  it('keeps a set shown while the workout is read again before its save has landed', async () => {
    const travel = [2_000, 5, 5, 5];
    server.state.travel = () => travel.shift() ?? 5;
    const save = outcome(app().logSet('a', 185, 8));
    await pass(1);
    const read = app().fetchCurrentWorkout();
    await pass(50);
    await read;
    expect(stored().completed).toBe(false);
    expect(shown()).toMatchObject({ weight: 185, completed: true });
    await pass(5_000);
    expect(await save).toBe('saved');
  });

  it('keeps it shown when Start brings the same workout back meanwhile', async () => {
    server.state.tables.split_exercises = [];
    const travel = [3_000];
    server.state.travel = () => travel.shift() ?? 5;
    const save = outcome(app().logSet('a', 185, 8));
    await pass(1);
    const started = app().startWorkout('day-1');
    await pass(100);
    expect((await started)?.sets[0]).toMatchObject({ weight: 185, completed: true });
    expect(shown().completed).toBe(true);
    await pass(5_000);
    expect(await save).toBe('saved');
  });

  it('leaves another account alone when the save fails after signing out', async () => {
    server.state.fault = () => 'hang';
    const save = outcome(app().logSet('a', 185, 8));
    await pass(10);
    const correction = outcome(app().logSet('a', 190, 8));
    await pass(3_000);
    invalidateAccountScope();
    resetAppData();
    server.state.fault = () => null;
    const theirs = { ...app().currentWorkout, id: 'workout-1', sets: [{ ...stored(), weight: 40 }] } as unknown as Workout;
    useAppStore.setState({ currentWorkout: theirs });
    await pass(2 * SET_SAVE_TIMEOUT_MS + 5_000);
    // The first may still land for its own account; the correction never starts.
    await Promise.all([save, correction]);
    expect(server.state.writes.map((write) => write.weight)).not.toContain(190);
    expect(app().currentWorkout).toBe(theirs);
    expect(app().unsavedSets).toEqual({});
  });

  it('marks nothing on the workout that replaced this one', async () => {
    server.state.fault = () => 'refuse';
    const save = outcome(app().logSet('a', 185, 8));
    const next = { ...app().currentWorkout!, id: 'workout-2', sets: [] };
    useAppStore.setState({ currentWorkout: next });
    await pass(5_000);
    expect(await save).toBe('failed');
    expect(app().currentWorkout).toBe(next);
    expect(app().unsavedSets).toEqual({});
  });

  it('waits for a pending set before removing its movement, and refuses if the set fails', async () => {
    const plan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [{ exercise_id: 'bench', exercise_order: 0 }] } as unknown as WorkoutDayPlan;
    server.state.tables.workout_day_plans = [plan as unknown as Row];
    useAppStore.setState({ currentWorkoutDayPlan: plan });
    server.state.fault = (op) => (op === 'update sets' ? 'refuse' : null);
    const save = outcome(app().logSet('a', 185, 8));
    const removal = app().removeSessionExercise('bench').then(() => 'removed', (error: Error) => error.message);
    await pass(5_000);
    expect(await save).toBe('failed');
    expect(await removal).toBe('The set could not save. Retry it before removing the exercise.');
    expect(server.state.writes).toEqual([]);
    expect(app().currentWorkoutDayPlan).toBe(plan);
  });
});

// A failed set's numbers are only on this phone, under its unlogged row.
describe('changing a movement with a set that did not save', () => {
  const change = (work: Promise<unknown>) => work.then(() => 'done', (error: Error) => error.message);
  const squat = { id: 'squat', name: 'Squat' } as unknown as Exercise;

  it.each([
    ['swapping it', () => app().substituteWorkoutExercise('bench', squat), 'swapping'],
    ['removing it', () => app().removeSessionExercise('bench'), 'removing the exercise'],
    ['removing a set', () => app().removeLastUncompletedSet('bench'), 'removing a set'],
    ['lowering a flexible session’s sets', () => app().updateFlexibleExerciseMeta('bench', { target_sets: 3 }), 'removing a set'],
  ])('refuses %s until the set is saved', async (_case, run, doing) => {
    const plan = { id: 'plan-1', workout_id: 'workout-1', day_label: 'Push', items: [{ exercise_id: 'bench', order: 0, target_sets: 4 }] } as unknown as WorkoutDayPlan;
    server.state.tables.workout_day_plans = [plan as unknown as Row];
    if (/flexible/.test(_case)) useAppStore.setState({ currentWorkout: { ...app().currentWorkout!, split_day_id: null } });
    useAppStore.setState({ currentWorkoutDayPlan: plan });
    server.state.fault = (op) => (op === 'update sets' ? 'refuse' : null);
    const save = outcome(app().logSet('d', 185, 8));
    await pass(5_000);
    expect(await save).toBe('failed');
    server.state.fault = () => null;
    const result = change(run());
    await pass(5_000);
    expect(await result).toBe(`The set could not save. Retry it before ${doing}.`);
    expect(server.state.writes).toEqual([]);
    expect(app().currentWorkout?.sets.map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
    expect(app().currentWorkoutDayPlan).toBe(plan);
  });
});

// iOS suspends the app soon after the phone locks, unless it holds background time.
describe('background time while a set saves', () => {
  const held = new Set<string>();
  let begun = 0;
  beforeEach(() => {
    held.clear();
    begun = 0;
    loadNativeModule('lib/setSaveBackground.ts', {
      '@/lib/workoutFinish': workoutFinish,
      '../../modules/hyper-activity': {
        beginBackgroundTask: (name: string) => {
          const token = `${name}-${(begun += 1)}`;
          held.add(token);
          return token;
        },
        endBackgroundTask: (token: string) => held.delete(token),
      },
    });
  });
  afterEach(() => workoutFinish.keepRunningWhileSetsSave(() => () => {}));

  it('is held from the tap until the rest after the save is set up', async () => {
    held.add('MealAnalysis');
    server.state.travel = () => 2_000;
    const save = outcome(app().logSet('a', 185, 8));
    expect([...held]).toEqual(['MealAnalysis', 'SetSave-1']);
    await pass(4_000);
    expect(await save).toBe('saved');
    expect(held.has('SetSave-1')).toBe(true);
    await pass(2_000);
    // A meal being analysed keeps its own.
    expect([...held]).toEqual(['MealAnalysis']);
  });

  it('is given back by every set, saved, failed or left behind by a sign-out', async () => {
    server.state.fault = () => 'hang';
    const saves = ['a', 'b'].map((id) => outcome(app().logSet(id, 185, 8)));
    await pass(100);
    saves.push(outcome(app().logSet('a', 190, 8)));
    expect(held.size).toBe(3);
    invalidateAccountScope();
    resetAppData();
    // Well inside the 30 seconds iOS allows.
    await pass(25_000);
    expect(await Promise.all(saves)).not.toContain('saved');
    expect([begun, held.size]).toEqual([3, 0]);
  });
});

// Taps, corrections, reads and faults in random order with answers overtaking
// each other. Once all is settled the app must equal the server, every tap must
// have shown at once, and a set may only go back to unlogged by its own failure.
describe('many sets, corrections and reads on a bad signal', () => {
  function seeded(seed: number) {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it.each([7, 2026])('ends equal to the server, whatever arrives first (seed %d)', async (seed) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const random = seeded(seed);
    const seen = { taps: 0, failedSaves: 0, tapNotShown: 0, differsFromServer: 0, flippedBack: 0 };
    server.state.travel = () => 30 + random() * 400;
    for (let round = 0; round < 60; round += 1) {
      const badness = random() < 0.3 ? 0.6 : 0.02;
      server.state.fault = (op) => (op === 'update sets' && random() < badness ? (random() < 0.5 ? 'hang' : 'refuse') : null);
      freshWorkout();
      const failed = new Set<string>();
      const flipped: string[] = [];
      const stop = useAppStore.subscribe((state, before) => {
        for (const set of state.currentWorkout?.sets ?? []) {
          if (!set.completed && before.currentWorkout?.sets.find(({ id }) => id === set.id)?.completed) flipped.push(set.id);
        }
      });
      const work: Promise<unknown>[] = [];
      for (let step = 0; step < 10; step += 1) {
        const id = 'abcd'[Math.floor(random() * 4)];
        if (random() < 0.35) work.push(app().fetchCurrentWorkout());
        else {
          const weight = 50 + Math.floor(random() * 100);
          seen.taps += 1;
          work.push(app().logSet(id, weight, 8).catch(() => { seen.failedSaves += 1; failed.add(id); }));
          if (!shown(id).completed || shown(id).weight !== weight) seen.tapNotShown += 1;
        }
        await pass(random() * 500);
      }
      await pass(60_000);
      await Promise.all(work);
      stop();
      seen.flippedBack += flipped.filter((id) => !failed.has(id)).length;
      for (const set of app().currentWorkout!.sets) {
        const row = stored(set.id);
        if (row.weight !== set.weight || row.completed !== set.completed || row.completed_at !== set.completed_at) seen.differsFromServer += 1;
      }
    }
    expect(seen).toMatchObject({ tapNotShown: 0, differsFromServer: 0, flippedBack: 0 });
    // It only proves something if saves really overlapped and failed.
    expect(seen.taps).toBeGreaterThan(300);
    expect(seen.failedSaves).toBeGreaterThan(10);
  });
});

describe('the app closed before a set was saved', () => {
  let phone: Map<string, string>;
  let resume: { resumeKeptSets: () => void };
  /** Everything in memory is gone, with whatever was still waiting; the phone keeps its storage. */
  const closeApp = () => {
    vi.clearAllTimers();
    invalidateAccountScope();
    resetAppData();
  };
  const openApp = async () => {
    const read = app().fetchCurrentWorkout();
    await pass(200);
    await read;
    resume.resumeKeptSets();
  };
  const kept = () => Object.keys(readKeptSets('user-1', 'workout-1'));

  beforeEach(() => {
    phone = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => phone.get(key) ?? null,
      setItem: (key: string, value: string) => { phone.set(key, value); },
      removeItem: (key: string) => { phone.delete(key); },
    });
    resume = loadNativeModule('lib/resumeSets.ts', { react: { useEffect: () => {} }, '@/lib/keptSets': keptSets, '@/stores/appStore': { useAppStore }, '@/stores/workoutSlice': { isSetSaving } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a set on the phone from the tap until the server has it', async () => {
    const save = outcome(app().logSet('a', 185, 8, 9));
    expect(kept()).toEqual(['a']);
    await pass(60);
    expect(await save).toBe('saved');
    expect(phone.size).toBe(0);
  });

  it('saves it when the app is opened again, with the time of the tap', async () => {
    server.state.fault = () => 'hang';
    void outcome(app().logSet('a', 185, 8, 9));
    await pass(3_000);
    closeApp();
    server.state.fault = () => null;
    await pass(600_000);
    await openApp();
    expect(shown()).toMatchObject({ weight: 185, reps: 8, rpe: 9, completed: true, completed_at: START.toISOString() });
    await pass(200);
    expect(stored()).toMatchObject({ weight: 185, reps: 8, rpe: 9, completed: true, completed_at: START.toISOString() });
    expect(app().unsavedSets.a).toBeUndefined();
    expect(phone.size).toBe(0);
  });

  it('keeps the copy of a set still being saved when the tabs open a second time', async () => {
    server.state.fault = () => 'hang';
    void outcome(app().logSet('a', 185, 8, 9));
    await pass(1_000);
    resume.resumeKeptSets();
    expect(kept()).toEqual(['a']);
    closeApp();
    server.state.fault = () => null;
    await openApp();
    await pass(200);
    expect(stored()).toMatchObject({ weight: 185, reps: 8, completed: true });
    expect(phone.size).toBe(0);
  });

  it('saves one that had failed too, and is back to not saved if it fails again', async () => {
    server.state.fault = () => 'refuse';
    const save = outcome(app().logSet('a', 185, 8));
    await pass(5_000);
    expect(await save).toBe('failed');
    closeApp();
    server.state.fault = (op) => (op.startsWith('update') ? 'refuse' : null);
    await openApp();
    expect(shown()).toMatchObject({ weight: 185, completed: true });
    await pass(5_000);
    expect(shown().completed).toBe(false);
    expect(app().unsavedSets.a).toMatchObject({ weight: 185, reps: 8, completed_at: START.toISOString(), failed: true });
    expect(kept()).toEqual(['a']);
    closeApp();
    server.state.fault = () => null;
    await openApp();
    await pass(200);
    expect(app().unsavedSets.a).toBeUndefined();
    expect(stored()).toMatchObject({ weight: 185, reps: 8, completed: true, completed_at: START.toISOString() });
    expect(phone.size).toBe(0);
  });

  it('leaves the server its own numbers when only the answer was lost, or the set changed since', async () => {
    void outcome(app().logSet('a', 185, 8));
    await pass(40);
    expect(stored().completed).toBe(true);
    closeApp();
    Object.assign(stored(), { weight: 190 });
    server.state.writes = [];
    await openApp();
    await pass(200);
    expect(shown()).toMatchObject({ weight: 190, completed: true });
    expect(server.state.writes).toEqual([]);
    expect(phone.size).toBe(0);
  });

  it('forgets a failed correction: the set itself was saved', async () => {
    const save = outcome(app().logSet('a', 185, 8));
    await pass(20);
    const correction = outcome(app().logSet('a', 190, 8));
    server.state.fault = () => 'refuse';
    await pass(5_000);
    expect([await save, await correction]).toEqual(['saved', 'failed']);
    expect(shown()).toMatchObject({ weight: 185, completed: true });
    expect(phone.size).toBe(0);
  });

  it('keeps nothing for another workout or account, and survives a damaged copy', async () => {
    keptSets.keepSet('user-1', 'workout-0', 'a', { weight: 1, reps: 1, rpe: null, completed_at: START.toISOString(), failed: false });
    keptSets.keepSet('user-2', 'workout-1', 'a', { weight: 2, reps: 2, rpe: null, completed_at: START.toISOString(), failed: false });
    resume.resumeKeptSets();
    expect(shown().completed).toBe(false);
    for (const damaged of ['{', '[]', '{"workoutId":"workout-1","sets":{"a":{"weight":"185"},"b":null}}']) {
      phone.set('hyper:unsaved-sets:user-1', damaged);
      expect(kept()).toEqual([]);
      resume.resumeKeptSets();
    }
    expect(server.state.writes).toEqual([]);
  });

  it('saves every logged set once the app is opened again, whenever it was closed', async () => {
    let seed = 7;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const seen = { closed: 0, inFlight: 0, failed: 0, lost: 0, wrong: 0 };
    for (let round = 0; round < 150; round += 1) {
      freshWorkout();
      phone.clear();
      server.state.travel = () => 20 + random() * 400;
      server.state.fault = () => (random() < 0.25 ? 'refuse' : random() < 0.3 ? 'hang' : null);
      const tapped = new Map<string, number>();
      for (const id of 'abcd'.slice(0, 1 + Math.floor(random() * 4))) {
        const weight = 50 + Math.floor(random() * 100);
        tapped.set(id, weight);
        void outcome(app().logSet(id, weight, 8));
        await pass(random() * 3_000);
      }
      seen.closed += 1;
      if (hasPendingSetSaves('workout-1')) seen.inFlight += 1;
      seen.failed += Object.values(app().unsavedSets).filter((set) => set?.failed).length;
      closeApp();
      server.state.fault = () => null;
      server.state.travel = () => 30;
      await openApp();
      await pass(1_000);
      for (const [id, weight] of tapped) {
        const row = stored(id);
        if (!row.completed) seen.lost += 1;
        else if (row.weight !== weight || shown(id).weight !== weight) seen.wrong += 1;
      }
    }
    expect(seen).toMatchObject({ closed: 150, lost: 0, wrong: 0 });
    // It only proves something if the app was often closed mid-save, and some saves had failed.
    expect(seen.inFlight).toBeGreaterThan(50);
    expect(seen.failed).toBeGreaterThan(5);
  });
});
