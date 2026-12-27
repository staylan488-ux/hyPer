export type MuscleGroup =
  | 'chest'
  | 'back'
  | 'shoulders'
  | 'side_delts'
  | 'rear_delts'
  | 'front_delts'
  | 'biceps'
  | 'triceps'
  | 'forearms'
  | 'quads'
  | 'hamstrings'
  | 'glutes'
  | 'calves'
  | 'core'
  | 'traps'
  | 'adductors'
  | 'lower_back';

export type ExerciseCategory = 'gym' | 'calisthenics';

export interface Exercise {
  id: string;
  /** Null on shared rows. Older copies and some joined reads omit ownership. */
  user_id?: string | null;
  name: string;
  muscle_group: MuscleGroup;
  muscle_group_secondary: MuscleGroup | null;
  equipment: string | null;
  is_compound: boolean;
  /** Absent before the category migration; null lets the app decide by name. */
  category?: ExerciseCategory | null;
  /**
   * Set when the movement left the everyday list. The row stays, so programs
   * and history that use it keep working; the picker just stops offering it.
   */
  retired_at?: string | null;
}

export interface Split {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  days_per_week: number;
  is_active: boolean;
  days: SplitDay[];
}

export interface SplitDay {
  id: string;
  split_id: string;
  day_name: string;
  day_order: number;
  exercises: SplitExercise[];
}

export interface SplitExercise {
  id: string;
  split_day_id: string;
  exercise_id: string;
  exercise: Exercise;
  target_sets: number;
  target_sets_min?: number;
  target_sets_max?: number;
  target_reps_min: number;
  target_reps_max: number;
  exercise_order: number;
  notes: string | null;
  superset_group_id?: string | null;
}

export type WorkoutMode = 'split' | 'flexible';

export interface Workout {
  id: string;
  user_id: string;
  split_day_id: string | null;
  date: string;
  notes: string | null;
  completed: boolean;
  completed_at?: string | null;
  created_at?: string;
  sets: WorkoutSet[];
  // Physiology copied from the WHOOP record of this same session. A lifting
  // workout measures none of this itself; `whoop_session_id` remembers where it
  // came from so it can be detached again.
  strain?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  energy_kcal?: number | null;
  whoop_session_id?: string | null;
}

/** The planned movement a session-only swap stands in for. */
export interface ExerciseSubstitution {
  exercise_id: string;
  exercise_name: string | null;
  /** The planned movement's own plan notes, restored if the user switches back. */
  notes?: string | null;
}

export interface FlexiblePlanItem {
  exercise_id: string;
  exercise_name?: string | null;
  order: number;
  target_sets?: number | null;
  target_reps_min?: number | null;
  target_reps_max?: number | null;
  notes?: string | null;
  hidden?: boolean;
  superset_group_id?: string | null;
  /** Set when this movement replaced a planned one for this session only. */
  substitutes_for?: ExerciseSubstitution | null;
  /** Skipped for this session only: its unlogged sets wait out of the way. */
  skipped?: boolean;
}

export interface WorkoutDayPlan {
  id: string;
  workout_id: string;
  day_label: string;
  items: FlexiblePlanItem[];
}

export interface FlexDayTemplate {
  id: string;
  user_id: string;
  label: string;
  items: FlexiblePlanItem[];
}

export interface WorkoutSet {
  id: string;
  workout_id: string;
  exercise_id: string;
  exercise?: Exercise;
  set_number: number;
  weight: number | null;
  reps: number | null;
  rpe: number | null;
  completed: boolean;
  completed_at: string | null;
}

export const ACTIVITY_TYPES = [
  'bike_ride',
  'climbing',
  'swimming',
  'run',
  'interval_run',
  'sprint_session',
  'tennis',
  'pickleball',
  'squash',
  'golf',
  'other',
] as const;

export type ActivityType = typeof ACTIVITY_TYPES[number];

export type ActivitySource = 'manual' | 'whoop' | 'strava' | 'gps';

export interface ActivitySession {
  id: string;
  user_id: string;
  activity_type: ActivityType;
  // user-supplied name when activity_type is 'other', e.g. "Yoga"; the enum
  // stays closed so known types keep their behaviour and icons
  custom_type: string | null;
  title: string | null;
  date: string;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  source: ActivitySource;
  notes: string | null;
  // aggregates rolled up from segments; null for plain manual entries
  strain: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  energy_kcal: number | null;
  distance_m: number | null;
  // import bookkeeping: created by grouping engine / edited by user / soft-deleted
  auto_grouped: boolean;
  user_edited: boolean;
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ActivitySessionInput = {
  activity_type: ActivityType;
  custom_type?: string | null;
  title?: string | null;
  date: string;
  started_at?: string | null;
  ended_at?: string | null;
  duration_seconds?: number | null;
  source?: ActivitySource;
  notes?: string | null;
  strain?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  energy_kcal?: number | null;
  distance_m?: number | null;
  auto_grouped?: boolean;
  user_edited?: boolean;
  dismissed_at?: string | null;
};

// raw imported/recorded child record of an activity session (one WHOOP workout
// record or one GPS lap/legacy sprint rep); (user_id, source, external_id) is unique
export interface ActivitySegment {
  id: string;
  user_id: string;
  session_id: string | null;
  source: ActivitySource;
  external_id: string;
  sport: string | null;
  started_at: string;
  ended_at: string;
  duration_seconds: number | null;
  strain: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  energy_kcal: number | null;
  distance_m: number | null;
  raw: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

// safe WHOOP connection metadata (whoop_connections row) — tokens live in a
// separate service-role-only table and are never typed client-side
export interface WhoopConnection {
  user_id: string;
  whoop_user_id: string | null;
  scopes: string | null;
  connected_at: string;
  last_synced_at: string | null;
  last_sync_status: string | null;
  updated_at: string;
}

export type ActivitySegmentInput = {
  session_id?: string | null;
  source: ActivitySource;
  external_id: string;
  sport?: string | null;
  started_at: string;
  ended_at: string;
  duration_seconds?: number | null;
  strain?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  energy_kcal?: number | null;
  distance_m?: number | null;
  raw?: Record<string, unknown> | null;
};

export interface Food {
  id: string;
  user_id: string | null;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: number;
  serving_unit: string;
  source: 'custom' | 'usda' | 'fatsecret' | 'open_food_facts' | 'saved_meal' | 'manual_entry' | 'cronometer' | 'photo';
  fdc_id: string | null;
  /** Model-written description of a meal logged as one item. */
  description?: string | null;
  external_source?: string | null;
  external_id?: string | null;
  serving_label?: string; // household equivalent of this nutrition serving, e.g. "5 pieces"; not persisted
}

export interface NutritionLog {
  id: string;
  user_id: string;
  date: string;
  logged_at: string | null;
  food_id: string;
  food?: Food;
  servings: number;
  meal_type?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null;
  group_id?: string | null;
  sort_order?: number;
  source?: 'manual' | 'usda' | 'photo_openai' | 'photo_anthropic' | 'cronometer_csv' | 'barcode' | 'barcode_fatsecret' | 'barcode_open_food_facts';
  external_id?: string | null;
  import_batch_id?: string | null;
}

export interface NutritionGroup {
  id: string;
  user_id: string;
  date: string;
  kind: 'meal' | 'snack';
  label: 'breakfast' | 'lunch' | 'dinner' | null;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

/** Where a saved target came from. 'manual' is never overwritten automatically. */
export type MacroTargetSource = 'manual' | 'calculated' | 'adaptive';

export interface MacroTarget {
  id: string;
  user_id: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  source?: MacroTargetSource;
  updated_at?: string;
}

/** The single fallback used everywhere a user has not set targets yet. */
export const DEFAULT_MACRO_TARGET = {
  calories: 2000,
  protein: 150,
  carbs: 200,
  fat: 65,
} as const;

/**
 * A muscle's finished sets this week. `muscle_group` is the counted muscle
 * (src/lib/muscleVolume's volumeMuscle): shoulders count as front delts, and a
 * value the app has no name for passes through as it is.
 */
export interface MuscleVolume {
  muscle_group: MuscleGroup;
  weekly_sets: number;
  /** When its last set was logged, for sets logged as they were done. */
  last_set_at?: string;
  /** The movements that trained it, the one with most sets first. */
  movements?: string[];
}

export interface SplitTemplate {
  name: string;
  description: string;
  days_per_week: number;
  days: {
    day_name: string;
    exercises: {
      name: string;
      sets: number;
      reps_min: number;
      reps_max: number;
    }[];
  }[];
}

export const MUSCLE_GROUP_LABELS: Record<MuscleGroup, string> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  side_delts: 'Side delts',
  rear_delts: 'Rear delts',
  front_delts: 'Front delts',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  quads: 'Quadriceps',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  core: 'Core',
  traps: 'Traps',
  adductors: 'Adductors',
  lower_back: 'Lower back',
};

export const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  bike_ride: 'Bike ride',
  climbing: 'Climbing',
  swimming: 'Swimming',
  run: 'Run',
  interval_run: 'Interval run',
  sprint_session: 'Sprint session',
  tennis: 'Tennis',
  pickleball: 'Pickleball',
  squash: 'Squash',
  golf: 'Golf',
  other: 'Other',
};
