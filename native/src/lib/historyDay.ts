// The chosen day's list in History: its workouts and activities as one log,
// in the order they happened.
import { activityTypeLabel, formatDistanceMi } from '@/lib/activityMetrics';
import { formatActivityStartTime, resolveActivityTitle } from '@/lib/activitySessions';
import { planActivityMerge } from '@/lib/mergeActivities';
import { getWorkoutStartDate } from '@/lib/workoutSessions';
import type { ActivitySession, Workout } from '@/types';

import { formatMinutes } from './format';

/** The same short record in History and in its merge preview. */
export function activityDetail(activity: ActivitySession): string {
  const seconds = activity.duration_seconds;
  return [
    formatActivityStartTime(activity.started_at),
    seconds && seconds > 0 ? formatMinutes(Math.max(1, Math.round(seconds / 60))) : null,
    formatDistanceMi(activity.distance_m),
  ].filter(Boolean).join(' · ');
}

/** A merge removes an entry for good. Use the actual plan, since overlapping
 * recordings of one run have a different total than two parts of a swim. */
export function activityMergeMessage(first: ActivitySession, second: ActivitySession): string | null {
  if (first.id === second.id) return null;
  const plan = planActivityMerge([first, second]);
  if (!plan) return null;
  const [kept, removed] = plan.keepId === first.id ? [first, second] : [second, first];
  const merged = { ...kept, ...plan.patch };
  const describe = (entry: ActivitySession) =>
    [resolveActivityTitle(entry), formatActivityStartTime(entry.started_at) ?? activityDetail(entry)].filter(Boolean).join(' · ');
  const name = resolveActivityTitle(merged);
  const type = activityTypeLabel(merged);
  const result = [name, name === type ? null : type, activityDetail(merged)].filter(Boolean).join(' · ');
  return [
    [describe(first), describe(second)].join('\n'),
    `History will keep one entry.\n${result}`,
    removed.notes?.trim() ? `Notes from “${describe(removed)}” will be lost. This can’t be undone.` : 'This can’t be undone.',
  ].join('\n\n');
}

export type DayEntry<W, A> = { kind: 'workout'; workout: W } | { kind: 'activity'; activity: A };

const time = (value?: string | null) => {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
};

/** When an activity started, as History has always sorted them: its start, else when it was saved, else its day. */
const activityTime = (activity: Pick<ActivitySession, 'started_at' | 'created_at' | 'date'>) =>
  time(activity.started_at) ?? time(activity.created_at) ?? time(`${activity.date}T00:00:00`) ?? 0;

/**
 * One day's workouts and activities together, earliest first, as a day's log
 * reads. The workout running now (`liveWorkoutId`) leads, since it is what
 * the person is doing; a workout and an activity at the same minute keep the
 * workout first.
 */
export function dayEntries<W extends Pick<Workout, 'id' | 'created_at' | 'date'>, A extends Pick<ActivitySession, 'started_at' | 'created_at' | 'date'>>(
  workouts: readonly W[],
  activities: readonly A[],
  liveWorkoutId?: string | null,
): DayEntry<W, A>[] {
  const timed = [
    ...workouts.map((workout) => ({
      entry: { kind: 'workout', workout } as DayEntry<W, A>,
      at: getWorkoutStartDate(workout)?.getTime() ?? 0,
      live: Boolean(liveWorkoutId) && workout.id === liveWorkoutId,
    })),
    ...activities.map((activity) => ({ entry: { kind: 'activity', activity } as DayEntry<W, A>, at: activityTime(activity), live: false })),
  ];
  // Array sort is stable: equal times keep workouts before activities.
  return timed.sort((a, b) => Number(b.live) - Number(a.live) || a.at - b.at).map(({ entry }) => entry);
}
