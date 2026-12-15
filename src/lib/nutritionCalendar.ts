import { buildCalendarDays, localDateKey, trainingWeekDays } from '@/lib/dates';

export { buildCalendarDays };

export function getDateKey(date: Date): string {
  return localDateKey(date);
}

/** The seven days of the Monday-start week holding `anchor` (the training week). */
export function weekDays(anchor: Date): Date[] {
  return trainingWeekDays(anchor);
}
