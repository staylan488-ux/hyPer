import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Split, Workout } from '@/types';
import type { RecentLog } from '@/lib/recentFoods';
import type { TodaySeed } from '../native/src/lib/launchSnapshot';
import { create } from 'zustand';
import * as splitDraft from '@/lib/splitDraft';
import { loadNativeModule } from './helpers/loadNativeModule';

const mocks = vi.hoisted(() => ({
  user: 'user-1' as string | null,
  // A table's answer; a table without one never answers.
  results: {} as Record<string, unknown>,
  food: vi.fn(),
  supabase: {
    from: vi.fn(),
    auth: { getSession: vi.fn(), onAuthStateChange: vi.fn(), signOut: vi.fn() },
  },
}));
vi.mock('@/lib/supabase', () => ({ supabase: mocks.supabase }));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => mocks.user }));
vi.mock('@/lib/nutritionLogQueries', () => ({ fetchNutritionLogsWithFoods: mocks.food }));

function query(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gte', 'lte', 'order', 'limit', 'in', 'maybeSingle', 'single', 'insert', 'update', 'upsert', 'delete']) {
    chain[method] = () => chain;
  }
  chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => (
    table in mocks.results ? Promise.resolve(mocks.results[table]) : new Promise(() => {})
  ).then(resolve, reject);
  return chain;
}

const USER = 'user-1';
const BACKEND = 'hyper-test.invalid';
const BUILD = '2.0.0+42';
// Wednesday 4 November 2026, early afternoon (local time).
const NOW = new Date(2026, 10, 4, 13, 0, 0);
const DAY = '2026-11-04';
const KEYS = ['program', 'templates', 'volume', 'target', 'profile', 'today', 'month', 'training', 'recent'].map((part) => `hyper-launch:${part}`);

const ppl: Split = {
  id: 'ppl', user_id: USER, name: 'PPL', description: null, days_per_week: 4, is_active: true,
  days: [
    { id: 'push', split_id: 'ppl', day_name: 'Push', day_order: 0, exercises: [] },
    { id: 'legs', split_id: 'ppl', day_name: 'Legs', day_order: 1, exercises: [] },
  ],
};
const log = (id: string, date: string, calories: number, protein: number, user = USER) => ({
  id, user_id: user, date, logged_at: null, food_id: `food-${id}`, servings: 1, food: { calories, protein, carbs: 5, fat: 2 },
});
const eaten = (id: string): RecentLog => ({
  food_id: id, servings: 1.5, source: 'manual', date: '2026-11-03', logged_at: null, created_at: '2026-11-03T08:00:00Z', meal_type: 'breakfast',
  food: { id, name: id, calories: 150, protein: 5, carbs: 27, fat: 3, serving_size: 40, serving_unit: 'g' } as RecentLog['food'],
});
const target = { id: 't1', user_id: USER, calories: 2800, protein: 160, carbs: 350, fat: 80 };
const seed: TodaySeed = { dayKey: DAY, splitId: 'ppl', mode: 'flexible', basis: '[["push","legs"],null,true]', hero: { kind: 'flexible' }, next: null, weekDone: 2 };
const live = { id: 'w1', user_id: USER, split_day_id: null, date: DAY, notes: null, completed: false, created_at: new Date(NOW.getTime() - 3_600_000).toISOString(), sets: [] } as unknown as Workout;
const bodies = (): Record<string, unknown> => ({
  program: { splits: [ppl], workoutMode: 'flexible' },
  templates: { templates: [{ id: 'q1', user_id: USER, label: 'Arms', items: [] }] },
  volume: {
    weekStart: '2026-11-02',
    weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 8 }],
  },
  target: { value: target },
  profile: { value: { user_id: USER, goal: 'lean_bulk' } },
  today: { dayKey: DAY, totals: { calories: 860, protein: 52, carbs: 10, fat: 4 } },
  month: { month: '2026-11', dayKey: DAY, logs: [log('a', DAY, 500, 30), log('b', DAY, 360, 22)], groups: [] },
  training: { workout: null, today: seed },
  recent: { logs: [eaten('oats')] },
});
const stamp = (part: string, userId = USER) => ({ v: 2, part, userId, backend: BACKEND, build: BUILD, savedAt: NOW.getTime() - 3_600_000 });

function spyStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  };
}
type SpyStorage = ReturnType<typeof spyStorage>;
function savedCopy(owners: Record<string, string> = {}) {
  const entries = Object.entries(bodies()).map(([part, body]) => [`hyper-launch:${part}`, JSON.stringify({ stamp: stamp(part, owners[part]), body })]);
  return spyStorage(Object.fromEntries(entries));
}
const saved = (storage: SpyStorage, part: string) => {
  const value = storage.values.get(`hyper-launch:${part}`);
  return value ? (JSON.parse(value) as { stamp: { userId: string; savedAt: number }; body: Record<string, unknown> }) : null;
};
const writesOf = (storage: SpyStorage, part: string) => storage.setItem.mock.calls.filter(([key]) => key === `hyper-launch:${part}`).length;

async function load() {
  vi.resetModules();
  const auth = await import('@/stores/authStore');
  const app = await import('@/stores/appStore');
  const fuel = await import('../native/src/lib/fuel');
  const cache = await import('../native/src/lib/launchCache');
  return { auth: auth.useAuthStore, app: app.useAppStore, initialAppData: app.initialAppData, fuel: fuel.useFuelStore, fuelModule: fuel, cache };
}
type Loaded = Awaited<ReturnType<typeof load>>;

let leave: (() => void) | null = null;
function install(modules: Loaded, storage: SpyStorage, options: { preview?: boolean; backend?: string } = {}) {
  modules.cache.installLaunchCache({
    preview: options.preview ?? false,
    backend: options.backend ?? BACKEND,
    build: BUILD,
    storage,
    onLeave: (save) => { leave = save; },
  });
}
async function initialize(modules: Loaded, session: { user: { id: string } } | null, error: unknown = null) {
  mocks.supabase.auth.getSession.mockResolvedValue({ data: { session }, error });
  await modules.auth.getState().initialize();
  return mocks.supabase.auth.onAuthStateChange.mock.calls[0][0] as (event: string, session: { user: { id: string } } | null) => Promise<void>;
}
const signIn = (modules: Loaded, userId = USER) => initialize(modules, { user: { id: userId } });
const freshFuel = (modules: Loaded, userId = USER) => modules.fuel.setState({
  loadedMonth: '2026-11',
  logs: [log('a', DAY, 500, 30, userId)] as never[],
  groups: [],
  status: 'ready',
  todayKey: DAY,
  todayTotals: { calories: 500, protein: 30, carbs: 5, fat: 2 },
  todayLoadedForUserId: userId,
  todayLoadedKey: DAY,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  leave = null;
  mocks.user = USER;
  mocks.results = {};
  mocks.food.mockReset().mockReturnValue(new Promise(() => {}));
  mocks.supabase.from.mockReset().mockImplementation(query);
  mocks.supabase.auth.getSession.mockReset();
  mocks.supabase.auth.onAuthStateChange.mockReset().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  mocks.supabase.auth.signOut.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('restoring the copy at launch', () => {
  it('protects cached programs after pending and failed workout reads, then uses the restored live day', async () => {
    const modules = await load();
    install(modules, savedCopy());
    await signIn(modules);
    const alert = vi.fn((_title: string, _message: string, buttons?: { text: string; onPress?: () => void }[]) => {
      buttons?.find((button) => button.text === 'Delete')?.onPress?.();
    });
    const discardProgram = vi.fn();
    const deleteSplit = vi.fn().mockResolvedValue({ ok: true });
    modules.app.setState({ deleteSplit });
    const actions = loadNativeModule<{
      deleteProgram: (split: Split) => Promise<boolean>;
      refuseRemovingLiveDay: (id: string, label: string) => boolean;
      refuseSavingWithoutLiveDay: (draft: { id: string; days: Split['days'] }) => boolean;
    }>('lib/program.ts', {
      'expo-router': { router: {} },
      'react-native': { Alert: { alert } },
      zustand: { create },
      '@/lib/planSchedule': {}, '@/lib/programSummary': {},
      '@/lib/splitDraft': splitDraft,
      '@/stores/appStore': { useAppStore: modules.app },
      '@/stores/authStore': { useAuthStore: modules.auth },
      '@/stores/splitEditStore': { useSplitEditStore: { getState: () => ({ discardProgram }) } }, './programTargets': {},
      './haptics': { haptics: { error: vi.fn(), success: vi.fn() } },
    });
    const cached = modules.app.getState().splits[0];
    const withoutPush = { id: cached.id, days: cached.days.slice(1) };
    expect(await actions.deleteProgram(cached)).toBe(false);
    expect(actions.refuseRemovingLiveDay('push', 'Push')).toBe(true);
    expect(actions.refuseSavingWithoutLiveDay(withoutPush)).toBe(true);
    expect(alert).toHaveBeenCalledWith('Workout still loading', expect.any(String));
    expect(deleteSplit).not.toHaveBeenCalled();

    mocks.results.workouts = { data: null, error: new Error('offline') };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await modules.app.getState().fetchCurrentWorkout();
    consoleError.mockRestore();
    expect(modules.app.getState().workoutLoadedForUserId).toBeNull();
    expect(await actions.deleteProgram(cached)).toBe(false);
    expect(actions.refuseRemovingLiveDay('push', 'Push')).toBe(true);
    expect(actions.refuseSavingWithoutLiveDay(withoutPush)).toBe(true);
    expect(deleteSplit).not.toHaveBeenCalled();

    mocks.results.workouts = { data: { ...live, split_day_id: 'push' }, error: null };
    mocks.results.workout_day_plans = { data: null, error: null };
    await modules.app.getState().fetchCurrentWorkout();
    expect(modules.app.getState().workoutLoadedForUserId).toBe(USER);
    expect(await actions.deleteProgram(cached)).toBe(false);
    expect(actions.refuseRemovingLiveDay('push', 'Push')).toBe(true);
    expect(actions.refuseSavingWithoutLiveDay(withoutPush)).toBe(true);
    expect(deleteSplit).not.toHaveBeenCalled();

    mocks.results.workouts = { data: null, error: null };
    await modules.app.getState().fetchCurrentWorkout();
    expect(actions.refuseRemovingLiveDay('push', 'Push')).toBe(false);
    expect(actions.refuseSavingWithoutLiveDay(withoutPush)).toBe(false);
    expect(await actions.deleteProgram(cached)).toBe(true);
    expect(deleteSplit).toHaveBeenCalledWith('ppl');
    expect(discardProgram).toHaveBeenCalledWith('ppl', USER);
    expect(discardProgram.mock.invocationCallOrder[0]).toBeLessThan(deleteSplit.mock.invocationCallOrder[0]);

    // An account reset while the confirmation is open must not use the old read.
    deleteSplit.mockClear();
    alert.mockImplementationOnce((_title, _message, buttons) => {
      modules.app.setState({ workoutLoadedForUserId: null });
      buttons?.find((button) => button.text === 'Delete')?.onPress?.();
    });
    expect(await actions.deleteProgram(cached)).toBe(false);
    expect(deleteSplit).not.toHaveBeenCalled();
    // This first test loads the account stores and transpiles the native guard.
  }, 15_000);

  it('fills the stores inside the same sign-in update, with no loaded marker', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    let seen: { splits: unknown; todayTotals: unknown; logs: unknown[] } | null = null;
    modules.auth.subscribe((state, prev) => {
      if (state.user && !prev.user) {
        seen = { splits: modules.app.getState().splits, todayTotals: modules.fuel.getState().todayTotals, logs: modules.fuel.getState().logs };
      }
    });
    await signIn(modules);

    expect(seen).toMatchObject({ splits: [{ id: 'ppl' }], todayTotals: { calories: 860 }, logs: [{ id: 'a' }, { id: 'b' }] });
    const a = modules.app.getState();
    expect(a.splits).toEqual([ppl]);
    expect(a.activeSplit).toBe(a.splits[0]);
    expect(a.workoutMode).toBe('flexible');
    expect(a.flexTemplates).toEqual([{ id: 'q1', user_id: USER, label: 'Arms', items: [] }]);
    expect(a.weeklyVolume).toHaveLength(1);
    expect(a.macroTarget).toEqual(target);
    expect(a.nutritionProfile).toEqual({ user_id: USER, goal: 'lean_bulk' });
    expect(a.currentWorkout).toBeNull();
    expect(a).toMatchObject({ hydratedForUserId: null, workoutLoadedForUserId: null, macroTargetLoadedForUserId: null, nutritionProfileLoadedForUserId: null });
    expect(modules.fuel.getState()).toMatchObject({ loadedMonth: '2026-11', status: 'ready', todayLoadedForUserId: null, todayLoadedKey: null });
    expect(modules.cache.useLaunchHint.getState()).toEqual({ seed, holdPlan: false });
    // Nothing restored is written back.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('holds the plan when the copy recorded a live workout', async () => {
    const modules = await load();
    const storage = savedCopy();
    // Started an hour before now, in any time zone.
    const startedAt = new Date(NOW.getTime() - 3_600_000).toISOString();
    const training = { stamp: stamp('training'), body: { workout: { id: 'w1', created_at: startedAt, date: DAY }, today: null } };
    storage.values.set('hyper-launch:training', JSON.stringify(training));
    install(modules, storage);
    await signIn(modules);
    expect(modules.app.getState().currentWorkout).toBeNull();
    expect(modules.cache.useLaunchHint.getState()).toEqual({ seed: null, holdPlan: true });
  });

  it('brings the month back the next day only beside the figures it was saved with', async () => {
    const NEXT_DAY = new Date(2026, 10, 5, 9, 0, 0);
    /** Day one: Fuel on this month, so today's figures and the month are saved together. */
    const dayOne = async () => {
      vi.setSystemTime(NOW);
      const modules = await load();
      const storage = spyStorage();
      install(modules, storage);
      await signIn(modules);
      freshFuel(modules);
      await vi.advanceTimersByTimeAsync(1_000);
      return { modules, storage };
    };
    const nextDay = async (storage: SpyStorage) => {
      vi.setSystemTime(NEXT_DAY);
      const modules = await load();
      install(modules, storage);
      await signIn(modules);
      return modules.fuel.getState();
    };

    const plain = await dayOne();
    expect(await nextDay(plain.storage)).toMatchObject({
      todayKey: '2026-11-05', todayTotals: { calories: 0 }, loadedMonth: '2026-11', logs: [{ id: 'a' }],
    });

    // Later on day one Fuel goes to October: this month's copy would no longer
    // follow edits (an entry moved to another day of it), so it is removed.
    // Food logged from Today still saves today's figures.
    const { modules, storage } = await dayOne();
    expect(saved(storage, 'month')?.body).toMatchObject({ dayKey: DAY, logs: [{ id: 'a' }] });
    modules.fuel.setState({ loadedMonth: '2026-10', logs: [], groups: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storage.values.has('hyper-launch:month')).toBe(false);
    modules.fuel.setState({ todayTotals: { calories: 860, protein: 52, carbs: 10, fat: 4 } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'today')?.body).toEqual({ dayKey: DAY, totals: { calories: 860, protein: 52, carbs: 10, fat: 4 } });
    expect(storage.values.has('hyper-launch:month')).toBe(false);
    // The same when October was read before and shows at once, still to be read again.
    const kept = await dayOne();
    expect(kept.storage.values.has('hyper-launch:month')).toBe(true);
    mocks.food.mockResolvedValueOnce({ data: [], error: null });
    mocks.results.nutrition_groups = { data: [], error: null };
    kept.modules.fuelModule.prepareFuelMonth('2026-10');
    await vi.advanceTimersByTimeAsync(0);
    kept.modules.fuel.getState().select('2026-10-30');
    expect(kept.modules.fuel.getState()).toMatchObject({ loadedMonth: '2026-10', status: 'ready' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kept.storage.values.has('hyper-launch:month')).toBe(false);
    // The next day Fuel reads the month instead.
    expect(await nextDay(storage)).toMatchObject({
      todayKey: '2026-11-05', todayTotals: { calories: 0 }, loadedMonth: null, status: 'idle', logs: [],
    });
  });

  it('never overwrites stores that already hold data', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    modules.fuel.setState({ status: 'loading' });
    await signIn(modules);
    expect(modules.app.getState().splits).toBe(modules.initialAppData.splits);
    expect(modules.app.getState().macroTarget).toBeNull();
    expect(modules.fuel.getState().todayTotals.calories).toBe(0);
  });
});

describe('keeping accounts and builds apart', () => {
  it('restores nothing and removes every part when one belongs to another account', async () => {
    const modules = await load();
    const storage = savedCopy({ profile: 'user-2' });
    install(modules, storage);
    await signIn(modules);
    expect(modules.app.getState().splits).toBe(modules.initialAppData.splits);
    expect(modules.fuel.getState().todayTotals.calories).toBe(0);
    expect([...storage.values.keys()]).toEqual([]);
  });

  it('removes the copy on sign-out and resets the hint', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    const callback = await signIn(modules);
    expect(modules.cache.useLaunchHint.getState().seed).toEqual(seed);
    await callback('SIGNED_OUT', null);
    expect(storage.values.size).toBe(0);
    expect(modules.cache.useLaunchHint.getState()).toEqual({ seed: null, holdPlan: false });
  });

  it('removes the copy when another account signs in, and writes nothing of the first under the second', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    const callback = await signIn(modules);
    freshFuel(modules);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'today')?.stamp.userId).toBe(USER);

    mocks.user = 'user-2';
    await callback('SIGNED_IN', { user: { id: 'user-2' } });
    expect(storage.values.size).toBe(0);
    // Fuel still holds the first account's rows until its own reset.
    modules.fuel.setState({ todayTotals: { calories: 501, protein: 30, carbs: 5, fat: 2 } });
    modules.app.setState({ workoutLoadedForUserId: USER });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(storage.values.size).toBe(0);
  });

  it('removes the copy when the launch finds no saved sign-in', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await initialize(modules, null);
    expect(storage.values.size).toBe(0);
  });

  it('keeps the copy while offline, and restores it when the session comes back', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    const callback = await initialize(modules, null, new AuthRetryableFetchError('Failed to fetch', 0));
    expect(modules.auth.getState().reconnecting).toBe(true);
    expect([...storage.values.keys()].sort()).toEqual([...KEYS].sort());
    await callback('TOKEN_REFRESHED', { user: { id: USER } });
    await Promise.resolve();
    expect([...storage.values.keys()].sort()).toEqual([...KEYS].sort());
    expect(modules.app.getState().splits).toEqual([ppl]);
    expect(modules.fuel.getState().todayTotals.calories).toBe(860);
  });

  it('can open the app before the sign-in is refreshed, only for its own account and day’s food', async () => {
    const asked = async (storage: SpyStorage, userId = USER) => {
      const modules = await load();
      install(modules, storage);
      return modules.cache.canOpenOnCopy(userId);
    };
    expect(await asked(savedCopy())).toBe(true);
    expect(await asked(savedCopy(), 'user-2')).toBe(false);
    expect(await asked(savedCopy({ target: 'user-2' }))).toBe(false);
    expect(await asked(spyStorage())).toBe(false);
    for (const part of ['program', 'today']) {
      const storage = savedCopy();
      storage.values.delete(`hyper-launch:${part}`);
      expect(await asked(storage)).toBe(false);
    }
    // Installed for no backend, or after the copy was used.
    const modules = await load();
    expect(modules.cache.canOpenOnCopy(USER)).toBe(false);
  });

  it('fills the app opened early, keeps it through the refresh, and lets go when the sign-in is refused', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    // authStore opening early: the person, before any session.
    modules.auth.setState({ user: { id: USER } as never, loading: false, initialized: true });
    expect(modules.app.getState().splits).toEqual([ppl]);
    expect(modules.fuel.getState().todayTotals.calories).toBe(860);
    modules.auth.setState({ reconnecting: true });
    modules.auth.setState({ reconnecting: false, user: { id: USER } as never });
    expect(modules.app.getState().splits).toEqual([ppl]);
    expect(storage.values.size).toBe(KEYS.length);
    modules.auth.setState({ user: null });
    expect(storage.values.size).toBe(0);
  });

  it('does not restore over a read that landed while offline', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    const callback = await initialize(modules, null, new AuthRetryableFetchError('Failed to fetch', 0));
    modules.app.setState({ macroTargetLoadedForUserId: USER });
    await callback('TOKEN_REFRESHED', { user: { id: USER } });
    expect(modules.app.getState().splits).toBe(modules.initialAppData.splits);
  });

  it.each([
    ['auth-js signs out', async (callback: (event: string, session: null) => Promise<void>) => { await callback('SIGNED_OUT', null); }],
    ['the person signs out', async (_callback: unknown, modules: Loaded) => { await modules.auth.getState().signOut(); }],
  ])('removes the copy when %s while offline', async (_name, leaveOffline) => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    const callback = await initialize(modules, null, new AuthRetryableFetchError('Failed to fetch', 0));
    await leaveOffline(callback, modules);
    await Promise.resolve();
    expect(storage.values.size).toBe(0);
  });

  it('never reads or writes in preview, or without a backend', async () => {
    for (const options of [{ preview: true }, { backend: '' }]) {
      const modules = await load();
      const storage = savedCopy();
      install(modules, storage, options);
      await signIn(modules);
      freshFuel(modules);
      modules.app.setState({ workoutLoadedForUserId: USER, hydratedForUserId: USER });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(modules.app.getState().splits).toEqual([]);
    }
  });

  it('drops a copy from another build', async () => {
    const modules = await load();
    const storage = savedCopy();
    modules.cache.installLaunchCache({ preview: false, backend: BACKEND, build: '2.0.1+43', storage });
    // Recent's part goes once Log food asks for it.
    expect([...storage.values.keys()]).toEqual(['hyper-launch:recent']);
    expect(modules.cache.readKeptRecentLogs(USER)).toBeNull();
    expect(storage.values.size).toBe(0);
  });
});

describe('saving only what this launch read', () => {
  it('saves today’s food without waiting for the program, and the program once it has loaded', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ splits: [ppl], activeSplit: ppl });
    freshFuel(modules);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'today')?.body).toEqual({ dayKey: DAY, totals: { calories: 500, protein: 30, carbs: 5, fat: 2 } });
    expect(saved(storage, 'month')?.body).toMatchObject({ month: '2026-11', dayKey: DAY, logs: [{ id: 'a' }] });
    expect(saved(storage, 'program')).toBeNull();

    modules.app.setState({ hydratedForUserId: USER });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'program')?.body).toEqual({ splits: [ppl], workoutMode: 'split' });
    expect(writesOf(storage, 'program')).toBe(1);
  });

  it('leaves the saved target alone when its read failed', async () => {
    const modules = await load();
    const storage = savedCopy();
    const before = storage.values.get('hyper-launch:target');
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ macroTarget: { ...target, calories: 2600 } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storage.values.get('hyper-launch:target')).toBe(before);
    modules.app.setState({ macroTargetLoadedForUserId: USER });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'target')?.body).toEqual({ value: { ...target, calories: 2600 } });
  });

  it('saves quick starts only once a read brings a new list', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    const row = { id: 'q1', user_id: USER, label: 'Arms', items: [] };
    mocks.results.flex_day_templates = { data: [row], error: null };
    await modules.app.getState().fetchFlexTemplates();
    modules.app.setState({ hydratedForUserId: USER });
    await vi.advanceTimersByTimeAsync(1_000);
    // The same list keeps the copy's array (appStore's sameData), which is never saved back.
    expect(writesOf(storage, 'templates')).toBe(0);

    mocks.results.flex_day_templates = { data: [row, { ...row, id: 'q2', label: 'Legs' }], error: null };
    await modules.app.getState().fetchFlexTemplates({ force: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'templates')?.body).toMatchObject({ templates: [{ id: 'q1' }, { id: 'q2' }] });
  });

  it('does not save volume that may belong to the week that just ended', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    vi.setSystemTime(new Date(2026, 10, 9, 0, 0, 30));
    modules.app.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 8 }] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'volume')).toBeNull();

    vi.setSystemTime(new Date(2026, 10, 9, 0, 5));
    modules.app.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 2 }] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'volume')?.body).toMatchObject({ weekStart: '2026-11-09', weeklyVolume: [{ weekly_sets: 2 }] });
  });

  it('saves volume once a read brings a new week, never the copy alone', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ hydratedForUserId: USER });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'volume')).toBe(0);

    const read = [{ muscle_group: 'chest' as const, weekly_sets: 9 }];
    modules.app.setState({ weeklyVolume: read });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved(storage, 'volume')?.body).toEqual({ weekStart: '2026-11-02', weeklyVolume: read });
  });

  it('never saves the month while Fuel shows the copy', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    expect(modules.fuelModule.isFuelMonthFromCopy()).toBe(true);
    modules.fuel.setState({ todayLoadedForUserId: USER, todayLoadedKey: DAY });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'today')).toBe(1);
    expect(writesOf(storage, 'month')).toBe(0);
  });
});

describe('when and how the copy is written', () => {
  it('waits a second, writes each part once, and skips an unchanged part', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    freshFuel(modules);
    await vi.advanceTimersByTimeAsync(999);
    expect(storage.setItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(writesOf(storage, 'today')).toBe(1);
    expect(writesOf(storage, 'month')).toBe(1);

    modules.fuel.setState({ todayTotals: { calories: 500, protein: 30, carbs: 5, fat: 2 } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'today')).toBe(1);
  });

  it('writes at once as the app leaves the screen', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    freshFuel(modules);
    expect(storage.setItem).not.toHaveBeenCalled();
    leave?.();
    expect(writesOf(storage, 'today')).toBe(1);
  });

  it('writes the workout mark at once, never the workout itself, and drops the seed when a workout starts', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ workoutLoadedForUserId: USER });
    expect(saved(storage, 'training')?.body).toEqual({ workout: null, today: seed });

    modules.app.setState({ currentWorkout: live });
    expect(saved(storage, 'training')?.body).toEqual({ workout: { id: 'w1', created_at: live.created_at, date: DAY }, today: null });
    expect(modules.cache.useLaunchHint.getState().seed).toBeNull();

    // A logged set changes the workout, not its id: nothing is written.
    const writes = writesOf(storage, 'training');
    modules.app.setState({ currentWorkout: { ...live, notes: 'heavy' } });
    expect(writesOf(storage, 'training')).toBe(writes);

    modules.app.setState({ currentWorkout: null });
    expect(saved(storage, 'training')?.body).toEqual({ workout: null, today: null });
  });

  it('keeps today’s decided plan and shows it to screens mounted later', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ workoutLoadedForUserId: USER });
    const decided: TodaySeed = { ...seed, hero: { kind: 'rest' }, next: 'Tomorrow · Legs', mode: 'split' };
    modules.cache.noteTodayPlan(decided);
    expect(saved(storage, 'training')?.body).toEqual({ workout: null, today: decided });
    expect(modules.cache.useLaunchHint.getState().seed).toEqual(decided);
  });

  it('removes a part whose save fails, and never throws out of a store update', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    storage.setItem.mockImplementation(() => { throw new Error('disk full'); });
    expect(() => modules.app.setState({ workoutLoadedForUserId: USER })).not.toThrow();
    expect(storage.removeItem).toHaveBeenCalledWith('hyper-launch:training');
    expect(storage.values.has('hyper-launch:training')).toBe(false);
  });

  it('removes a part too big to keep', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    modules.app.setState({ splits: [{ ...ppl, name: 'x'.repeat(1_000_001) }], hydratedForUserId: USER });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'program')).toBe(0);
    expect(storage.values.has('hyper-launch:program')).toBe(false);
  });
});

describe('Recent’s logs', () => {
  it('leaves them alone at launch, and hands them over when Log food opens', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    expect(storage.getItem).not.toHaveBeenCalledWith('hyper-launch:recent');
    expect(modules.cache.readKeptRecentLogs(USER)).toEqual([eaten('oats')]);
  });

  it('keeps the logs this launch read, once, for the next one', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    await signIn(modules);
    modules.cache.noteRecentLogs(USER, [eaten('oats'), eaten('milk')]);
    modules.cache.noteRecentLogs(USER, [eaten('oats'), eaten('milk')]);
    await vi.advanceTimersByTimeAsync(1_000);
    modules.cache.noteRecentLogs(USER, [eaten('oats'), eaten('milk')]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'recent')).toBe(1);

    const next = await load();
    install(next, storage);
    await signIn(next);
    expect(next.cache.readKeptRecentLogs(USER)).toEqual([eaten('oats'), eaten('milk')]);
  });

  it('never shows or keeps another account’s', async () => {
    const modules = await load();
    // Only Recent's part is another account's: the launch itself never looks at it.
    const storage = savedCopy({ recent: 'user-2' });
    install(modules, storage);
    const callback = await signIn(modules);
    expect(modules.cache.readKeptRecentLogs(USER)).toBeNull();
    expect(storage.values.has('hyper-launch:recent')).toBe(false);

    // A read that lands after the switch belongs to nobody signed in here.
    mocks.user = 'user-2';
    await callback('SIGNED_IN', { user: { id: 'user-2' } });
    modules.cache.noteRecentLogs(USER, [eaten('oats')]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(storage.values.has('hyper-launch:recent')).toBe(false);
    expect(modules.cache.readKeptRecentLogs('user-2')).toBeNull();
  });

  it('forgets logs waiting to be saved at sign-out', async () => {
    const modules = await load();
    const storage = spyStorage();
    install(modules, storage);
    const callback = await signIn(modules);
    modules.cache.noteRecentLogs(USER, [eaten('oats')]);
    await callback('SIGNED_OUT', null);
    await callback('SIGNED_IN', { user: { id: USER } });
    leave?.();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(storage.values.has('hyper-launch:recent')).toBe(false);
  });

  it.each<[string, unknown]>([
    ['no logs', { logs: [] }],
    ['no list', { logs: null }],
    ['a log without a day', { logs: [{ ...eaten('oats'), date: null }] }],
    ['a food without its figures', { logs: [{ ...eaten('oats'), food: { id: 'oats', name: 'Oats' } }] }],
    ['a food without a name', { logs: [{ ...eaten('oats'), food: { ...eaten('oats').food, name: undefined } }] }],
  ])('waits for the read with %s', async (_name, body) => {
    const modules = await load();
    install(modules, spyStorage({ 'hyper-launch:recent': JSON.stringify({ stamp: stamp('recent'), body }) }));
    await signIn(modules);
    expect(modules.cache.readKeptRecentLogs(USER)).toBeNull();
  });

  it('reads and keeps nothing in preview, nor from another build or a month ago', async () => {
    const preview = await load();
    const untouched = savedCopy();
    install(preview, untouched, { preview: true });
    expect(preview.cache.readKeptRecentLogs(USER)).toBeNull();
    preview.cache.noteRecentLogs(USER, [eaten('milk')]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(untouched.getItem).not.toHaveBeenCalled();
    expect(untouched.setItem).not.toHaveBeenCalled();

    for (const change of [{ build: '1.9.9+1' }, { savedAt: NOW.getTime() - 31 * 86_400_000 }]) {
      const modules = await load();
      const storage = spyStorage({ 'hyper-launch:recent': JSON.stringify({ stamp: { ...stamp('recent'), ...change }, body: bodies().recent }) });
      install(modules, storage);
      await signIn(modules);
      expect(modules.cache.readKeptRecentLogs(USER)).toBeNull();
      expect(storage.values.size).toBe(0);
    }
  });
});

describe('the quiet refresh after a restore', () => {
  it('keeps the restored program when the read finds it unchanged, and renews its copy', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    const { splits, activeSplit } = modules.app.getState();
    mocks.results.splits = { data: [structuredClone(ppl)], error: null };
    mocks.results.workouts = { data: null, error: null };
    mocks.results.program_preferences = { data: { workout_mode: 'flexible' }, error: null };
    await Promise.all([
      modules.app.getState().fetchSplits(),
      modules.app.getState().fetchCurrentWorkout(),
      modules.app.getState().fetchWorkoutMode(),
    ]);
    expect(modules.app.getState().splits).toBe(splits);
    expect(modules.app.getState().activeSplit).toBe(activeSplit);
    expect(modules.app.getState().hydratedForUserId).toBe(USER);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writesOf(storage, 'program')).toBe(1);
    expect(saved(storage, 'program')?.stamp.savedAt).toBe(NOW.getTime() + 1_000);
  });

  it('keeps the restored target when its read fails', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    mocks.results.macro_targets = { data: null, error: { message: 'offline' } };
    await modules.app.getState().fetchMacroTarget();
    expect(modules.app.getState().macroTarget).toEqual(target);
    expect(modules.app.getState().macroTargetLoadedForUserId).toBeNull();
  });

  it('falls back to the device’s mode when the mode read fails (documented)', async () => {
    const modules = await load();
    const storage = savedCopy();
    install(modules, storage);
    await signIn(modules);
    expect(modules.app.getState().workoutMode).toBe('flexible');
    mocks.results.program_preferences = { data: null, error: { message: 'offline' } };
    await modules.app.getState().fetchWorkoutMode();
    expect(modules.app.getState().workoutMode).toBe('split');
  });
});
