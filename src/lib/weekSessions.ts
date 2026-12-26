import { trainingWeekRange as trainingWeekBounds } from '@/lib/dates';
import { getAccountScopeGeneration } from '@/lib/accountScope';
import { supabase } from '@/lib/supabase';
import type { WorkoutSet } from '@/types';

/** The Monday–Sunday training week containing `dayKey` (yyyy-MM-dd). */
export function trainingWeekRange(dayKey: string): { from: string; to: string } {
  const { start, end } = trainingWeekBounds(dayKey);
  return { from: start, to: end };
}

export const WEEK_SESSION_LIMIT = 1_000;
let latestWeek: { key: string; read: Promise<string[]> } | null = null;

/** Today's completion and the week's count ask together. Only the latest
 * refresh may be shared: starting and then finishing a workout can bring
 * back the same key while the original request is still pending. */
export function readWeekSessionDates(userId: string, dayKey: string, refreshKey: string | number): Promise<string[]> {
  const key = JSON.stringify([getAccountScopeGeneration(), userId, dayKey, refreshKey]);
  if (latestWeek?.key === key) return latestWeek.read;
  const read = fetchWeekSessionDates(userId, dayKey).finally(() => {
    if (latestWeek?.read === read) latestWeek = null;
  });
  latestWeek = { key, read };
  return read;
}

/** One date per completed workout, including two sessions on the same day. */
async function fetchWeekSessionDates(userId: string, dayKey: string): Promise<string[]> {
  const { from, to } = trainingWeekRange(dayKey);
  const { data, error } = await supabase
    .from('workouts')
    .select('date')
    .eq('user_id', userId)
    .eq('completed', true)
    .gte('date', from)
    .lte('date', to)
    .limit(WEEK_SESSION_LIMIT);
  if (error) throw error;
  return ((data ?? []) as { date: string }[]).map((row) => row.date).sort();
}

export type WeekWorkout = {
  id: string;
  date: string;
  sets: Pick<WorkoutSet, 'id' | 'exercise_id' | 'completed' | 'completed_at'>[];
};

/** The same workouts with what each was made of, oldest first. */
export async function readWeekWorkouts(userId: string, dayKey: string): Promise<WeekWorkout[]> {
  const { from, to } = trainingWeekRange(dayKey);
  const { data, error } = await supabase
    .from('workouts')
    .select('id, date, sets(id, exercise_id, completed, completed_at)')
    .eq('user_id', userId)
    .eq('completed', true)
    .gte('date', from)
    .lte('date', to)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as WeekWorkout[];
}
