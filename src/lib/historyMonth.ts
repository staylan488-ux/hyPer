import { buildCalendarDays } from '@/lib/dates';
import { parseSetRangeNotes } from '@/lib/setRangeNotes';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { getWorkoutStartDate, getWorkoutStartDateKey, resolveEditedSetCompletedAt, resolveWorkoutTitle } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import type { ActivitySession, ExerciseSubstitution, FlexiblePlanItem, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

// History's rules, used by the History screens.

export { buildCalendarDays };

/** A month's workout with the names History titles it by. */
export interface HistoryWorkout extends Workout {
  split_day?: { day_name: string } | null;
  day_label?: string | null;
}

/** The day a workout belongs to: the local day it started, else its date. */
export function historyDayKey(workout: Pick<Workout, 'created_at' | 'date'>): string {
  return getWorkoutStartDateKey(workout) || workout.date;
}

export function groupSetsByExercise(sets: WorkoutSet[]): Record<string, WorkoutSet[]> {
  const grouped = sets.reduce<Record<string, WorkoutSet[]>>((acc, set) => {
    (acc[set.exercise_id] ||= []).push(set);
    return acc;
  }, {});
  Object.keys(grouped).forEach((exerciseId) => {
    grouped[exerciseId] = grouped[exerciseId].slice().sort((a, b) => a.set_number - b.set_number);
  });
  return grouped;
}

export function progressFromSets(sets: WorkoutSet[]) {
  const totalSets = sets.length;
  const completedSets = sets.filter((set) => set.completed).length;
  const percent = totalSets > 0 ? Math.round((completedSets / totalSets) * 100) : 0;
  const completed = totalSets > 0 && completedSets === totalSets;
  return { totalSets, completedSets, percent, completed };
}

export function historyWorkoutTitle(workout: HistoryWorkout, plan?: WorkoutDayPlan | null): string {
  return resolveWorkoutTitle({
    splitDayName: workout.split_day?.day_name,
    dayLabel: workout.day_label || plan?.day_label || null,
    exerciseNames: workout.sets.map((set) => set.exercise?.name || null),
  });
}

/** "1 lift · 2 activities", or "0 sessions" for an empty day. */
export function summarizeHistoryDay(lifts: number, activities: number): string {
  const parts: string[] = [];
  if (lifts > 0) parts.push(`${lifts} lift${lifts !== 1 ? 's' : ''}`);
  if (activities > 0) parts.push(`${activities} activit${activities !== 1 ? 'ies' : 'y'}`);
  return parts.length > 0 ? parts.join(' · ') : '0 sessions';
}

export interface HistoryMovement {
  exerciseId: string;
  name: string;
  sets: WorkoutSet[];
  plan: FlexiblePlanItem | null;
  /** The plan's set count, else the logged count, kept to 1–12. */
  targetSets: number;
  substitutesFor: ExerciseSubstitution | null;
  supersetGroupId: string | null;
  partnerId: string | null;
  partnerName: string | null;
  /** The plan's note with its set-range tag removed. */
  planNote: string;
}

/**
 * A past workout's movements as History shows them: only movements with sets,
 * in the plan's order first, then the rest; with their superset partners
 * (pairs only) and the plan's note without its set-range tag.
 */
export function orderHistoryMovements(sets: WorkoutSet[], plan: WorkoutDayPlan | null): HistoryMovement[] {
  const groupedSets = groupSetsByExercise(sets);
  const plannedVisible = plan ? plan.items.filter((item) => !item.hidden).sort((a, b) => a.order - b.order) : [];
  const plannedIds = plannedVisible.map((item) => item.exercise_id);
  const groupedIds = Object.keys(groupedSets);
  const orderedIds = [
    ...plannedIds.filter((exerciseId) => groupedIds.includes(exerciseId)),
    ...groupedIds.filter((exerciseId) => !plannedIds.includes(exerciseId)),
  ];
  const planByExercise = new Map(plannedVisible.map((item) => [item.exercise_id, item]));
  const bySuperset = new Map<string, string[]>();
  plannedVisible.forEach((item) => {
    if (!item.superset_group_id) return;
    bySuperset.set(item.superset_group_id, [...(bySuperset.get(item.superset_group_id) ?? []), item.exercise_id]);
  });
  const partnerByExercise = new Map<string, string>();
  bySuperset.forEach((ids) => {
    if (ids.length !== 2) return;
    partnerByExercise.set(ids[0], ids[1]);
    partnerByExercise.set(ids[1], ids[0]);
  });
  const nameOf = (exerciseId: string, fallback: string) =>
    planByExercise.get(exerciseId)?.exercise_name
    || (groupedSets[exerciseId]?.[0]?.exercise as { name?: string } | undefined)?.name
    || fallback;

  return orderedIds.map((exerciseId) => {
    const movementSets = groupedSets[exerciseId] ?? [];
    const planItem = planByExercise.get(exerciseId) ?? null;
    const partnerId = partnerByExercise.get(exerciseId) ?? null;
    return {
      exerciseId,
      name: nameOf(exerciseId, 'Unknown Exercise'),
      sets: movementSets,
      plan: planItem,
      targetSets: Math.max(1, Math.min(12, planItem?.target_sets || movementSets.length || 1)),
      substitutesFor: planItem?.substitutes_for ?? null,
      supersetGroupId: planItem?.superset_group_id ?? null,
      partnerId,
      partnerName: partnerId ? nameOf(partnerId, 'Exercise') : null,
      planNote: parseSetRangeNotes(planItem?.notes, 1).baseNotes || '',
    };
  });
}

/** Swaps a movement with its neighbour, as History's Move earlier / later does. */
export function moveHistoryMovement(orderedIds: string[], exerciseId: string, direction: -1 | 1): string[] | null {
  const index = orderedIds.indexOf(exerciseId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= orderedIds.length) return null;
  const next = [...orderedIds];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/**
 * The update for a new or corrected past set: complete only with both weight and
 * reps. Its completion time keeps the set's own, else the workout's finish,
 * else the workout's last logged set, else when it started: never now, which
 * would stretch a week-old workout (and its finish) to today.
 */
export function buildPastSetUpdate(
  set: Pick<WorkoutSet, 'id' | 'completed_at'> | null,
  values: { weight: number | null; reps: number | null; rpe: number | null },
  workout: Pick<Workout, 'completed_at' | 'created_at' | 'date' | 'sets'>,
) {
  const completed = values.weight !== null && values.reps !== null;
  const lastLogged = workout.sets
    .filter((other) => other.id !== set?.id && other.completed && other.completed_at)
    .map((other) => new Date(other.completed_at as string).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  return {
    weight: values.weight,
    reps: values.reps,
    rpe: values.rpe,
    completed,
    completed_at: resolveEditedSetCompletedAt({
      completed,
      existingSetCompletedAt: set?.completed_at,
      workoutCompletedAt: workout.completed_at,
      otherSetsCompletedAt: lastLogged === undefined ? null : new Date(lastLogged).toISOString(),
      workoutStartedAt: getWorkoutStartDate(workout)?.toISOString() ?? null,
    }),
  };
}

/** A saved set in its workout: added, or changed where it stands. */
export const withPastSet = (row: WorkoutSet, changes: Partial<WorkoutSet>) => (workout: HistoryWorkout): HistoryWorkout => ({
  ...workout,
  sets: workout.sets.some((set) => set.id === row.id)
    ? workout.sets.map((set) => (set.id === row.id ? { ...set, ...changes } : set))
    : [...workout.sets, { ...row, ...changes }],
});

type EmbeddedHistoryRow = Workout & {
  split_day?: { day_name?: string | null } | Array<{ day_name?: string | null }> | null;
  workout_day_plans?: { day_label?: string | null } | Array<{ day_label?: string | null }> | null;
};

function unwrapEmbedded<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * Loads a History month: its workouts with their program-day or session
 * names, and its activities. Throws when a read fails or nobody is signed in. `fetchWorkoutsByMonth` embeds
 * `split_days` and `workout_day_plans` in one query; separate lookups run
 * only when a caller/mock returned workouts without those embedded fields.
 */
export async function fetchHistoryMonth(month: Date): Promise<{ workouts: HistoryWorkout[]; activities: ActivitySession[] }> {
  const store = useAppStore.getState();
  const [workouts, activities, userId] = await Promise.all([
    store.fetchWorkoutsByMonth(month),
    store.fetchActivitySessionsByMonth(month),
    getSessionUserId(),
  ]);
  // Without a session (it ran out with no signal to renew it) both come back
  // empty, which is not a month with nothing logged.
  if (!userId) throw new Error('Not signed in');
  const rows = workouts as EmbeddedHistoryRow[];
  // Every program's days, as read after the month (the programs may have loaded meanwhile).
  const knownDays = new Map(
    useAppStore.getState().splits.flatMap((split) => (split.days ?? []).map((day) => [day.id, day.day_name] as const)),
  );
  const unknownDayIds = [...new Set(
    rows
      .filter((workout) => workout.split_day_id && !('split_day' in workout) && !knownDays.has(workout.split_day_id))
      .map((workout) => workout.split_day_id as string),
  )];
  const missingPlanIds = rows
    .filter((workout) => workout.split_day_id === null && !('workout_day_plans' in workout))
    .map((workout) => workout.id);

  // The two fallback name lookups are independent; an empty id list makes no request.
  const [splitDayResult, planResult] = await Promise.all([
    unknownDayIds.length > 0
      ? supabase.from('split_days').select('id, day_name').in('id', unknownDayIds)
      : Promise.resolve({ data: null, error: null }),
    missingPlanIds.length > 0
      ? supabase.from('workout_day_plans').select('workout_id, day_label').in('workout_id', missingPlanIds)
      : Promise.resolve({ data: null, error: null }),
  ]);
  // A failed name read is not a missing program: let History keep the last
  // complete month and offer Retry instead of replacing names with Unknown.
  if (splitDayResult.error) throw splitDayResult.error;
  if (planResult.error) throw planResult.error;
  const splitDays = new Map([
    ...knownDays,
    ...((splitDayResult.data || []) as { id: string; day_name: string }[]).map((row) => [row.id, row.day_name] as const),
  ]);
  const labels = new Map(((planResult.data || []) as { workout_id: string; day_label: string }[]).map((row) => [row.workout_id, row.day_label]));

  return {
    workouts: rows.map((row) => {
      const hasEmbeddedSplitDay = 'split_day' in row;
      const hasEmbeddedPlan = 'workout_day_plans' in row;
      const { split_day: rawSplitDay, workout_day_plans: rawPlan, ...workout } = row;

      let split_day: { day_name: string } | null = null;
      if (workout.split_day_id) {
        if (hasEmbeddedSplitDay) {
          const embedded = unwrapEmbedded(rawSplitDay);
          split_day = { day_name: embedded?.day_name || knownDays.get(workout.split_day_id) || 'Unknown' };
        } else {
          split_day = { day_name: splitDays.get(workout.split_day_id) || 'Unknown' };
        }
      }

      let day_label: string | null = null;
      if (workout.split_day_id === null) {
        if (hasEmbeddedPlan) {
          const embedded = unwrapEmbedded(rawPlan);
          day_label = embedded?.day_label || null;
        } else {
          day_label = labels.get(workout.id) || null;
        }
      }

      return {
        ...workout,
        split_day,
        day_label,
      };
    }),
    activities,
  };
}
