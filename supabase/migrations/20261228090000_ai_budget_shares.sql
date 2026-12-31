-- A daily ceiling, with smaller shares for individuals and recent signups.
-- Apply immediately before updating analyze-food-trial. Its new entry point
-- takes the attempt, the request and the money together. Existing links between
-- results and claim keys let us recover a missing settlement after a crash.
-- Safe to replay. All costs and holds below are in millionths of a dollar.

ALTER TABLE public.app_config
  ADD COLUMN IF NOT EXISTS ai_daily_budget_per_user_usd NUMERIC(8, 2) NOT NULL DEFAULT 1.25
    CHECK (ai_daily_budget_per_user_usd >= 0 AND ai_daily_budget_per_user_usd <= 500),
  ADD COLUMN IF NOT EXISTS ai_new_accounts_budget_percent INTEGER NOT NULL DEFAULT 50
    CHECK (ai_new_accounts_budget_percent BETWEEN 0 AND 100);

-- NULL: the share in app_config.
ALTER TABLE public.approved_users
  ADD COLUMN IF NOT EXISTS ai_daily_budget_usd NUMERIC(8, 2)
    CHECK (ai_daily_budget_usd IS NULL OR (ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 500));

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
