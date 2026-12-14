import { supabase } from '@/lib/supabase';

export async function readTodayDone(userId: string, day: string): Promise<{ title: string } | null> {
  const { data, error } = await supabase
    .from('workouts')
    .select('id, split_day_id')
    .eq('user_id', userId)
    .eq('date', day)
    .eq('completed', true)
    .limit(1);

  if (error) throw error;
  return data && data.length > 0 ? { title: 'Session complete' } : null;
}
