import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchTrainingHours } from '@/lib/trainingHours';
import type { TrainingHoursPoint } from '@/lib/workoutSessions';

import { formatMinutes } from './format';

/**
 * Eight weeks of training time, read when the screen opens and again on
 * `load`. A read that fails says so, and keeps the weeks already read.
 */
export function useTrainingHours() {
  const [hours, setHours] = useState<TrainingHoursPoint[] | null>(null);
  const [failed, setFailed] = useState(false);
  const active = useRef(true);

  const load = useCallback(async () => {
    const points = await fetchTrainingHours().catch(() => null);
    if (!active.current) return;
    if (points) setHours(points);
    setFailed(!points);
  }, []);
  const retry = useCallback(async () => {
    setFailed(false);
    await load();
  }, [load]);

  useEffect(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
    };
  }, [load]);

  return { hours, failed, load, retry };
}

/** What VoiceOver hears of a read that failed, which it can't see happen. */
export const hoursFailure = ({ hours, failed }: Pick<ReturnType<typeof useTrainingHours>, 'hours' | 'failed'>) =>
  (failed ? (hours ? 'Training time couldn’t refresh.' : 'Training time couldn’t load.') : null);

/** The latest training there is to tell of: this week's, or last week's until this one has some. Never a week without any. */
export function hoursLine(points: readonly TrainingHoursPoint[]): string | null {
  const thisWeek = points.at(-1)?.totalMinutes ?? 0;
  if (thisWeek > 0) return `${formatMinutes(thisWeek)} this week`;
  const lastWeek = points.at(-2)?.totalMinutes ?? 0;
  return lastWeek > 0 ? `${formatMinutes(lastWeek)} last week` : null;
}
