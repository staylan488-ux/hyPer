import type { Exercise, Split, Workout, WorkoutSet } from '@/types';

export function exercise(id: string, name: string, equipment: string | null = null): Exercise {
  return { id, name, muscle_group: 'chest', muscle_group_secondary: null, equipment, is_compound: true };
}

type SessionOptions = {
  date: string;
  reps: [number, number];
  sets?: number;
  name?: string;
  days?: number;
  start?: string;
};

/** Keep the plan, sets and workout on the same day with matching movement IDs. */
export function sampleSession(rows: Exercise[], options: SessionOptions) {
  const { date, reps: [min, max], sets = 3, name = 'Upper', days = 3, start = '15:30' } = options;
  const split: Split = {
    id: 'split-1', user_id: 'user-1', name, description: null, days_per_week: days, is_active: true,
    days: [{
      id: 'day-1', split_id: 'split-1', day_name: 'Upper A', day_order: 1,
      exercises: rows.map((row, index) => ({
        id: `plan-${row.id}`, split_day_id: 'day-1', exercise_id: row.id, exercise: row,
        target_sets: sets, target_reps_min: min, target_reps_max: max, exercise_order: index + 1, notes: null,
      })),
    }],
  };

  function set(row: Exercise, number: number, weight: number | null, reps: number | null, completed: boolean): WorkoutSet {
    return {
      id: `${row.id}-${number}`, workout_id: 'workout-1', exercise_id: row.id, exercise: row,
      set_number: number, weight, reps, rpe: null, completed,
      completed_at: completed ? `${date}T16:00:00.000Z` : null,
    };
  }

  function workout(sets: WorkoutSet[], overrides: Partial<Workout> = {}): Workout {
    return {
      id: 'workout-1', user_id: 'user-1', split_day_id: 'day-1', date,
      notes: null, completed: false, created_at: `${date}T${start}:00.000Z`, sets, ...overrides,
    };
  }

  return { split, set, workout };
}
