import { captureAccountScope } from '@/lib/accountScope';
import { supabase } from '@/lib/supabase';
import { readWeekSessionDates, WEEK_SESSION_LIMIT } from '@/lib/weekSessions';

export async function readTodayDone(userId: string, day: string, refreshKey: string): Promise<{ title: string } | null> {
  const isCurrent = captureAccountScope();
  const dates = await readWeekSessionDates(userId, day, refreshKey);
  if (dates.includes(day)) return { title: 'Session complete' };
  if (dates.length < WEEK_SESSION_LIMIT) return null;

  // A full reply cannot prove that today was empty. Check just this day.
  if (!isCurrent()) throw new Error('Account changed while reading completed sessions.');
  const { data, error } = await supabase
    .from('workouts')
    .select('date')
    .eq('user_id', userId)
    .eq('date', day)
    .eq('completed', true)
    .limit(1);

  if (error) throw error;
  return data && data.length > 0 ? { title: 'Session complete' } : null;
}
