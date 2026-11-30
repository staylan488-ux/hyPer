-- MCP food & timezone improvements:
-- 1. Optional IANA timezone on public.profiles so MCP tools (get_day_summary,
--    log_food) default to the user's local calendar date instead of UTC.
-- 2. Widen public.agent_actions.tool_name CHECK to include create_food and
--    update_food so saved-food creations/edits get Recent activity + 1-tap Undo.
--
-- Safe to run more than once.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS timezone TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_timezone_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_timezone_check
      CHECK (timezone IS NULL OR char_length(btrim(timezone)) BETWEEN 1 AND 80);
  END IF;
END
$$;

DO $$
BEGIN
  IF to_regclass('public.agent_actions') IS NOT NULL THEN
    ALTER TABLE public.agent_actions
      DROP CONSTRAINT IF EXISTS agent_actions_tool_name_check;
    ALTER TABLE public.agent_actions
      ADD CONSTRAINT agent_actions_tool_name_check
      CHECK (
        tool_name IN (
          'log_food',
          'update_food_log',
          'delete_food_log',
          'log_body_weight',
          'create_food',
          'update_food'
        )
      );
  END IF;
END
$$;
