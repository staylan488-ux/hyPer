import { differenceInCalendarDays, parseISO } from 'date-fns';

import { trainingWeekRange as trainingWeekBounds } from '@/lib/dates';
import { addMovementSets, type MuscleSets, type MuscleSource } from '@/lib/muscleVolume';
import type { MuscleGroup, MuscleVolume } from '@/types';

export type CompletedSetRow = {
  exercise: (MuscleSource & { name?: string | null }) | null;
  completed: boolean;
  completed_at?: string | null;
};

export type WeeklyVolumeWorkoutRow = {
  date?: string;
  sets: CompletedSetRow[];
};

// The Monday-to-Sunday training week containing `now`, as local
// 'yyyy-MM-dd' dates for the workouts date filter.
export function trainingWeekRange(now: Date): { weekStart: string; weekEnd: string } {
  const { start, end } = trainingWeekBounds(now);
  return { weekStart: start, weekEnd: end };
}

/**
 * Counts the week's completed sets per muscle: 1 for the movement's main
 * muscle and 0.5 for its second, with muscle names as src/lib/muscleVolume
 * counts them. Muscles keep the order they were first seen in.
 */
export function computeWeeklyVolume(workouts: WeeklyVolumeWorkoutRow[]): MuscleVolume[] {
  const sets: MuscleSets = new Map();
  const lastSet = new Map<string, string>();
  const movements = new Map<string, MuscleSets>();
  for (const workout of workouts) {
    for (const set of workout.sets) {
      if (!set.completed) continue;
      const counted = addMovementSets(new Map(), set.exercise, 1);
      const at = loggedLive(workout.date, set.completed_at) ? set.completed_at : null;
      const name = set.exercise?.name;
      for (const [muscle, count] of counted) {
        sets.set(muscle, (sets.get(muscle) ?? 0) + count);
        const last = lastSet.get(muscle);
        if (at && (!last || Date.parse(at) > Date.parse(last))) lastSet.set(muscle, at);
        if (!name) continue;
        const from = movements.get(muscle) ?? new Map<string, number>();
        movements.set(muscle, from.set(name, (from.get(name) ?? 0) + count));
      }
    }
  }
  return [...sets].map(([muscle, weekly_sets]) => {
    const last = lastSet.get(muscle);
    const from = movements.get(muscle);
    return {
      muscle_group: muscle as MuscleGroup,
      weekly_sets,
      ...(last ? { last_set_at: last } : null),
      ...(from ? { movements: [...from].sort((a, b) => b[1] - a[1]).map(([name]) => name) } : null),
    };
  });
}

/** Late night ends at 04:00 local (00:00–03:59), matching docs/adaptive-training.md. */
const LATE_NIGHT_END_HOUR = 4;

/** Whether a set was logged as it was done: on its workout's day, or before 04:00 after midnight in a late one. A past workout filled in later was not. */
function loggedLive(date: string | undefined, completedAt: string | null | undefined): boolean {
  if (!date || !completedAt) return false;
  const completed = parseISO(completedAt);
  const workoutDay = parseISO(date);
  if (Number.isNaN(completed.getTime()) || Number.isNaN(workoutDay.getTime())) return false;
  const after = differenceInCalendarDays(completed, workoutDay);
  return after === 0 || (after === 1 && completed.getHours() < LATE_NIGHT_END_HOUR);
}

/** A week's volume list as counts per muscle. */
export function volumeSets(volume: readonly MuscleVolume[]): MuscleSets {
  const sets: MuscleSets = new Map();
  for (const entry of volume) sets.set(entry.muscle_group, (sets.get(entry.muscle_group) ?? 0) + entry.weekly_sets);
  return sets;
}
