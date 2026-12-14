-- Multi-tenant scale preparation: RLS (SELECT auth.uid()) InitPlans, composite
-- hot-path indexes, and minor save_split_snapshot cleanup.
--
-- 1. Wraps bare `auth.uid()` calls in `(SELECT auth.uid())` across legacy RLS
--    policies so PostgreSQL evaluates the caller's JWT sub once per statement
--    (InitPlan) instead of once per scanned row. Zero permission semantics
--    change: every table, policy name, command, USING, and WITH CHECK clause
--    is preserved verbatim.
-- 2. Adds composite/partial indexes for hot user-scoped queries on workouts,
--    sets, and foods.
-- 3. Drops the unused `v_kept_exercise_ids` accumulator from
--    `public.save_split_snapshot` while preserving its exact signature,
--    SECURITY DEFINER, SET search_path, approval check, and behavior.
--
-- Safe to run more than once (idempotent).

-- ─── 1. RLS InitPlan policies ────────────────────────────────────────────

-- Profiles
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT USING ((SELECT auth.uid()) = id);
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE USING ((SELECT auth.uid()) = id);
DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile" ON public.profiles
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = id);

-- Splits
DROP POLICY IF EXISTS "Users can view own splits" ON public.splits;
CREATE POLICY "Users can view own splits" ON public.splits
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own splits" ON public.splits;
CREATE POLICY "Users can insert own splits" ON public.splits
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own splits" ON public.splits;
CREATE POLICY "Users can update own splits" ON public.splits
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own splits" ON public.splits;
CREATE POLICY "Users can delete own splits" ON public.splits
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Split days
DROP POLICY IF EXISTS "Users can view own split days" ON public.split_days;
CREATE POLICY "Users can view own split days" ON public.split_days FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can insert own split days" ON public.split_days;
CREATE POLICY "Users can insert own split days" ON public.split_days FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can update own split days" ON public.split_days;
CREATE POLICY "Users can update own split days" ON public.split_days FOR UPDATE USING (
  EXISTS (SELECT 1 FROM public.splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can delete own split days" ON public.split_days;
CREATE POLICY "Users can delete own split days" ON public.split_days FOR DELETE USING (
  EXISTS (SELECT 1 FROM public.splits WHERE splits.id = split_days.split_id AND splits.user_id = (SELECT auth.uid()))
);

-- Split exercises
DROP POLICY IF EXISTS "Users can view own split exercises" ON public.split_exercises;
CREATE POLICY "Users can view own split exercises" ON public.split_exercises FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.split_days JOIN public.splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can insert own split exercises" ON public.split_exercises;
CREATE POLICY "Users can insert own split exercises" ON public.split_exercises FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.split_days JOIN public.splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can update own split exercises" ON public.split_exercises;
CREATE POLICY "Users can update own split exercises" ON public.split_exercises FOR UPDATE USING (
  EXISTS (SELECT 1 FROM public.split_days JOIN public.splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can delete own split exercises" ON public.split_exercises;
CREATE POLICY "Users can delete own split exercises" ON public.split_exercises FOR DELETE USING (
  EXISTS (SELECT 1 FROM public.split_days JOIN public.splits ON splits.id = split_days.split_id WHERE split_days.id = split_exercises.split_day_id AND splits.user_id = (SELECT auth.uid()))
);

-- Workouts
DROP POLICY IF EXISTS "Users can view own workouts" ON public.workouts;
CREATE POLICY "Users can view own workouts" ON public.workouts
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own workouts" ON public.workouts;
CREATE POLICY "Users can insert own workouts" ON public.workouts
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own workouts" ON public.workouts;
CREATE POLICY "Users can update own workouts" ON public.workouts
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own workouts" ON public.workouts;
CREATE POLICY "Users can delete own workouts" ON public.workouts
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Sets
DROP POLICY IF EXISTS "Users can view own sets" ON public.sets;
CREATE POLICY "Users can view own sets" ON public.sets FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can insert own sets" ON public.sets;
CREATE POLICY "Users can insert own sets" ON public.sets FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can update own sets" ON public.sets;
CREATE POLICY "Users can update own sets" ON public.sets FOR UPDATE USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can delete own sets" ON public.sets;
CREATE POLICY "Users can delete own sets" ON public.sets FOR DELETE USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = sets.workout_id AND workouts.user_id = (SELECT auth.uid()))
);

-- Body weight measurements
DROP POLICY IF EXISTS "Users can view own body weight" ON public.body_weight_measurements;
CREATE POLICY "Users can view own body weight" ON public.body_weight_measurements
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own body weight" ON public.body_weight_measurements;
CREATE POLICY "Users can insert own body weight" ON public.body_weight_measurements
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own body weight" ON public.body_weight_measurements;
CREATE POLICY "Users can update own body weight" ON public.body_weight_measurements
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own body weight" ON public.body_weight_measurements;
CREATE POLICY "Users can delete own body weight" ON public.body_weight_measurements
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Activity sessions
DROP POLICY IF EXISTS "Users can view own activity sessions" ON public.activity_sessions;
CREATE POLICY "Users can view own activity sessions" ON public.activity_sessions
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own activity sessions" ON public.activity_sessions;
CREATE POLICY "Users can insert own activity sessions" ON public.activity_sessions
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own activity sessions" ON public.activity_sessions;
CREATE POLICY "Users can update own activity sessions" ON public.activity_sessions
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own activity sessions" ON public.activity_sessions;
CREATE POLICY "Users can delete own activity sessions" ON public.activity_sessions
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Activity segments
DROP POLICY IF EXISTS "Users can view own activity segments" ON public.activity_segments;
CREATE POLICY "Users can view own activity segments" ON public.activity_segments
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own activity segments" ON public.activity_segments;
CREATE POLICY "Users can insert own activity segments" ON public.activity_segments
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own activity segments" ON public.activity_segments;
CREATE POLICY "Users can update own activity segments" ON public.activity_segments
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own activity segments" ON public.activity_segments;
CREATE POLICY "Users can delete own activity segments" ON public.activity_segments
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- WHOOP connections (owner read-only)
DROP POLICY IF EXISTS "Users can view own whoop connection" ON public.whoop_connections;
CREATE POLICY "Users can view own whoop connection" ON public.whoop_connections
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

-- Foods (SELECT & INSERT already use (SELECT auth.uid()) from 20261111120000)
DROP POLICY IF EXISTS "Users can update own foods" ON public.foods;
CREATE POLICY "Users can update own foods" ON public.foods
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own foods" ON public.foods;
CREATE POLICY "Users can delete own foods" ON public.foods
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Nutrition logs
DROP POLICY IF EXISTS "Users can view own nutrition logs" ON public.nutrition_logs;
CREATE POLICY "Users can view own nutrition logs" ON public.nutrition_logs
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own nutrition logs" ON public.nutrition_logs;
CREATE POLICY "Users can insert own nutrition logs" ON public.nutrition_logs
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own nutrition logs" ON public.nutrition_logs;
CREATE POLICY "Users can update own nutrition logs" ON public.nutrition_logs
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own nutrition logs" ON public.nutrition_logs;
CREATE POLICY "Users can delete own nutrition logs" ON public.nutrition_logs
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Nutrition groups
DROP POLICY IF EXISTS "Users can view own nutrition groups" ON public.nutrition_groups;
CREATE POLICY "Users can view own nutrition groups" ON public.nutrition_groups
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own nutrition groups" ON public.nutrition_groups;
CREATE POLICY "Users can insert own nutrition groups" ON public.nutrition_groups
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own nutrition groups" ON public.nutrition_groups;
CREATE POLICY "Users can update own nutrition groups" ON public.nutrition_groups
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own nutrition groups" ON public.nutrition_groups;
CREATE POLICY "Users can delete own nutrition groups" ON public.nutrition_groups
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Nutrition import batches
DROP POLICY IF EXISTS "Users can view own nutrition imports" ON public.nutrition_import_batches;
CREATE POLICY "Users can view own nutrition imports" ON public.nutrition_import_batches
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own nutrition imports" ON public.nutrition_import_batches;
CREATE POLICY "Users can insert own nutrition imports" ON public.nutrition_import_batches
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own nutrition imports" ON public.nutrition_import_batches;
CREATE POLICY "Users can update own nutrition imports" ON public.nutrition_import_batches
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own nutrition imports" ON public.nutrition_import_batches;
CREATE POLICY "Users can delete own nutrition imports" ON public.nutrition_import_batches
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Macro targets
DROP POLICY IF EXISTS "Users can view own macro targets" ON public.macro_targets;
CREATE POLICY "Users can view own macro targets" ON public.macro_targets
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own macro targets" ON public.macro_targets;
CREATE POLICY "Users can insert own macro targets" ON public.macro_targets
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own macro targets" ON public.macro_targets;
CREATE POLICY "Users can update own macro targets" ON public.macro_targets
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);

-- Nutrition profiles
DROP POLICY IF EXISTS "Users can view own nutrition profile" ON public.nutrition_profiles;
CREATE POLICY "Users can view own nutrition profile" ON public.nutrition_profiles
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own nutrition profile" ON public.nutrition_profiles;
CREATE POLICY "Users can insert own nutrition profile" ON public.nutrition_profiles
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own nutrition profile" ON public.nutrition_profiles;
CREATE POLICY "Users can update own nutrition profile" ON public.nutrition_profiles
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own nutrition profile" ON public.nutrition_profiles;
CREATE POLICY "Users can delete own nutrition profile" ON public.nutrition_profiles
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Volume landmarks
DROP POLICY IF EXISTS "Users can view own volume landmarks" ON public.volume_landmarks;
CREATE POLICY "Users can view own volume landmarks" ON public.volume_landmarks
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own volume landmarks" ON public.volume_landmarks;
CREATE POLICY "Users can insert own volume landmarks" ON public.volume_landmarks
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own volume landmarks" ON public.volume_landmarks;
CREATE POLICY "Users can update own volume landmarks" ON public.volume_landmarks
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);

-- Plan schedules
DROP POLICY IF EXISTS "Users can view own plan schedules" ON public.plan_schedules;
CREATE POLICY "Users can view own plan schedules" ON public.plan_schedules
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own plan schedules" ON public.plan_schedules;
CREATE POLICY "Users can insert own plan schedules" ON public.plan_schedules
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own plan schedules" ON public.plan_schedules;
CREATE POLICY "Users can update own plan schedules" ON public.plan_schedules
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own plan schedules" ON public.plan_schedules;
CREATE POLICY "Users can delete own plan schedules" ON public.plan_schedules
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Program preferences
DROP POLICY IF EXISTS "Users can view own program preferences" ON public.program_preferences;
CREATE POLICY "Users can view own program preferences" ON public.program_preferences
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own program preferences" ON public.program_preferences;
CREATE POLICY "Users can insert own program preferences" ON public.program_preferences
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own program preferences" ON public.program_preferences;
CREATE POLICY "Users can update own program preferences" ON public.program_preferences
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own program preferences" ON public.program_preferences;
CREATE POLICY "Users can delete own program preferences" ON public.program_preferences
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Workout day plans
DROP POLICY IF EXISTS "Users can view own workout day plans" ON public.workout_day_plans;
CREATE POLICY "Users can view own workout day plans" ON public.workout_day_plans FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can insert own workout day plans" ON public.workout_day_plans;
CREATE POLICY "Users can insert own workout day plans" ON public.workout_day_plans FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can update own workout day plans" ON public.workout_day_plans;
CREATE POLICY "Users can update own workout day plans" ON public.workout_day_plans FOR UPDATE USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);
DROP POLICY IF EXISTS "Users can delete own workout day plans" ON public.workout_day_plans;
CREATE POLICY "Users can delete own workout day plans" ON public.workout_day_plans FOR DELETE USING (
  EXISTS (SELECT 1 FROM public.workouts WHERE workouts.id = workout_day_plans.workout_id AND workouts.user_id = (SELECT auth.uid()))
);

-- Flex day templates
DROP POLICY IF EXISTS "Users can view own flex day templates" ON public.flex_day_templates;
CREATE POLICY "Users can view own flex day templates" ON public.flex_day_templates
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own flex day templates" ON public.flex_day_templates;
CREATE POLICY "Users can insert own flex day templates" ON public.flex_day_templates
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own flex day templates" ON public.flex_day_templates;
CREATE POLICY "Users can update own flex day templates" ON public.flex_day_templates
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own flex day templates" ON public.flex_day_templates;
CREATE POLICY "Users can delete own flex day templates" ON public.flex_day_templates
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Exercise rest preferences
DROP POLICY IF EXISTS "Users can view own rest preferences" ON public.exercise_rest_preferences;
CREATE POLICY "Users can view own rest preferences" ON public.exercise_rest_preferences
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can insert own rest preferences" ON public.exercise_rest_preferences;
CREATE POLICY "Users can insert own rest preferences" ON public.exercise_rest_preferences
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can update own rest preferences" ON public.exercise_rest_preferences;
CREATE POLICY "Users can update own rest preferences" ON public.exercise_rest_preferences
  FOR UPDATE USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users can delete own rest preferences" ON public.exercise_rest_preferences;
CREATE POLICY "Users can delete own rest preferences" ON public.exercise_rest_preferences
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- ─── 2. Composite & partial scale indexes ────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_workouts_user_date
  ON public.workouts (user_id, date DESC);

CREATE INDEX IF NOT EXISTS idx_workouts_user_open_created_at
  ON public.workouts (user_id, created_at DESC)
  WHERE NOT completed;

CREATE INDEX IF NOT EXISTS idx_sets_workout_exercise_completed
  ON public.sets (workout_id, exercise_id)
  WHERE completed;

CREATE INDEX IF NOT EXISTS idx_foods_user_created_at
  ON public.foods (user_id, created_at DESC);

-- ─── 3. Remove unused v_kept_exercise_ids in save_split_snapshot ─────────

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
