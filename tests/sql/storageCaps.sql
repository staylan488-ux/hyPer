-- Storage caps. Run with psql -X -v ON_ERROR_STOP=1 against a disposable LOCAL
-- Supabase database (it needs auth.uid() and the Supabase roles) after
-- 20261228100000_storage_caps.sql. All fixtures roll back.
--
-- A fills its account through the same API role the app uses. A must be refused
-- cleanly, keep everything it has and be able to change and delete it, and B
-- must notice nothing.
BEGIN;

UPDATE public.app_config SET signup_mode = 'open';
INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-00000000000a', 'caps.a@example.com'),
  ('b0000000-0000-4000-8000-00000000000b', 'caps.b@example.com');
INSERT INTO public.exercises (id, name, muscle_group, user_id)
VALUES ('e0000000-0000-4000-8000-0000000000e0', 'Caps fixture press', 'chest', NULL);

-- ─── Every table a client can add rows to has a cap ──────────────────────
DO $$
DECLARE v_missing TEXT;
BEGIN
  SELECT string_agg(DISTINCT c.relname, ', ') INTO v_missing
  FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND p.polpermissive AND p.polcmd IN ('a', '*')
    -- One row per account, or at most one per program or exercise, which are capped.
    AND c.relname NOT IN ('profiles', 'macro_targets', 'nutrition_profiles', 'program_preferences', 'plan_schedules', 'exercise_rest_preferences')
    AND NOT EXISTS (
      SELECT 1 FROM public.storage_caps s JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgenabled = 'O'
      WHERE s.table_name = c.relname AND t.tgname = 'storage_cap_insert'
        AND EXISTS (SELECT 1 FROM pg_trigger u WHERE u.tgrelid = c.oid AND u.tgname = 'storage_cap_update'));
  ASSERT v_missing IS NULL, 'No storage cap on: ' || v_missing;
  ASSERT NOT has_table_privilege('authenticated', 'public.storage_caps', 'SELECT,INSERT,UPDATE,DELETE'), 'Clients cannot touch the caps';
  ASSERT NOT has_table_privilege('anon', 'public.storage_caps', 'SELECT,INSERT,UPDATE,DELETE'), 'Nor can signed-out callers';
  ASSERT NOT has_function_privilege('authenticated', 'public.enforce_storage_cap()', 'EXECUTE'), 'Nor call the check';
END $$;

UPDATE public.storage_caps SET max_rows = 3 WHERE table_name IN
  ('foods', 'workouts', 'sets', 'splits', 'split_days', 'split_exercises', 'workout_day_plans', 'activity_segments', 'agent_actions', 'macro_target_changes');
UPDATE public.storage_caps SET max_bytes = 5000 WHERE table_name IN ('activity_segments', 'workout_day_plans');

-- Expects the statement to be refused by a storage cap.
CREATE FUNCTION pg_temp.refused(p_statement TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_constraint TEXT; v_message TEXT;
BEGIN
  BEGIN
    EXECUTE p_statement;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME, v_message = MESSAGE_TEXT;
    ASSERT v_constraint = 'storage_cap', 'Refused for another reason: ' || v_message;
    ASSERT v_message LIKE 'This account has reached its storage limit for %. Email support@thehyper.app %', 'A plain message: ' || v_message;
    RETURN;
  END;
  RAISE EXCEPTION 'Not refused: %', p_statement;
END $$;

-- ─── Rows ────────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}', TRUE);
INSERT INTO public.foods (id, name, calories, protein, carbs, fat)
SELECT ('f0000000-0000-4000-8000-00000000000' || i)::UUID, 'Food ' || i, 1, 1, 1, 1 FROM generate_series(1, 3) i;
SELECT pg_temp.refused($q$INSERT INTO public.foods (name, calories, protein, carbs, fat) VALUES ('One more', 1, 1, 1, 1)$q$);
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.foods WHERE user_id = auth.uid()) = 3, 'Nothing of A''s is lost';
  -- At the cap everything A has still works, an upsert of it included.
  UPDATE public.foods SET name = 'Renamed' WHERE id = 'f0000000-0000-4000-8000-000000000001';
  INSERT INTO public.foods (id, name, calories, protein, carbs, fat) VALUES ('f0000000-0000-4000-8000-000000000001', 'Saved again', 2, 2, 2, 2)
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  DELETE FROM public.foods WHERE id = 'f0000000-0000-4000-8000-000000000003';
  INSERT INTO public.foods (name, calories, protein, carbs, fat) VALUES ('Fits again', 1, 1, 1, 1);
END $$;
-- A bulk insert past the cap adds nothing.
SELECT pg_temp.refused($q$INSERT INTO public.workouts (user_id, date) SELECT auth.uid(), '2001-01-01'::DATE + i FROM generate_series(1, 4) i$q$);

-- Rows that belong to A through a workout or a program.
INSERT INTO public.workouts (id, user_id, date) SELECT ('d0000000-0000-4000-8000-00000000000' || i)::UUID, auth.uid(), '2001-01-01' FROM generate_series(1, 3) i;
INSERT INTO public.sets (workout_id, exercise_id, set_number) SELECT ('d0000000-0000-4000-8000-00000000000' || i)::UUID, 'e0000000-0000-4000-8000-0000000000e0', 1 FROM generate_series(1, 3) i;
SELECT pg_temp.refused($q$INSERT INTO public.sets (workout_id, exercise_id, set_number) VALUES ('d0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-0000000000e0', 2)$q$);
INSERT INTO public.splits (id, user_id, name) VALUES ('50000000-0000-4000-8000-000000000001', auth.uid(), 'A'), ('50000000-0000-4000-8000-000000000002', auth.uid(), 'B');
INSERT INTO public.split_days (id, split_id, day_name, day_order) SELECT ('60000000-0000-4000-8000-00000000000' || i)::UUID, ('50000000-0000-4000-8000-00000000000' || (i % 2 + 1))::UUID, 'Day', i FROM generate_series(1, 3) i;
SELECT pg_temp.refused($q$INSERT INTO public.split_days (split_id, day_name, day_order) VALUES ('50000000-0000-4000-8000-000000000001', 'Day', 4)$q$);
INSERT INTO public.split_exercises (split_day_id, exercise_id) SELECT ('60000000-0000-4000-8000-00000000000' || i)::UUID, 'e0000000-0000-4000-8000-0000000000e0' FROM generate_series(1, 3) i;
SELECT pg_temp.refused($q$INSERT INTO public.split_exercises (split_day_id, exercise_id) VALUES ('60000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-0000000000e0')$q$);

-- Replace a day AND its planned exercise at both row limits. A second edit
-- replaces just the exercise on a retained day. A refused edit rolls back
-- the program, the old rows and workout links as one unit.
DO $$
DECLARE
  program UUID := '50000000-0000-4000-8000-000000000001';
  day_id UUID;
  planned UUID;
  movement JSONB := '{"exercise_id":"e0000000-0000-4000-8000-0000000000e0","target_sets":3,
    "target_reps_min":6,"target_reps_max":10,"exercise_order":0,"notes":"Warm up"}';
  changed JSONB;
BEGIN
  changed := jsonb_build_object('day_name','Replacement','day_order',0,'exercises',jsonb_build_array(movement));
  PERFORM public.save_split_snapshot(program, 'Replacement', NULL, 1, jsonb_build_array(changed));
  SELECT id INTO STRICT day_id FROM public.split_days WHERE split_id = program;
  SELECT id INTO STRICT planned FROM public.split_exercises WHERE split_day_id = day_id;
  UPDATE public.workouts SET split_day_id = day_id WHERE id = 'd0000000-0000-4000-8000-000000000001';
  changed := changed || jsonb_build_object('id',day_id);
  PERFORM public.save_split_snapshot(program, 'Kept', NULL, 1, jsonb_build_array(changed));
  ASSERT (SELECT id <> planned FROM public.split_exercises WHERE split_day_id = day_id), 'Replaced just the movement';
  SELECT id INTO STRICT planned FROM public.split_exercises WHERE split_day_id = day_id;
  changed := changed || jsonb_build_object('exercises',jsonb_build_array(
    movement || jsonb_build_object('id',planned,'target_sets',4,'notes','New note')));
  PERFORM public.save_split_snapshot(program, 'Kept', NULL, 1, jsonb_build_array(changed));
  ASSERT (SELECT target_sets = 4 AND notes = 'New note' FROM public.split_exercises WHERE id = planned), 'Kept movement ID';
  PERFORM pg_temp.refused(format('SELECT public.save_split_snapshot(%L, ''Too many'', NULL, 2, %L)', program,
    jsonb_build_array(changed, '{"day_name":"One more","day_order":1,"exercises":[]}'::jsonb)));
  ASSERT (SELECT name = 'Kept' FROM public.splits WHERE id = program), 'Failed save kept program';
  ASSERT (SELECT split_day_id = day_id FROM public.workouts WHERE id = 'd0000000-0000-4000-8000-000000000001'), 'Workout still linked';
  ASSERT (SELECT count(*) FROM public.split_days) = 3 AND (SELECT count(*) FROM public.split_exercises) = 3, 'Both at capacity';
END $$;
-- Verify a swap across two days at exactly the byte limit, with the growing
-- day first. No short-lived double accounting and no extra slot needed.
UPDATE public.split_days SET day_name = CASE day_order WHEN 1 THEN 'A' ELSE repeat('Z', 100) END
  WHERE split_id = '50000000-0000-4000-8000-000000000002';
RESET ROLE;
UPDATE public.storage_caps SET max_bytes = (SELECT sum(pg_column_size(day_name)) FROM public.split_days) WHERE table_name = 'split_days';
SET LOCAL ROLE authenticated;
SELECT public.save_split_snapshot('50000000-0000-4000-8000-000000000002', 'Swapped', NULL, 2,
  jsonb_build_array(jsonb_build_object('id','60000000-0000-4000-8000-000000000001','day_name',repeat('Z',100),'day_order',0),
                    jsonb_build_object('id','60000000-0000-4000-8000-000000000003','day_name','A','day_order',1)));
SELECT pg_temp.refused($q$UPDATE public.split_days SET day_name = 'Longer' WHERE day_name = 'A'$q$);

-- ─── Space ───────────────────────────────────────────────────────────────
-- md5 text does not compress, so 4,000 characters take about 4,000 bytes.
CREATE FUNCTION pg_temp.noise(p_length INTEGER) RETURNS TEXT LANGUAGE sql AS $$
  SELECT left(string_agg(md5(i::TEXT), ''), p_length) FROM generate_series(1, p_length / 32 + 1) i
$$;
-- Compare real stored sizes even when an edit has equal or fewer letters.
UPDATE public.foods SET description = repeat('a',4000) WHERE name = 'Renamed' OR name = 'Saved again';
RESET ROLE;
UPDATE public.storage_caps SET max_bytes = 2000 WHERE table_name = 'foods';
SET LOCAL ROLE authenticated;
SELECT pg_temp.refused($q$UPDATE public.foods SET description = pg_temp.noise(4000) WHERE name = 'Saved again'$q$);
SELECT pg_temp.refused($q$UPDATE public.foods SET description = pg_temp.noise(3500) WHERE name = 'Saved again'$q$);
DO $$ BEGIN
  ASSERT (SELECT pg_column_size(description) < 2000 FROM public.foods WHERE name = 'Saved again'), 'Original intact';
END $$;
-- Lower the limit under a real record. A longer, compressible replacement
-- that frees space must work even if the account will still be over.
UPDATE public.foods SET description = pg_temp.noise(1200) WHERE name = 'Saved again';
RESET ROLE;
UPDATE public.storage_caps SET max_bytes = 10 WHERE table_name = 'foods';
SET LOCAL ROLE authenticated;
UPDATE public.foods SET description = repeat('a',4000) WHERE name = 'Saved again';
UPDATE public.foods SET calories = 99 WHERE name = 'Saved again';
SELECT pg_temp.refused($q$UPDATE public.foods SET description = pg_temp.noise(1000) WHERE name = 'Saved again'$q$);
RESET ROLE;
UPDATE public.storage_caps SET max_bytes = 20000000 WHERE table_name = 'foods';
SET LOCAL ROLE authenticated;
INSERT INTO public.activity_segments (user_id, source, external_id, started_at, ended_at, raw)
VALUES (auth.uid(), 'gps', 'one', '2001-01-01', '2001-01-01', jsonb_build_object('n', pg_temp.noise(4000)));
SELECT pg_temp.refused($q$INSERT INTO public.activity_segments (user_id, source, external_id, started_at, ended_at, raw)
  VALUES (auth.uid(), 'gps', 'two', '2001-01-01', '2001-01-01', jsonb_build_object('n', pg_temp.noise(4000)))$q$);
-- A small entry cannot be grown past the cap either, nor can a number with endless digits.
INSERT INTO public.activity_segments (user_id, source, external_id, started_at, ended_at) VALUES (auth.uid(), 'gps', 'two', '2001-01-01', '2001-01-01');
SELECT pg_temp.refused($q$UPDATE public.activity_segments SET raw = jsonb_build_object('n', pg_temp.noise(4000)) WHERE external_id = 'two'$q$);
SELECT pg_temp.refused($q$UPDATE public.activity_segments SET strain = translate(pg_temp.noise(8000), 'abcdef', '123456')::NUMERIC WHERE external_id = 'two'$q$);
UPDATE public.activity_segments SET raw = '{"n": "short"}' WHERE external_id = 'one';
UPDATE public.activity_segments SET raw = jsonb_build_object('n', pg_temp.noise(4000)) WHERE external_id = 'two';
INSERT INTO public.workout_day_plans (workout_id, day_label, items) VALUES ('d0000000-0000-4000-8000-000000000001', 'Day', jsonb_build_array(pg_temp.noise(4000)));
SELECT pg_temp.refused($q$INSERT INTO public.workout_day_plans (workout_id, day_label, items) VALUES ('d0000000-0000-4000-8000-000000000002', 'Day', jsonb_build_array(pg_temp.noise(4000)))$q$);
RESET ROLE;

-- An account already past a cap when it is set keeps working on what it has.
UPDATE public.storage_caps SET max_rows = 1, max_bytes = 100 WHERE table_name = 'activity_segments';
SET LOCAL ROLE authenticated;
UPDATE public.activity_segments SET avg_hr = 120, session_id = NULL;
UPDATE public.activity_segments SET sport = NULL, raw = NULL WHERE external_id = 'one';
SELECT pg_temp.refused($q$UPDATE public.activity_segments SET sport = 'running' WHERE external_id = 'one'$q$);
DELETE FROM public.activity_segments WHERE external_id = 'two';
RESET ROLE;

-- The Edge Functions' role skips row-level security, not the cap.
SET LOCAL ROLE service_role;
SELECT pg_temp.refused($q$INSERT INTO public.foods (user_id, name, calories, protein, carbs, fat) VALUES ('a0000000-0000-4000-8000-00000000000a', 'By a function', 1, 1, 1, 1)$q$);
-- Shared rows belong to nobody and are not counted.
INSERT INTO public.foods (user_id, name, calories, protein, carbs, fat) SELECT NULL, 'Shared ' || i, 1, 1, 1, 1 FROM generate_series(1, 5) i;
RESET ROLE;

-- ─── B notices nothing ───────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-00000000000b","role":"authenticated"}', TRUE);
INSERT INTO public.foods (name, calories, protein, carbs, fat) SELECT 'B''s food ' || i, 1, 1, 1, 1 FROM generate_series(1, 3) i;
INSERT INTO public.workouts (id, user_id, date) VALUES ('d0000000-0000-4000-8000-0000000000b1', auth.uid(), '2001-01-01');
INSERT INTO public.sets (workout_id, exercise_id, set_number) SELECT 'd0000000-0000-4000-8000-0000000000b1', 'e0000000-0000-4000-8000-0000000000e0', i FROM generate_series(1, 3) i;

-- ─── No silent loss of Undo or other history ─────────────────────────────
-- Existing unverifiable entries used to be allowed to supply their own
-- timestamps. Simulate those only on databases with the cutover applied.
RESET ROLE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.agent_actions'::regclass AND attname = 'server_recorded') THEN
    INSERT INTO public.agent_actions(user_id,created_at,tool_name,summary,undo_payload,server_recorded)
    SELECT auth.uid(), now() + interval '5 years', 'log_food', 'Old hidden activity', '{"kind":"log_food"}', false
    FROM generate_series(1,2000);
  END IF;
END $$;
-- Use the trusted role. Ordinary clients cannot insert actions after cutover.
-- Both statements share a transaction, just as they do in an assistant save.
CREATE FUNCTION pg_temp.weigh_with_history(p_title TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE reading UUID;
BEGIN
  INSERT INTO public.body_weight_measurements(user_id,source,external_id,measured_at,kilograms)
    VALUES(auth.uid(),'manual',p_title,now(),81) RETURNING id INTO reading;
  INSERT INTO public.agent_actions(user_id,tool_name,summary,undo_payload)
    VALUES(auth.uid(),'log_body_weight',p_title,jsonb_build_object('kind','log_body_weight','weight_id',reading));
END $$;
SET LOCAL ROLE service_role;
SELECT pg_temp.weigh_with_history('Action ' || i) FROM generate_series(1,3) i;
SELECT pg_temp.refused($q$SELECT pg_temp.weigh_with_history('One more')$q$);
RESET ROLE;
UPDATE public.storage_caps SET max_rows = 4, max_bytes = 10 WHERE table_name = 'agent_actions';
SET LOCAL ROLE service_role;
SELECT pg_temp.refused($q$SELECT pg_temp.weigh_with_history('Too big')$q$);
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.body_weight_measurements WHERE user_id = auth.uid()) = 3,
    'Neither a row nor a byte refusal saves a weigh-in without its Undo';
  ASSERT (SELECT array_agg(summary ORDER BY summary) FROM public.agent_actions WHERE user_id = auth.uid() AND tool_name = 'log_body_weight')
    = ARRAY['Action 1','Action 2','Action 3'], 'All three activities stay stored';
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF to_regprocedure('public.recent_agent_actions(integer)') IS NOT NULL THEN
    ASSERT (SELECT array_agg(a->>'summary' ORDER BY a->>'summary') FROM public.recent_agent_actions(20) a)
      = ARRAY['Action 1','Action 2','Action 3'], 'The updated app sees all three and no hidden history';
  END IF;
END $$;
INSERT INTO public.macro_target_changes (changed_at, old_calories, old_protein, old_carbs, old_fat, new_calories, new_protein, new_carbs, new_fat,
  expenditure_kcal, expenditure_confidence, logged_days, weigh_in_days)
SELECT '2001-01-01'::DATE + i, i, 1, 1, 1, 1, 1, 1, 1, 2000, 'learning', 1, 1 FROM generate_series(1, 3) i;
SELECT pg_temp.refused($q$INSERT INTO public.macro_target_changes (old_calories, old_protein, old_carbs, old_fat, new_calories, new_protein,
  new_carbs, new_fat, expenditure_kcal, expenditure_confidence, logged_days, weigh_in_days)
VALUES (4, 1, 1, 1, 1, 1, 1, 1, 2000, 'learning', 1, 1)$q$);
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT array_agg(old_calories ORDER BY changed_at) FROM public.macro_target_changes WHERE user_id = auth.uid())
    = ARRAY[1, 2, 3], 'No target history deleted';
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.agent_actions'::regclass AND attname = 'server_recorded') THEN
    ASSERT (SELECT count(*) FROM public.agent_actions WHERE NOT server_recorded AND user_id = auth.uid()) = 2000, 'Old activity preserved';
  END IF;
END $$;

-- ─── Fields that had no size limit ───────────────────────────────────────
CREATE FUNCTION pg_temp.too_big(p_constraint TEXT, p_statement TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_constraint TEXT;
BEGIN
  EXECUTE p_statement;
  RAISE EXCEPTION 'Accepted: %', p_constraint;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
  ASSERT v_constraint = p_constraint, 'Refused by ' || v_constraint;
END $$;
SELECT pg_temp.too_big('plan_schedules_weekdays_size', $q$INSERT INTO public.plan_schedules (user_id, split_id, start_date, weekdays)
  VALUES ('a0000000-0000-4000-8000-00000000000a', '50000000-0000-4000-8000-000000000001', '2001-01-01', array_fill(1, ARRAY[8]))$q$);
SELECT pg_temp.too_big('volume_landmarks_muscle_group_size', $q$INSERT INTO public.volume_landmarks (user_id, muscle_group) VALUES ('a0000000-0000-4000-8000-00000000000a', repeat('x', 61))$q$);
SELECT pg_temp.too_big('activity_sessions_custom_type_size', $q$INSERT INTO public.activity_sessions (user_id, activity_type, custom_type, date)
  VALUES ('a0000000-0000-4000-8000-00000000000a', 'other', 'Yoga' || repeat(' ', 100), '2001-01-01')$q$);
SELECT pg_temp.too_big('profiles_timezone_size', $q$UPDATE public.profiles SET timezone = 'UTC' || repeat(' ', 100) WHERE id = 'a0000000-0000-4000-8000-00000000000a'$q$);
INSERT INTO public.plan_schedules (user_id, split_id, start_date, weekdays)
VALUES ('a0000000-0000-4000-8000-00000000000a', '50000000-0000-4000-8000-000000000001', '2001-01-01', '{1,2,3,4,5,6,0}');

-- Deleting a full account still removes everything.
DELETE FROM auth.users WHERE id = 'a0000000-0000-4000-8000-00000000000a';
SET CONSTRAINTS ALL IMMEDIATE;
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM public.workouts WHERE user_id = 'a0000000-0000-4000-8000-00000000000a'), 'A is gone';
END $$;

ROLLBACK;
