// @vitest-environment happy-dom
import { act, createElement, Fragment, useEffect, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';
import { create } from 'zustand';
import { format } from 'date-fns';

const mocks = vi.hoisted(() => ({
  loadPlanSchedule: vi.fn(),
  loadWithBackgroundSync: vi.fn(),
  loadScheduleWorkouts: vi.fn(),
  readWeekSessionDates: vi.fn(),
}));

vi.mock('@/lib/planSchedule', async (original) => ({
  ...(await original<typeof import('@/lib/planSchedule')>()),
  loadPlanSchedule: mocks.loadPlanSchedule,
  loadWithBackgroundSync: mocks.loadWithBackgroundSync,
  loadScheduleWorkouts: mocks.loadScheduleWorkouts,
}));
vi.mock('@/lib/weekSessions', async (original) => ({
  ...(await original<typeof import('@/lib/weekSessions')>()),
  readWeekSessionDates: mocks.readWeekSessionDates,
}));

import * as planScheduleHook from '@/hooks/usePlanSchedule';
import * as scheduleWorkoutsHook from '@/hooks/useScheduleWorkouts';
import * as weekSessionsHook from '@/hooks/useWeekSessions';
import type { PlanSchedule, ScheduleWorkout } from '@/lib/planSchedule';
import * as todayModel from '@/lib/todayModel';
import type { Split, SplitDay, Workout, WorkoutMode } from '@/types';
import * as launchSnapshot from '../native/src/lib/launchSnapshot';
import type { TodaySeed } from '../native/src/lib/launchSnapshot';
import * as sessionModel from '../native/src/lib/sessionModel';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type TodayPlan = {
  hero: todayModel.HeroState;
  next: string | null;
  upNext: SplitDay | null | undefined;
  aheadKnown: boolean;
  schedule: PlanSchedule | null;
  scheduleRead: { splitId: string; ok: boolean } | null;
  scheduleWorkouts: ScheduleWorkout[];
  adaptiveSchedulingEnabled: boolean;
  weekDone: number | null;
  weekTarget: number | null;
  seeded: boolean;
  refresh: () => void;
};

type TodayModule = {
  useTodayPlan: () => TodayPlan;
  useFinishedToday: (done: boolean) => unknown;
  useScheduleRevision: { getState: () => { revision: number; bump: () => void } };
  useTodayPlanStore: { getState: () => { driverId: string | null; userId: string | null; plan: TodayPlan | null } };
  refreshTodayPlan: () => void;
  resetTodayPlan: () => void;
};

const day = (id: string, name: string, order: number): SplitDay => ({
  id,
  split_id: 'split-1',
  day_name: name,
  day_order: order,
  exercises: [],
});
const upperA = day('day-1', 'Upper A', 0);
const lowerA = day('day-2', 'Lower A', 1);
const split1: Split = {
  id: 'split-1',
  user_id: 'user-1',
  name: 'Upper / Lower',
  description: null,
  days_per_week: 4,
  is_active: true,
  days: [upperA, lowerA],
};
const pushB = day('day-b1', 'Push B', 0);
const split2: Split = {
  id: 'split-2',
  user_id: 'user-2',
  name: 'Push Only',
  description: null,
  days_per_week: 3,
  is_active: true,
  days: [pushB],
};
const schedule1: PlanSchedule = {
  splitId: 'split-1',
  startDate: '2026-11-01',
  mode: 'flex',
  weekdays: [],
  anchorDay: 0,
  flexAnchorIndex: 0,
  updatedAt: '2026-11-01T08:00:00.000Z',
};
const schedule2: PlanSchedule = {
  splitId: 'split-2',
  startDate: '2026-11-01',
  mode: 'flex',
  weekdays: [],
  anchorDay: 0,
  flexAnchorIndex: 0,
  updatedAt: '2026-11-01T08:00:00.000Z',
};
const done = (id: string, date: string, dayId: string): ScheduleWorkout => ({
  id,
  date,
  split_day_id: dayId,
  completed: true,
  created_at: `${date}T17:00:00.000Z`,
  completed_at: `${date}T18:00:00.000Z`,
});
const liveWorkout = (id: string, userId = 'user-1', setCount = 0): Workout => ({
  id,
  user_id: userId,
  split_day_id: 'day-1',
  date: '2026-11-04',
  notes: null,
  completed: false,
  created_at: '2026-11-04T12:00:00Z',
  sets: Array.from({ length: setCount }, (_, i) => ({
    id: `set-${i}`,
    workout_id: id,
    exercise_id: 'ex-1',
    set_number: i + 1,
    weight: 100,
    reps: 8,
    rpe: null,
    completed: true,
    completed_at: '2026-11-04T12:05:00Z',
  })),
});

describe('useTodayPlan shared Zustand store deduplication', () => {
  const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: 'user-1' } }));
  const accountDay = create(() => ({ dayKey: '2026-11-04', refreshedAt: 1, loading: false }));
  const workoutsRevision = create<{ revision: number; bump: () => void }>((set) => ({
    revision: 0,
    bump: () => set((state) => ({ revision: state.revision + 1 })),
  }));
  const app = create(() => ({
    activeSplit: split1 as Split | null,
    currentWorkout: null as Workout | null,
    currentWorkoutDayPlan: null,
    splits: [split1] as Split[],
    workoutMode: 'split' as WorkoutMode,
    hydratedForUserId: 'user-1' as string | null,
    workoutLoadedForUserId: 'user-1' as string | null,
    fetchCurrentWorkout: vi.fn(),
  }));
  const hint = create<{ seed: TodaySeed | null; holdPlan: boolean }>(() => ({ seed: null, holdPlan: false }));
  const readTodayDone = vi.fn<(userId: string, dayKey: string) => Promise<{ title: string } | null>>();
  const noteTodayPlan = vi.fn<(seed: TodaySeed) => void>();
  const loadHistoryMonth = vi.fn(async () => {});

  let mod: TodayModule;
  let root: Root;
  let host: HTMLDivElement;
  let latestByConsumer: Record<string, TodayPlan>;

  function Consumer({ name }: { name: string }) {
    const plan = mod.useTodayPlan();
    useEffect(() => {
      latestByConsumer[name] = plan;
    });
    return null;
  }

  beforeEach(() => {
    latestByConsumer = {};
    auth.setState({ user: { id: 'user-1' } });
    accountDay.setState({ dayKey: '2026-11-04', refreshedAt: 1, loading: false });
    workoutsRevision.setState({ revision: 0 });
    app.setState({
      activeSplit: split1,
      currentWorkout: null,
      currentWorkoutDayPlan: null,
      splits: [split1],
      workoutMode: 'split',
      hydratedForUserId: 'user-1',
      workoutLoadedForUserId: 'user-1',
    });
    hint.setState({ seed: null, holdPlan: false });

    mocks.loadPlanSchedule.mockReset().mockImplementation((userId: string) => (userId === 'user-2' ? schedule2 : schedule1));
    mocks.loadWithBackgroundSync.mockReset().mockImplementation((userId: string) => ({
      cached: userId === 'user-2' ? schedule2 : schedule1,
      cancel: () => {},
      done: Promise.resolve(true),
    }));
    mocks.loadScheduleWorkouts.mockReset().mockResolvedValue([done('w1', '2026-11-02', 'day-1')]);
    mocks.readWeekSessionDates.mockReset().mockResolvedValue(['2026-11-02']);
    readTodayDone.mockReset().mockResolvedValue(null);
    noteTodayPlan.mockReset();
    loadHistoryMonth.mockClear();

    mod = loadNativeModule<TodayModule>(
      'lib/today.ts',
      {
        zustand,
        '@/lib/todayModel': todayModel,
        '@/hooks/useAdaptiveSplitScheduling': { useAdaptiveSplitScheduling: () => true },
        '@/hooks/usePlanSchedule': planScheduleHook,
        '@/hooks/useScheduleWorkouts': scheduleWorkoutsHook,
        '@/hooks/useWeekSessions': weekSessionsHook,
        '@/lib/todayDay': { readTodayDone },
        '@/stores/appStore': { useAppStore: app },
        '@/stores/authStore': { useAuthStore: auth },
        './accountData': { useAccountDay: accountDay, useWorkoutsRevision: workoutsRevision },
        './launchCache': { useLaunchHint: hint, noteTodayPlan },
        './launchSnapshot': launchSnapshot,
        'date-fns': { format },
        '@/lib/historyMonth': {},
        '@/lib/workoutSessions': {},
        './history': {
          loadHistoryMonth,
          useHistoryStore: create(() => ({ month: new Date(2026, 10, 1), workouts: [], plans: {} })),
        },
      },
      { compile: true },
    );

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('reads the latest workout once when the finished cards return after a second session today', async () => {
    readTodayDone.mockResolvedValue({ title: 'Upper A' });
    function RecordCard() {
      mod.useFinishedToday(true);
      return null;
    }
    function Cards() {
      const plan = mod.useTodayPlan();
      return plan.hero.kind === 'done' ? createElement(Fragment, null, createElement(RecordCard), createElement(RecordCard)) : null;
    }
    await act(async () => root.render(createElement(Cards)));
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
    await act(async () => app.setState({ currentWorkout: liveWorkout('second') }));
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
    await act(async () => app.setState({ currentWorkout: null }));
    expect(loadHistoryMonth).toHaveBeenCalledTimes(2);
  });

  it('triggers only 1 fetch per data source and 1 noteTodayPlan write across 4+ mounted consumers', async () => {
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Consumer, { name: 'widgets' }),
          createElement(Consumer, { name: 'today' }),
          createElement(Consumer, { name: 'train' }),
          createElement(Consumer, { name: 'progress' }),
        ),
      );
    });

    // Only ONE waterfall fired despite 4 simultaneous useTodayPlan() consumers.
    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(1);
    expect(mocks.loadScheduleWorkouts).toHaveBeenCalledTimes(1);
    expect(readTodayDone).toHaveBeenCalledTimes(1);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(1);
    expect(noteTodayPlan).toHaveBeenCalledTimes(1);

    // Every consumer sees the exact same resolved plan (Upper A done on Nov 2 -> Lower A up next).
    for (const name of ['widgets', 'today', 'train', 'progress']) {
      expect(latestByConsumer[name].hero).toEqual({ kind: 'planned', day: lowerA });
      expect(latestByConsumer[name].weekDone).toBe(1);
      expect(latestByConsumer[name].aheadKnown).toBe(true);
    }

    // Mounting a 5th consumer later (e.g., ScheduleSheet) reads from the shared store with 0 extra fetches.
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Consumer, { name: 'widgets' }),
          createElement(Consumer, { name: 'today' }),
          createElement(Consumer, { name: 'train' }),
          createElement(Consumer, { name: 'progress' }),
          createElement(Consumer, { name: 'schedule' }),
        ),
      );
    });

    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(1);
    expect(mocks.loadScheduleWorkouts).toHaveBeenCalledTimes(1);
    expect(readTodayDone).toHaveBeenCalledTimes(1);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(1);
    expect(noteTodayPlan).toHaveBeenCalledTimes(1);
    expect(latestByConsumer.schedule.hero).toEqual({ kind: 'planned', day: lowerA });
    expect(latestByConsumer.schedule.upNext).toBe(lowerA);
  });

  it('lets Schedule distinguish an unconfirmed phone copy from a successful read on each retry', async () => {
    let finish!: (ok: boolean) => void;
    mocks.loadWithBackgroundSync.mockReturnValueOnce({
      cached: schedule1, cancel: () => {}, done: new Promise<boolean>((resolve) => { finish = resolve; }),
    });
    await act(async () => {
      root.render(createElement(Fragment, null, createElement(Consumer, { name: 'driver' }), createElement(Consumer, { name: 'sheet' })));
    });
    expect(latestByConsumer.sheet.schedule).toBe(schedule1);
    expect(latestByConsumer.sheet.scheduleRead).toBeNull();
    await act(async () => finish(false));
    expect(latestByConsumer.sheet.scheduleRead).toMatchObject({ splitId: split1.id, ok: false });
    mocks.loadWithBackgroundSync.mockReturnValueOnce({
      cached: schedule1, cancel: () => {}, done: new Promise<boolean>((resolve) => { finish = resolve; }),
    });
    await act(async () => latestByConsumer.sheet.refresh());
    expect(latestByConsumer.sheet.scheduleRead).toBeNull();
    await act(async () => finish(true));
    expect(latestByConsumer.sheet.scheduleRead).toMatchObject({ splitId: split1.id, ok: true });
    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(2);
  });

  it('refreshes once across all consumers on manual refresh(), schedule bump, workouts bump, day change, split change and workout start/finish', async () => {
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Consumer, { name: 'driver' }),
          createElement(Consumer, { name: 'passive' }),
        ),
      );
    });
    expect(readTodayDone).toHaveBeenCalledTimes(1);
    expect(mocks.loadScheduleWorkouts).toHaveBeenCalledTimes(1);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(1);
    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(1);

    // 1. Passive consumer triggers manual refresh().
    mocks.readWeekSessionDates.mockResolvedValueOnce(['2026-11-02', '2026-11-03']);
    mocks.loadScheduleWorkouts.mockResolvedValueOnce([done('w1', '2026-11-02', 'day-1'), done('w2', '2026-11-03', 'day-2')]);
    await act(async () => {
      latestByConsumer.passive.refresh();
    });
    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(2);
    expect(mocks.loadScheduleWorkouts).toHaveBeenCalledTimes(2);
    expect(readTodayDone).toHaveBeenCalledTimes(2);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(2);
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'planned', day: upperA });
    expect(latestByConsumer.passive.weekDone).toBe(2);

    // 2. Schedule revision bump re-reads schedule once.
    await act(async () => {
      mod.useScheduleRevision.getState().bump();
    });
    expect(mocks.loadWithBackgroundSync).toHaveBeenCalledTimes(3);

    // 3. Workouts revision bump re-reads completions, done, and week sessions once.
    await act(async () => {
      workoutsRevision.getState().bump();
    });
    expect(mocks.loadScheduleWorkouts).toHaveBeenCalledTimes(3);
    expect(readTodayDone).toHaveBeenCalledTimes(3);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(3);

    // 4. Day change (midnight rollover) refreshes done & week sessions once.
    await act(async () => {
      accountDay.setState({ dayKey: '2026-11-05', refreshedAt: 2 });
    });
    expect(readTodayDone).toHaveBeenCalledTimes(4);
    expect(mocks.readWeekSessionDates).toHaveBeenCalledTimes(4);

    // 5. Starting and finishing a workout updates all consumers without duplicate waterfalls.
    await act(async () => {
      app.setState({ currentWorkout: liveWorkout('live-1') });
    });
    expect(latestByConsumer.passive.hero.kind).toBe('resume');
    expect(readTodayDone).toHaveBeenCalledTimes(5);

    readTodayDone.mockResolvedValueOnce({ title: 'Upper A' });
    await act(async () => {
      app.setState({ currentWorkout: null });
    });
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'done', title: 'Upper A' });
    expect(readTodayDone).toHaveBeenCalledTimes(6);

    // 6. Active split change updates all consumers.
    const swappedSplit: Split = { ...split1, id: 'split-alt', days: [lowerA] };
    readTodayDone.mockResolvedValueOnce(null);
    await act(async () => {
      app.setState({ activeSplit: swappedSplit, splits: [swappedSplit] });
      accountDay.setState({ refreshedAt: 3 });
    });
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'planned', day: lowerA });
  });

  it('clears cached plan state on sign-out and prevents cross-account leakage on account switch', async () => {
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Consumer, { name: 'driver' }),
          createElement(Consumer, { name: 'passive' }),
        ),
      );
    });
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'planned', day: lowerA });
    expect(mod.useTodayPlanStore.getState().userId).toBe('user-1');

    // Sign out: cached plan is immediately cleared for every consumer.
    await act(async () => {
      auth.setState({ user: null });
    });
    expect(mod.useTodayPlanStore.getState().userId).toBeNull();
    expect(mod.useTodayPlanStore.getState().plan).toBeNull();
    expect(latestByConsumer.driver.hero).toEqual({ kind: 'loading' });
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'loading' });
    expect(latestByConsumer.passive.schedule).toBeNull();

    // Sign in as user-2: fetches fresh user-2 data and never serves user-1's plan.
    mocks.loadScheduleWorkouts.mockResolvedValueOnce([]);
    mocks.readWeekSessionDates.mockResolvedValueOnce([]);
    readTodayDone.mockResolvedValueOnce(null);
    await act(async () => {
      app.setState({ activeSplit: split2, splits: [split2], hydratedForUserId: 'user-2', workoutLoadedForUserId: 'user-2' });
      auth.setState({ user: { id: 'user-2' } });
    });
    expect(mod.useTodayPlanStore.getState().userId).toBe('user-2');
    expect(latestByConsumer.passive.hero).toEqual({ kind: 'planned', day: pushB });
    expect(latestByConsumer.passive.weekDone).toBe(0);

    // Explicit resetTodayPlan clears cached state cleanly.
    act(() => {
      mod.resetTodayPlan();
    });
    expect(mod.useTodayPlanStore.getState().userId).toBeNull();
    expect(mod.useTodayPlanStore.getState().plan).toBeNull();
  });

  it('hands off leadership cleanly if the initial driver unmounts while other consumers remain', async () => {
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Consumer, { name: 'first' }),
          createElement(Consumer, { name: 'second' }),
        ),
      );
    });
    expect(latestByConsumer.second.hero).toEqual({ kind: 'planned', day: lowerA });
    expect(noteTodayPlan).toHaveBeenCalledTimes(1);

    // Unmount first consumer; second seamlessly takes over without duplicating noteTodayPlan.
    await act(async () => {
      root.render(createElement(Consumer, { name: 'second' }));
    });
    expect(noteTodayPlan).toHaveBeenCalledTimes(1);

    // Subsequent updates still flow to the remaining consumer.
    readTodayDone.mockResolvedValueOnce({ title: 'Lower A' });
    await act(async () => {
      latestByConsumer.second.refresh();
    });
    expect(latestByConsumer.second.hero).toEqual({ kind: 'done', title: 'Lower A' });
  });
});

describe('TabsLayout NativeTabs render isolation', () => {
  const segmentsStore = create<{ segments: string[] }>(() => ({ segments: ['(tabs)', 'today'] }));
  const appStore = create(() => ({ currentWorkout: null as Workout | null }));
  const authStore = create<{ user: { id: string } | null }>(() => ({ user: { id: 'user-1' } }));
  const restStore = create<{ session: { status: string } | null }>(() => ({ session: null }));
  const healthStore = create(() => ({ enabled: false }));
  const workoutBarShown = create(() => ({ shown: false }));
  const tabBarExpand = create(() => ({ requests: 0 }));
  const widgetTick = create(() => ({ calories: 0 }));
  const sessionTick = create(() => ({ setCount: 0 }));

  const resetTodayPlan = vi.fn();
  const resetWeekFit = vi.fn();
  const resetLeaving = vi.fn();
  const resetTrainingHours = vi.fn();
  const resetWeekMuscles = vi.fn();
  const resetNutritionRange = vi.fn();
  const useTargetEditSync = vi.fn();
  const useReloadOnReconnect = vi.fn();
  const keepAwakeCalls: boolean[] = [];

  let nativeTabsRenders = 0;
  let lastAccessoryMounted = false;
  let TabsLayout: () => ReactNode;
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    nativeTabsRenders = 0;
    lastAccessoryMounted = false;
    keepAwakeCalls.length = 0;
    resetTodayPlan.mockReset();
    resetWeekFit.mockReset();
    resetLeaving.mockReset();
    resetTrainingHours.mockReset();
    resetWeekMuscles.mockReset();
    resetNutritionRange.mockReset();
    useTargetEditSync.mockReset();
    useReloadOnReconnect.mockReset();
    segmentsStore.setState({ segments: ['(tabs)', 'today'] });
    appStore.setState({ currentWorkout: null });
    authStore.setState({ user: { id: 'user-1' } });
    restStore.setState({ session: null });
    healthStore.setState({ enabled: false });
    workoutBarShown.setState({ shown: false });
    tabBarExpand.setState({ requests: 0 });
    widgetTick.setState({ calories: 0 });
    sessionTick.setState({ setCount: 0 });

    const BottomAccessory = ({ children }: PropsWithChildren) => {
      lastAccessoryMounted = true;
      return createElement('div', { 'data-accessory': 'true' }, children);
    };
    const Trigger = Object.assign(({ children }: PropsWithChildren) => createElement(Fragment, null, children), {
      Icon: () => null,
      Label: () => null,
    });
    const NativeTabs = Object.assign(
      ({ children }: PropsWithChildren<Record<string, unknown>>) => {
        nativeTabsRenders += 1;
        lastAccessoryMounted = false;
        return createElement('div', { 'data-native-tabs': 'true' }, children);
      },
      { BottomAccessory, Trigger },
    );

    const noop = () => {};
    const dummyStore = create(() => ({ focus: noop }));

    ({ default: TabsLayout } = loadNativeModule<{ default: () => ReactNode }>(
      'app/(tabs)/_layout.tsx',
      {
        '~/lib/adaptive': { adaptive: false },
        'expo-router': { useSegments: () => segmentsStore((state) => state.segments) },
        'expo-router/native-tabs': { NativeTabs },
        '@/hooks/useNativeHealthSync': { useNativeHealthSync: noop },
        '@/hooks/useWhoopForegroundSync': { useWhoopForegroundSync: noop },
        '@/lib/keepAwake': { useKeepAwakeWhile: (active: boolean) => { keepAwakeCalls.push(active); } },
        '@/stores/appStore': { useAppStore: appStore },
        '@/stores/authStore': { useAuthStore: authStore },
        '~/components/ProgressCharts': { resetNutritionRange },
        '~/components/WorkoutAccessory': { WorkoutAccessory: () => createElement('span', null, 'bar') },
        '~/lib/workoutBar': { useTabBarExpand: tabBarExpand, useWorkoutBarShown: workoutBarShown },
        '~/lib/accountData': { useAccountData: noop, useAccountDay: create(() => ({ loading: false })) },
        '~/lib/finished': { useFinishedStore: dummyStore },
        '~/lib/finishWorkout': { resetLeaving },
        '~/lib/fuel': { resetFuel: noop },
        '~/lib/fuelReminder': { useFuelReminder: noop },
        '~/lib/haptics': { haptics: { tap: noop } },
        '~/lib/healthCarryOver': { useHealthCarryOver: () => true },
        '~/lib/history': { resetHistory: noop },
        '~/lib/backOnline': { useReloadWhenBack: noop },
        '~/lib/launch': { useLaunchActionRunner: noop },
        '~/lib/notes': { useNotesStore: dummyStore },
        '~/lib/reconnect': { useReloadOnReconnect },
        '~/lib/records': { resetLiftsSummary: noop, usePriorRecordsLookup: noop, usePriorRecordsStore: dummyStore },
        '~/lib/resumeSets': { useResumeKeptSets: noop },
        '~/lib/rest': { useRestFinish: noop, useRestLifecycle: noop, useRestPreferences: noop, useRestStore: restStore },
        '~/lib/session': {
          resetUpcomingTraining: noop,
          useFocusStore: dummyStore,
          usePendingSkips: dummyStore,
          usePreviousNotesStore: dummyStore,
          usePreviousTargetsLookup: noop,
          usePreviousTargetsStore: dummyStore,
          useSessionModel: () => {
            const workout = appStore((state) => state.currentWorkout);
            sessionTick((state) => state.setCount);
            return sessionModel.isLiveWorkout(workout) ? { workoutId: workout.id } : null;
          },
          useWorkoutDayPlan: noop,
        },
        '~/lib/sessionModel': { isLiveWorkout: sessionModel.isLiveWorkout },
        '~/lib/setSaveBackground': {},
        '~/lib/targetEdits': { useTargetEditSync },
        '~/lib/today': { resetTodayPlan, useTodayPlan: noop },
        '~/lib/trainingHours': { resetTrainingHours },
        '~/lib/widgets': {
          useWidgetSnapshot: () => {
            widgetTick((state) => state.calories);
          },
        },
        '~/lib/weekFit': { resetWeekFit },
        '~/lib/weekMuscles': { resetWeekMuscles },
        '~/lib/workoutActivity': { useWorkoutActivity: noop },
        '~/lib/weekCheckIn': { resetWeekCheckIn: noop },
        '~/lib/you': { loadWeights: noop, resetYou: noop, useHealthStore: healthStore },
        '~/theme/blanc': { dynamicInk: '#000' },
      },
      { compile: true },
    ));

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('never re-renders NativeTabs on food logs, logged sets, or navigation that does not toggle the workout bar', async () => {
    await act(async () => {
      root.render(createElement(TabsLayout));
    });
    expect(nativeTabsRenders).toBe(1);
    expect(lastAccessoryMounted).toBe(false);
    expect(useReloadOnReconnect).toHaveBeenCalled();

    // 1. Logging food (re-renders WidgetSnapshotSync) does not touch NativeTabs.
    await act(async () => {
      widgetTick.setState({ calories: 650 });
      widgetTick.setState({ calories: 1200 });
    });
    expect(nativeTabsRenders).toBe(1);

    // 2. Navigating tabs & sheets while no workout is live does not touch NativeTabs.
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'fuel'] });
    });
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'fuel', 'history'] });
    });
    await act(async () => {
      segmentsStore.setState({ segments: ['log-food'] });
    });
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'train'] });
    });
    expect(nativeTabsRenders).toBe(1);

    // 3. Starting a live workout on Train keeps the bar hidden (Train shows the workout itself).
    await act(async () => {
      appStore.setState({ currentWorkout: liveWorkout('w-live', 'user-1', 0) });
    });
    const afterStartRenders = nativeTabsRenders;
    expect(workoutBarShown.getState().shown).toBe(false);
    expect(lastAccessoryMounted).toBe(false);

    // 4. Logging multiple sets updates currentWorkout and session model, but NativeTabs does NOT re-render.
    await act(async () => {
      appStore.setState({ currentWorkout: liveWorkout('w-live', 'user-1', 1) });
      sessionTick.setState({ setCount: 1 });
    });
    await act(async () => {
      appStore.setState({ currentWorkout: liveWorkout('w-live', 'user-1', 2) });
      sessionTick.setState({ setCount: 2 });
    });
    expect(nativeTabsRenders).toBe(afterStartRenders);

    // 5. Opening a workout sheet over Train keeps the bar hidden without re-rendering NativeTabs.
    await act(async () => {
      segmentsStore.setState({ segments: ['movement'] });
    });
    expect(nativeTabsRenders).toBe(afterStartRenders);
    expect(workoutBarShown.getState().shown).toBe(false);

    // 6. Switching to Fuel while live shows the bottom accessory bar once.
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'fuel'] });
    });
    expect(workoutBarShown.getState().shown).toBe(true);
    expect(lastAccessoryMounted).toBe(true);
    const afterShowBarRenders = nativeTabsRenders;

    // 7. Pushing fuel/history, opening /log-food, logging food, and logging sets keep bar shown with 0 NativeTabs re-renders.
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'fuel', 'history'] });
    });
    await act(async () => {
      segmentsStore.setState({ segments: ['log-food'] });
      widgetTick.setState({ calories: 1850 });
      appStore.setState({ currentWorkout: liveWorkout('w-live', 'user-1', 3) });
    });
    expect(nativeTabsRenders).toBe(afterShowBarRenders);
    expect(workoutBarShown.getState().shown).toBe(true);

    // 8. Back to Train: bar hides. Starting rest on Train shows the bar; opening /rest and ending rest behind it keeps bar stable.
    await act(async () => {
      segmentsStore.setState({ segments: ['(tabs)', 'train'] });
    });
    expect(workoutBarShown.getState().shown).toBe(false);
    await act(async () => {
      restStore.setState({ session: { status: 'running' } });
    });
    expect(workoutBarShown.getState().shown).toBe(true);
    expect(lastAccessoryMounted).toBe(true);
    const duringRestRenders = nativeTabsRenders;

    await act(async () => {
      segmentsStore.setState({ segments: ['rest'] });
    });
    await act(async () => {
      restStore.setState({ session: null });
    });
    expect(nativeTabsRenders).toBe(duringRestRenders);
    expect(workoutBarShown.getState().shown).toBe(true);

    // 9. Finishing the live workout hides the bar immediately.
    await act(async () => {
      appStore.setState({ currentWorkout: null });
    });
    expect(workoutBarShown.getState().shown).toBe(false);
    expect(lastAccessoryMounted).toBe(false);

    // 10. Sign-out unmount resets todayPlan, weekFit, leaving, progress caches, and workoutBarShown.
    expect(useTargetEditSync).toHaveBeenCalled();
    await act(async () => {
      root.render(null);
    });
    expect(resetTodayPlan).toHaveBeenCalledTimes(1);
    expect(resetWeekFit).toHaveBeenCalledTimes(1);
    expect(resetLeaving).toHaveBeenCalledTimes(1);
    expect(resetTrainingHours).toHaveBeenCalledTimes(1);
    expect(resetWeekMuscles).toHaveBeenCalledTimes(1);
    expect(resetNutritionRange).toHaveBeenCalledTimes(1);
    expect(workoutBarShown.getState().shown).toBe(false);
  });
});
