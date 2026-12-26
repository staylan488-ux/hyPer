import { format, parseISO, startOfMonth } from 'date-fns';
import { useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { create } from 'zustand';

import { fetchHistoryMonth, historyDayKey, historyWorkoutTitle, orderHistoryMovements, type HistoryWorkout } from '@/lib/historyMonth';
import type { PlanSchedule, ScheduleWorkout } from '@/lib/planSchedule';
import { nextPlannedDay, plannedDaysAfter, todayHero, weekSessionTarget, type HeroState } from '@/lib/todayModel';
import { useAdaptiveSplitScheduling } from '@/hooks/useAdaptiveSplitScheduling';
import { usePlanSchedule } from '@/hooks/usePlanSchedule';
import { useScheduleWorkouts } from '@/hooks/useScheduleWorkouts';
import { useWeekSessions } from '@/hooks/useWeekSessions';
import { readTodayDone } from '@/lib/todayDay';
import { getWorkoutDurationMs } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { Split, SplitDay } from '@/types';

import { useAccountDay, useWorkoutsRevision } from './accountData';
import { loadHistoryMonth, useHistoryStore } from './history';
import { noteTodayPlan, useLaunchHint } from './launchCache';
import { SEED_AHEAD_DAYS, heroFromSeed, planBasis, seedForDay, seedHero, type TodaySeed } from './launchSnapshot';

/** Bumped after the schedule is saved on this device, so screens re-read it. */
export const useScheduleRevision = create<{ revision: number; bump: () => void }>((set) => ({
  revision: 0,
  bump: () => set((state) => ({ revision: state.revision + 1 })),
}));

export type TodayPlan = {
  hero: HeroState;
  next: string | null;
  upNext: SplitDay | null | undefined;
  /** The days after today can be planned: the schedule and its completions have loaded. */
  aheadKnown: boolean;
  schedule: PlanSchedule | null;
  /** Null while checking the account. A cached schedule can already be on screen. */
  scheduleRead: { splitId: string; ok: boolean } | null;
  scheduleWorkouts: ScheduleWorkout[];
  adaptiveSchedulingEnabled: boolean;
  weekDone: number | null;
  weekDates: string[] | null;
  weekTarget: number | null;
  /** The hero comes from the phone's copy (never for the widgets). */
  seeded: boolean;
  /** Forces a fresh read of today's plan, schedule, completions and week count. */
  refresh: () => void;
};

type TodayPlanStoreState = {
  /** Mounted consumer id currently running the shared reads, or null when none is mounted. */
  driverId: string | null;
  /** Account that owns `plan`, so account switches and sign-out never leak cached plan state. */
  userId: string | null;
  /** Latest computed plan published by the active driver. */
  plan: TodayPlan | null;
  /** Bumped by manual refresh() calls to re-read schedule, completions, done state and week sessions. */
  manualRefresh: number;
};

/** Shared state backing every mounted useTodayPlan() consumer so reads and persistence run once. */
export const useTodayPlanStore = create<TodayPlanStoreState>(() => ({
  driverId: null,
  userId: null,
  plan: null,
  manualRefresh: 0,
}));

/** Forces the active useTodayPlan() driver to re-read the schedule, completions, done state and week count. */
export function refreshTodayPlan(): void {
  useTodayPlanStore.setState((state) => ({ manualRefresh: state.manualRefresh + 1 }));
}

const EMPTY_SPLITS: Split[] = [];
const EMPTY_WORKOUTS: ScheduleWorkout[] = [];
const LOADING_HERO: HeroState = { kind: 'loading' };
const INITIAL_PLAN: TodayPlan = {
  hero: LOADING_HERO,
  next: null,
  upNext: undefined,
  aheadKnown: false,
  schedule: null,
  scheduleRead: null,
  scheduleWorkouts: EMPTY_WORKOUTS,
  adaptiveSchedulingEnabled: false,
  weekDone: null,
  weekDates: null,
  weekTarget: null,
  seeded: false,
  refresh: refreshTodayPlan,
};

const activeConsumers = new Set<string>();
// Tracks the last persisted TodaySeed per account so driver handoffs never duplicate noteTodayPlan writes.
let lastNoted: { userId: string; json: string } | null = null;

function registerConsumer(consumerId: string): () => void {
  activeConsumers.add(consumerId);
  if (useTodayPlanStore.getState().driverId === null) {
    useTodayPlanStore.setState({ driverId: consumerId });
  }
  return () => {
    activeConsumers.delete(consumerId);
    if (useTodayPlanStore.getState().driverId === consumerId) {
      const nextDriver = activeConsumers.values().next().value ?? null;
      useTodayPlanStore.setState({ driverId: nextDriver });
    }
  };
}

function syncNotedPlan(userId: string | undefined, seedJson: string | null): void {
  if (!userId || !seedJson) {
    lastNoted = null;
    return;
  }
  if (lastNoted?.userId === userId && lastNoted.json === seedJson) return;
  lastNoted = { userId, json: seedJson };
  noteTodayPlan(JSON.parse(seedJson) as TodaySeed);
}

const retryWorkout = () => {
  void useAppStore.getState().fetchCurrentWorkout();
};

function sameTodayPlan(a: TodayPlan | null, b: TodayPlan): boolean {
  if (!a) return false;
  return (
    a.hero === b.hero &&
    a.next === b.next &&
    a.upNext === b.upNext &&
    a.aheadKnown === b.aheadKnown &&
    a.schedule === b.schedule &&
    a.scheduleRead === b.scheduleRead &&
    a.scheduleWorkouts === b.scheduleWorkouts &&
    a.adaptiveSchedulingEnabled === b.adaptiveSchedulingEnabled &&
    a.weekDone === b.weekDone &&
    a.weekDates?.join(',') === b.weekDates?.join(',') &&
    a.weekTarget === b.weekTarget &&
    a.seeded === b.seeded &&
    a.refresh === b.refresh
  );
}

/** Clears cached plan state on sign-out or account switch. */
export function resetTodayPlan(): void {
  lastNoted = null;
  finishedRead = null;
  useTodayMonth.setState({ key: null, workouts: [] });
  useTodayPlanStore.setState({ userId: null, plan: null, manualRefresh: 0 });
}

/**
 * Today's training plan by the shared rules (src/lib/todayModel's todayHero):
 * the live session, the day planned by the program's schedule, a rest day, or
 * a session already done. Also the next session and this week's count.
 *
 * Every mounted consumer shares ONE driver (first mounted, e.g. TodayPlanSync
 * in TabsLayout) backed by useTodayPlanStore, so schedule, completions,
 * today-done, week-sessions reads and noteTodayPlan persistence run once rather
 * than duplicating per screen.
 *
 * A cold start, or the app open past midnight, shows the plan this phone last
 * decided for the day (launchCache's seed) while the reads it rests on land;
 * `seeded` says so.
 */
export function useTodayPlan(): TodayPlan {
  const consumerId = useId();
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const isDriver = useTodayPlanStore((state) => state.driverId === consumerId);
  // Passive consumers only subscribe to the published plan for the current account;
  // the driver returns null here so publishing its own plan never causes a second render.
  const sharedPlan = useTodayPlanStore((state) =>
    state.driverId === consumerId ? null : currentUserId && state.userId === currentUserId ? state.plan : null,
  );
  const manualRefresh = useTodayPlanStore((state) => (isDriver ? state.manualRefresh : 0));

  useLayoutEffect(() => registerConsumer(consumerId), [consumerId]);

  const userId = isDriver ? currentUserId ?? undefined : undefined;
  const { dayKey, refreshedAt, loading } = useAccountDay();
  const activeSplit = useAppStore((state) => (isDriver ? state.activeSplit : null));
  const currentWorkout = useAppStore((state) => (isDriver ? state.currentWorkout : null));
  const currentWorkoutDayPlan = useAppStore((state) => (isDriver ? state.currentWorkoutDayPlan : null));
  const splits = useAppStore((state) => (isDriver ? state.splits : EMPTY_SPLITS));
  const workoutMode = useAppStore((state) => (isDriver ? state.workoutMode : 'split'));
  const hydratedForUserId = useAppStore((state) => (isDriver ? state.hydratedForUserId : null));
  const workoutLoaded = useAppStore((state) => isDriver && Boolean(userId) && state.workoutLoadedForUserId === userId);
  const keptSeed = useLaunchHint((state) => (isDriver ? state.seed : null));
  const holdPlan = useLaunchHint((state) => (isDriver ? state.holdPlan : false));
  const adaptiveSchedulingEnabled = useAdaptiveSplitScheduling();
  const revision = useScheduleRevision((state) => (isDriver ? state.revision : 0));
  // History's deletes and completions, and pull to refresh, re-read what was done.
  const workoutsRevision = useWorkoutsRevision((state) => (isDriver ? state.revision : 0));
  const scheduleRevision = revision + manualRefresh;
  const { schedule, read: scheduleRead, loading: scheduleLoading } = usePlanSchedule(userId, activeSplit?.id, scheduleRevision);
  const scheduleRefreshKey = `${workoutsRevision}:${manualRefresh}`;
  const {
    workouts: scheduleWorkouts,
    loading: scheduleWorkoutsLoading,
    error: scheduleError,
    retry: retrySchedule,
  } = useScheduleWorkouts(userId, activeSplit, schedule, currentWorkout, adaptiveSchedulingEnabled, scheduleRefreshKey);

  // Starting or finishing a session changes whether today is done and the week's count.
  const refreshKey = `${refreshedAt}:${workoutsRevision}:${manualRefresh}:${currentWorkout?.id ?? ''}:${currentWorkout?.completed ?? ''}`;
  const { done: todayDone, confirmed: doneConfirmed } = useTodayDone(userId, dayKey, refreshKey);
  const storeReady = Boolean(userId) && hydratedForUserId === userId;
  // The phone's copy didn't say "no workout": the plan waits for this launch's workout read.
  const heldForWorkout = holdPlan && !workoutLoaded;
  // The account load is over and that read still hasn't landed (no connection):
  // the card says so with Retry rather than holding an empty place.
  const workoutReadFailed = heldForWorkout && !loading;

  const hero = useMemo(
    () =>
      !userId
        ? LOADING_HERO
        : workoutReadFailed
          ? { kind: 'schedule-error' as const, retry: retryWorkout }
          : todayHero({
            heroLoading: (loading && !storeReady) || heldForWorkout,
            currentWorkout,
            currentWorkoutDayPlan,
            splits,
            todayDone,
            workoutMode,
            activeSplit,
            schedule,
            scheduleLoading,
            scheduleWorkoutsLoading,
            scheduleWorkouts,
            scheduleError,
            retrySchedule,
            refreshedAt,
            dayKey,
            adaptiveSchedulingEnabled,
          }),
    [
      userId,
      workoutReadFailed,
      loading,
      storeReady,
      heldForWorkout,
      currentWorkout,
      currentWorkoutDayPlan,
      splits,
      todayDone,
      workoutMode,
      activeSplit,
      schedule,
      scheduleLoading,
      scheduleWorkoutsLoading,
      scheduleWorkouts,
      scheduleError,
      retrySchedule,
      refreshedAt,
      dayKey,
      adaptiveSchedulingEnabled,
    ],
  );

  // The plan decided for today earlier, while this launch decides it again, and
  // only from the same schedule and days (a change shows the card's place).
  const launchSeed = useMemo(() => (keptSeed ? seedForDay(keptSeed, dayKey, activeSplit) : null), [keptSeed, dayKey, activeSplit]);
  const basis = useMemo(
    () => (userId ? planBasis({ activeSplit, schedule, adaptiveSchedulingEnabled }) : ''),
    [userId, activeSplit, schedule, adaptiveSchedulingEnabled],
  );
  const fromSeed = useMemo(
    () => (userId && !currentWorkout && !heldForWorkout && (!storeReady || hero.kind === 'loading')
      ? heroFromSeed(launchSeed, { dayKey, activeSplit, workoutMode, basis })
      : null),
    [userId, currentWorkout, heldForWorkout, storeReady, hero.kind, launchSeed, dayKey, activeSplit, workoutMode, basis],
  );

  // The days after today are planned from the completions. A day already
  // trained shows before they load, so its next session waits for them.
  const aheadLoading = scheduleLoading || scheduleWorkoutsLoading;
  const aheadKnown = Boolean(userId) && !aheadLoading && !scheduleError;
  const nextDay =
    userId && workoutMode !== 'flexible' && !fromSeed && (hero.kind === 'rest' || hero.kind === 'done') && aheadKnown
      ? nextPlannedDay({ activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey })
      : null;
  // A plan shown from the phone's copy shows the next session that copy kept.
  const next = userId && workoutMode !== 'flexible' ? (fromSeed ? launchSeed?.next ?? null : nextDay?.label ?? null) : null;
  // The session up next: today's, or after a rest day or a day trained, the
  // next planned one. undefined while unknown (loading, a plan shown from the
  // phone's copy, or the completions failed to load); null when there is none
  // to go by.
  let upNext: SplitDay | null | undefined = null;
  if (!userId || fromSeed) upNext = undefined;
  else if (hero.kind === 'planned') upNext = hero.day;
  else if (hero.kind === 'rest' || hero.kind === 'done') upNext = aheadKnown ? nextDay?.day ?? null : undefined;
  else if (hero.kind === 'loading' || hero.kind === 'schedule-error') upNext = undefined;
  const week = useWeekSessions(userId, dayKey, refreshKey);
  const seedWeek = userId && !currentWorkout && launchSeed?.dayKey === dayKey ? launchSeed.weekDone : null;

  // Kept for the next cold start: only a plan decided from this launch's own reads.
  const stable = userId && storeReady && !currentWorkout && doneConfirmed && !fromSeed ? seedHero(hero) : null;
  const seedsAhead = stable !== null && aheadKnown && workoutMode !== 'flexible';
  const ahead = useMemo(
    () => (seedsAhead ? plannedDaysAfter({ activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey }, SEED_AHEAD_DAYS) : null),
    [seedsAhead, activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey],
  );
  const seedJson = stable
    ? JSON.stringify({
      dayKey,
      splitId: activeSplit?.id ?? null,
      mode: workoutMode,
      basis,
      hero: stable,
      next,
      weekDone: week.dates?.length ?? null,
      ahead,
    } satisfies TodaySeed)
    : null;
  useEffect(() => {
    if (!isDriver) return;
    syncNotedPlan(userId, seedJson);
  }, [isDriver, userId, seedJson]);

  const weekDone = week.dates?.length ?? seedWeek;
  const weekTarget = userId ? weekSessionTarget(workoutMode, schedule, activeSplit) : null;
  const driverPlan = useMemo<TodayPlan>(
    () =>
      !userId
        ? INITIAL_PLAN
        : {
          hero: fromSeed ?? hero,
          next,
          upNext,
          aheadKnown,
          schedule,
          scheduleRead,
          scheduleWorkouts,
          adaptiveSchedulingEnabled,
          weekDone,
          weekDates: week.dates,
          weekTarget,
          seeded: fromSeed !== null,
          refresh: refreshTodayPlan,
        },
    [userId, fromSeed, hero, next, upNext, aheadKnown, schedule, scheduleRead, scheduleWorkouts, adaptiveSchedulingEnabled, weekDone, week.dates, weekTarget],
  );

  useLayoutEffect(() => {
    if (!isDriver) return;
    const state = useTodayPlanStore.getState();
    if (!currentUserId) {
      if (state.userId !== null || state.plan !== null) {
        useTodayPlanStore.setState({ userId: null, plan: null });
      }
      return;
    }
    // The live card replaces both finished records. On a second finish
    // today their account, date and refresh time can all be unchanged.
    // Forget the earlier read while the live card is up so both records
    // share one fresh read when they return.
    if (driverPlan.hero.kind === 'resume') finishedRead = null;
    if (state.userId !== currentUserId || !sameTodayPlan(state.plan, driverPlan)) {
      useTodayPlanStore.setState({ userId: currentUserId, plan: driverPlan });
    }
  }, [isDriver, currentUserId, driverPlan]);

  return isDriver ? driverPlan : sharedPlan ?? INITIAL_PLAN;
}

/**
 * Whether a session was completed today; done is undefined until known. A
 * failed read counts as not done. confirmed: the latest read (for this
 * refreshKey) succeeded.
 */
function useTodayDone(userId: string | undefined, dayKey: string, refreshKey: string) {
  const [result, setResult] = useState<{ key: string; refreshKey: string; done: { title: string } | null; ok: boolean } | null>(null);
  const key = `${userId}:${dayKey}`;
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const readKey = `${userId}:${dayKey}`;
    readTodayDone(userId, dayKey, refreshKey)
      .then((done) => {
        if (!cancelled) setResult({ key: readKey, refreshKey, done, ok: true });
      })
      .catch(() => {
        if (!cancelled) {
          setResult((previous) => (previous?.key === readKey
            ? { ...previous, refreshKey, ok: false }
            : { key: readKey, refreshKey, done: null, ok: false }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [userId, dayKey, refreshKey]);
  const current = result?.key === key ? result : null;
  return { done: current ? current.done : undefined, confirmed: Boolean(current?.ok && current.refreshKey === refreshKey) };
}

/** Today's finished workout as Today and Train show it once the day is done. */
export type FinishedToday = {
  id: string;
  /** Match a record from the just-finished session against the saved sets, including edits in History. */
  logged: Pick<HistoryWorkout['sets'][number], 'id' | 'exercise_id' | 'completed' | 'completed_at' | 'weight' | 'reps'>[];
  title: string;
  /** The program day it was, if any. */
  splitDayId: string | null;
  /** Logged or not, per set in the workout's order: its tally. */
  marks: boolean[];
  /** Logged sets. */
  sets: number;
  minutes: number | null;
  /** Its day, yyyy-MM-dd: History shows it there when the record opens it. */
  day: string;
};

// One read per account, day and refresh, however many cards ask. A key can
// come back (History to this month and back again), so each read also has
// its own number: only the latest read's answer is kept.
let finishedRead: { key: string; settled: Promise<void> } | null = null;
let finishedReads = 0;

/**
 * Today's month as the record reads it while History shows another month
 * (History is never moved for the card), by the read's key.
 */
const useTodayMonth = create<{ key: string | null; workouts: HistoryWorkout[] }>(() => ({ key: null, workouts: [] }));

async function readTodayMonth(key: string, dayKey: string, read: number): Promise<void> {
  try {
    const { workouts } = await fetchHistoryMonth(startOfMonth(parseISO(dayKey)));
    // A read overtaken by a later one, even with the same key, would replace its newer answer.
    if (read !== finishedReads) return;
    useTodayMonth.setState({ key, workouts });
  } catch (error) {
    // No record: the card says "Trained today", as when History's own read fails.
    console.error("Could not read today's workout:", error);
  }
}

function ensureFinishedRead(key: string, dayKey: string, thisMonth: boolean): Promise<void> {
  if (finishedRead?.key !== key) {
    const read = ++finishedReads;
    finishedRead = { key, settled: thisMonth ? loadHistoryMonth() : readTodayMonth(key, dayKey, read) };
  }
  return finishedRead.settled;
}

/**
 * The workout finished today, read again on each refresh while today is
 * done: from History's month while History shows this month (its edits show
 * at once), else from a read of this month of its own, so browsing an older
 * month never takes the record away. Undefined while the read runs with
 * nothing to show yet; null when there is none.
 */
export function useFinishedToday(done: boolean): FinishedToday | null | undefined {
  const userId = useAuthStore((state) => state.user?.id);
  const dayKey = useAccountDay((state) => state.dayKey);
  const refreshedAt = useAccountDay((state) => state.refreshedAt);
  const workoutsRevision = useWorkoutsRevision((state) => state.revision);
  const month = useHistoryStore((state) => state.month);
  const workouts = useHistoryStore((state) => state.workouts);
  const plans = useHistoryStore((state) => state.plans);
  // Only this month's History holds today; never move History off the month it shows.
  const thisMonth = format(month, 'yyyy-MM') === dayKey.slice(0, 7);
  const key = `${userId}:${dayKey}:${refreshedAt}:${workoutsRevision}:${thisMonth ? 'history' : 'own'}`;
  const ownRead = useTodayMonth((state) => (state.key === key ? state.workouts : null));
  const [settled, setSettled] = useState<string | null>(null);

  useEffect(() => {
    if (!done || !userId) return;
    let cancelled = false;
    void ensureFinishedRead(key, dayKey, thisMonth).then(() => {
      if (!cancelled) setSettled(key);
    });
    return () => {
      cancelled = true;
    };
  }, [done, userId, thisMonth, key, dayKey]);

  // The latest one: History lists a day's workouts newest first.
  const shown = thisMonth ? workouts : ownRead ?? [];
  const workout = done ? shown.find((entry) => entry.completed && historyDayKey(entry) === dayKey) ?? null : null;
  const plan = workout ? plans[workout.id] : undefined;
  const finished = useMemo((): FinishedToday | null => {
    if (!workout) return null;
    const sets = orderHistoryMovements(workout.sets, plan ?? null).flatMap((movement) => movement.sets);
    const duration = getWorkoutDurationMs(workout);
    return {
      id: workout.id,
      logged: sets.filter((set) => set.completed),
      title: historyWorkoutTitle(workout, plan),
      splitDayId: workout.split_day_id ?? null,
      marks: sets.map((set) => set.completed),
      sets: sets.filter((set) => set.completed).length,
      minutes: duration ? Math.max(1, Math.round(duration / 60_000)) : null,
      day: dayKey,
    };
  }, [workout, plan, dayKey]);

  if (!done) return null;
  if (finished) return finished;
  return userId && settled !== key ? undefined : null;
}
