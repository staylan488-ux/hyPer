// The week's muscles as Progress and All muscles show them: sets done, sets
// planned, the program's week and the usual one.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { trainingWeekRange } from '@/lib/dates';
import { muscleProgressRows } from '@/lib/muscleProgress';
import { plannedWeekDays, programVolume, type UsualWeek } from '@/lib/muscleVolume';
import { readUsualWeek } from '@/lib/usualWeekRead';
import { volumeSets } from '@/lib/weeklyVolume';
import { initialAppData, useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { MuscleVolume } from '@/types';

import { useAccountDay } from './accountData';
import { useTodayPlan } from './today';

type WeekMusclesCache = {
  userId: string | null;
  /** Monday 'yyyy-MM-dd' week key the cached `weeklyVolume` reference belongs to. */
  volumeWeekKey: string | null;
  volumeRef: MuscleVolume[] | null;
  usual: UsualWeek | null;
  usualDayKey: string | null;
};

const EMPTY_CACHE: WeekMusclesCache = {
  userId: null,
  volumeWeekKey: null,
  volumeRef: null,
  usual: null,
  usualDayKey: null,
};
const EMPTY_VOLUME: MuscleVolume[] = [];

const useWeekMusclesStore = create<WeekMusclesCache>(() => EMPTY_CACHE);
let usualSeq = 0;

/** Clears cached week-muscle metadata and usual-week data on sign-out. */
export function resetWeekMuscles() {
  usualSeq += 1;
  useWeekMusclesStore.setState(EMPTY_CACHE);
}

async function fetchAndStoreUsualWeek(userId: string, dayKey: string): Promise<void> {
  const req = ++usualSeq;
  const read = await readUsualWeek(userId, dayKey).catch(() => undefined);
  if (req !== usualSeq || (useAuthStore.getState().user?.id ?? null) !== userId) return;
  if (read !== undefined) {
    useWeekMusclesStore.setState((state) => ({
      ...(state.userId === userId ? state : EMPTY_CACHE),
      userId,
      usual: read,
      usualDayKey: dayKey,
    }));
  }
}

export type WeekMuscles = ReturnType<typeof useWeekMuscles>;

export function useWeekMuscles({ includeUsual = true }: { includeUsual?: boolean } = {}) {
  const rawVolume = useAppStore((state) => state.weeklyVolume);
  const storeWeekKey = useAppStore((state) => state.weeklyVolumeWeekKey);
  // The account's day, whose week the volume below was read for.
  const dayKey = useAccountDay((state) => state.dayKey);
  const currentWeekKey = trainingWeekRange(dayKey).start;
  // The first read that works always stores a new list (a failed one leaves it
  // as it was), and sign-out puts back initialAppData's, so a different list
  // means this account's week was read, by this screen or any other.
  const storeLoaded = useAppStore((state) => state.weeklyVolume !== initialAppData.weeklyVolume);
  // This screen's own read settled and the week is still unread or stale: it failed. Until then the figure waits.
  const [readFailed, setReadFailed] = useState(false);
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const cached = useWeekMusclesStore();
  const sameUser = cached.userId === userId;
  // Prefer the store's own week key (survives offline Monday first-mount and identical Monday reads);
  // fall back to reference tracking only when a lightweight mock omits `weeklyVolumeWeekKey`.
  const isStaleWeek = storeWeekKey != null
    ? storeWeekKey !== currentWeekKey
    : storeLoaded
      && sameUser
      && cached.volumeWeekKey !== null
      && cached.volumeWeekKey !== currentWeekKey
      && rawVolume === cached.volumeRef
      && rawVolume.length > 0;
  const loaded = storeLoaded && !isStaleWeek;
  const volume = isStaleWeek ? EMPTY_VOLUME : rawVolume;
  const usual = sameUser ? cached.usual : null;
  // The plan: the week's planned days from the program and its schedule, as Today plans them.
  const plan = useTodayPlan();
  const activeSplit = useAppStore((state) => state.activeSplit);
  const workoutMode = useAppStore((state) => state.workoutMode);
  const active = useRef(true);

  useEffect(() => {
    if (!storeLoaded || storeWeekKey != null) return;
    const state = useWeekMusclesStore.getState();
    const differentUser = state.userId !== userId;
    if (differentUser || state.volumeWeekKey === null || rawVolume !== state.volumeRef) {
      useWeekMusclesStore.setState({
        ...(differentUser ? EMPTY_CACHE : null),
        userId,
        volumeWeekKey: currentWeekKey,
        volumeRef: rawVolume,
      });
    }
  }, [storeLoaded, storeWeekKey, userId, currentWeekKey, rawVolume]);

  // A failed read leaves the store as it was rather than throwing, so it is
  // told by the never-read list (or last week's stale key) still being there once the read settles.
  const readVolume = useCallback(async () => {
    setReadFailed(false);
    await Promise.resolve(useAppStore.getState().calculateWeeklyVolume()).catch(() => {});
    if (!active.current) return;
    const appState = useAppStore.getState();
    const after = appState.weeklyVolume;
    const afterWeekKey = appState.weeklyVolumeWeekKey;
    const nowLoaded = after !== initialAppData.weeklyVolume;
    const state = useWeekMusclesStore.getState();
    const stillStale = afterWeekKey != null
      ? afterWeekKey !== currentWeekKey
      : nowLoaded
        && state.userId === userId
        && state.volumeWeekKey !== null
        && state.volumeWeekKey !== currentWeekKey
        && after === state.volumeRef
        && after.length > 0;
    if (nowLoaded && !stillStale && afterWeekKey == null) {
      useWeekMusclesStore.setState({
        ...(state.userId !== userId ? EMPTY_CACHE : null),
        userId,
        volumeWeekKey: currentWeekKey,
        volumeRef: after,
      });
    }
    setReadFailed(!nowLoaded || stillStale);
  }, [userId, currentWeekKey]);

  const readUsual = useCallback(async () => {
    if (!userId || !includeUsual) return;
    await fetchAndStoreUsualWeek(userId, dayKey);
  }, [userId, dayKey, includeUsual]);

  // The usual week goes missing without a word when it can't be read.
  useRetryWhenBack(includeUsual && usual === null, readUsual);

  const read = useCallback(async () => {
    await (includeUsual ? Promise.all([readVolume(), readUsual()]) : readVolume());
  }, [includeUsual, readVolume, readUsual]);
  useEffect(() => {
    active.current = true;
    void read();
    return () => {
      active.current = false;
    };
  }, [read]);

  const hasPlan = workoutMode !== 'flexible' && Boolean(activeSplit?.days.length);
  const done = useMemo(() => volumeSets(volume), [volume]);
  const { schedule, scheduleWorkouts, adaptiveSchedulingEnabled } = plan;
  const planned = useMemo(
    () => (hasPlan && activeSplit
      ? programVolume({
        days: plannedWeekDays({
          splitDays: activeSplit.days,
          daysPerWeek: activeSplit.days_per_week,
          schedule,
          scheduleWorkouts,
          adaptiveSchedulingEnabled,
          dayKey,
        }),
      })
      : null),
    [hasPlan, activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey],
  );
  const program = useMemo(() => (hasPlan && activeSplit ? programVolume(activeSplit) : null), [hasPlan, activeSplit]);
  const rows = useMemo(() => muscleProgressRows(done, planned), [done, planned]);

  return {
    dayKey,
    weekKey: currentWeekKey,
    plan,
    volume,
    loaded,
    failed: !loaded && readFailed,
    done,
    planned,
    program,
    usual,
    rows,
    read,
    retry: () => {
      setReadFailed(false);
      void readVolume();
    },
  };
}
