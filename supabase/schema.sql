-- Reference snapshot of the public schema, rebuilt from supabase/migrations
-- through 20261111120000 on 2026-11-11. A read-only production check that day
-- found production's public schema matching this file before 20261108220000
-- (see docs/sign-up-and-limits.md for what production holds outside it).
-- The migrations are the source of truth. This file is for reading: it is not
-- meant to be replayed on top of the migrations or against production.

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Service-only food analysis claims, quota slots and results. Inserts and
-- account deletion are coordinated by the auth.users foreign key.
CREATE TABLE public.food_analysis_ledger (
  path TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  value JSONB NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  CONSTRAINT food_analysis_ledger_owner_path CHECK (path LIKE 'food-v1/' || user_id::text || '/%')
);
CREATE INDEX food_analysis_ledger_user_id_idx ON public.food_analysis_ledger(user_id);
ALTER TABLE public.food_analysis_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.food_analysis_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.food_analysis_ledger TO service_role;

-- Profiles table (extends Supabase auth.users)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  timezone TEXT CONSTRAINT profiles_timezone_check CHECK (timezone IS NULL OR char_length(btrim(timezone)) BETWEEN 1 AND 80),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Body weight, imported from Apple Health or entered by hand
CREATE TABLE IF NOT EXISTS body_weight_measurements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'apple_health'
    CONSTRAINT body_weight_measurements_source_allowed CHECK (source IN ('apple_health', 'manual')),
  external_id TEXT NOT NULL,
  measured_at TIMESTAMPTZ NOT NULL,
  kilograms NUMERIC(7,3) NOT NULL CHECK (kilograms > 0 AND kilograms < 500),
  source_bundle TEXT NOT NULL DEFAULT 'manual',
  source_name TEXT NOT NULL DEFAULT 'Manual entry',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, source, external_id)
);

-- Exercises library
CREATE TABLE IF NOT EXISTS exercises (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  muscle_group TEXT NOT NULL,
  muscle_group_secondary TEXT,
  equipment TEXT,
  is_compound BOOLEAN DEFAULT false,
  -- 'gym' or 'calisthenics'; NULL lets the app decide from the name
  category TEXT CONSTRAINT exercises_category_check CHECK (category IS NULL OR category IN ('gym', 'calisthenics')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  -- set when the movement left the picker, or its maker hid it; the row stays for history and programs
  retired_at TIMESTAMPTZ
);
-- Shared rows have no owner; a custom exercise belongs to its maker.
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS exercises_shared_name_key ON exercises(name) WHERE user_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS exercises_owner_name_key ON exercises(user_id, name) WHERE user_id IS NOT NULL;

-- Workout Splits
CREATE TABLE IF NOT EXISTS splits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  days_per_week INTEGER NOT NULL DEFAULT 4,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Split Days (e.g., "Push Day", "Pull Day")
CREATE TABLE IF NOT EXISTS split_days (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  split_id UUID NOT NULL REFERENCES splits(id) ON DELETE CASCADE,
  day_name TEXT NOT NULL,
  day_order INTEGER NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Split Exercises (exercises in each split day)
CREATE TABLE IF NOT EXISTS split_exercises (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  split_day_id UUID NOT NULL REFERENCES split_days(id) ON DELETE CASCADE,
  exercise_id UUID NOT NULL REFERENCES exercises(id) DEFERRABLE INITIALLY DEFERRED,
  target_sets INTEGER NOT NULL DEFAULT 3,
  target_reps_min INTEGER NOT NULL DEFAULT 8,
  target_reps_max INTEGER NOT NULL DEFAULT 12,
  exercise_order INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  -- exercises sharing a group id are performed as a superset
  superset_group_id UUID,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Workouts (individual training sessions)
CREATE TABLE IF NOT EXISTS workouts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  split_day_id UUID REFERENCES split_days(id) ON DELETE SET NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  notes TEXT,
  completed BOOLEAN DEFAULT false,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  -- WHOOP physiology attached to a lifting workout; whoop_session_id is added
  -- after activity_sessions below
  strain NUMERIC,
  avg_hr SMALLINT,
  max_hr SMALLINT,
  energy_kcal NUMERIC
);

-- Sets (individual sets within workouts)
CREATE TABLE IF NOT EXISTS sets (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workout_id UUID NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  exercise_id UUID NOT NULL REFERENCES exercises(id) DEFERRABLE INITIALLY DEFERRED,
  set_number INTEGER NOT NULL,
  weight DECIMAL(10,2),
  reps INTEGER,
  rpe DECIMAL(3,1),
  completed BOOLEAN DEFAULT false,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Activity Sessions (non-lifting calendar events)
CREATE TABLE IF NOT EXISTS activity_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL CHECK (
    activity_type IN (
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
      'other'
    )
  ),
  -- user's own name when activity_type = 'other' (e.g. "Yoga")
  custom_type TEXT CHECK (
    custom_type IS NULL
    OR (activity_type = 'other' AND char_length(btrim(custom_type)) BETWEEN 1 AND 40)
  ),
  title TEXT,
  date DATE NOT NULL,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'whoop', 'strava', 'gps')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- session-level aggregates rolled up from segments; null for manual entries
  strain NUMERIC,
  avg_hr SMALLINT,
  max_hr SMALLINT,
  energy_kcal NUMERIC,
  distance_m NUMERIC,
  -- import bookkeeping: created by grouping engine / edited by user / soft-deleted
  auto_grouped BOOLEAN NOT NULL DEFAULT FALSE,
  user_edited BOOLEAN NOT NULL DEFAULT FALSE,
  dismissed_at TIMESTAMPTZ,
  CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at)
);

-- The WHOOP record a workout's stats came from, so the attachment can be
-- undone. SET NULL: deleting the WHOOP activity must not delete the workout.
ALTER TABLE workouts ADD COLUMN IF NOT EXISTS whoop_session_id UUID
  REFERENCES activity_sessions(id) ON DELETE SET NULL;

-- Raw imported/recorded child records of activity_sessions (one row per WHOOP
-- workout record or GPS lap/sprint rep). UNIQUE (user_id, source, external_id)
-- makes re-imports idempotent.
CREATE TABLE IF NOT EXISTS activity_segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  session_id UUID REFERENCES activity_sessions(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'whoop', 'strava', 'gps')),
  external_id TEXT NOT NULL,
  sport TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  strain NUMERIC,
  avg_hr SMALLINT,
  max_hr SMALLINT,
  energy_kcal NUMERIC,
  distance_m NUMERIC,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ended_at >= started_at),
  UNIQUE (user_id, source, external_id)
);

-- WHOOP integration (see migration 20260710091000 for policy rationale):
-- whoop_connections = safe metadata (owner read-only), whoop_tokens = OAuth
-- tokens locked to the service role (zero policies + REVOKE)
CREATE TABLE IF NOT EXISTS whoop_connections (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  whoop_user_id TEXT,
  scopes TEXT,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_synced_at TIMESTAMPTZ,
  last_sync_status TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whoop_tokens (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Foods database (custom + USDA)
CREATE TABLE IF NOT EXISTS foods (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID DEFAULT auth.uid() REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  calories DECIMAL(10,1) NOT NULL,
  protein DECIMAL(10,1) NOT NULL,
  carbs DECIMAL(10,1) NOT NULL,
  fat DECIMAL(10,1) NOT NULL,
  serving_size DECIMAL(10,2) NOT NULL DEFAULT 1,
  serving_unit TEXT NOT NULL DEFAULT 'serving',
  source TEXT DEFAULT 'custom',
  fdc_id TEXT,
  external_source TEXT,
  external_id TEXT,
  -- a meal logged as one item keeps the model's description of the plate
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Day-scoped containers for unlimited meals and snacks
CREATE TABLE IF NOT EXISTS nutrition_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('meal', 'snack')),
  label TEXT CHECK (label IS NULL OR label IN ('breakfast', 'lunch', 'dinner')),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, user_id)
);

CREATE TABLE IF NOT EXISTS nutrition_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('cronometer')),
  file_name TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  imported_count INTEGER NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, source, file_hash)
);

-- Nutrition Logs
CREATE TABLE IF NOT EXISTS nutrition_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  logged_at TIMESTAMPTZ,
  -- Checked at commit: account deletion removes the food and the logs together.
  food_id UUID NOT NULL REFERENCES foods(id) DEFERRABLE INITIALLY DEFERRED,
  servings DECIMAL(10,2) NOT NULL DEFAULT 1,
  meal_type TEXT DEFAULT 'snack',
  group_id UUID,
  sort_order INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  import_batch_id UUID REFERENCES nutrition_import_batches(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT nutrition_logs_group_owner_fk
    FOREIGN KEY (group_id, user_id) REFERENCES nutrition_groups(id, user_id)
);

-- Macro Targets
CREATE TABLE IF NOT EXISTS macro_targets (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  calories INTEGER NOT NULL DEFAULT 2000,
  protein INTEGER NOT NULL DEFAULT 150,
  carbs INTEGER NOT NULL DEFAULT 200,
  fat INTEGER NOT NULL DEFAULT 65,
  -- 'manual' means the user typed it; the adaptive loop never overwrites those
  source TEXT NOT NULL DEFAULT 'manual'
    CONSTRAINT macro_targets_source_check CHECK (source IN ('manual', 'calculated', 'adaptive')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id)
);

-- Nutrition profile: the persisted inputs behind the macro targets, plus the
-- expenditure the adaptive layer learns from logged intake vs weight trend.
-- Current bodyweight is NOT here — body_weight_measurements is the source of
-- truth for that.
CREATE TABLE IF NOT EXISTS nutrition_profiles (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  sex TEXT NOT NULL CHECK (sex IN ('male', 'female')),
  birth_year SMALLINT NOT NULL CHECK (birth_year BETWEEN 1900 AND 2100),
  height_cm NUMERIC(5,1) NOT NULL CHECK (height_cm > 50 AND height_cm < 260),
  body_fat_pct NUMERIC(4,1)
    CHECK (body_fat_pct IS NULL OR (body_fat_pct >= 3 AND body_fat_pct <= 60)),
  activity TEXT NOT NULL CHECK (
    activity IN ('sedentary', 'lightly_active', 'moderately_active', 'very_active', 'extra_active')
  ),
  goal TEXT NOT NULL CHECK (goal IN ('cut', 'maintain', 'lean_bulk', 'bulk')),
  rate_pct_per_week NUMERIC(4,2) NOT NULL DEFAULT 0
    CHECK (rate_pct_per_week >= -2 AND rate_pct_per_week <= 2),
  unit_system TEXT NOT NULL DEFAULT 'imperial' CHECK (unit_system IN ('metric', 'imperial')),
  adaptive_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  phase_started_on DATE NOT NULL DEFAULT CURRENT_DATE,
  expenditure_kcal NUMERIC(7,1) CHECK (expenditure_kcal IS NULL OR expenditure_kcal > 0),
  expenditure_confidence TEXT
    CHECK (expenditure_confidence IS NULL OR expenditure_confidence IN ('predicted', 'learning', 'measured')),
  expenditure_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Calorie target changes: one row each time the adaptive loop moves the
-- target, with the reason, so the app can say what changed and why and Undo
-- can put the old target back (20261111190000_add_macro_target_changes.sql).
CREATE TABLE IF NOT EXISTS public.macro_target_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  old_calories INTEGER NOT NULL CHECK (old_calories BETWEEN 0 AND 20000),
  old_protein INTEGER NOT NULL CHECK (old_protein BETWEEN 0 AND 2000),
  old_carbs INTEGER NOT NULL CHECK (old_carbs BETWEEN 0 AND 3000),
  old_fat INTEGER NOT NULL CHECK (old_fat BETWEEN 0 AND 2000),
  new_calories INTEGER NOT NULL CHECK (new_calories BETWEEN 0 AND 20000),
  new_protein INTEGER NOT NULL CHECK (new_protein BETWEEN 0 AND 2000),
  new_carbs INTEGER NOT NULL CHECK (new_carbs BETWEEN 0 AND 3000),
  new_fat INTEGER NOT NULL CHECK (new_fat BETWEEN 0 AND 2000),
  expenditure_kcal INTEGER NOT NULL CHECK (expenditure_kcal BETWEEN 500 AND 10000),
  expenditure_confidence TEXT NOT NULL CHECK (expenditure_confidence IN ('learning', 'measured')),
  old_expenditure_kcal INTEGER CHECK (old_expenditure_kcal IS NULL OR old_expenditure_kcal BETWEEN 500 AND 10000),
  kg_per_week NUMERIC(6, 3) CHECK (kg_per_week IS NULL OR kg_per_week BETWEEN -10 AND 10),
  goal_kg_per_week NUMERIC(6, 3) CHECK (goal_kg_per_week IS NULL OR goal_kg_per_week BETWEEN -10 AND 10),
  mean_intake_kcal INTEGER CHECK (mean_intake_kcal IS NULL OR mean_intake_kcal BETWEEN 0 AND 20000),
  logged_days SMALLINT NOT NULL CHECK (logged_days BETWEEN 0 AND 366),
  weigh_in_days SMALLINT NOT NULL CHECK (weigh_in_days BETWEEN 0 AND 366),
  undone_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS macro_target_changes_user_changed_idx
  ON public.macro_target_changes(user_id, changed_at DESC);

-- Volume Landmarks (Beardsley-based)
CREATE TABLE IF NOT EXISTS volume_landmarks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  muscle_group TEXT NOT NULL,
  mv INTEGER DEFAULT 0,
  mev INTEGER DEFAULT 2,
  mav_low INTEGER DEFAULT 6,
  mav_high INTEGER DEFAULT 12,
  mrv INTEGER DEFAULT 15,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, muscle_group)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_splits_user_id ON splits(user_id);
CREATE INDEX IF NOT EXISTS idx_split_days_split_id ON split_days(split_id);
CREATE INDEX IF NOT EXISTS idx_split_exercises_day_id ON split_exercises(split_day_id);
CREATE INDEX IF NOT EXISTS idx_split_exercises_superset_group_id ON split_exercises(superset_group_id);
CREATE INDEX IF NOT EXISTS idx_workouts_user_id ON workouts(user_id);
CREATE INDEX IF NOT EXISTS idx_workouts_date ON workouts(date);
CREATE INDEX IF NOT EXISTS idx_workouts_user_date ON workouts(user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_workouts_user_open_created_at ON workouts(user_id, created_at DESC) WHERE NOT completed;
CREATE INDEX IF NOT EXISTS idx_workouts_whoop_session ON workouts(whoop_session_id) WHERE whoop_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sets_workout_id ON sets(workout_id);
CREATE INDEX IF NOT EXISTS idx_sets_exercise_id ON sets(exercise_id);
CREATE INDEX IF NOT EXISTS idx_sets_workout_exercise_completed ON sets(workout_id, exercise_id) WHERE completed;
CREATE INDEX IF NOT EXISTS idx_body_weight_measurements_user_time ON body_weight_measurements(user_id, measured_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_sessions_user_date ON activity_sessions(user_id, date);
CREATE INDEX IF NOT EXISTS idx_activity_sessions_user_started_at ON activity_sessions(user_id, started_at);
CREATE INDEX IF NOT EXISTS idx_activity_segments_user_started_at ON activity_segments(user_id, started_at);
CREATE INDEX IF NOT EXISTS idx_activity_segments_session ON activity_segments(session_id);
CREATE INDEX IF NOT EXISTS idx_nutrition_logs_user_date ON nutrition_logs(user_id, date);
CREATE INDEX IF NOT EXISTS idx_nutrition_logs_user_logged_at ON nutrition_logs(user_id, logged_at);
CREATE INDEX IF NOT EXISTS idx_nutrition_groups_user_date ON nutrition_groups(user_id, date, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nutrition_groups_named_label ON nutrition_groups(user_id, date, label) WHERE label IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_nutrition_logs_group ON nutrition_logs(group_id, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nutrition_logs_external_identity ON nutrition_logs(user_id, source, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_foods_external_identity ON foods(user_id, external_source, external_id) WHERE user_id IS NOT NULL AND external_source IS NOT NULL AND external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_foods_user_id ON foods(user_id);
CREATE INDEX IF NOT EXISTS idx_foods_user_created_at ON foods(user_id, created_at DESC);

-- Plan Schedules (training start-date & weekday mapping, synced across devices)
CREATE TABLE IF NOT EXISTS plan_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  split_id UUID NOT NULL REFERENCES splits(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  mode TEXT NOT NULL DEFAULT 'fixed' CHECK (mode IN ('fixed','flex')),
  weekdays INTEGER[] NOT NULL DEFAULT '{}',
  anchor_day INTEGER CHECK (anchor_day IS NULL OR anchor_day BETWEEN 0 AND 6),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, split_id)
);

-- Flexible programming: the user's workout mode, the ad-hoc plan for a
-- flexible workout, and reusable flexible day templates
CREATE TABLE IF NOT EXISTS program_preferences (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  workout_mode TEXT NOT NULL DEFAULT 'split' CHECK (workout_mode IN ('split', 'flexible')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workout_day_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workout_id UUID NOT NULL UNIQUE REFERENCES workouts(id) ON DELETE CASCADE,
  day_label TEXT NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS flex_day_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, label)
);

CREATE INDEX IF NOT EXISTS idx_flex_day_templates_user_id ON flex_day_templates(user_id);

-- Per-movement rest timer preferences (last-used is MAX(updated_at))
CREATE TABLE IF NOT EXISTS exercise_rest_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  exercise_id UUID NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  rest_seconds INTEGER NOT NULL CHECK (rest_seconds BETWEEN 5 AND 3600),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, exercise_id)
);

-- RLS Policies
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE split_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE split_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE body_weight_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE whoop_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE whoop_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON whoop_tokens FROM anon, authenticated;
ALTER TABLE foods ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE macro_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE volume_landmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE program_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_day_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE flex_day_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercise_rest_preferences ENABLE ROW LEVEL SECURITY;

-- Profiles policies
CREATE POLICY "Users can view own profile" ON profiles FOR SELECT USING ((SELECT auth.uid()) = id);
CREATE POLICY "Users can update own profile" ON profiles FOR UPDATE USING ((SELECT auth.uid()) = id);
CREATE POLICY "Users can insert own profile" ON profiles FOR INSERT WITH CHECK ((SELECT auth.uid()) = id);

-- Exercises policies
-- Shared rows and your own; you add and change only your own (no client delete: hide with retired_at).
CREATE POLICY "Users can view shared and own exercises" ON exercises FOR SELECT TO authenticated USING (user_id IS NULL OR user_id = (SELECT auth.uid()));
CREATE POLICY "Users can insert own exercises" ON exercises FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can update own exercises" ON exercises FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND btrim(name) <> '');
REVOKE UPDATE ON exercises FROM anon, authenticated;
GRANT UPDATE (name, muscle_group, muscle_group_secondary, equipment, retired_at) ON exercises TO authenticated;

-- Splits policies
CREATE POLICY "Users can view own splits" ON splits FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own splits" ON splits FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own splits" ON splits FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own splits" ON splits FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Split days policies
CREATE POLICY "Users can view own split days" ON split_days FOR SELECT USING (
  EXISTS (SELECT 1 FROM splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can insert own split days" ON split_days FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can update own split days" ON split_days FOR UPDATE USING (
  EXISTS (SELECT 1 FROM splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can delete own split days" ON split_days FOR DELETE USING (
  EXISTS (SELECT 1 FROM splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);

-- Split exercises policies
CREATE POLICY "Users can view own split exercises" ON split_exercises FOR SELECT USING (
  EXISTS (SELECT 1 FROM split_days JOIN splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can insert own split exercises" ON split_exercises FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM split_days JOIN splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can update own split exercises" ON split_exercises FOR UPDATE USING (
  EXISTS (SELECT 1 FROM split_days JOIN splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can delete own split exercises" ON split_exercises FOR DELETE USING (
  EXISTS (SELECT 1 FROM split_days JOIN splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);

-- Workouts policies
CREATE POLICY "Users can view own workouts" ON workouts FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own workouts" ON workouts FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own workouts" ON workouts FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own workouts" ON workouts FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Sets policies
CREATE POLICY "Users can view own sets" ON sets FOR SELECT USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can insert own sets" ON sets FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can update own sets" ON sets FOR UPDATE USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can delete own sets" ON sets FOR DELETE USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);

-- Body weight policies
CREATE POLICY "Users can view own body weight" ON body_weight_measurements FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own body weight" ON body_weight_measurements FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own body weight" ON body_weight_measurements FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own body weight" ON body_weight_measurements FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Activity sessions policies
CREATE POLICY "Users can view own activity sessions" ON activity_sessions FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own activity sessions" ON activity_sessions FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own activity sessions" ON activity_sessions FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own activity sessions" ON activity_sessions FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Activity segments policies
CREATE POLICY "Users can view own activity segments" ON activity_segments FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own activity segments" ON activity_segments FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own activity segments" ON activity_segments FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own activity segments" ON activity_segments FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- WHOOP connection policies: owner may read status; only service role writes.
-- whoop_tokens intentionally has NO policies.
CREATE POLICY "Users can view own whoop connection" ON whoop_connections FOR SELECT USING ((SELECT auth.uid()) = user_id);
-- Foods policies
-- user_id NULL: a shared food (such as a USDA one), for signed-in accounts only
-- Existing shared rows (user_id NULL) stay readable for old logs; nobody adds new ones.
CREATE POLICY "Users can view own foods" ON foods FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()) OR user_id IS NULL);
CREATE POLICY "Users can insert own foods" ON foods FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can update own foods" ON foods FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own foods" ON foods FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Nutrition logs policies
CREATE POLICY "Users can view own nutrition logs" ON nutrition_logs FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own nutrition logs" ON nutrition_logs FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own nutrition logs" ON nutrition_logs FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own nutrition logs" ON nutrition_logs FOR DELETE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can view own nutrition groups" ON nutrition_groups FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own nutrition groups" ON nutrition_groups FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own nutrition groups" ON nutrition_groups FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own nutrition groups" ON nutrition_groups FOR DELETE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can view own nutrition imports" ON nutrition_import_batches FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own nutrition imports" ON nutrition_import_batches FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own nutrition imports" ON nutrition_import_batches FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own nutrition imports" ON nutrition_import_batches FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Macro targets policies
CREATE POLICY "Users can view own macro targets" ON macro_targets FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own macro targets" ON macro_targets FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own macro targets" ON macro_targets FOR UPDATE USING ((SELECT auth.uid()) = user_id);

-- Nutrition profile policies
CREATE POLICY "Users can view own nutrition profile" ON nutrition_profiles FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own nutrition profile" ON nutrition_profiles FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own nutrition profile" ON nutrition_profiles FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own nutrition profile" ON nutrition_profiles FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Macro target changes: own rows only, nothing signed out; a client can change only undone_at (Undo)
ALTER TABLE public.macro_target_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.macro_target_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.macro_target_changes TO authenticated;
GRANT UPDATE (undone_at) ON public.macro_target_changes TO authenticated;
GRANT ALL ON public.macro_target_changes TO service_role;
CREATE POLICY "Users can view own macro target changes" ON public.macro_target_changes
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can insert own macro target changes" ON public.macro_target_changes
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can update own macro target changes" ON public.macro_target_changes
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Volume landmarks policies
CREATE POLICY "Users can view own volume landmarks" ON volume_landmarks FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own volume landmarks" ON volume_landmarks FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own volume landmarks" ON volume_landmarks FOR UPDATE USING ((SELECT auth.uid()) = user_id);

-- Plan schedules policies
CREATE POLICY "Users can view own plan schedules" ON plan_schedules FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own plan schedules" ON plan_schedules FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own plan schedules" ON plan_schedules FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own plan schedules" ON plan_schedules FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Program preferences policies
CREATE POLICY "Users can view own program preferences" ON program_preferences FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own program preferences" ON program_preferences FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own program preferences" ON program_preferences FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own program preferences" ON program_preferences FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Workout day plans policies (owned through the workout)
CREATE POLICY "Users can view own workout day plans" ON workout_day_plans FOR SELECT USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can insert own workout day plans" ON workout_day_plans FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can update own workout day plans" ON workout_day_plans FOR UPDATE USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
CREATE POLICY "Users can delete own workout day plans" ON workout_day_plans FOR DELETE USING (
  EXISTS (SELECT 1 FROM workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);

-- Flex day templates policies
CREATE POLICY "Users can view own flex day templates" ON flex_day_templates FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own flex day templates" ON flex_day_templates FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own flex day templates" ON flex_day_templates FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own flex day templates" ON flex_day_templates FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Rest preferences policies
CREATE POLICY "Users can view own rest preferences" ON exercise_rest_preferences FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert own rest preferences" ON exercise_rest_preferences FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update own rest preferences" ON exercise_rest_preferences FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete own rest preferences" ON exercise_rest_preferences FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Agent actions audit log (20261123180000): before/after snapshots for 1-tap Undo
CREATE TABLE IF NOT EXISTS public.agent_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  client_id TEXT CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  agent_name TEXT CHECK (agent_name IS NULL OR char_length(agent_name) <= 120),
  tool_name TEXT NOT NULL CHECK (tool_name IN ('log_food', 'update_food_log', 'delete_food_log', 'log_body_weight', 'create_food', 'update_food')),
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 300),
  undo_payload JSONB NOT NULL CHECK (octet_length(undo_payload::TEXT) <= 65536),
  undone_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS agent_actions_user_created_idx
  ON public.agent_actions(user_id, created_at DESC);

ALTER TABLE public.agent_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_actions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.agent_actions TO authenticated;
GRANT UPDATE (undone_at) ON public.agent_actions TO authenticated;
GRANT ALL ON public.agent_actions TO service_role;

CREATE POLICY "Users can view own agent actions" ON public.agent_actions
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can insert own agent actions" ON public.agent_actions
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can update own agent actions" ON public.agent_actions
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- ─── Private beta (20261109120000) ───────────────────────────────────────
-- Server-side switches (20261111120000): one row the SQL editor changes at once.

CREATE TABLE IF NOT EXISTS public.app_config (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  -- 'open': anyone with a confirmed email. 'invite_only': only beta_invites.
  signup_mode TEXT NOT NULL DEFAULT 'open' CHECK (signup_mode IN ('open', 'invite_only')),
  -- Off: every paid AI call is refused at once; replays of saved results still work.
  ai_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  -- All accounts together, per UTC day.
  ai_daily_budget_usd NUMERIC(8, 2) NOT NULL DEFAULT 5 CHECK (ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 500),
  -- Each account per UTC day, unless approved_users.ai_daily_limit says otherwise.
  ai_daily_requests_per_user INTEGER NOT NULL DEFAULT 8 CHECK (ai_daily_requests_per_user BETWEEN 0 AND 40),
  -- The most of the budget one account may hold, unless approved_users.ai_daily_budget_usd
  -- says otherwise, and all accounts under 7 days old together (20261228090000).
  ai_daily_budget_per_user_usd NUMERIC(8, 2) NOT NULL DEFAULT 1.25 CHECK (ai_daily_budget_per_user_usd >= 0 AND ai_daily_budget_per_user_usd <= 500),
  ai_new_accounts_budget_percent INTEGER NOT NULL DEFAULT 50 CHECK (ai_new_accounts_budget_percent BETWEEN 0 AND 100),
  -- Food search, details and barcode lookups, per account.
  lookups_per_minute INTEGER NOT NULL DEFAULT 30 CHECK (lookups_per_minute BETWEEN 1 AND 600),
  lookups_per_day INTEGER NOT NULL DEFAULT 600 CHECK (lookups_per_day BETWEEN 1 AND 100000),
  -- Open Food Facts allows 15 product lookups a minute per address, and every
  -- account's lookups leave from the same functions.
  open_food_facts_per_minute INTEGER NOT NULL DEFAULT 12 CHECK (open_food_facts_per_minute BETWEEN 1 AND 100),
  -- Builds older than this should ask to be updated (the app reads it; piece 3).
  min_app_version TEXT CHECK (min_app_version IS NULL OR min_app_version ~ '^[0-9]+(\.[0-9]+){0,2}$'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.app_config (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.app_config TO service_role;

-- What the app may know before and after sign-in. Nothing else in app_config is exposed.
CREATE OR REPLACE FUNCTION public.app_public_config()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'signup_mode', c.signup_mode,
    'ai_enabled', c.ai_enabled,
    'min_app_version', c.min_app_version
  )
  FROM public.app_config c
  WHERE c.id;
$$;

REVOKE ALL ON FUNCTION public.app_public_config() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_public_config() TO anon, authenticated, service_role;

-- Only accounts in approved_users may read or write app data (a RESTRICTIVE
-- policy on every table below). Sign-up follows app_config.signup_mode: open
-- (every new account approved) or invite-only (emails in beta_invites).
-- 20261109120000 approved every account that existed when it ran.

CREATE TABLE IF NOT EXISTS public.approved_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  note TEXT,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- NULL: app_config.ai_daily_requests_per_user. Existing accounts got 24.
  ai_daily_limit INTEGER CHECK (ai_daily_limit IS NULL OR ai_daily_limit BETWEEN 0 AND 40),
  -- NULL: app_config.ai_daily_budget_per_user_usd.
  ai_daily_budget_usd NUMERIC(8, 2) CHECK (ai_daily_budget_usd IS NULL OR (ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 500)),
  -- WHOOP and the Mac food worker (accounts from before public sign-up).
  early_access BOOLEAN NOT NULL DEFAULT FALSE
);

-- Only the SQL editor and the service role (Edge Functions) touch this table.
-- The app asks through my_beta_access() below.
ALTER TABLE public.approved_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.approved_users FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.approved_users TO service_role;

-- Whether the caller (auth.uid()) is approved. Used by every app table's policy.
CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.approved_users WHERE user_id = auth.uid());
$$;

REVOKE ALL ON FUNCTION public.is_approved_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_approved_user() TO anon, authenticated, service_role;

-- The app's question: which account is asking, and is it approved? Returning
-- the id lets the app ignore an answer given for a request that went out
-- without its sign-in (user_id null), so a signed-in approved person is never
-- shown the "not on the list" screen by mistake.
CREATE OR REPLACE FUNCTION public.my_beta_access()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'user_id', auth.uid(),
    'approved', a.user_id IS NOT NULL,
    'early_access', coalesce(a.early_access, FALSE),
    'ai_daily_limit', CASE WHEN a.user_id IS NULL THEN 0
                           ELSE coalesce(a.ai_daily_limit, (SELECT c.ai_daily_requests_per_user FROM public.app_config c WHERE c.id), 0) END
  )
  FROM (SELECT 1) AS one
  LEFT JOIN public.approved_users a ON a.user_id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.my_beta_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_beta_access() TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.beta_invites (
  email TEXT PRIMARY KEY CHECK (email = lower(btrim(email)) AND email <> ''),
  note TEXT,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at TIMESTAMPTZ
);

ALTER TABLE public.beta_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.beta_invites TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_beta_invite()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT := lower(btrim(coalesce(NEW.email, '')));
  v_mode TEXT;
BEGIN
  -- Supabase Auth reports any of these to the app as "Database error saving new user".
  IF v_email = '' THEN
    RAISE EXCEPTION 'hyPer sign-up needs an email address' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_emails WHERE email = v_email) THEN
    RAISE EXCEPTION 'hyPer sign-up is not available for this email' USING ERRCODE = 'P0001';
  END IF;
  -- A missing config row counts as invite-only: fail closed.
  SELECT signup_mode INTO v_mode FROM public.app_config WHERE id;
  IF coalesce(v_mode, 'invite_only') <> 'open'
     AND NOT EXISTS (SELECT 1 FROM public.beta_invites WHERE email = v_email) THEN
    RAISE EXCEPTION 'hyPer is invite-only: this email is not invited' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_invited_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT := lower(btrim(coalesce(NEW.email, '')));
  v_invited BOOLEAN;
BEGIN
  UPDATE public.beta_invites SET used_at = now()
  WHERE email = v_email AND used_at IS NULL;
  v_invited := EXISTS (SELECT 1 FROM public.beta_invites WHERE email = v_email);

  INSERT INTO public.approved_users (user_id, email, note)
  VALUES (NEW.id, v_email, CASE WHEN v_invited THEN 'joined from invite' ELSE 'open sign-up' END)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_beta_invite() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_invited_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_beta_invite ON auth.users;
CREATE TRIGGER enforce_beta_invite
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_beta_invite();

DROP TRIGGER IF EXISTS approve_invited_user ON auth.users;
CREATE TRIGGER approve_invited_user
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.approve_invited_user();

-- Every app table: approved accounts only, ANDed with the policies above.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'activity_segments', 'activity_sessions', 'agent_actions', 'body_weight_measurements',
    'exercise_rest_preferences', 'exercises', 'flex_day_templates', 'foods',
    'macro_target_changes', 'macro_targets', 'nutrition_groups', 'nutrition_import_batches',
    'nutrition_logs', 'nutrition_profiles', 'plan_schedules', 'profiles',
    'program_preferences', 'sets', 'split_days', 'split_exercises', 'splits',
    'volume_landmarks', 'whoop_connections', 'whoop_tokens',
    'workout_day_plans', 'workouts'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Private beta: approved users only" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "Private beta: approved users only" ON public.%I '
      'AS RESTRICTIVE FOR ALL TO PUBLIC '
      'USING ((SELECT public.is_approved_user())) '
      'WITH CHECK ((SELECT public.is_approved_user()))',
      t
    );
  END LOOP;
END
$$;


CREATE TABLE IF NOT EXISTS public.blocked_emails (
  email TEXT PRIMARY KEY CHECK (email = lower(btrim(email)) AND email <> ''),
  note TEXT,
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.blocked_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blocked_emails FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blocked_emails TO service_role;

-- Only your own private exercises and foods can be referenced.
CREATE OR REPLACE FUNCTION public.guard_private_exercise_reference()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.exercises e
    WHERE e.id = NEW.exercise_id AND e.user_id IS NOT NULL AND e.user_id <> auth.uid()
  ) THEN
    RAISE EXCEPTION 'Exercise not found' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_private_food_reference()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.foods f
    WHERE f.id = NEW.food_id AND f.user_id IS NOT NULL AND f.user_id <> auth.uid()
  ) THEN
    RAISE EXCEPTION 'Food not found' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_private_exercise_reference() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_private_food_reference() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['sets', 'split_exercises', 'exercise_rest_preferences'] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS guard_private_exercise_reference ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER guard_private_exercise_reference BEFORE INSERT OR UPDATE OF exercise_id ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.guard_private_exercise_reference()', t);
  END LOOP;
END
$$;

DROP TRIGGER IF EXISTS guard_private_food_reference ON public.nutrition_logs;
CREATE TRIGGER guard_private_food_reference
  BEFORE INSERT OR UPDATE OF food_id ON public.nutrition_logs
  FOR EACH ROW EXECUTE FUNCTION public.guard_private_food_reference();

-- AI: daily dollar budget across everyone, per-account limit, off-switch.
-- One row per UTC day: what has been reserved or spent, in millionths of a dollar.
CREATE TABLE IF NOT EXISTS public.ai_spend_daily (
  usage_date DATE PRIMARY KEY,
  committed_micros BIGINT NOT NULL DEFAULT 0 CHECK (committed_micros >= 0),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A missing cost keeps its full reservation until a known amount arrives.
CREATE TABLE IF NOT EXISTS public.ai_spend_claims (
  claim_key TEXT PRIMARY KEY CHECK (char_length(claim_key) BETWEEN 1 AND 300),
  usage_date DATE NOT NULL REFERENCES public.ai_spend_daily(usage_date),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  feature TEXT NOT NULL CHECK (char_length(feature) BETWEEN 1 AND 40),
  reserved_micros BIGINT NOT NULL CHECK (reserved_micros > 0),
  cost_micros BIGINT CHECK (cost_micros IS NULL OR cost_micros >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ai_spend_claims_user_id_idx ON public.ai_spend_claims(user_id);
CREATE INDEX IF NOT EXISTS ai_spend_claims_usage_date_idx ON public.ai_spend_claims(usage_date);

ALTER TABLE public.ai_spend_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_spend_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_spend_daily FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ai_spend_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_spend_daily, public.ai_spend_claims TO service_role;

-- Whether an account may use AI and how many requests a day it gets.
CREATE OR REPLACE FUNCTION public.ai_access(p_user_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'approved', a.user_id IS NOT NULL,
    'daily_limit', CASE WHEN a.user_id IS NULL THEN 0
                        ELSE coalesce(a.ai_daily_limit, c.ai_daily_requests_per_user, 0) END
  )
  FROM (SELECT 1) AS one
  LEFT JOIN public.approved_users a ON a.user_id = p_user_id
  LEFT JOIN public.app_config c ON c.id;
$$;

-- Only this attempt may cancel a reservation whose reply never arrived.
-- An estimate can be corrected once. A confirmed charge cannot be replayed.
ALTER TABLE public.ai_spend_claims
  ADD COLUMN IF NOT EXISTS reservation_id UUID,
  ADD COLUMN IF NOT EXISTS provisional BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS ai_unsettled_idx ON public.ai_spend_claims(created_at)
  WHERE cost_micros IS NULL;

CREATE OR REPLACE FUNCTION public.apply_ai_cost(p_claim_key TEXT, p_cost_micros BIGINT, p_estimate BOOLEAN)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_date DATE;
  v_previous BIGINT;
BEGIN
  IF p_cost_micros IS NULL OR p_cost_micros < 0 OR p_estimate IS NULL THEN RETURN FALSE; END IF;
  SELECT usage_date INTO v_date FROM public.ai_spend_claims WHERE claim_key = p_claim_key;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  PERFORM 1 FROM public.ai_spend_daily WHERE usage_date = v_date FOR UPDATE;
  SELECT coalesce(cost_micros, reserved_micros) INTO v_previous FROM public.ai_spend_claims
    WHERE claim_key = p_claim_key AND (cost_micros IS NULL OR (provisional AND NOT p_estimate)) FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  UPDATE public.ai_spend_claims SET cost_micros = p_cost_micros, provisional = p_estimate, settled_at = now()
    WHERE claim_key = p_claim_key;
  UPDATE public.ai_spend_daily SET committed_micros = committed_micros - v_previous + p_cost_micros, updated_at = now()
    WHERE usage_date = v_date;
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION public.settle_ai_spend(p_claim_key TEXT, p_cost_micros BIGINT)
RETURNS BOOLEAN LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.apply_ai_cost(p_claim_key, p_cost_micros, FALSE);
$$;

-- Recover exactly the same components as recordedCostUsd, including any
-- searches. Missing/malformed usage is unknown, never a zero charge.
CREATE OR REPLACE FUNCTION public.ai_saved_cost(p_result JSONB)
RETURNS BIGINT LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  u JSONB := p_result #> '{body,usage}';
  tokens JSONB := coalesce(nullif(u->'estimatedTokenUsd','null'::jsonb), u->'maxTokenUsd');
  web JSONB := CASE WHEN u ? 'webResearch' THEN u #> '{webResearch,estimatedUsd}' ELSE '0'::jsonb END;
BEGIN
  IF jsonb_typeof(tokens) IS DISTINCT FROM 'number' OR jsonb_typeof(web) IS DISTINCT FROM 'number'
     OR tokens::numeric < 0 OR web::numeric < 0 THEN RETURN NULL; END IF;
  RETURN ceil((tokens::numeric + web::numeric) * 1000000)::bigint;
EXCEPTION WHEN numeric_value_out_of_range THEN RETURN NULL;
END $$;

-- This second, independent path also works when the result arrives after
-- cleanup, or the service lost its reply to the cost update.
CREATE OR REPLACE FUNCTION public.settle_saved_analysis()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.apply_ai_cost(NEW.path, public.ai_saved_cost(NEW.value),
    jsonb_typeof(NEW.value #> '{body,usage,estimatedTokenUsd}') IS DISTINCT FROM 'number'
    OR coalesce(NEW.value #> '{body,usage,webResearch,reportedCredits}' = 'null'::jsonb, false));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS settle_saved_analysis ON public.food_analysis_ledger;
CREATE TRIGGER settle_saved_analysis AFTER INSERT ON public.food_analysis_ledger
  FOR EACH ROW WHEN (NEW.path LIKE 'food-v1/%/results/%') EXECUTE FUNCTION public.settle_saved_analysis();

-- Include earlier UTC days. Lock days in order before taking today's lock.
-- No saved cost yet means keeping the entire hold, correctable on a late reply.
CREATE OR REPLACE FUNCTION public.release_stale_ai_spend(p_usage_date DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT a.claim_key, a.reserved_micros, public.ai_saved_cost(l.value) AS saved,
           jsonb_typeof(l.value #> '{body,usage,estimatedTokenUsd}') IS DISTINCT FROM 'number'
           OR coalesce(l.value #> '{body,usage,webResearch,reportedCredits}' = 'null'::jsonb, false) AS estimate
    FROM public.ai_spend_claims a LEFT JOIN public.food_analysis_ledger l ON l.path = a.claim_key
    WHERE a.cost_micros IS NULL AND a.usage_date <= p_usage_date AND a.created_at < now() - interval '15 minutes'
    ORDER BY a.usage_date, a.claim_key
  LOOP
    PERFORM public.apply_ai_cost(c.claim_key, coalesce(c.saved, c.reserved_micros), c.saved IS NULL OR c.estimate);
  END LOOP;
END $$;

-- What is left of the day, in millionths of a dollar: for everyone, for this
-- account, and for all new accounts together (NULL when this account is not new).
CREATE OR REPLACE FUNCTION public.ai_spend_left(p_usage_date DATE, p_user_id UUID)
RETURNS TABLE (everyone BIGINT, account BIGINT, new_accounts BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH config AS (
    SELECT (least(ai_daily_budget_usd, 5) * 1000000)::BIGINT AS budget,
           (ai_daily_budget_per_user_usd * 1000000)::BIGINT AS share,
           ai_new_accounts_budget_percent AS new_percent
    FROM public.app_config WHERE id
  ), established AS (
    SELECT user_id FROM public.approved_users WHERE approved_at <= now() - interval '7 days'
  ), spent AS (
    SELECT c.user_id, coalesce(c.cost_micros, c.reserved_micros) AS micros
    FROM public.ai_spend_claims c WHERE c.usage_date = p_usage_date
  )
  SELECT
    config.budget - coalesce((SELECT committed_micros FROM public.ai_spend_daily WHERE usage_date = p_usage_date), 0),
    coalesce((SELECT (ai_daily_budget_usd * 1000000)::BIGINT FROM public.approved_users WHERE user_id = p_user_id), config.share)
      - coalesce((SELECT sum(micros) FROM spent WHERE user_id = p_user_id), 0)::BIGINT,
    CASE WHEN NOT EXISTS (SELECT 1 FROM established WHERE user_id = p_user_id) THEN
      config.budget * config.new_percent / 100
        - coalesce((SELECT sum(s.micros) FROM spent s
                    WHERE NOT EXISTS (SELECT 1 FROM established e WHERE e.user_id = s.user_id)), 0)::BIGINT
    END
  FROM config;
$$;

-- The same answer as before, plus what this account may still use. Replaces the
-- one-argument version; a call without an account still works.
DROP FUNCTION IF EXISTS public.ai_budget_status(DATE);
CREATE OR REPLACE FUNCTION public.ai_budget_status(p_usage_date DATE, p_user_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Here too: a day that looks full is refused before anything is claimed.
  PERFORM public.release_stale_ai_spend(p_usage_date);
  RETURN (
    SELECT jsonb_build_object(
      'enabled', coalesce(c.ai_enabled, FALSE),
      'budget_micros', least(coalesce((c.ai_daily_budget_usd * 1000000)::BIGINT, 0), 5000000),
      'committed_micros', coalesce(d.committed_micros, 0),
      'account_left_micros', coalesce(l.account, 0),
      'new_accounts_left_micros', l.new_accounts
    )
    FROM (SELECT 1) AS one
    LEFT JOIN public.app_config c ON c.id
    LEFT JOIN public.ai_spend_daily d ON d.usage_date = p_usage_date
    LEFT JOIN public.ai_spend_left(p_usage_date, p_user_id) l ON TRUE
  );
END;
$$;

-- As before, and refuses an account past its own share ('account_exhausted') or
-- a new account once all new accounts are past theirs ('new_accounts_exhausted').
-- The day row's lock covers those totals too, so concurrent claims cannot pass them.
CREATE OR REPLACE FUNCTION public.claim_ai_spend(
  p_claim_key TEXT,
  p_user_id UUID,
  p_feature TEXT,
  p_usage_date DATE,
  p_reserve_micros BIGINT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_enabled BOOLEAN;
  v_left RECORD;
BEGIN
  IF p_claim_key IS NULL OR p_feature IS NULL OR p_usage_date IS NULL
     OR p_reserve_micros IS NULL OR p_reserve_micros <= 0 THEN
    RETURN 'disabled';
  END IF;

  SELECT ai_enabled INTO v_enabled FROM public.app_config WHERE id;
  IF NOT coalesce(v_enabled, FALSE) THEN
    RETURN 'disabled';
  END IF;

  PERFORM public.release_stale_ai_spend(p_usage_date);
  INSERT INTO public.ai_spend_daily (usage_date) VALUES (p_usage_date)
  ON CONFLICT (usage_date) DO NOTHING;
  PERFORM 1 FROM public.ai_spend_daily WHERE usage_date = p_usage_date FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.ai_spend_claims WHERE claim_key = p_claim_key) THEN
    RETURN 'duplicate';
  END IF;
  SELECT * INTO v_left FROM public.ai_spend_left(p_usage_date, p_user_id);
  IF NOT FOUND THEN RETURN 'disabled'; END IF;
  IF p_reserve_micros > v_left.everyone THEN
    RETURN 'exhausted';
  ELSIF p_reserve_micros > v_left.account THEN
    RETURN 'account_exhausted';
  ELSIF p_reserve_micros > v_left.new_accounts THEN
    RETURN 'new_accounts_exhausted';
  END IF;

  INSERT INTO public.ai_spend_claims (claim_key, usage_date, user_id, feature, reserved_micros)
  VALUES (p_claim_key, p_usage_date, p_user_id, p_feature, p_reserve_micros);
  UPDATE public.ai_spend_daily
  SET committed_micros = committed_micros + p_reserve_micros,
      requests = requests + 1,
      updated_at = now()
  WHERE usage_date = p_usage_date;
  RETURN 'claimed';
END;
$$;

-- A slot collision rolls the money back too. Callers can try the next slot,
-- skipping any read-only legacy slots. A budget refusal creates no replay.
CREATE OR REPLACE FUNCTION public.claim_food_analysis(
  p_user_id UUID, p_feature TEXT, p_usage_date DATE, p_reserve_micros BIGINT,
  p_request_id TEXT, p_version TEXT, p_slot INTEGER, p_ticket UUID
) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  base TEXT := 'food-v1/' || p_user_id || '/' || to_char(p_usage_date, 'YYYY-MM-DD') || '/';
  result_path TEXT := base || 'results/' || p_request_id || '.json';
  claim_path TEXT := base || 'claims/' || p_request_id || '.json';
  slot_path TEXT := base || 'slots/' || p_slot || '.json';
  claim JSONB := jsonb_build_object('requestId', p_request_id, 'createdAt', now(), 'analysisVersion', p_version);
  outcome TEXT;
  minimum BIGINT := CASE p_feature WHEN 'food-analysis' THEN 400000 WHEN 'interpret-serving' THEN 70000 WHEN 'suggest-targets' THEN 100000 END;
BEGIN
  IF p_ticket IS NULL OR p_request_id IS NULL OR p_request_id !~ '^[0-9a-f]{64}$'
    OR minimum IS NULL OR p_reserve_micros IS NULL OR p_reserve_micros < minimum OR p_slot IS NULL
    OR p_slot < 0 OR p_slot >= coalesce((public.ai_access(p_user_id)->>'daily_limit')::int, 0)
  THEN RETURN 'disabled'; END IF;
  outcome := public.claim_ai_spend(result_path, p_user_id, p_feature, p_usage_date, p_reserve_micros);
  IF outcome <> 'claimed' THEN RETURN outcome; END IF;
  IF EXISTS (SELECT 1 FROM public.food_analysis_ledger WHERE path IN (claim_path, result_path)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0D01';
  END IF;
  INSERT INTO public.food_analysis_ledger(path,user_id,value) VALUES (slot_path,p_user_id,claim)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0S01'; END IF;
  INSERT INTO public.food_analysis_ledger(path,user_id,value) VALUES (claim_path,p_user_id,claim)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0D01'; END IF;
  UPDATE public.ai_spend_claims SET reservation_id = p_ticket WHERE claim_key = result_path;
  RETURN 'claimed';
EXCEPTION
  WHEN SQLSTATE 'P0S01' THEN RETURN 'slot_taken';
  WHEN SQLSTATE 'P0D01' THEN RETURN 'duplicate';
END $$;

-- No paid work was dispatched by the caller. A concurrent duplicate has a
-- different ticket, so losing its reply cannot free the winner's money.
CREATE OR REPLACE FUNCTION public.cancel_food_analysis(p_key TEXT, p_ticket UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  day DATE;
  held BIGINT;
  base TEXT := split_part(p_key, '/results/', 1);
  request_id TEXT := split_part(split_part(p_key, '/results/', 2), '.', 1);
BEGIN
  SELECT usage_date INTO day FROM public.ai_spend_claims WHERE claim_key = p_key AND reservation_id = p_ticket;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  PERFORM 1 FROM public.ai_spend_daily WHERE usage_date = day FOR UPDATE;
  DELETE FROM public.ai_spend_claims WHERE claim_key = p_key AND reservation_id = p_ticket AND cost_micros IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.food_analysis_ledger WHERE path = p_key)
    RETURNING reserved_micros INTO held;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  DELETE FROM public.food_analysis_ledger WHERE value->>'requestId' = request_id
    AND (path = base || '/claims/' || request_id || '.json' OR path LIKE base || '/slots/%');
  UPDATE public.ai_spend_daily SET committed_micros = committed_micros - held, requests = requests - 1, updated_at = now()
    WHERE usage_date = day;
  RETURN TRUE;
END $$;

REVOKE ALL ON FUNCTION public.apply_ai_cost(TEXT,BIGINT,BOOLEAN), public.ai_saved_cost(JSONB),
  public.settle_saved_analysis(), public.settle_ai_spend(TEXT,BIGINT),
  public.claim_food_analysis(UUID,TEXT,DATE,BIGINT,TEXT,TEXT,INTEGER,UUID),
  public.cancel_food_analysis(TEXT,UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_ai_cost(TEXT,BIGINT,BOOLEAN), public.settle_ai_spend(TEXT,BIGINT),
  public.claim_food_analysis(UUID,TEXT,DATE,BIGINT,TEXT,TEXT,INTEGER,UUID),
  public.cancel_food_analysis(TEXT,UUID) TO service_role;
REVOKE ALL ON FUNCTION public.release_stale_ai_spend(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_spend_left(DATE, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_budget_status(DATE, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ai_spend(TEXT, UUID, TEXT, DATE, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_budget_status(DATE, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ai_spend(TEXT, UUID, TEXT, DATE, BIGINT) TO service_role;
REVOKE ALL ON FUNCTION public.ai_access(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_access(UUID) TO service_role;

-- Fixed-window counters. Rows older than two days are pruned as new ones arrive.
CREATE TABLE IF NOT EXISTS public.rate_limit_windows (
  bucket TEXT NOT NULL CHECK (char_length(bucket) BETWEEN 1 AND 200),
  window_start TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),
  PRIMARY KEY (bucket, window_start)
);

CREATE INDEX IF NOT EXISTS rate_limit_windows_window_start_idx ON public.rate_limit_windows(window_start);

ALTER TABLE public.rate_limit_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_windows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.rate_limit_windows TO service_role;

-- Counts one hit in the current window unless it already holds p_max.
CREATE OR REPLACE FUNCTION public.claim_rate_limit(p_bucket TEXT, p_window_seconds INTEGER, p_max INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_start TIMESTAMPTZ;
  v_hits INTEGER;
BEGIN
  IF p_bucket IS NULL OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_max IS NULL OR p_max < 1 THEN
    RETURN FALSE;
  END IF;
  v_start := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);

  INSERT INTO public.rate_limit_windows AS w (bucket, window_start, hits)
  VALUES (p_bucket, v_start, 1)
  ON CONFLICT (bucket, window_start) DO UPDATE
    SET hits = w.hits + 1
    WHERE w.hits < p_max
  RETURNING w.hits INTO v_hits;

  -- Occasional pruning keeps the table small without a scheduled job.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_windows WHERE window_start < now() - interval '2 days';
  END IF;

  RETURN v_hits IS NOT NULL;
END;
$$;

-- One food lookup by one account: both its per-minute and per-day limits.
CREATE OR REPLACE FUNCTION public.claim_food_lookup(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_minute INTEGER;
  v_day INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN FALSE;
  END IF;
  SELECT lookups_per_minute, lookups_per_day INTO v_minute, v_day FROM public.app_config WHERE id;
  RETURN public.claim_rate_limit('lookup:' || p_user_id || ':minute', 60, coalesce(v_minute, 1))
     AND public.claim_rate_limit('lookup:' || p_user_id || ':day', 86400, coalesce(v_day, 1));
END;
$$;

-- One call to Open Food Facts from any account.
CREATE OR REPLACE FUNCTION public.claim_open_food_facts_call()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.claim_rate_limit(
    'provider:open_food_facts:minute', 60,
    coalesce((SELECT open_food_facts_per_minute FROM public.app_config WHERE id), 1)
  );
$$;

REVOKE ALL ON FUNCTION public.claim_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_food_lookup(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_open_food_facts_call() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_food_lookup(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_open_food_facts_call() TO service_role;

-- Barcode answers from the food data providers, kept briefly so a popular
-- product is fetched once rather than once per person. Not personal data.
CREATE TABLE IF NOT EXISTS public.food_lookup_cache (
  cache_key TEXT PRIMARY KEY CHECK (char_length(cache_key) BETWEEN 1 AND 200),
  payload JSONB NOT NULL CHECK (octet_length(payload::TEXT) <= 262144),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS food_lookup_cache_expires_at_idx ON public.food_lookup_cache(expires_at);

ALTER TABLE public.food_lookup_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.food_lookup_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_lookup_cache TO service_role;

CREATE TABLE IF NOT EXISTS public.apple_sign_in_tokens (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  refresh_token TEXT NOT NULL CHECK (char_length(refresh_token) BETWEEN 1 AND 2000),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.apple_sign_in_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.apple_sign_in_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.apple_sign_in_tokens TO service_role;

-- The app hands over Apple's refresh token right after a Sign in with Apple
-- (Supabase passes it back once, as provider_refresh_token). Only an account
-- that really has an Apple sign-in can store one, and only for itself. Open to
-- accounts that are not approved too, so anyone can leave cleanly.
CREATE OR REPLACE FUNCTION public.save_apple_refresh_token(p_refresh_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token TEXT := btrim(coalesce(p_refresh_token, ''));
BEGIN
  IF auth.uid() IS NULL OR v_token = '' OR char_length(v_token) > 2000 THEN
    RETURN FALSE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.identities WHERE user_id = auth.uid() AND provider = 'apple') THEN
    RETURN FALSE;
  END IF;
  INSERT INTO public.apple_sign_in_tokens (user_id, refresh_token)
  VALUES (auth.uid(), v_token)
  ON CONFLICT (user_id) DO UPDATE SET refresh_token = EXCLUDED.refresh_token, updated_at = now();
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.save_apple_refresh_token(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_apple_refresh_token(TEXT) TO authenticated;

-- ─── 10. Table grants ────────────────────────────────────────────────────
-- Supabase's defaults give anon and authenticated every privilege on every
-- public table, TRUNCATE included (TRUNCATE ignores row-level security). The
-- app reaches tables only through the API, which never truncates, so this is
-- defence in depth: no TRUNCATE, TRIGGER or REFERENCES for clients, and no
-- table access at all while signed out (the app reads nothing before sign-in;
-- app_public_config() is a function). Tables added later get the same.
-- The service-only tables above already have no client grants.

DO $$
DECLARE
  t TEXT;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.%I FROM anon, authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END
$$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;

-- Function to create profile on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, NEW.raw_user_meta_data->>'display_name');
  RETURN NEW;
END;
$$;

-- Trigger to create profile on signup
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Atomic save of a whole split (name, days, exercises) in one transaction.
-- The client sends the full desired state; the function reconciles via
-- upsert + delete. Current definition from 20260221130000 (supersets), with
-- the search_path set by 20260401151500 and the approval check from
-- 20261109120000.
CREATE OR REPLACE FUNCTION public.save_split_snapshot(
  p_split_id UUID,
  p_name TEXT,
  p_description TEXT,
  p_days_per_week INTEGER,
  p_days JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_day JSONB;
  v_exercise JSONB;
  v_day_id UUID;
  v_exercise_id UUID;
  v_kept_day_ids UUID[] := '{}';
  v_day_kept_exercise_ids UUID[];
BEGIN
  IF NOT public.is_approved_user() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT user_id INTO v_user_id
  FROM splits
  WHERE id = p_split_id;

  IF v_user_id IS NULL OR v_user_id != auth.uid() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  UPDATE splits
  SET name = p_name,
      description = p_description,
      days_per_week = p_days_per_week
  WHERE id = p_split_id;

  FOR v_day IN SELECT * FROM jsonb_array_elements(p_days)
  LOOP
    v_day_kept_exercise_ids := '{}';

    IF v_day->>'id' IS NOT NULL AND (v_day->>'id')::UUID IN (
      SELECT id FROM split_days WHERE split_id = p_split_id
    ) THEN
      v_day_id := (v_day->>'id')::UUID;
      UPDATE split_days
      SET day_name = v_day->>'day_name',
          day_order = (v_day->>'day_order')::INTEGER
      WHERE id = v_day_id AND split_id = p_split_id;
    ELSE
      INSERT INTO split_days (split_id, day_name, day_order)
      VALUES (p_split_id, v_day->>'day_name', (v_day->>'day_order')::INTEGER)
      RETURNING id INTO v_day_id;
    END IF;

    v_kept_day_ids := array_append(v_kept_day_ids, v_day_id);

    FOR v_exercise IN SELECT * FROM jsonb_array_elements(v_day->'exercises')
    LOOP
      IF v_exercise->>'id' IS NOT NULL AND (v_exercise->>'id')::UUID IN (
        SELECT id FROM split_exercises WHERE split_day_id = v_day_id
      ) THEN
        v_exercise_id := (v_exercise->>'id')::UUID;
        UPDATE split_exercises
        SET exercise_id = (v_exercise->>'exercise_id')::UUID,
            target_sets = (v_exercise->>'target_sets')::INTEGER,
            target_reps_min = (v_exercise->>'target_reps_min')::INTEGER,
            target_reps_max = (v_exercise->>'target_reps_max')::INTEGER,
            exercise_order = (v_exercise->>'exercise_order')::INTEGER,
            notes = v_exercise->>'notes',
            superset_group_id = CASE
              WHEN COALESCE(v_exercise->>'superset_group_id', '') = '' THEN NULL
              ELSE (v_exercise->>'superset_group_id')::UUID
            END
        WHERE id = v_exercise_id;
      ELSE
        INSERT INTO split_exercises (
          split_day_id,
          exercise_id,
          target_sets,
          target_reps_min,
          target_reps_max,
          exercise_order,
          notes,
          superset_group_id
        )
        VALUES (
          v_day_id,
          (v_exercise->>'exercise_id')::UUID,
          (v_exercise->>'target_sets')::INTEGER,
          (v_exercise->>'target_reps_min')::INTEGER,
          (v_exercise->>'target_reps_max')::INTEGER,
          (v_exercise->>'exercise_order')::INTEGER,
          v_exercise->>'notes',
          CASE
            WHEN COALESCE(v_exercise->>'superset_group_id', '') = '' THEN NULL
            ELSE (v_exercise->>'superset_group_id')::UUID
          END
        )
        RETURNING id INTO v_exercise_id;
      END IF;

      v_day_kept_exercise_ids := array_append(v_day_kept_exercise_ids, v_exercise_id);
    END LOOP;

    DELETE FROM split_exercises
    WHERE split_day_id = v_day_id
      AND id != ALL(v_day_kept_exercise_ids);
  END LOOP;

  DELETE FROM split_days
  WHERE split_id = p_split_id
    AND id != ALL(v_kept_day_ids);
END;
$$;

-- Default exercises (seed data)
INSERT INTO exercises (name, muscle_group, muscle_group_secondary, equipment, is_compound) VALUES
-- Chest
('Flat Barbell Bench Press', 'chest', 'triceps', 'barbell', true),
('Incline Barbell Bench Press', 'chest', 'triceps', 'barbell', true),
('Flat Dumbbell Bench Press', 'chest', 'triceps', 'dumbbells', true),
('Incline Dumbbell Bench Press', 'chest', 'triceps', 'dumbbells', true),
('Cable Fly', 'chest', NULL, 'cable', false),
('Pec Deck / Machine Fly', 'chest', NULL, 'machine', false),
('Machine Chest Press', 'chest', 'triceps', 'machine', true),
('Push-Up', 'chest', 'triceps', 'bodyweight', true),

-- Back
('Barbell Deadlift', 'glutes', 'hamstrings', 'barbell', true),
('Barbell Row', 'back', 'biceps', 'barbell', true),
('One-Arm Dumbbell Row', 'back', 'biceps', 'dumbbells', true),
('Lat Pulldown', 'back', 'biceps', 'cable', true),
('Seated Cable Row', 'back', 'biceps', 'cable', true),
('One-Arm Chest-Supported Machine Row', 'back', 'biceps', 'machine', true),
('Pull-Up', 'back', 'biceps', 'bodyweight', true),
('Chin-Up', 'back', 'biceps', 'bodyweight', true),
('Face Pull', 'rear_delts', 'traps', 'cable', false),

-- Shoulders
('Overhead Barbell Press', 'shoulders', 'triceps', 'barbell', true),
('Overhead Dumbbell Press', 'shoulders', 'triceps', 'dumbbells', true),
('Arnold Press', 'shoulders', 'triceps', 'dumbbells', true),
('Machine Shoulder Press', 'shoulders', 'triceps', 'machine', true),
('Lateral Raise', 'side_delts', NULL, 'dumbbells', false),
('Cable Lateral Raise', 'side_delts', NULL, 'cable', false),
('Rear Delt Fly', 'rear_delts', NULL, 'dumbbells', false),
('Front Raise', 'front_delts', NULL, 'dumbbells', false),

-- Biceps
('Barbell Curl', 'biceps', NULL, 'barbell', false),
('Dumbbell Curl', 'biceps', NULL, 'dumbbells', false),
('Hammer Curl', 'biceps', 'brachialis', 'dumbbells', false),
('Preacher Curl', 'biceps', NULL, 'barbell', false),
('Cable Curl', 'biceps', NULL, 'cable', false),
('Incline Dumbbell Curl', 'biceps', NULL, 'dumbbells', false),

-- Triceps
('Close-Grip Bench Press', 'triceps', 'chest', 'barbell', true),
('Tricep Pushdown', 'triceps', NULL, 'cable', false),
('Overhead Tricep Extension', 'triceps', NULL, 'dumbbells', false),
('Cable Overhead Tricep Extension', 'triceps', NULL, 'cable', false),
('Skull Crushers', 'triceps', NULL, 'barbell', false),
('Dips', 'triceps', 'chest', 'bodyweight', true),

-- Legs
('Barbell Back Squat', 'quads', 'glutes', 'barbell', true),
('Leg Press', 'quads', 'glutes', 'machine', true),
('Hack Squat', 'quads', 'glutes', 'machine', true),
('Bulgarian Split Squat', 'quads', 'glutes', 'dumbbells', true),
('Leg Extension', 'quads', NULL, 'machine', false),
('Romanian Deadlift', 'hamstrings', 'glutes', 'barbell', true),
('Lying Leg Curl', 'hamstrings', NULL, 'machine', false),
('Seated Leg Curl', 'hamstrings', NULL, 'machine', false),
('Leg Curl', 'hamstrings', NULL, 'machine', false),
('Calf Raise', 'calves', NULL, 'machine', false),
('Standing Calf Raise', 'calves', NULL, 'dumbbells', false),
('Hip Thrust', 'glutes', 'hamstrings', 'barbell', true),
('45° Back Extension', 'glutes', 'hamstrings', 'machine', true),
('Lunge', 'quads', 'glutes', 'dumbbells', true),
('Goblet Squat', 'quads', 'glutes', 'dumbbells', true),

-- Core
('Plank', 'core', NULL, 'bodyweight', false),
('Ab Wheel Rollout', 'core', NULL, 'bodyweight', false),
('Cable Crunch', 'core', NULL, 'cable', false),
('Hanging Leg Raise', 'core', NULL, 'bodyweight', false),
('Russian Twist', 'core', NULL, 'bodyweight', false)
ON CONFLICT (name) WHERE user_id IS NULL DO NOTHING;

-- Default volume landmarks based on Beardsley research
-- These are starting points; users can customize
INSERT INTO volume_landmarks (user_id, muscle_group, mv, mev, mav_low, mav_high, mrv)
SELECT 
  p.id,
  v.muscle_group,
  v.mv,
  v.mev,
  v.mav_low,
  v.mav_high,
  v.mrv
FROM profiles p
CROSS JOIN (
  VALUES
    ('chest', 0, 8, 10, 16, 22),
    ('back', 0, 8, 12, 18, 25),
    ('shoulders', 0, 4, 6, 10, 16),
    ('side_delts', 0, 6, 10, 16, 22),
    ('rear_delts', 0, 4, 6, 10, 14),
    ('front_delts', 0, 2, 4, 6, 10),
    ('biceps', 0, 6, 10, 14, 20),
    ('triceps', 0, 6, 10, 14, 20),
    ('quads', 0, 6, 8, 14, 20),
    ('hamstrings', 0, 4, 6, 10, 16),
    ('glutes', 0, 4, 6, 10, 16),
    ('calves', 0, 4, 6, 10, 16),
    ('core', 0, 4, 6, 10, 16)
) v(muscle_group, mv, mev, mav_low, mav_high, mrv)
WHERE NOT EXISTS (
  SELECT 1 FROM volume_landmarks vl WHERE vl.user_id = p.id AND vl.muscle_group = v.muscle_group
);

-- Size limits on free text (20261111120000)
-- NOT VALID: checked on every new or changed row, never on rows already there,
-- so nothing existing breaks. Limits are well above anything the app writes.

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('activity_sessions', 'title', 200), ('activity_sessions', 'notes', 4000),
      ('activity_segments', 'sport', 100), ('activity_segments', 'external_id', 200),
      ('body_weight_measurements', 'external_id', 200), ('body_weight_measurements', 'source_name', 200),
      ('body_weight_measurements', 'source_bundle', 200),
      ('exercises', 'name', 120), ('exercises', 'muscle_group', 60),
      ('exercises', 'muscle_group_secondary', 60), ('exercises', 'equipment', 80),
      ('flex_day_templates', 'label', 120),
      ('foods', 'name', 300), ('foods', 'serving_unit', 60),
      ('foods', 'fdc_id', 40), ('foods', 'external_id', 200), ('foods', 'external_source', 40), ('foods', 'source', 40),
      ('nutrition_import_batches', 'file_name', 300), ('nutrition_import_batches', 'file_hash', 200),
      ('nutrition_logs', 'external_id', 200), ('nutrition_logs', 'meal_type', 40), ('nutrition_logs', 'source', 40),
      ('profiles', 'display_name', 100),
      ('split_days', 'day_name', 120), ('split_exercises', 'notes', 2000),
      ('splits', 'name', 120), ('splits', 'description', 2000),
      ('workout_day_plans', 'day_label', 120),
      ('workouts', 'notes', 4000)
    ) AS limits(tbl, col, max_chars)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = c.tbl AND column_name = c.col
    ) THEN
      RAISE NOTICE 'size limits: public.%.% does not exist here, skipped', c.tbl, c.col;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', c.tbl, c.tbl || '_' || c.col || '_size');
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (char_length(%I) <= %s) NOT VALID',
      c.tbl, c.tbl || '_' || c.col || '_size', c.col, c.max_chars);
  END LOOP;

  -- Composed meals store their ingredient JSON in foods.description (20261212222000).
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'foods' AND column_name = 'description'
  ) THEN
    ALTER TABLE public.foods DROP CONSTRAINT IF EXISTS foods_description_size;
    ALTER TABLE public.foods ADD CONSTRAINT foods_description_size CHECK (
      CASE
        WHEN description LIKE 'hyper:meal-composition:v1:%' THEN char_length(description) <= 65536
        ELSE char_length(description) <= 4000
      END
    ) NOT VALID;
  END IF;

  FOR c IN
    SELECT * FROM (VALUES
      ('activity_segments', 'raw', 262144),
      ('flex_day_templates', 'items', 65536),
      ('workout_day_plans', 'items', 65536)
    ) AS limits(tbl, col, max_bytes)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = c.tbl AND column_name = c.col
    ) THEN
      RAISE NOTICE 'size limits: public.%.% does not exist here, skipped', c.tbl, c.col;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', c.tbl, c.tbl || '_' || c.col || '_size');
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (octet_length(%I::TEXT) <= %s) NOT VALID',
      c.tbl, c.tbl || '_' || c.col || '_size', c.col, c.max_bytes);
  END LOOP;
END
$$;
