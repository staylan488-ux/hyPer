-- The most entries of each kind one account can store.
--
-- 1. storage_caps: for each table, the most rows one account may have and the
--    most space its text and JSON may take. The SQL editor can change a cap at
--    once. The caps are far above years of heavy use.
-- 2. A trigger on each table refuses what would pass the cap (error 23514, which
--    the app already treats as final). It sits on the table, so it also covers the
--    Edge Functions and database functions that skip row-level security.
--    Existing records can be read, reduced and removed even above a cap.
-- 3. Protect history. A new assistant write must fit with its Undo.
-- 4. Size limits for the few fields that had none.
--
-- Before applying, check that no account is near a cap (docs/sign-up-and-limits.md).
-- Safe to run more than once: a cap changed in the SQL editor is kept.

-- Save the finished program in two batches. Delete omitted days and movements
-- first so a replacement never consumes two slots. Apply all changes to a
-- column together so a shorter name or note can make space for a longer one.
-- Retain only IDs already under this parent, including days linked to workouts.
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
SET search_path = ''
AS $$
DECLARE
  v_days JSONB;
  v_exercises JSONB;
BEGIN
  IF auth.jwt()->>'client_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Program changes require the app' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_approved_user() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  UPDATE public.splits
  SET name = p_name, description = p_description, days_per_week = p_days_per_week
  WHERE id = p_split_id AND user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT jsonb_agg(j.day || jsonb_build_object('id', coalesce(d.id, gen_random_uuid())))
    INTO v_days
    FROM jsonb_array_elements(p_days) j(day)
    LEFT JOIN public.split_days d ON d.split_id = p_split_id AND d.id = (j.day->>'id')::UUID;

  DELETE FROM public.split_days d WHERE d.split_id = p_split_id
    AND NOT EXISTS (SELECT FROM jsonb_array_elements(v_days) j WHERE (j->>'id')::UUID = d.id);
  INSERT INTO public.split_days AS kept (id, split_id, day_name, day_order)
    SELECT (j->>'id')::UUID, p_split_id, j->>'day_name', (j->>'day_order')::INTEGER
    FROM jsonb_array_elements(v_days) j
    ON CONFLICT (id) DO UPDATE SET day_name = excluded.day_name, day_order = excluded.day_order
      WHERE kept.split_id = p_split_id;

  SELECT jsonb_agg(x.entry || jsonb_build_object('id', coalesce(e.id, gen_random_uuid()), 'split_day_id', d->>'id'))
    INTO v_exercises
    FROM jsonb_array_elements(v_days) d
    CROSS JOIN LATERAL jsonb_array_elements(d->'exercises') x(entry)
    LEFT JOIN public.split_exercises e ON e.split_day_id = (d->>'id')::UUID AND e.id = (x.entry->>'id')::UUID;

  DELETE FROM public.split_exercises e USING public.split_days d
    WHERE d.id = e.split_day_id AND d.split_id = p_split_id
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(v_exercises) j WHERE (j->>'id')::UUID = e.id);
  INSERT INTO public.split_exercises AS kept (id, split_day_id, exercise_id, target_sets, target_reps_min,
      target_reps_max, exercise_order, notes, superset_group_id)
    SELECT (j->>'id')::UUID, (j->>'split_day_id')::UUID, (j->>'exercise_id')::UUID,
      (j->>'target_sets')::INTEGER, (j->>'target_reps_min')::INTEGER, (j->>'target_reps_max')::INTEGER,
      (j->>'exercise_order')::INTEGER, j->>'notes', nullif(j->>'superset_group_id','')::UUID
    FROM jsonb_array_elements(v_exercises) j
    ON CONFLICT (id) DO UPDATE SET exercise_id = excluded.exercise_id, target_sets = excluded.target_sets,
      target_reps_min = excluded.target_reps_min, target_reps_max = excluded.target_reps_max,
      exercise_order = excluded.exercise_order, notes = excluded.notes, superset_group_id = excluded.superset_group_id
      WHERE kept.split_day_id = excluded.split_day_id;
END;
$$;

-- ─── 1. The caps ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.storage_caps (
  table_name TEXT PRIMARY KEY,
  max_rows INTEGER NOT NULL CHECK (max_rows >= 0),
  -- Text, JSON and other fields without a fixed size, as stored (compressed).
  -- NULL: every field is small, so the rows are limit enough.
  max_bytes BIGINT CHECK (max_bytes IS NULL OR max_bytes >= 0)
);

ALTER TABLE public.storage_caps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storage_caps FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.storage_caps TO service_role;

INSERT INTO public.storage_caps (table_name, max_rows, max_bytes) VALUES
  ('foods', 30000, 20000000),
  ('nutrition_logs', 60000, 10000000),
  ('nutrition_groups', 20000, NULL),
  ('nutrition_import_batches', 500, 1000000),
  ('body_weight_measurements', 20000, 5000000),
  ('exercises', 1000, 1000000),
  ('splits', 200, 1000000),
  ('split_days', 2000, 1000000),
  ('split_exercises', 20000, 5000000),
  ('workouts', 10000, 10000000),
  ('sets', 100000, NULL),
  ('workout_day_plans', 10000, 10000000),
  ('flex_day_templates', 500, 2000000),
  ('activity_sessions', 20000, 10000000),
  ('activity_segments', 40000, 20000000),
  ('volume_landmarks', 100, NULL),
  -- Do not delete history automatically.
  ('agent_actions', 2000, 10000000),
  ('macro_target_changes', 1000, NULL)
ON CONFLICT (table_name) DO NOTHING;

-- ─── 2. Refusing past a cap ──────────────────────────────────────────────

-- Count each affected account once per statement, including bulk upserts.
-- Compare stored bytes on BOTH sides of an edit. A shorter string can take
-- more space if it compresses less well. Above a lowered cap an account can
-- still change values that don't increase the excess.
CREATE OR REPLACE FUNCTION public.enforce_storage_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cap public.storage_caps;
  v_from TEXT := '%s t';
  v_owner TEXT := 't.user_id';
  v_counted TEXT := 'true';
  v_stored TEXT := '0';
  v_entries TEXT;
  v_delta TEXT;
  v_change RECORD;
  v_rows BIGINT;
  v_bytes BIGINT;
  v_label TEXT;
BEGIN
  SELECT * INTO v_cap FROM public.storage_caps WHERE table_name = TG_TABLE_NAME;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF TG_TABLE_NAME IN ('sets', 'workout_day_plans') THEN
    v_from := '%s t JOIN public.workouts o ON o.id = t.workout_id';
    v_owner := 'o.user_id';
  ELSIF TG_TABLE_NAME = 'split_days' THEN
    v_from := '%s t JOIN public.splits o ON o.id = t.split_id';
    v_owner := 'o.user_id';
  ELSIF TG_TABLE_NAME = 'split_exercises' THEN
    v_from := '%s t JOIN public.split_days d ON d.id = t.split_day_id JOIN public.splits o ON o.id = d.split_id';
    v_owner := 'o.user_id';
  ELSIF TG_TABLE_NAME = 'agent_actions' AND EXISTS (
    SELECT FROM pg_catalog.pg_attribute WHERE attrelid = TG_RELID AND attname = 'server_recorded' AND NOT attisdropped
  ) THEN
    -- Once direct writes are revoked the old, unverified history is frozen.
    -- No client timestamps can displace an Undo. The new allowance is for
    -- verified actions only. Before the cutover every entry counts.
    v_counted := 't.server_recorded';
  END IF;

  IF v_cap.max_bytes IS NOT NULL THEN
    SELECT coalesce(string_agg(format('coalesce(pg_column_size(t.%I), 0)', attname), ' + '), '0')
    INTO v_stored FROM pg_catalog.pg_attribute
    WHERE attrelid = TG_RELID AND attnum > 0 AND NOT attisdropped AND attlen = -1;
  END IF;

  v_entries := format('SELECT %s AS owner, (%s)::bigint AS bytes FROM ', v_owner, v_stored)
    || v_from || ' WHERE ' || v_counted;
  IF TG_OP = 'UPDATE' THEN
    -- The NEW transition table can still hold the uncompressed input. Read
    -- the saved versions by primary key. OLD is the previous stored tuple.
    v_delta := 'SELECT owner, 1 AS added, bytes FROM (' || format(v_entries, format('public.%I', TG_TABLE_NAME))
      || ' AND t.id IN (SELECT id FROM new_rows)) n UNION ALL SELECT owner, -1, -bytes FROM ('
      || format(v_entries, 'old_rows') || ') o';
  ELSE
    v_delta := 'SELECT owner, 1 AS added, bytes FROM (' || format(v_entries, 'new_rows') || ') n';
  END IF;

  FOR v_change IN EXECUTE
    'SELECT owner, sum(added) AS added, sum(bytes) AS growth FROM (' || v_delta || ') changes
     WHERE owner IS NOT NULL GROUP BY owner HAVING sum(added) > 0 OR sum(bytes) > 0 ORDER BY owner'
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('storage_caps:' || v_change.owner, 0));
    EXECUTE 'SELECT count(*), sum(bytes) FROM (' || format(v_entries, format('public.%I', TG_TABLE_NAME))
      || ') entries WHERE owner = $1' INTO v_rows, v_bytes USING v_change.owner;
    IF (v_change.added > 0 AND v_rows > v_cap.max_rows)
       OR (v_change.growth > 0 AND v_bytes > v_cap.max_bytes) THEN
      v_label := CASE TG_TABLE_NAME
        WHEN 'agent_actions' THEN 'assistant activity'
        WHEN 'split_days' THEN 'program days'
        WHEN 'split_exercises' THEN 'program exercises'
        WHEN 'splits' THEN 'programs'
        WHEN 'nutrition_logs' THEN 'food diary entries'
        WHEN 'nutrition_groups' THEN 'meal groups'
        WHEN 'macro_target_changes' THEN 'target history'
        WHEN 'body_weight_measurements' THEN 'weigh-ins'
        ELSE replace(TG_TABLE_NAME, '_', ' ') END;
      RAISE EXCEPTION 'This account has reached its storage limit for %. Email support@thehyper.app for help keeping your history.', v_label
        USING ERRCODE = 'check_violation', CONSTRAINT = 'storage_cap', TABLE = TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_storage_cap() FROM PUBLIC, anon, authenticated;

-- ─── 3. Attach the checks, including histories ────────────────────────────
-- Never silently delete an existing entry or the Undo from a successful save.
-- The exception cancels the associated change in the same transaction.
DROP TRIGGER IF EXISTS keep_newest_rows ON public.agent_actions;
DROP TRIGGER IF EXISTS keep_newest_rows ON public.macro_target_changes;
DROP FUNCTION IF EXISTS public.keep_newest_rows();

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN SELECT * FROM public.storage_caps LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS storage_cap_insert ON public.%I', c.table_name);
    EXECUTE format('CREATE TRIGGER storage_cap_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_storage_cap()', c.table_name);
    EXECUTE format('DROP TRIGGER IF EXISTS storage_cap_update ON public.%I', c.table_name);
    EXECUTE format('CREATE TRIGGER storage_cap_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_storage_cap()', c.table_name);
  END LOOP;
END
$$;

-- ─── 4. The fields that had no size limit ────────────────────────────────
-- Validate on installation so an overlooked old value cannot silently block
-- later edits. Check existing accounts first, including untrimmed text.

ALTER TABLE public.plan_schedules DROP CONSTRAINT IF EXISTS plan_schedules_weekdays_size;
ALTER TABLE public.plan_schedules ADD CONSTRAINT plan_schedules_weekdays_size CHECK (cardinality(weekdays) <= 7);
ALTER TABLE public.volume_landmarks DROP CONSTRAINT IF EXISTS volume_landmarks_muscle_group_size;
ALTER TABLE public.volume_landmarks ADD CONSTRAINT volume_landmarks_muscle_group_size CHECK (char_length(muscle_group) <= 60);
ALTER TABLE public.activity_sessions DROP CONSTRAINT IF EXISTS activity_sessions_custom_type_size;
ALTER TABLE public.activity_sessions ADD CONSTRAINT activity_sessions_custom_type_size CHECK (char_length(custom_type) <= 100);
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_timezone_size;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_timezone_size CHECK (char_length(timezone) <= 100);
