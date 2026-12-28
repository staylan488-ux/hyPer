-- A fair share of the daily AI budget for each account, and no reservation held
-- past its request. Builds on 20261111120000_public_signup_hardening.sql.
--
-- 1. Each account may hold at most ai_daily_budget_per_user_usd of a day
--    (approved_users.ai_daily_budget_usd raises or lowers it for one account).
-- 2. Accounts approved less than 7 days ago may together hold at most
--    ai_new_accounts_budget_percent of the budget, which leaves the rest to
--    everyone else. What a deleted account spent counts here too.
-- 3. A reservation still open after 15 minutes belongs to a request that died
--    (an Edge Function runs for at most 400 seconds). It is closed at a quarter
--    of its size, about what the one AI call it was waiting for can have cost.
--
-- The budget for everyone stays as the last stop.
--
-- Apply this before deploying analyze-food-trial: the new function needs it. The
-- deployed one keeps working with it. Safe to run more than once.

ALTER TABLE public.app_config
  ADD COLUMN IF NOT EXISTS ai_daily_budget_per_user_usd NUMERIC(8, 2) NOT NULL DEFAULT 1.25
    CHECK (ai_daily_budget_per_user_usd >= 0 AND ai_daily_budget_per_user_usd <= 500),
  ADD COLUMN IF NOT EXISTS ai_new_accounts_budget_percent INTEGER NOT NULL DEFAULT 50
    CHECK (ai_new_accounts_budget_percent BETWEEN 0 AND 100);

-- NULL: the share in app_config.
ALTER TABLE public.approved_users
  ADD COLUMN IF NOT EXISTS ai_daily_budget_usd NUMERIC(8, 2)
    CHECK (ai_daily_budget_usd IS NULL OR (ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 500));

-- Closes the day's reservations whose request died without settling.
CREATE OR REPLACE FUNCTION public.release_stale_ai_spend(p_usage_date DATE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_freed BIGINT;
BEGIN
  -- Usually there is nothing to do: look before locking the day.
  IF NOT EXISTS (
    SELECT 1 FROM public.ai_spend_claims
    WHERE usage_date = p_usage_date AND cost_micros IS NULL AND created_at < now() - interval '15 minutes'
  ) THEN
    RETURN;
  END IF;
  -- Lock the day first, in the same order as claim_ai_spend and settle_ai_spend.
  PERFORM 1 FROM public.ai_spend_daily WHERE usage_date = p_usage_date FOR UPDATE;
  WITH closed AS (
    UPDATE public.ai_spend_claims
    SET cost_micros = ceil(reserved_micros / 4.0)::BIGINT, settled_at = now()
    WHERE usage_date = p_usage_date AND cost_micros IS NULL AND created_at < now() - interval '15 minutes'
    RETURNING reserved_micros - cost_micros AS freed
  )
  SELECT coalesce(sum(freed), 0) INTO v_freed FROM closed;
  UPDATE public.ai_spend_daily
  SET committed_micros = greatest(0, committed_micros - v_freed), updated_at = now()
  WHERE usage_date = p_usage_date;
END;
$$;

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
    SELECT (ai_daily_budget_usd * 1000000)::BIGINT AS budget,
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
      'budget_micros', coalesce((c.ai_daily_budget_usd * 1000000)::BIGINT, 0),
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

  INSERT INTO public.ai_spend_daily (usage_date) VALUES (p_usage_date)
  ON CONFLICT (usage_date) DO NOTHING;
  PERFORM 1 FROM public.ai_spend_daily WHERE usage_date = p_usage_date FOR UPDATE;
  PERFORM public.release_stale_ai_spend(p_usage_date);

  IF EXISTS (SELECT 1 FROM public.ai_spend_claims WHERE claim_key = p_claim_key) THEN
    RETURN 'duplicate';
  END IF;
  SELECT * INTO v_left FROM public.ai_spend_left(p_usage_date, p_user_id);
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

REVOKE ALL ON FUNCTION public.release_stale_ai_spend(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_spend_left(DATE, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_budget_status(DATE, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ai_spend(TEXT, UUID, TEXT, DATE, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_budget_status(DATE, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ai_spend(TEXT, UUID, TEXT, DATE, BIGINT) TO service_role;
