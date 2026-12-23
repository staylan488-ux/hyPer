import { trainingWeekRange as trainingWeekBounds } from '@/lib/dates';
import { supabase } from '@/lib/supabase';
import type { WorkoutSet } from '@/types';

/** The Monday–Sunday training week containing `dayKey` (yyyy-MM-dd). */
export function trainingWeekRange(dayKey: string): { from: string; to: string } {
  const { start, end } = trainingWeekBounds(dayKey);
  return { from: start, to: end };
}

/**
 * Completed workout dates in the training week containing `dayKey`, one entry
 * per completed workout. Read-only; the same columns the Train calendar reads.
 */
export async function readWeekSessionDates(userId: string, dayKey: string): Promise<string[]> {
  const { from, to } = trainingWeekRange(dayKey);
  const { data, error } = await supabase
    .from('workouts')
    .select('id, date, completed')
    .eq('user_id', userId)
    .eq('completed', true)
    .gte('date', from)
    .lte('date', to);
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
