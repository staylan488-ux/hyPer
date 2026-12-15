import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { loadScheduleWorkouts, type PlanSchedule, type ScheduleWorkout } from '@/lib/planSchedule';
import type { Split, Workout } from '@/types';

const emptyWorkouts: ScheduleWorkout[] = [];

/**
 * Shared completion inputs for Today and the calendar; refresh after finishing.
 * A new `refreshKey` reads them again in place: what is shown stays until the
 * new read lands, and a failed re-read keeps it.
 */
export function useScheduleWorkouts(
  userId: string | null | undefined,
  split: Split | null,
  schedule: PlanSchedule | null,
  currentWorkout: Workout | null,
  adaptiveEnabled = true,
  refreshKey: unknown = null,
) {
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const key = JSON.stringify([userId, split?.days.map((day) => day.id), schedule, currentWorkout?.id, currentWorkout?.completed, revision, adaptiveEnabled]);
  const [result, setResult] = useState<{ key: string; workouts: ScheduleWorkout[]; error: boolean } | null>(null);
  const needsHistory = adaptiveEnabled || schedule?.mode === 'flex';
  const enabled = Boolean(userId && split && schedule && needsHistory);
  const readWorkouts = useEffectEvent(() => {
    if (!userId || !split || !schedule) return null;
    return loadScheduleWorkouts(userId, split.days, schedule);
  });
  useEffect(() => {
    if (!enabled) return;
    const pending = readWorkouts();
    if (!pending) return;
    let cancelled = false;
    void pending
      .then((workouts) => { if (!cancelled) setResult({ key, workouts, error: false }); })
      .catch((error: unknown) => {
        console.error('Error loading schedule completions:', error);
        if (!cancelled) setResult((previous) => (previous?.key === key && !previous.error ? previous : { key, workouts: [], error: true }));
      });
    return () => { cancelled = true; };
  }, [enabled, key, refreshKey]);
  const current = result?.key === key ? result : null;
  return {
    workouts: enabled ? current?.workouts ?? emptyWorkouts : emptyWorkouts,
    loading: enabled && !current,
    error: enabled && Boolean(current?.error),
    retry,
  };
}
