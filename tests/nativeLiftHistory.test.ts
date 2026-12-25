// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create, type StoreApi } from 'zustand';

import { signalReturns } from './helpers/signalReturns';
import * as accountScope from '@/lib/accountScope';
import * as exerciseSearch from '@/lib/exerciseSearch';
import * as historyMonth from '@/lib/historyMonth';
import * as movement from '@/lib/movementHistory';
import { supabase } from '@/lib/supabase';
import * as workoutEdit from '@/lib/workoutEdit';
import { PREVIEW_USER_ID, previewTables } from '@/preview/previewData';
import { resetAppData, useAppStore } from '@/stores/appStore';
import type { WorkoutDayPlan } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import * as keptMonths from '../native/src/lib/keptMonths';

vi.mock('@/lib/supabase', async () => {
  const { createMockClient } = await import('@/preview/mockSupabase');
  return { supabase: createMockClient() };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type History = {
  useHistoryStore: StoreApi<{
    workouts: historyMonth.HistoryWorkout[];
    plans: Record<string, WorkoutDayPlan | null>;
    bests: Record<string, { exerciseId: string }[]>;
  }>;
  resetHistory: () => void;
  inspectWorkoutMovementRemoval: (id: string, exercise: string) => Promise<{ otherMovementCount: number } | null>;
  removePastMovement: (id: string, exercise: string) => Promise<boolean>;
  loadHistoryBests: (workouts: historyMonth.HistoryWorkout[]) => Promise<void>;
  editPastWorkout: (id: string, change: () => Promise<void>) => Promise<boolean>;
};
type Read = { loading: boolean; failed: boolean; refreshing: boolean; refresh: () => Promise<void> };
type Records = {
  useLiftsSummary: (on?: boolean) => Read & { lifts: movement.LiftSummary[]; loaded: boolean };
  useMovementHistory: (id: string) => Read & { history: movement.MovementHistory | null };
  useLiftsStore: StoreApi<{ loadedAccountKey: string | null; loadedRevision: number | null; rows: movement.AllMovementSetRow[] | null }>;
  resetLiftsSummary: () => void;
  filterLifts: (lifts: readonly movement.LiftSummary[], query: string) => movement.LiftSummary[];
};

const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: PREVIEW_USER_ID } }));
const clock = create(() => ({ today: '2026-11-10' }));
const accountData = { useCurrentDayKey: () => clock((state) => state.today), useWorkoutsRevision: { getState: () => ({ bump: vi.fn() }) } };
const history = loadNativeModule<History>('lib/history.ts', {
  './keptMonths': keptMonths,
  'date-fns': dates, 'react-native': {}, zustand: { create },
  '@/lib/accountScope': accountScope, '@/lib/historyMonth': historyMonth, '@/lib/movementHistory': movement,
  '@/lib/activitySessions': {}, '@/lib/whoopStatus': {}, '@/lib/workoutNotes': {}, '@/lib/workoutEdit': workoutEdit,
  '@/lib/supabase': { supabase }, '@/stores/appStore': { useAppStore }, './accountData': accountData, './haptics': {},
});
const readAll = vi.fn(movement.fetchAllMovementSets);
const readOne = vi.fn(movement.fetchMovementSets);
const records = loadNativeModule<Records>('lib/records.ts', {
  'expo-router': { useFocusEffect: (callback: () => void) => useEffect(callback, [callback]) },
  zustand: { create }, '@/lib/accountScope': accountScope, '@/lib/exerciseSearch': exerciseSearch,
  '@/lib/movementHistory': { ...movement, fetchAllMovementSets: readAll, fetchMovementSets: readOne },
  '@/stores/appStore': { useAppStore }, '@/stores/authStore': { useAuthStore: auth },
  './accountData': accountData, './history': history,
}, { compile: true });

const volume = vi.fn(async () => {});
const plan = {
  id: 'day', workout_id: 'latest', day_label: 'Upper',
  items: ['bench', 'row', 'plan-only'].map((exercise_id, order) => ({ exercise_id, order, superset_group_id: order < 2 ? 'pair' : null })),
};
const set = (workout_id: string, exercise_id: string, weight: number, set_number = 1, completed = true) => ({
  id: [workout_id, exercise_id, set_number].join('-'), workout_id, exercise_id, weight, reps: 5, set_number, completed, rpe: null,
  completed_at: '2026-11-10T12:15:00',
});

let root: Root | undefined;
let browser: ReturnType<Records['useLiftsSummary']>;
let page: ReturnType<Records['useMovementHistory']>;

function Probe({ on = true }: { on?: boolean }) {
  browser = records.useLiftsSummary(on);
  page = records.useMovementHistory('bench');
  return null;
}

async function mount(on = true) {
  root = createRoot(document.createElement('div'));
  await act(async () => { root!.render(createElement(Probe, { on })); });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { resolve, promise };
}

beforeEach(() => {
  // Every test is an account of its own: no sets read before it are kept.
  accountScope.invalidateAccountScope();
  resetAppData();
  useAppStore.setState({ calculateWeeklyVolume: volume });
  records.resetLiftsSummary();
  history.resetHistory();
  readAll.mockReset();
  readOne.mockReset();
  auth.setState({ user: { id: PREVIEW_USER_ID } });
  clock.setState({ today: '2026-11-10' });
  previewTables.workouts = ['first', 'prior', 'latest'].map((id, i) => {
    const date = ['2026-11-01', '2026-11-05', '2026-11-10'][i];
    return { id, date, created_at: date + 'T12:00:00', completed: true, completed_at: date + 'T12:15:00', user_id: PREVIEW_USER_ID };
  });
  previewTables.exercises = [
    { id: 'bench', name: 'Incline Dumbbell Press', muscle_group: 'chest', muscle_group_secondary: 'triceps', equipment: 'dumbbell' },
    { id: 'row', name: 'Row', muscle_group: 'back' },
    { id: 'rdl', name: 'Romanian Deadlift', muscle_group: 'hamstrings' },
  ];
  previewTables.sets = [
    set('first', 'bench', 100), set('prior', 'row', 75),
    set('latest', 'bench', 125), set('latest', 'bench', 120, 2), set('latest', 'bench', 0, 3, false),
    set('latest', 'row', 90), set('latest', 'row', 80, 2),
  ];
  previewTables.workout_day_plans = [structuredClone(plan)];
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

describe('search in Lifts', () => {
  it('uses names, aliases, muscles and equipment, keeping frequency order within a score', async () => {
    const [bench] = movement.buildLiftSummaries((await movement.fetchAllMovementSets())!);
    const lifts = [
      { ...bench, name: 'Seated Dumbbell Shoulder Press', muscleGroup: 'shoulders' as const },
      bench,
      { ...bench, name: 'Romanian Deadlift', muscleGroup: 'hamstrings' as const, muscleGroupSecondary: null, equipment: 'barbell' },
      { ...bench, name: 'Press', muscleGroup: null, muscleGroupSecondary: null, equipment: 'machine' },
    ];
    const find = (text: string) => records.filterLifts(lifts, text);
    expect(find('  ')).toBe(lifts);
    expect(find('db')).toEqual(lifts.slice(0, 2));
    expect(find('incline db')).toEqual([bench]);
    expect(find('ohp')).toEqual([lifts[0]]);
    expect(find('rdl')).toEqual([lifts[2]]);
    expect(find('hamstrings')).toEqual([lifts[2]]);
    expect(find('triceps')).toEqual(lifts.slice(0, 2));
    expect(find('machine')).toEqual([lifts[3]]);
    expect(find('press')).toEqual([lifts[3], lifts[0], bench]);
    expect(find('nonsense')).toEqual([]);
  });
});

describe('the compiled lift views', () => {
  it('keeps an initial failure distinct from an empty history and can retry it', async () => {
    readAll.mockResolvedValueOnce(null);
    readOne.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(browser).toMatchObject({ loaded: false, loading: false, failed: true, lifts: [] });
    expect(page).toMatchObject({ history: null, loading: false, failed: true });
    await act(async () => { await Promise.all([browser.refresh(), page.refresh()]); });
    expect(browser).toMatchObject({ loaded: true, loading: false, failed: false });
    expect(browser.lifts).toHaveLength(2);
    expect(page.history?.sessions).toHaveLength(2);
  });

  describe('a lift’s page opened again', () => {
    function Page() {
      page = records.useMovementHistory('bench');
      return null;
    }
    const open = async () => {
      act(() => root?.unmount());
      root = createRoot(document.createElement('div'));
      await act(async () => { root!.render(createElement(Page)); });
    };
    const ids = () => page.history?.sessions.map((entry) => entry.workoutId);
    const hold = () => {
      const pending = deferred<movement.MovementSetRow[] | null>();
      readOne.mockReturnValueOnce(pending.promise as never);
      return (rows: movement.MovementSetRow[] | null) => act(async () => pending.resolve(rows));
    };

    it('shows the last sets at once, even after sets were logged since, then what the new read finds', async () => {
      await open();
      const before = await movement.fetchMovementSets(['bench']);
      expect(ids()).toEqual(['latest', 'first']);
      movement.invalidateMovementHistoryCache();
      const land = hold();
      await open();
      expect(page).toMatchObject({ loading: false, failed: false });
      expect(ids()).toEqual(['latest', 'first']);
      await land(before!.filter((row) => row.workout_id === 'first'));
      expect(ids()).toEqual(['first']);
    });

    it('keeps them with no signal, and says they could not refresh', async () => {
      await open();
      const land = hold();
      await open();
      await land(null);
      expect(page).toMatchObject({ loading: false, failed: true });
      expect(ids()).toEqual(['latest', 'first']);
    });

    it('knows a lift from the workout under way, or from Lifts', async () => {
      await movement.fetchPriorRecords(['bench', 'row'], 'live', PREVIEW_USER_ID);
      hold();
      await open();
      expect(ids()).toEqual(['latest', 'first']);

      accountScope.invalidateAccountScope();
      expect(movement.lastMovementSets('bench')).toBeNull();
      act(() => root!.unmount());
      await mount();
      expect(browser.loaded).toBe(true);
      movement.forgetMovementSets('bench');
      hold();
      await open();
      expect(ids()).toEqual(['latest', 'first']);
    });

    it('waits for a lift never read, and for another account', async () => {
      hold();
      await open();
      expect(page).toMatchObject({ history: null, loading: true });
      act(() => root!.unmount());
      await mount();
      expect(movement.lastMovementSets('bench')).not.toBeNull();
      expect(records.useLiftsStore.getState().rows).not.toBeNull();
      accountScope.invalidateAccountScope();
      hold();
      await open();
      expect(page).toMatchObject({ history: null, loading: true });
    });

    it('waits for a lift’s first session instead of saying it has none', async () => {
      // Read when its first workout began, and by Lifts: no sets yet.
      previewTables.sets = previewTables.sets.filter((row) => row.exercise_id !== 'bench');
      await movement.fetchPriorRecords(['bench', 'row'], 'live', PREVIEW_USER_ID);
      await mount();
      expect(records.useLiftsStore.getState().rows).not.toBeNull();
      act(() => root!.unmount());
      previewTables.sets.push(set('latest', 'bench', 125));
      movement.invalidateMovementHistoryCache();
      const land = hold();
      await open();
      expect(page).toMatchObject({ history: null, loading: true });
      await land(null);
      expect(page).toMatchObject({ history: null, failed: true });
    });

    it('keeps a lift’s sets when the sign-in ran out and could not be renewed', async () => {
      await open();
      movement.invalidateMovementHistoryCache();
      const session = vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: null }, error: null } as never);
      await expect(movement.fetchMovementSets(['bench'])).resolves.toEqual([]);
      session.mockRestore();
      hold();
      await open();
      expect(ids()).toEqual(['latest', 'first']);
    });

    it('forgets a lift once the account is found to have no sets of it', async () => {
      await open();
      previewTables.sets = [];
      movement.invalidateMovementHistoryCache();
      await open();
      expect(page.history?.sessions).toEqual([]);
      expect(movement.lastMovementSets('bench')).toBeNull();
    });

    it('does not bring back a session taken out of a workout', async () => {
      await open();
      const land = hold();
      await open();
      // Off the page at once, while it still shows the last read.
      readOne.mockResolvedValue(null);
      await act(async () => { expect(await history.removePastMovement('latest', 'bench')).toBe(true); });
      expect(ids()).toEqual(['first']);
      await land(null);
      expect(ids()).toEqual(['first']);
      await open();
      expect(page).toMatchObject({ history: null, failed: true });
    });
  });

  it('moves today out of first place at midnight without another network read', async () => {
    previewTables.sets.push(set('first', 'rdl', 80), set('prior', 'rdl', 100));
    previewTables.sets = previewTables.sets.filter((row) => row.workout_id !== 'first' || row.exercise_id !== 'bench');
    await mount();
    expect(browser.lifts.map((lift) => lift.exerciseId)).toEqual(['row', 'bench', 'rdl']);
    expect(browser.lifts[1].trainedToday).toBe(true);
    await act(async () => { clock.setState({ today: '2026-11-11' }); });
    expect(browser.lifts.every((lift) => !lift.trainedToday)).toBe(true);
    expect(browser.lifts.map((lift) => lift.exerciseId)).toEqual(['row', 'rdl', 'bench']);
    expect(readAll).toHaveBeenCalledTimes(1);
  });

  it('reads every set again only after a write here, a pull, a failure or ten minutes', async () => {
    const now = vi.spyOn(Date, 'now');
    const start = 1_800_000_000_000;
    now.mockReturnValue(start);
    const back = async () => {
      act(() => root!.unmount());
      await mount();
    };
    await mount();
    expect(readAll).toHaveBeenCalledTimes(1);
    const shown = browser.lifts;
    now.mockReturnValue(start + 9 * 60_000);
    await back();
    expect(readAll).toHaveBeenCalledTimes(1);
    expect(browser).toMatchObject({ loaded: true, loading: false, refreshing: false });
    expect(browser.lifts).toEqual(shown);

    // Any set written on this phone, in the live workout too.
    movement.invalidateMovementHistoryCache();
    await back();
    expect(readAll).toHaveBeenCalledTimes(2);

    await act(async () => { await browser.refresh(); });
    expect(readAll).toHaveBeenCalledTimes(3);

    readAll.mockResolvedValueOnce(null);
    await act(async () => { await browser.refresh(); });
    expect(browser.failed).toBe(true);
    await back();
    expect(readAll).toHaveBeenCalledTimes(5);
    expect(browser.failed).toBe(false);

    // A set corrected from another device.
    now.mockReturnValue(start + 20 * 60_000);
    await back();
    expect(readAll).toHaveBeenCalledTimes(6);
  });

  it('retains the display through refresh, failure and retry, and re-reads both views on a history edit', async () => {
    await mount();
    const shown = browser.lifts;
    const pending = deferred<null>();
    readAll.mockReturnValueOnce(pending.promise);
    let refreshing!: Promise<void>;
    await act(async () => { refreshing = browser.refresh(); });
    expect(browser).toMatchObject({ loading: false, refreshing: true, failed: false, loaded: true });
    expect(browser.lifts).toBe(shown);
    await act(async () => { pending.resolve(null); await refreshing; });
    expect(browser).toMatchObject({ loading: false, refreshing: false, failed: true, loaded: true });
    expect(browser.lifts).toBe(shown);
    await act(async () => { await browser.refresh(); });
    expect(readAll).toHaveBeenLastCalledWith({ userId: PREVIEW_USER_ID, force: true });
    expect(browser.failed).toBe(false);
    await act(async () => { await useAppStore.getState().updateSet('latest-bench-1', { weight: 155 }); });
    expect(records.useLiftsStore.getState().loadedRevision).toBe(useAppStore.getState().historyRevision);
    expect(browser.lifts[0].latestTopLoad?.weight).toBe(155);
    expect(page.history?.sessions[0].topLoad?.weight).toBe(155);
    expect(readOne).toHaveBeenCalledTimes(2);
  });

  it('keeps old reads out of the next account and forgets everything on sign-out', async () => {
    await mount();
    const previous = records.useLiftsStore.getState().rows!;
    const pending = deferred<movement.AllMovementSetRow[]>();
    readAll.mockReturnValueOnce(pending.promise);
    await act(async () => { void browser.refresh(); });
    await act(async () => {
      accountScope.invalidateAccountScope();
      auth.setState({ user: { id: 'new-owner' } });
    });
    await act(async () => pending.resolve(previous));
    expect(browser).toMatchObject({ loaded: true, lifts: [], failed: false, refreshing: false });
    expect(page.history?.sessions).toEqual([]);
    await act(async () => {
      auth.setState({ user: null });
      records.resetLiftsSummary();
    });
    expect(records.useLiftsStore.getState()).toMatchObject({ rows: null, loadedRevision: null, loadedAccountKey: null });
    expect(browser).toMatchObject({ loaded: false, loading: false, lifts: [] });
    expect(page.history).toBeNull();
  });

  it('rejects older reads overtaken by a removal in the same account', async () => {
    await mount();
    const previous = records.useLiftsStore.getState().rows!;
    const pending = deferred<movement.AllMovementSetRow[]>();
    readAll.mockReturnValueOnce(pending.promise);
    readOne.mockReturnValueOnce(pending.promise);
    await act(async () => { void browser.refresh(); void page.refresh(); });
    await act(async () => { await history.removePastMovement('latest', 'bench'); });
    await act(async () => pending.resolve(previous));
    expect(browser.lifts.find((entry) => entry.exerciseId === 'bench')?.sessionCount).toBe(1);
    expect(page.history?.sessions.map((entry) => entry.workoutId)).toEqual(['first']);
    expect(browser.refreshing || page.refreshing).toBe(false);
  });

  it('discards a read still in progress when the tab layout resets', async () => {
    const pending = deferred<movement.AllMovementSetRow[]>();
    readAll.mockReturnValueOnce(pending.promise);
    await mount();
    expect(browser.loading).toBe(true);
    await act(async () => { records.resetLiftsSummary(); pending.resolve([]); });
    expect(records.useLiftsStore.getState().rows).toBeNull();
  });
});

describe('removing a movement from one past workout', () => {
  async function showLatest() {
    const latest = await useAppStore.getState().fetchWorkoutById('latest');
    history.useHistoryStore.setState({ workouts: [latest!], plans: { latest: plan } });
  }

  it('counts other movements once, ignoring plan-only entries and looking outside the loaded month', async () => {
    await showLatest();
    const spy = vi.spyOn(supabase, 'from');
    expect(await history.inspectWorkoutMovementRemoval('latest', 'bench')).toEqual({ otherMovementCount: 1 });
    expect(spy).not.toHaveBeenCalled();
    expect(await history.inspectWorkoutMovementRemoval('first', 'bench')).toEqual({ otherMovementCount: 0 });
    history.useHistoryStore.setState({ workouts: [] });
    expect(await history.inspectWorkoutMovementRemoval('latest', 'bench')).toEqual({ otherMovementCount: 1 });
    spy.mockImplementationOnce(() => { throw new Error('offline'); });
    expect(await history.inspectWorkoutMovementRemoval('latest', 'bench')).toBeNull();
    const stale = history.inspectWorkoutMovementRemoval('latest', 'bench');
    accountScope.invalidateAccountScope();
    expect(await stale).toBeNull();
  });

  it('saves through the real workout store, refreshes records and leaves the other movement and workout intact', async () => {
    await showLatest();
    await history.loadHistoryBests(history.useHistoryStore.getState().workouts);
    expect(history.useHistoryStore.getState().bests.latest.map((best) => best.exerciseId).sort()).toEqual(['bench', 'row']);
    await mount();
    expect(page.history?.sessions).toHaveLength(2);
    const other = previewTables.sets.filter((row) => row.exercise_id === 'row');
    await act(async () => { expect(await history.removePastMovement('latest', 'bench')).toBe(true); });
    expect(previewTables.sets).toEqual([set('first', 'bench', 100), ...other]);
    expect(previewTables.workouts).toHaveLength(3);
    const state = history.useHistoryStore.getState();
    expect(state.workouts[0].sets.map((row) => row.exercise_id)).toEqual(['row', 'row']);
    expect(state.plans.latest?.items[0]).toMatchObject({ exercise_id: 'bench', hidden: true });
    expect(state.plans.latest?.items[1]).toMatchObject({ exercise_id: 'row', hidden: false, superset_group_id: null });
    expect(state.bests.latest.map((best) => best.exerciseId)).toEqual(['row']);
    expect(volume).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().historyRevision).toBeGreaterThan(0);
    expect(page.history?.sessions.map((entry) => entry.workoutId)).toEqual(['first']);
    expect(browser.lifts.find((entry) => entry.exerciseId === 'bench')).toMatchObject({ sessionCount: 1, trainedToday: false, hitBestInLatest: false });
    expect((await movement.fetchMovementSets(['bench']))!.map((row) => row.workout_id)).toEqual(['first']);
    expect((await movement.fetchAllMovementSets())!.filter((row) => row.exercise_id === 'bench')).toHaveLength(1);
  });

  it('keeps a confirmed removal out of both views even if their reloads fail, including the very last session', async () => {
    await mount();
    readAll.mockResolvedValue(null);
    readOne.mockResolvedValue(null);
    await act(async () => { expect(await history.removePastMovement('latest', 'bench')).toBe(true); });
    expect(browser.failed && page.failed).toBe(true);
    expect(page.history?.records.heaviest?.weight).toBe(100);
    await act(async () => { expect(await history.removePastMovement('first', 'bench')).toBe(true); });
    expect(page.history?.sessions).toEqual([]);
    expect(browser.lifts.map((entry) => entry.exerciseId)).toEqual(['row']);
    expect(previewTables.workouts.some((row) => row.id === 'first')).toBe(true);
  });

  it('loads both views by themselves once the signal is back, without the spinner of a pull', async () => {
    readAll.mockResolvedValueOnce(null);
    readOne.mockResolvedValueOnce(null);
    await mount();
    expect(browser).toMatchObject({ failed: true, loaded: false });
    expect(page).toMatchObject({ failed: true, history: null });
    await signalReturns();
    expect(browser).toMatchObject({ failed: false, loaded: true, refreshing: false });
    expect(page).toMatchObject({ failed: false, refreshing: false });
    expect(page.history?.sessions.length).toBeGreaterThan(0);
  });

  it('returns false on a failed delete without hiding the saved sets', async () => {
    await showLatest();
    await mount();
    const before = structuredClone(previewTables.sets);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(supabase, 'from').mockImplementationOnce(() => { throw new Error('offline'); });
    await act(async () => { expect(await history.removePastMovement('latest', 'bench')).toBe(false); });
    expect(previewTables.sets).toEqual(before);
    expect(history.useHistoryStore.getState().workouts[0].sets).toHaveLength(5);
    expect(page.history?.sessions).toHaveLength(2);
    expect(browser.lifts[0].sessionCount).toBe(2);
  });

  it('does not run a queued removal or write back a plan after the account switches', async () => {
    const gate = deferred<void>();
    const first = history.editPastWorkout('latest', () => gate.promise);
    await Promise.resolve();
    const queued = history.removePastMovement('latest', 'bench');
    accountScope.invalidateAccountScope();
    history.resetHistory();
    gate.resolve();
    expect(await first).toBe(false);
    expect(await queued).toBe(false);
    expect(previewTables.sets).toHaveLength(7);
    expect(history.useHistoryStore.getState().plans).toEqual({});
    expect(volume).not.toHaveBeenCalled();
  });

  it('still reports true and removes the session when follow-up workout completion sync fails', async () => {
    await showLatest();
    await mount();
    vi.spyOn(useAppStore.getState(), 'syncWorkoutCompletion').mockRejectedValueOnce(new Error('transient completion error'));
    await act(async () => { expect(await history.removePastMovement('latest', 'bench')).toBe(true); });
    expect(page.history?.sessions.map((entry) => entry.workoutId)).toEqual(['first']);
    expect(browser.lifts.find((entry) => entry.exerciseId === 'bench')?.sessionCount).toBe(1);
  });

  it('refreshes loaded-month bests when removing a movement from an older month outside the loaded month', async () => {
    await showLatest();
    await history.loadHistoryBests(history.useHistoryStore.getState().workouts);
    expect(history.useHistoryStore.getState().bests.latest.map((best) => best.exerciseId).sort()).toEqual(['bench', 'row']);
    // Remove bench from 'first' (not in useHistoryStore.workouts, which only holds 'latest'):
    // 'latest' becomes bench's first-ever session, so bench's PB mark on 'latest' must disappear.
    await act(async () => { expect(await history.removePastMovement('first', 'bench')).toBe(true); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(history.useHistoryStore.getState().bests.latest.map((best) => best.exerciseId)).toEqual(['row']);
  });

  it('waits for queued edits on the same workout and queries Supabase fresh when cached workout is incomplete', async () => {
    await showLatest();
    const firstRemoval = deferred<void>();
    const orig = useAppStore.getState().removeExerciseFromWorkout;
    const spyRemove = vi.spyOn(useAppStore.getState(), 'removeExerciseFromWorkout').mockImplementationOnce(async (w, e) => {
      await firstRemoval.promise;
      await orig(w, e);
    });
    const pendingDelete = history.removePastMovement('latest', 'bench');
    const inspectRow = history.inspectWorkoutMovementRemoval('latest', 'row');
    await Promise.resolve();
    firstRemoval.resolve();
    await pendingDelete;
    expect(await inspectRow).toEqual({ otherMovementCount: 0 });
    spyRemove.mockRestore();

    // An incomplete cached workout in History could hold stale unlogged sets: re-read from Supabase instead.
    const latest = history.useHistoryStore.getState().workouts[0];
    history.useHistoryStore.setState({ workouts: [{ ...latest, completed: false }] });
    const spyFrom = vi.spyOn(supabase, 'from');
    expect(await history.inspectWorkoutMovementRemoval('latest', 'row')).toEqual({ otherMovementCount: 0 });
    expect(spyFrom).toHaveBeenCalledWith('sets');
  });

  it('joins an active pull-to-refresh instead of cancelling it, and retries once after a concurrent cache invalidation', async () => {
    await mount();
    const pending = deferred<movement.AllMovementSetRow[]>();
    readAll.mockReturnValueOnce(pending.promise);
    let pulling!: Promise<void>;
    await act(async () => { pulling = browser.refresh(); });
    expect(browser.refreshing).toBe(true);
    // Toggle Days (on=false) -> Lifts (on=true) while pull-to-refresh is still in flight.
    await act(async () => { root!.render(createElement(Probe, { on: false })); });
    await act(async () => { root!.render(createElement(Probe, { on: true })); });
    expect(browser.refreshing).toBe(true);
    const updated: movement.AllMovementSetRow[] = [
      { ...set('latest', 'bench', 160), exercise: { id: 'bench', name: 'Bench Press', muscle_group: 'chest', muscle_group_secondary: null, equipment: 'Barbell' }, workout: { date: '2026-11-10', created_at: '2026-11-10T12:00:00', completed: true } },
      { ...set('first', 'bench', 100), exercise: { id: 'bench', name: 'Bench Press', muscle_group: 'chest', muscle_group_secondary: null, equipment: 'Barbell' }, workout: { date: '2026-11-01', created_at: '2026-11-01T12:00:00', completed: true } },
    ];
    await act(async () => { pending.resolve(updated); await pulling; });
    expect(browser.refreshing).toBe(false);
    expect(browser.lifts.find((entry) => entry.exerciseId === 'bench')?.latestTopLoad?.weight).toBe(160);

    // Concurrent cache invalidation during a read retries once cleanly instead of sticking on failed: true.
    readAll.mockImplementationOnce(async () => {
      movement.invalidateMovementHistoryCache();
      return null;
    });
    await act(async () => { await browser.refresh(); });
    expect(browser.failed).toBe(false);
  });
});
