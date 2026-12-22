// The week's muscles as Progress and All muscles show them: sets done, sets
// planned, the program's week and the usual one.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { muscleProgressRows } from '@/lib/muscleProgress';
import { plannedWeekDays, programVolume, type UsualWeek } from '@/lib/muscleVolume';
import { readUsualWeek } from '@/lib/usualWeekRead';
import { volumeSets } from '@/lib/weeklyVolume';
import { initialAppData, useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { useAccountDay } from './accountData';
import { useTodayPlan } from './today';

export type WeekMuscles = ReturnType<typeof useWeekMuscles>;

export function useWeekMuscles() {
  const volume = useAppStore((state) => state.weeklyVolume);
  // The account's day, whose week the volume below was read for.
  const dayKey = useAccountDay((state) => state.dayKey);
  // The first read that works always stores a new list (a failed one leaves it
  // as it was), and sign-out puts back initialAppData's, so a different list
  // means this account's week was read, by this screen or any other.
  const loaded = useAppStore((state) => state.weeklyVolume !== initialAppData.weeklyVolume);
  // This screen's own read settled and the week is still unread: it failed. Until then the figure waits.
  const [readFailed, setReadFailed] = useState(false);
  // The usual week, read once on opening (and on pull to refresh); a failed read shows nothing rather than an empty week.
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [usual, setUsual] = useState<UsualWeek | null>(null);
  // The plan: the week's planned days from the program and its schedule, as Today plans them.
  const plan = useTodayPlan();
  const activeSplit = useAppStore((state) => state.activeSplit);
  const workoutMode = useAppStore((state) => state.workoutMode);
  const active = useRef(true);

  // A failed read leaves the store as it was rather than throwing, so it is
  // told by the never-read list still being there once the read settles.
  const readVolume = useCallback(async () => {
    await Promise.resolve(useAppStore.getState().calculateWeeklyVolume()).catch(() => {});
    if (active.current) setReadFailed(useAppStore.getState().weeklyVolume === initialAppData.weeklyVolume);
  }, []);

  const readUsual = useCallback(async () => {
    if (!userId) return;
    const read = await readUsualWeek(userId, dayKey).catch(() => undefined);
    if (active.current && read !== undefined) setUsual(read);
  }, [userId, dayKey]);

  const read = useCallback(async () => { await Promise.all([readVolume(), readUsual()]); }, [readVolume, readUsual]);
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
