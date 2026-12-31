-- Shares of the daily AI budget. Run with psql -X -v ON_ERROR_STOP=1 against a
-- disposable LOCAL Supabase database after 20261228090000_ai_budget_shares.sql.
-- All fixtures roll back.
--
-- A and B have been here for months. N1 to N3 just signed up. One account, or any
-- number of new ones, must never use up what the others need, and a request
-- that died must not release money it may have spent.
BEGIN;

UPDATE public.app_config
SET signup_mode = 'open', ai_enabled = TRUE, ai_daily_budget_usd = 5,
    ai_daily_budget_per_user_usd = 1.25, ai_new_accounts_budget_percent = 50;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-00000000000a', 'share.a@example.com'),
  ('b0000000-0000-4000-8000-00000000000b', 'share.b@example.com'),
  ('c0000000-0000-4000-8000-000000000001', 'share.n1@example.com'),
  ('c0000000-0000-4000-8000-000000000002', 'share.n2@example.com'),
  ('c0000000-0000-4000-8000-000000000003', 'share.n3@example.com');
UPDATE public.approved_users SET approved_at = now() - interval '60 days'
WHERE user_id IN ('a0000000-0000-4000-8000-00000000000a', 'b0000000-0000-4000-8000-00000000000b');

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.release_stale_ai_spend(date)', 'public.apply_ai_cost(text,bigint,boolean)',
                           'public.claim_food_analysis(uuid,text,date,bigint,text,text,integer,uuid)',
                           'public.cancel_food_analysis(text,uuid)', 'public.ai_saved_cost(jsonb)', 'public.ai_spend_left(date, uuid)',
                           'public.ai_budget_status(date, uuid)', 'public.claim_ai_spend(text, uuid, text, date, bigint)'] LOOP
    ASSERT NOT has_function_privilege('authenticated', f, 'EXECUTE'), 'Clients cannot call ' || f;
    ASSERT NOT has_function_privilege('anon', f, 'EXECUTE'), 'Signed-out callers cannot call ' || f;
  END LOOP;
  ASSERT to_regprocedure('public.ai_budget_status(date)') IS NULL, 'One version of ai_budget_status';
END $$;

-- ─── One account's share ─────────────────────────────────────────────────
SET LOCAL ROLE service_role;
DO $$
DECLARE
  a CONSTANT UUID := 'a0000000-0000-4000-8000-00000000000a';
  b CONSTANT UUID := 'b0000000-0000-4000-8000-00000000000b';
  day CONSTANT DATE := '2001-03-01';
BEGIN
  ASSERT public.claim_ai_spend('a1', a, 'food-analysis', day, 400000) = 'claimed', 'A: first';
  ASSERT public.claim_ai_spend('a2', a, 'food-analysis', day, 400000) = 'claimed', 'A: second';
  ASSERT public.claim_ai_spend('a3', a, 'food-analysis', day, 400000) = 'claimed', 'A: third';
  ASSERT public.claim_ai_spend('a4', a, 'food-analysis', day, 400000) = 'account_exhausted', 'A is at its share';
  ASSERT public.claim_ai_spend('a5', a, 'interpret-serving', day, 50000) = 'claimed', 'A: exactly to its share';
  ASSERT (public.ai_budget_status(day, a) ->> 'account_left_micros')::BIGINT = 0, 'A has nothing left';
  ASSERT public.ai_budget_status(day, a) -> 'new_accounts_left_micros' = 'null'::JSONB, 'A is not new';
  ASSERT (public.ai_budget_status(day, b) ->> 'account_left_micros')::BIGINT = 1250000, 'B has all of its own';
  ASSERT public.claim_ai_spend('b1', b, 'food-analysis', day, 400000) = 'claimed', 'B is not affected';
  -- The real cost makes room again.
  ASSERT public.settle_ai_spend('a1', 30000), 'Settled';
  ASSERT public.claim_ai_spend('a4', a, 'food-analysis', day, 300000) = 'claimed', 'A runs again';
  ASSERT public.claim_ai_spend('a6', a, 'food-analysis', day + 1, 400000) = 'claimed', 'A new day starts over';
  -- Today's function asks without an account; it still gets its answer.
  ASSERT (public.ai_budget_status(p_usage_date => day) ->> 'committed_micros')::BIGINT = 1580000, 'The day total';
  -- The owner raises one account.
  UPDATE public.approved_users SET ai_daily_budget_usd = 3 WHERE user_id = a;
  ASSERT public.claim_ai_spend('a7', a, 'food-analysis', day, 400000) = 'claimed', 'A has more now';
  UPDATE public.approved_users SET ai_daily_budget_usd = 0 WHERE user_id = a;
  ASSERT public.claim_ai_spend('a8', a, 'food-analysis', day, 1) = 'account_exhausted', 'Zero means none';
  -- Everyone's budget is still the last stop.
  UPDATE public.app_config SET ai_daily_budget_usd = 2;
  ASSERT public.claim_ai_spend('b2', b, 'food-analysis', day, 400000) = 'exhausted', 'The day is full';
  UPDATE public.app_config SET ai_daily_budget_usd = 5;
END $$;
RESET ROLE;

-- ─── New accounts together ───────────────────────────────────────────────
SET LOCAL ROLE service_role;
DO $$
DECLARE
  b CONSTANT UUID := 'b0000000-0000-4000-8000-00000000000b';
  n UUID[] := ARRAY['c0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003'];
  day CONSTANT DATE := '2001-03-05';
BEGIN
  FOR i IN 0..5 LOOP
    ASSERT public.claim_ai_spend('n' || i, n[i % 2 + 1], 'food-analysis', day, 400000) = 'claimed', 'New accounts: ' || i;
  END LOOP;
  ASSERT public.claim_ai_spend('n6', n[3], 'food-analysis', day, 400000) = 'new_accounts_exhausted', 'New accounts are at their half';
  ASSERT (public.ai_budget_status(day, n[3]) ->> 'new_accounts_left_micros')::BIGINT = 100000, 'What new accounts have left';
  ASSERT public.claim_ai_spend('b-day', b, 'food-analysis', day, 400000) = 'claimed', 'B still runs';
END $$;
RESET ROLE;
-- Deleting an account and signing up again does not hand its spend back.
DELETE FROM auth.users WHERE id = 'c0000000-0000-4000-8000-000000000001';
SET LOCAL ROLE service_role;
DO $$
BEGIN
  ASSERT public.claim_ai_spend('n7', 'c0000000-0000-4000-8000-000000000003', 'food-analysis', '2001-03-05', 400000) = 'new_accounts_exhausted', 'A deleted account''s spend still counts';
END $$;
RESET ROLE;

-- ─── A request that died ─────────────────────────────────────────────────
SET LOCAL ROLE service_role;
SELECT public.claim_ai_spend('dead-' || i, 'b0000000-0000-4000-8000-00000000000b', 'food-analysis', '2001-03-09', 400000) FROM generate_series(1, 3) i;
RESET ROLE;
DO $$
BEGIN
  ASSERT (public.ai_budget_status('2001-03-09', 'b0000000-0000-4000-8000-00000000000b') ->> 'account_left_micros')::BIGINT = 50000, 'Running requests hold their reservations';
END $$;
UPDATE public.ai_spend_claims SET created_at = now() - interval '14 minutes' WHERE claim_key = 'dead-1';
UPDATE public.ai_spend_claims SET created_at = now() - interval '16 minutes' WHERE claim_key IN ('dead-2', 'dead-3');
SET LOCAL ROLE service_role;
DO $$
DECLARE v_status JSONB := public.ai_budget_status('2001-03-09', 'b0000000-0000-4000-8000-00000000000b');
BEGIN
  ASSERT (v_status ->> 'committed_micros')::BIGINT = 1200000, 'Unknown costs retain the full hold';
  ASSERT (SELECT count(*) = 2 FROM public.ai_spend_claims WHERE provisional AND claim_key LIKE 'dead-%'), 'Closed as estimates';
  ASSERT public.ai_budget_status('2001-03-09', 'b0000000-0000-4000-8000-00000000000b') = v_status, 'Closed once';
  ASSERT public.settle_ai_spend('dead-2', 180000), 'Accept a late actual charge';
  ASSERT NOT public.settle_ai_spend('dead-2', 5), 'Do not replace a confirmed charge';
  ASSERT public.settle_ai_spend('dead-1', 5), 'The running one settles as usual';
  ASSERT (public.ai_budget_status('2001-03-09')->>'committed_micros')::bigint = 580005;
END $$;
RESET ROLE;

-- A lost cost update with the analysis saved. Simulate a result from before
-- the independent result trigger, then run the next day's first check.
ALTER TABLE public.food_analysis_ledger DISABLE TRIGGER settle_saved_analysis;
DO $$
DECLARE
  u UUID := 'b0000000-0000-4000-8000-00000000000b';
  k TEXT := 'food-v1/' || u || '/2001-03-10/results/' || repeat('a',64) || '.json';
BEGIN
  ASSERT public.claim_ai_spend(k,u,'food-analysis','2001-03-10',400000) = 'claimed';
  INSERT INTO public.food_analysis_ledger(path,user_id,value)
    VALUES (k,u,'{"body":{"usage":{"estimatedTokenUsd":0.164,"webResearch":{"estimatedUsd":0.016}}}}');
  UPDATE public.ai_spend_claims SET created_at = now() - interval '16 minutes' WHERE claim_key=k;
  PERFORM public.ai_budget_status('2001-03-11',u);
  ASSERT (SELECT cost_micros = 180000 AND NOT provisional FROM public.ai_spend_claims WHERE claim_key=k);
  ASSERT (SELECT committed_micros = 180000 FROM public.ai_spend_daily WHERE usage_date = '2001-03-10');
  ASSERT NOT public.settle_ai_spend(k,100000);
  ASSERT public.ai_saved_cost('{"body":{"usage":{"estimatedTokenUsd":null,"maxTokenUsd":0.06036}}}') = 60360;
  ASSERT public.ai_saved_cost('{"body":{"usage":{"estimatedTokenUsd":0.10,"webResearch":{}}}}') IS NULL;
END $$;
ALTER TABLE public.food_analysis_ledger ENABLE TRIGGER settle_saved_analysis;

-- The service takes money, the attempt and the right to run this meal together.
SET LOCAL ROLE service_role;
DO $$
DECLARE
  u UUID := 'b0000000-0000-4000-8000-00000000000b';
  d DATE := '2001-03-12';
  base TEXT := 'food-v1/' || u || '/' || d || '/';
  ticket UUID := gen_random_uuid();
  id TEXT := repeat('b',64);
  k TEXT := base || 'results/' || id || '.json';
BEGIN
  ASSERT public.claim_food_analysis(u,'interpret-serving',d,50000,id,'v1',0,ticket) = 'disabled';
  ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,id,'v1',0,ticket) = 'claimed';
  ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,id,'v1',1,gen_random_uuid()) = 'duplicate';
  ASSERT NOT public.cancel_food_analysis(k,gen_random_uuid()), 'Wrong caller cannot free the reservation';
  ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,repeat('c',64),'v1',0,gen_random_uuid()) = 'slot_taken';
  ASSERT (SELECT committed_micros = 400000 AND requests = 1 FROM public.ai_spend_daily WHERE usage_date=d);
  ASSERT public.cancel_food_analysis(k,ticket), 'A lost reply before work starts releases all three';
  ASSERT (SELECT count(*) = 0 FROM public.food_analysis_ledger WHERE path LIKE base||'%');
  ASSERT (SELECT committed_micros = 0 AND requests = 0 FROM public.ai_spend_daily WHERE usage_date=d);
  FOR i IN 0..2 LOOP
    ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,repeat(i::text,64),'v1',i,gen_random_uuid()) = 'claimed';
  END LOOP;
  ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,id,'v1',3,ticket) = 'account_exhausted';
  ASSERT (SELECT count(*) = 3 FROM public.food_analysis_ledger WHERE path LIKE base||'slots/%');
  ASSERT NOT EXISTS (SELECT 1 FROM public.food_analysis_ledger WHERE path LIKE base||'%'||id||'%');
  ASSERT public.settle_ai_spend(base||'results/'||repeat('0',64)||'.json',10000);
  ASSERT public.claim_food_analysis(u,'food-analysis',d,400000,id,'v1',3,ticket) = 'claimed';
  INSERT INTO public.food_analysis_ledger(path,user_id,value) VALUES (k,u,'{"body":{"usage":{"estimatedTokenUsd":0.18}}}');
  ASSERT (SELECT cost_micros = 180000 FROM public.ai_spend_claims WHERE claim_key=k), 'Saved result alone settles 18 cents';
  ASSERT NOT public.cancel_food_analysis(k,ticket);
END $$;
RESET ROLE;

-- Even an accidentally raised setting cannot pass the absolute ceiling.
UPDATE public.app_config SET ai_daily_budget_usd = 500, ai_daily_budget_per_user_usd = 500, ai_new_accounts_budget_percent = 100;
DO $$
BEGIN
  ASSERT public.claim_ai_spend('firm-cap',NULL,'food-analysis','2001-03-13',5000000) = 'claimed';
  ASSERT public.claim_ai_spend('one-more',NULL,'food-analysis','2001-03-13',1) = 'exhausted';
  ASSERT (public.ai_budget_status('2001-03-13')->>'budget_micros')::bigint = 5000000;
END $$;
ROLLBACK;
