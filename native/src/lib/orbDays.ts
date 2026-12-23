// The days before today as orbs: how full each is, and which still glow.
import type { DailyNutrition } from '@/hooks/useWeeklyNutrition';

/** A logged day always shows something in its orb, however little was eaten. */
const LEAST = 0.05;
/** Close enough to the target to count as reaching it. */
const REACHED = 0.95;
/** Past the target by more than this is over, where that is a warning. */
const OVER = 1.05;

export const isOverTarget = (calories: number, target: number, warns: boolean) => warns && target > 0 && calories > target * OVER;

/**
 * Each day's orb is as full as its calories came to the target. With no target
 * there is no full to reach, so the days stand against the fullest of them.
 */
export function orbDays(days: readonly DailyNutrition[], target: number, warns: boolean) {
  const most = Math.max(1, ...days.map((day) => day.calories)) * 1.2;
  const places = days.map((_, index) => index);
  return {
    levels: days.map(({ calories, protein }) =>
      (calories > 0 || protein > 0 ? Math.min(1, Math.max(LEAST, calories / (target > 0 ? target : most))) : 0)),
    lit: places.filter((index) => target > 0 && days[index].calories >= target * REACHED),
    over: places.filter((index) => isOverTarget(days[index].calories, target, warns)),
  };
}
