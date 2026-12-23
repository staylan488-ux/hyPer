import { parseISO, subDays } from 'date-fns';
import { useCallback, useEffect } from 'react';
import { create } from 'zustand';

import { trainingWeekRange } from '@/lib/dates';
import { fetchTrainingHours } from '@/lib/trainingHours';
import type { TrainingHoursPoint } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { useCurrentDayKey, useWorkoutsRevision } from './accountData';
import { formatMinutes } from './format';

type TrainingHoursCache = {
  userId: string | null;
  hours: TrainingHoursPoint[] | null;
  /** Monday 'yyyy-MM-dd' week key the cached `hours` were loaded for. */
  weekKey: string | null;
  failed: boolean;
};

const EMPTY_CACHE: TrainingHoursCache = { userId: null, hours: null, weekKey: null, failed: false };
const useTrainingHoursStore = create<TrainingHoursCache>(() => EMPTY_CACHE);
let loadSeq = 0;

/** Clears cached training hours on sign-out so the next account starts fresh. */
export function resetTrainingHours() {
  loadSeq += 1;
  useTrainingHoursStore.setState(EMPTY_CACHE);
}

async function fetchAndStoreTrainingHours(dayKey: string): Promise<void> {
  const req = ++loadSeq;
  const requestedUserId = useAuthStore.getState().user?.id ?? null;
  const requestedWeekKey = trainingWeekRange(dayKey).start;
  const points = await fetchTrainingHours().catch(() => null);
  if (req !== loadSeq) return;
  if ((useAuthStore.getState().user?.id ?? null) !== requestedUserId) return;
  if (points) {
    const loadedWeekKey = points.at(-1)?.weekStart ?? requestedWeekKey;
    useTrainingHoursStore.setState({ userId: requestedUserId, hours: points, weekKey: loadedWeekKey, failed: false });
  } else {
    useTrainingHoursStore.setState((state) => ({
      ...(state.userId === requestedUserId ? state : EMPTY_CACHE),
      userId: requestedUserId,
      failed: true,
    }));
  }
}

/**
 * Eight weeks of training time, cached per account so drill-downs render
 * immediately and refreshed on day/workout changes or pull-to-refresh.
 * A read that fails says so, and keeps the weeks already read.
 */
export function useTrainingHours() {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const dayKey = useCurrentDayKey();
  const currentWeekKey = trainingWeekRange(dayKey).start;
  const workoutsRevision = useWorkoutsRevision((state) => state.revision);
  const historyRevision = useAppStore((state) => state.historyRevision);
  const cached = useTrainingHoursStore();

  const sameUser = cached.userId === userId;
  const hours = sameUser ? cached.hours : null;
  const weekKey = sameUser ? cached.weekKey : null;
  const failed = sameUser ? cached.failed : false;

  const load = useCallback(() => fetchAndStoreTrainingHours(dayKey), [dayKey]);

  const retry = useCallback(async () => {
    useTrainingHoursStore.setState((state) => (state.userId === userId ? { failed: false } : state));
    await load();
  }, [load, userId]);

  useEffect(() => {
    void load();
  }, [load, userId, workoutsRevision, historyRevision]);

  return { hours, weekKey, currentWeekKey, failed, load, retry };
}

/** What VoiceOver hears of a read that failed, which it can't see happen. */
export const hoursFailure = ({ hours, failed }: Pick<ReturnType<typeof useTrainingHours>, 'hours' | 'failed'>) =>
  (failed ? (hours ? 'Training time couldn’t refresh.' : 'Training time couldn’t load.') : null);

/**
 * The latest training there is to tell of: this week's, or last week's until
 * this one has some. Never a week without any, and never calls a stale
 * previous week "this week" after a Monday rollover.
 */
export function hoursLine(points: readonly TrainingHoursPoint[], currentWeekKey?: string): string | null {
  const latest = points.at(-1);
  if (!latest) return null;
  if (currentWeekKey && latest.weekStart < currentWeekKey) {
    const previousWeekKey = trainingWeekRange(subDays(parseISO(currentWeekKey), 7)).start;
    if (latest.weekStart === previousWeekKey && latest.totalMinutes > 0) {
      return `${formatMinutes(latest.totalMinutes)} last week`;
    }
    return null;
  }
  const thisWeek = latest.totalMinutes;
  if (thisWeek > 0) return `${formatMinutes(thisWeek)} this week`;
  const lastWeek = points.at(-2)?.totalMinutes ?? 0;
  return lastWeek > 0 ? `${formatMinutes(lastWeek)} last week` : null;
}
