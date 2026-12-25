import { addWeeks, differenceInHours, format, parseISO, startOfWeek, subWeeks } from 'date-fns';

import type { Workout } from '@/types';

type WorkoutTitleInput = {
  splitDayName?: string | null;
  dayLabel?: string | null;
  exerciseNames?: Array<string | null | undefined>;
};

export type TrainingHoursWorkout = Pick<Workout, 'completed' | 'completed_at' | 'created_at' | 'date'>;

export interface TrainingHoursPoint {
  weekStart: string;
  label: string;
  totalMinutes: number;
  totalHours: number;
}

// The training week runs Monday to Sunday everywhere training is counted:
// weekly volume, the Coaching header, training hours and the Train calendar.
export const TRAINING_WEEK = { weekStartsOn: 1 } as const;

const MAX_RECORDED_WORKOUT_DURATION_MS = 3 * 60 * 60 * 1000;

function trimValue(value?: string | null): string {
  return value?.trim() || '';
}

function uniqueExerciseNames(names: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const name of names) {
    const trimmed = trimValue(name);
    if (!trimmed) continue;

    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(trimmed);
  }

  return ordered;
}

function toDate(value?: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function getWorkoutStartDate(workout: Pick<Workout, 'created_at' | 'date'>): Date | null {
  const createdAt = toDate(workout.created_at);
  if (createdAt) return createdAt;

  if (!workout.date) return null;

  const parsedDate = parseISO(workout.date);
  if (Number.isNaN(parsedDate.getTime())) return null;

  return parsedDate;
}

/**
 * A local day as `yyyy-MM-dd`, as date-fns `format` writes it at a small part
 * of the cost: a lift's history names the day of every set ever logged.
 */
function dayKeyOf(date: Date): string {
  const year = date.getFullYear();
  // date-fns has its own answer for an invalid date and for years that aren't four digits.
  if (!(year >= 1000 && year <= 9999)) return format(date, 'yyyy-MM-dd');
  return `${year}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function getWorkoutStartDateKey(workout: Pick<Workout, 'created_at' | 'date'>): string | null {
  const startDate = getWorkoutStartDate(workout);
  if (!startDate) return null;
  return dayKeyOf(startDate);
}

export function resolveEditedSetCompletedAt(input: {
  completed: boolean;
  existingSetCompletedAt?: string | null;
  workoutCompletedAt?: string | null;
  /** The latest completion time among the workout's other logged sets. */
  otherSetsCompletedAt?: string | null;
  workoutStartedAt?: string | null;
  nowIso?: string;
}): string | null {
  if (!input.completed) return null;
  if (input.existingSetCompletedAt) return input.existingSetCompletedAt;
  if (input.workoutCompletedAt) return input.workoutCompletedAt;
  if (input.otherSetsCompletedAt) return input.otherSetsCompletedAt;
  if (input.workoutStartedAt) return input.workoutStartedAt;
  return input.nowIso || new Date().toISOString();
}

export function canResumeWorkout(
  workout: Pick<Workout, 'completed' | 'created_at' | 'date'>,
  now: Date = new Date(),
): boolean {
  if (workout.completed) return false;

  const startedAt = getWorkoutStartDate(workout);
  if (!startedAt) return false;

  if (startedAt.getTime() > now.getTime()) return false;

  return differenceInHours(now, startedAt) <= 24;
}

/** A movement owns one run of set numbers, including in older saved lineups. */
export function uniqueWorkoutMovements<T extends { exercise_id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const unique = items.filter(({ exercise_id }) => {
    if (seen.has(exercise_id)) return false;
    seen.add(exercise_id);
    return true;
  });
  return items.length === unique.length ? items : unique;
}

/**
 * A split workout with no sets and no notes is what a start leaves behind when
 * the workout row saved but the reply never arrived (timed out, connection
 * dropped): the placeholder sets were never added. Starting again replaces it
 * instead of resuming an empty session for a day. A flexible workout starts
 * without sets on purpose, and a workout whose sets were not loaded is not
 * judged.
 */
export function isAbandonedSplitStart(
  workout: Pick<Workout, 'split_day_id' | 'notes' | 'sets'>,
): boolean {
  if (workout.split_day_id === null) return false;
  if (!Array.isArray(workout.sets) || workout.sets.length > 0) return false;
  return !workout.notes?.trim();
}

export function resolveWorkoutTitle(input: WorkoutTitleInput): string {
  const splitDayName = trimValue(input.splitDayName);
  if (splitDayName) return splitDayName;

  const dayLabel = trimValue(input.dayLabel);
  if (dayLabel) return dayLabel;

  const exerciseNames = uniqueExerciseNames(input.exerciseNames || []);
  if (exerciseNames.length === 0) return 'Session';
  if (exerciseNames.length === 1) return exerciseNames[0];
  if (exerciseNames.length === 2) return `${exerciseNames[0]} / ${exerciseNames[1]}`;
  return `${exerciseNames[0]} +${exerciseNames.length - 1}`;
}

export function getWorkoutDurationMs(workout: Pick<Workout, 'completed_at' | 'created_at'>): number | null {
  const createdAt = toDate(workout.created_at);
  const completedAt = toDate(workout.completed_at);

  if (!createdAt || !completedAt) return null;

  const durationMs = completedAt.getTime() - createdAt.getTime();
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;

  return Math.min(durationMs, MAX_RECORDED_WORKOUT_DURATION_MS);
}

export function formatWorkoutDuration(durationMs: number | null): string {
  if (!durationMs || durationMs <= 0) return '—';

  const totalMinutes = Math.max(1, Math.round(durationMs / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) return `${totalMinutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function buildWeeklyTrainingHours(
  workouts: TrainingHoursWorkout[],
  now: Date = new Date(),
  weeks = 8,
): TrainingHoursPoint[] {
  const safeWeeks = Math.max(1, Math.floor(weeks));
  const currentWeekStart = startOfWeek(now, TRAINING_WEEK);
  const firstWeekStart = subWeeks(currentWeekStart, safeWeeks - 1);

  const buckets = new Map<string, TrainingHoursPoint>();

  for (let index = 0; index < safeWeeks; index += 1) {
    const weekStartDate = addWeeks(firstWeekStart, index);
    const weekStart = format(weekStartDate, 'yyyy-MM-dd');
    buckets.set(weekStart, {
      weekStart,
      label: format(weekStartDate, 'MMM d'),
      totalMinutes: 0,
      totalHours: 0,
    });
  }

  for (const workout of workouts) {
    if (!workout.completed) continue;

    const durationMs = getWorkoutDurationMs(workout);
    if (!durationMs) continue;

    const workoutStartDate = getWorkoutStartDate(workout);
    if (!workoutStartDate) continue;

    const weekStart = format(startOfWeek(workoutStartDate, TRAINING_WEEK), 'yyyy-MM-dd');
    const bucket = buckets.get(weekStart);
    if (!bucket) continue;

    bucket.totalMinutes += Math.round(durationMs / 60000);
  }

  return Array.from(buckets.values()).map((bucket) => ({
    ...bucket,
    totalHours: Number((bucket.totalMinutes / 60).toFixed(1)),
  }));
}
