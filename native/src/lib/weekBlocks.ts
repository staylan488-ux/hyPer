// This week's finished workouts as small blocks of glass, for Today's week.
import { useEffect } from 'react';
import { create } from 'zustand';

import { trainingWeekRange } from '@/lib/dates';
import { readWeekWorkouts } from '@/lib/weekSessions';
import { useAuthStore } from '@/stores/authStore';

import { useAccountDay, useWorkoutsRevision } from './accountData';
import { pourOf } from './pourModel';

export type WeekBlock = { id: string; date: string; tones: number[] };

/** `week`: whose, and which. The blocks last read for it stay up while they are read again. */
const useBlocks = create<{ week: string | null; blocks: WeekBlock[] }>(() => ({ week: null, blocks: [] }));
const NONE: WeekBlock[] = [];

/** `dates`: the days trained this week as Today counts them, so a workout just finished is read at once. */
export function useWeekBlocks(dates: readonly string[] | null): WeekBlock[] {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const dayKey = useAccountDay((state) => state.dayKey);
  const refreshedAt = useAccountDay((state) => state.refreshedAt);
  const revision = useWorkoutsRevision((state) => state.revision);
  const week = userId ? `${userId}:${trainingWeekRange(dayKey).start}` : null;
  const trained = dates?.join() ?? '';
  useEffect(() => {
    if (!userId || !week) return;
    if (!trained) {
      useBlocks.setState({ week, blocks: [] });
      return;
    }
    let cancelled = false;
    readWeekWorkouts(userId, dayKey)
      .then((workouts) => {
        if (cancelled) return;
        useBlocks.setState({
          week,
          blocks: workouts.map(({ id, date, sets }) => ({ id, date, tones: pourOf({ sets, flexible: false }).tones })),
        });
      })
      // The days still show as trained, only without their glass.
      .catch((error: unknown) => console.error('Could not read this week’s workouts:', error));
    return () => { cancelled = true; };
  }, [userId, week, dayKey, trained, refreshedAt, revision]);
  return useBlocks((state) => (state.week === week ? state.blocks : NONE));
}
