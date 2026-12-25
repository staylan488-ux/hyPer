import { addDays, format, parseISO } from 'date-fns';
import { getWorkoutResumeSet } from '@/lib/workoutFocus';
import { createScheduleResolver, plannedDayForDate, type PlanSchedule, type ScheduleWorkout } from '@/lib/planSchedule';
import { formatWorkoutDuration } from '@/lib/workoutSessions';
import {
  type Split,
  type SplitDay,
  type Workout,
  type WorkoutDayPlan,
  type WorkoutMode,
} from '@/types';

/** What Today's hero describes. Built by Dashboard from the stores and the day read. */
export type HeroState =
  | { kind: 'loading' }
  | { kind: 'schedule-error'; retry: () => void }
  | {
    kind: 'resume';
    completedSets: number;
    totalSets: number;
    title: string;
    dayName: string;
    exerciseCount: number;
    elapsed: string;
    nextExercise: string | null;
    nextSet: number | null;
    /** The next set's saved values, when it already has them. */
    nextWeight?: number | null;
    nextReps?: number | null;
  }
  | { kind: 'done'; title: string }
  | { kind: 'planned'; day: SplitDay }
  | { kind: 'rest' }
  | { kind: 'no-schedule' }
  | { kind: 'flexible' }
  | { kind: 'first-run' };

/** Everything Today's hero depends on, from the stores, the day read and the schedule. */
export interface TodayHeroInput {
  /** The stores are not loaded for this account yet. */
  heroLoading: boolean;
  currentWorkout: Workout | null;
  currentWorkoutDayPlan: WorkoutDayPlan | null;
  /** Every loaded program: a live session keeps its day after another program is set active. */
  splits?: readonly Split[];
  /** undefined: not known yet; null: no session completed today. */
  todayDone: { title: string } | null | undefined;
  workoutMode: WorkoutMode;
  activeSplit: Split | null;
  schedule: PlanSchedule | null;
  scheduleLoading: boolean;
  scheduleWorkoutsLoading: boolean;
  scheduleWorkouts: ScheduleWorkout[];
  scheduleError: boolean;
  retrySchedule: () => void;
  /** When the day was read; times the live session. */
  refreshedAt: number;
  /** Local day (yyyy-MM-dd). */
  dayKey: string;
  adaptiveSchedulingEnabled: boolean;
}

/** What Today's hero shows. */
export function todayHero(input: TodayHeroInput): HeroState {
  const {
    heroLoading,
    currentWorkout,
    currentWorkoutDayPlan,
    splits = [],
    todayDone,
    workoutMode,
    activeSplit,
    schedule,
    scheduleLoading,
    scheduleWorkoutsLoading,
    scheduleWorkouts,
    scheduleError,
    retrySchedule,
    refreshedAt,
    dayKey,
    adaptiveSchedulingEnabled,
  } = input;
  if (heroLoading) return { kind: 'loading' };

  if (currentWorkout && !currentWorkout.completed) {
    const isWorkoutDay = (day: SplitDay) => day.id === currentWorkout.split_day_id;
    const workoutDay = activeSplit?.days.find(isWorkoutDay) ?? splits.flatMap((split) => split.days).find(isWorkoutDay);
    const upcomingSet = getWorkoutResumeSet(currentWorkout, workoutDay, currentWorkoutDayPlan);
    const upcomingName = upcomingSet ? upcomingSet.exercise?.name
      ?? workoutDay?.exercises.find((exercise) => exercise.exercise_id === upcomingSet.exercise_id)?.exercise?.name
      ?? (currentWorkoutDayPlan?.workout_id === currentWorkout.id ? currentWorkoutDayPlan.items.find((item) => item.exercise_id === upcomingSet.exercise_id)?.exercise_name : null)
      ?? 'Next exercise' : null;
    const total = currentWorkout.sets.length;
    const done = currentWorkout.sets.filter((s) => s.completed).length;
    const dayName =
      currentWorkout.split_day_id === null
        ? 'Flexible'
        : workoutDay?.day_name ?? 'Session';
    return {
      kind: 'resume',
      completedSets: done,
      totalSets: total,
      title: 'Session in progress',
      nextExercise: upcomingName,
      nextSet: upcomingSet?.set_number ?? null,
      nextWeight: upcomingSet?.weight ?? null,
      nextReps: upcomingSet?.reps ?? null,
      dayName,
      exerciseCount: new Set(currentWorkout.sets.map((s) => s.exercise_id)).size,
      elapsed: currentWorkout.created_at
        ? formatWorkoutDuration(Math.max(0, refreshedAt - new Date(currentWorkout.created_at).getTime()))
        : '—',
    };
  }

  if (todayDone === undefined) return { kind: 'loading' };
  if (todayDone) return { kind: 'done', title: todayDone.title };

  if (workoutMode === 'flexible') return { kind: 'flexible' };

  if (!activeSplit) return { kind: 'first-run' };
  if (scheduleLoading || scheduleWorkoutsLoading) return { kind: 'loading' };
  if (scheduleError) return { kind: 'schedule-error', retry: retrySchedule };
  if (!schedule) return { kind: 'no-schedule' };

  const planned = plannedDayForDate(
    parseISO(dayKey),
    activeSplit.days,
    schedule,
    0,
    scheduleWorkouts,
    adaptiveSchedulingEnabled
  );
  return planned ? { kind: 'planned', day: planned } : { kind: 'rest' };
}

type NextPlannedInput = {
  activeSplit: Split | null;
  schedule: PlanSchedule | null;
  scheduleWorkouts: ScheduleWorkout[];
  adaptiveSchedulingEnabled: boolean;
  dayKey: string;
};

/** How far ahead the next session is looked for. */
export const NEXT_SESSION_DAYS = 14;

/** A coming session as its cards name it, `offset` days after a day: "Tomorrow · Lower", "Fri · Upper". */
export const nextSessionLabel = (date: Date, offset: number, day: SplitDay) =>
  `${offset === 1 ? 'Tomorrow' : format(date, 'EEE')} · ${day.day_name}`;

/** The first session planned after dayKey by the schedule rules, with its label ("Tomorrow · Lower"). */
export function nextPlannedDay(input: NextPlannedInput): { day: SplitDay; label: string } | null {
  const { activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey } = input;
  if (!activeSplit || !schedule) return null;
  const base = parseISO(dayKey);
  const plannedOn = createScheduleResolver(activeSplit.days, schedule, 0, scheduleWorkouts, adaptiveSchedulingEnabled);
  for (let offset = 1; offset <= NEXT_SESSION_DAYS; offset += 1) {
    const date = addDays(base, offset);
    const day = plannedOn(date);
    if (day) return { day, label: nextSessionLabel(date, offset, day) };
  }
  return null;
}

/** The session planned for each of the `count` days after dayKey by the schedule rules, as its day's id; null on a rest day. */
export function plannedDaysAfter(input: NextPlannedInput, count: number): (string | null)[] | null {
  const { activeSplit, schedule, scheduleWorkouts, adaptiveSchedulingEnabled, dayKey } = input;
  if (!activeSplit || !schedule) return null;
  const base = parseISO(dayKey);
  const plannedOn = createScheduleResolver(activeSplit.days, schedule, 0, scheduleWorkouts, adaptiveSchedulingEnabled);
  return Array.from({ length: count }, (_, index) => plannedOn(addDays(base, index + 1))?.id ?? null);
}

/** On a rest day, the next planned session by the same schedule rules, as "Tomorrow · Lower". */
export function nextPlannedSession(input: NextPlannedInput): string | null {
  return nextPlannedDay(input)?.label ?? null;
}

/** Sessions planned this training week; flexible mode has no weekly plan to count against. */
export function weekSessionTarget(
  workoutMode: WorkoutMode,
  schedule: PlanSchedule | null,
  activeSplit: Split | null,
): number | null {
  return workoutMode === 'flexible' ? null
    : schedule?.mode === 'fixed' && schedule.weekdays.length > 0 ? schedule.weekdays.length
      : activeSplit?.days_per_week ?? null;
}
