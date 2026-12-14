import { addDays, endOfMonth, endOfWeek, format, parseISO, startOfMonth, startOfWeek } from 'date-fns';

import { TRAINING_WEEK } from '@/lib/workoutSessions';

/** Local calendar date key (`yyyy-MM-dd`). */
export function localDateKey(date: Date | number = new Date()): string {
  return format(date, 'yyyy-MM-dd');
}

/**
 * Every day of the month's weeks, Monday first (the training week), padded
 * with neighboring months' days for a month grid.
 */
export function buildCalendarDays(baseDate: Date): Date[] {
  const startDate = startOfWeek(startOfMonth(baseDate), TRAINING_WEEK);
  const endDate = endOfWeek(endOfMonth(baseDate), TRAINING_WEEK);
  const days: Date[] = [];
  for (let day = startDate; day <= endDate; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The seven days of the Monday-start training week holding `anchor`. */
export function trainingWeekDays(anchor: Date): Date[] {
  const start = startOfWeek(anchor, TRAINING_WEEK);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/**
 * The Monday–Sunday training week containing `anchor` (a local Date or
 * `yyyy-MM-dd` key), as local `yyyy-MM-dd` bounds.
 */
export function trainingWeekRange(anchor: Date | string): { start: string; end: string } {
  const date = typeof anchor === 'string' ? parseISO(anchor) : anchor;
  const start = startOfWeek(date, TRAINING_WEEK);
  return {
    start: localDateKey(start),
    end: localDateKey(addDays(start, 6)),
  };
}
