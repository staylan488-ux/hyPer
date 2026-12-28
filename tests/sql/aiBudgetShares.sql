-- Shares of the daily AI budget. Run with psql -X -v ON_ERROR_STOP=1 against a
-- disposable LOCAL Supabase database after 20261228090000_ai_budget_shares.sql.
-- All fixtures roll back.
--
-- A and B have been here for months. N1 to N3 just signed up. One account, or any
-- number of new ones, must never use up what the others need, and a request
-- that died must not keep its reservation.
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
  FOREACH f IN ARRAY ARRAY['public.release_stale_ai_spend(date)', 'public.ai_spend_left(date, uuid)',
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
  -- One still running at $0.40, two closed at $0.10.
  ASSERT (v_status ->> 'committed_micros')::BIGINT = 600000, 'The dead ones are closed: ' || v_status;
  ASSERT (v_status ->> 'account_left_micros')::BIGINT = 650000, 'Their room is back: ' || v_status;
  ASSERT public.ai_budget_status('2001-03-09', 'b0000000-0000-4000-8000-00000000000b') = v_status, 'Closed once';
  ASSERT NOT public.settle_ai_spend('dead-2', 5), 'And stays closed';
  ASSERT public.settle_ai_spend('dead-1', 5), 'The running one settles as usual';
END $$;
RESET ROLE;

ROLLBACK;
