-- The most entries of each kind one account can store.
--
-- 1. storage_caps: for each table, the most rows one account may have and the
--    most space its text and JSON may take. The SQL editor can change a cap at
--    once. The caps are far above years of heavy use.
-- 2. A trigger on each table refuses what would pass the cap (error 23514, which
--    the app already treats as final). It sits on the table, so it also covers the
--    Edge Functions and database functions that skip row-level security.
--    Reading, changing and deleting what is already there keeps working, also
--    for an account above a cap.
-- 3. The two histories an account cannot delete from (assistant activity and
--    target changes) drop their oldest rows instead of refusing new ones.
-- 4. Size limits for the few fields that had none.
--
-- Before applying, check that no account is near a cap (docs/sign-up-and-limits.md).
-- Safe to run more than once: a cap changed in the SQL editor is kept.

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
  -- Kept rather than refused: the newest this many.
  ('agent_actions', 2000, 10000000),
  ('macro_target_changes', 1000, NULL)
ON CONFLICT (table_name) DO NOTHING;

-- ─── 2. Refusing past a cap ──────────────────────────────────────────────

-- Runs once per statement, after it, with the rows it added or changed. So an
-- upsert of entries that already exist passes at the cap, and a bulk import
-- counts once.
CREATE OR REPLACE FUNCTION public.enforce_storage_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cap public.storage_caps;
  -- %s is the table itself or the statement's rows.
  v_from TEXT := '%s t';
  v_owner TEXT := 't.user_id';
  v_stored TEXT;
  v_length TEXT;
  v_touched TEXT;
  v_user UUID;
  v_rows BIGINT;
  v_bytes BIGINT;
BEGIN
  SELECT * INTO v_cap FROM public.storage_caps WHERE table_name = TG_TABLE_NAME;
  IF NOT FOUND OR (TG_OP = 'UPDATE' AND v_cap.max_bytes IS NULL) THEN
    RETURN NULL;
  END IF;

  -- These belong to an account through their workout or program.
  IF TG_TABLE_NAME IN ('sets', 'workout_day_plans') THEN
    v_from := '%s t JOIN public.workouts o ON o.id = t.workout_id';
    v_owner := 'o.user_id';
  ELSIF TG_TABLE_NAME = 'split_days' THEN
    v_from := '%s t JOIN public.splits o ON o.id = t.split_id';
    v_owner := 'o.user_id';
  ELSIF TG_TABLE_NAME = 'split_exercises' THEN
    v_from := '%s t JOIN public.split_days d ON d.id = t.split_day_id JOIN public.splits o ON o.id = d.split_id';
    v_owner := 'o.user_id';
  END IF;

  -- Every column without a fixed size, so one added later counts too.
  SELECT string_agg(format('coalesce(pg_column_size(t.%I), 0)', attname), ' + '),
         string_agg(format('coalesce(octet_length(t.%I::TEXT), 0)', attname), ' + ')
  INTO v_stored, v_length
  FROM pg_catalog.pg_attribute
  WHERE attrelid = TG_RELID AND attnum > 0 AND NOT attisdropped AND attlen = -1;

  IF TG_OP = 'INSERT' THEN
    v_touched := format('SELECT DISTINCT %s AS owner FROM ' || v_from, v_owner, 'new_rows');
  ELSE
    -- Only a change that makes the account's text longer can be refused.
    v_touched := format('SELECT owner FROM (SELECT %1$s AS owner, %2$s AS size FROM ' || replace(v_from, '%s', 'new_rows')
      || ' UNION ALL SELECT %1$s, -(%2$s) FROM ' || replace(v_from, '%s', 'old_rows')
      || ') change GROUP BY owner HAVING sum(size) > 0', v_owner, v_length);
  END IF;

  FOR v_user IN EXECUTE 'SELECT owner FROM (' || v_touched || ') touched WHERE owner IS NOT NULL ORDER BY owner' LOOP
    -- One at a time per account: the next count sees what this one adds.
    PERFORM pg_advisory_xact_lock(hashtextextended('storage_caps:' || v_user, 0));
    EXECUTE format('SELECT count(*), sum(%s) FROM ' || v_from || ' WHERE %s = $1',
      CASE WHEN v_cap.max_bytes IS NULL THEN '0' ELSE v_stored END, format('public.%I', TG_TABLE_NAME), v_owner)
    INTO v_rows, v_bytes USING v_user;
    IF (TG_OP = 'INSERT' AND v_rows > v_cap.max_rows) OR v_bytes > v_cap.max_bytes THEN
      RAISE EXCEPTION 'This account has reached its storage limit for %', TG_TABLE_NAME
        USING ERRCODE = 'check_violation', CONSTRAINT = 'storage_cap', TABLE = TG_TABLE_NAME,
              HINT = 'Delete entries that are no longer needed to add new ones.';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

-- ─── 3. Keeping only the newest ──────────────────────────────────────────

-- The argument is the column that says when a row was written.
CREATE OR REPLACE FUNCTION public.keep_newest_rows()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cap public.storage_caps;
  v_stored TEXT;
  v_user UUID;
BEGIN
  SELECT * INTO v_cap FROM public.storage_caps WHERE table_name = TG_TABLE_NAME;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT string_agg(format('coalesce(pg_column_size(%I), 0)', attname), ' + ') INTO v_stored
  FROM pg_catalog.pg_attribute
  WHERE attrelid = TG_RELID AND attnum > 0 AND NOT attisdropped AND attlen = -1;

  FOR v_user IN SELECT DISTINCT user_id FROM new_rows ORDER BY user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('storage_caps:' || v_user, 0));
    EXECUTE format(
      'DELETE FROM public.%1$I WHERE id IN (
         SELECT id FROM (
           SELECT id, row_number() OVER newest AS place, sum(%2$s) OVER newest AS bytes
           FROM public.%1$I WHERE user_id = $1 WINDOW newest AS (ORDER BY %3$I DESC, id)
         ) ranked WHERE place > $2 OR (place > 1 AND bytes > $3))',
      TG_TABLE_NAME, coalesce(v_stored, '0'), TG_ARGV[0])
    USING v_user, v_cap.max_rows, v_cap.max_bytes;
  END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_storage_cap() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.keep_newest_rows() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN SELECT * FROM public.storage_caps WHERE table_name NOT IN ('agent_actions', 'macro_target_changes') LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS storage_cap_insert ON public.%I', c.table_name);
    EXECUTE format('CREATE TRIGGER storage_cap_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_storage_cap()', c.table_name);
    EXECUTE format('DROP TRIGGER IF EXISTS storage_cap_update ON public.%I', c.table_name);
    IF c.max_bytes IS NOT NULL THEN
      EXECUTE format('CREATE TRIGGER storage_cap_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
        FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_storage_cap()', c.table_name);
    END IF;
  END LOOP;
END
$$;

DROP TRIGGER IF EXISTS keep_newest_rows ON public.agent_actions;
CREATE TRIGGER keep_newest_rows AFTER INSERT ON public.agent_actions REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.keep_newest_rows('created_at');
DROP TRIGGER IF EXISTS keep_newest_rows ON public.macro_target_changes;
CREATE TRIGGER keep_newest_rows AFTER INSERT ON public.macro_target_changes REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.keep_newest_rows('changed_at');

-- ─── 4. The fields that had no size limit ────────────────────────────────
-- NOT VALID, as the limits in 20261111120000: new and changed rows only. The time
-- zone and the custom activity name were measured after trimming spaces.

ALTER TABLE public.plan_schedules DROP CONSTRAINT IF EXISTS plan_schedules_weekdays_size;
ALTER TABLE public.plan_schedules ADD CONSTRAINT plan_schedules_weekdays_size CHECK (cardinality(weekdays) <= 7) NOT VALID;
ALTER TABLE public.volume_landmarks DROP CONSTRAINT IF EXISTS volume_landmarks_muscle_group_size;
ALTER TABLE public.volume_landmarks ADD CONSTRAINT volume_landmarks_muscle_group_size CHECK (char_length(muscle_group) <= 60) NOT VALID;
ALTER TABLE public.activity_sessions DROP CONSTRAINT IF EXISTS activity_sessions_custom_type_size;
ALTER TABLE public.activity_sessions ADD CONSTRAINT activity_sessions_custom_type_size CHECK (char_length(custom_type) <= 100) NOT VALID;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_timezone_size;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_timezone_size CHECK (char_length(timezone) <= 100) NOT VALID;
