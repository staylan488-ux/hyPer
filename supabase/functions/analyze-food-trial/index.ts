import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { getAppUser } from '../_shared/http.ts';
import { createTrialHandler, type SpendBudget } from './gateway.ts';
import { createStorageLedger } from './storageLedger.ts';
import { createDatabaseLedger } from './databaseLedger.ts';
import { analyzeMeal, FOOD_TRIAL_MODEL } from './model.ts';
import { budgetedGeminiFetch } from './gemini.ts';
import { interpretServing } from './serving.ts';
import { suggestTargets } from './coach.ts';

const MICROS = 1_000_000;
const usd = (micros: unknown) => {
  const value = Number(micros);
  if (!Number.isFinite(value)) throw new Error('Budget unavailable');
  return value / MICROS;
};

// Cache the configured handler (and its database/storage ledger verification)
// per isolate so assertPrivate() runs once instead of on every request/poll.
let cachedHandler: { key: string; handler: (request: Request) => Promise<Response> } | null = null;

// No client-provided API key, provider, model, URL or user ID is trusted.
// The operator applies the ledger migration and keeps the legacy bucket private.
Deno.serve(async (request: Request) => {
  try {
    const required = (name: string) => {
      const value = Deno.env.get(name)?.trim();
      if (!value) throw new Error('Food analysis configuration missing');
      return value;
    };
    const url = required('SUPABASE_URL');
    const key = required('SUPABASE_SERVICE_ROLE_KEY');
    const apiKey = required('GEMINI_API_KEY');
    const tavilyKey = required('TAVILY_API_KEY');
    const bucket = required('FOOD_ANALYSIS_BUCKET');
    const maxAttempts = Number(Deno.env.get('FOOD_ANALYSIS_MAX_DAILY_REQUESTS') ?? '40');
    const legacyCutoverDate = Deno.env.get('FOOD_ANALYSIS_LEGACY_CUTOVER_DATE')?.trim() || undefined;
    const cacheKey = JSON.stringify([url, key, apiKey, tavilyKey, bucket, maxAttempts, legacyCutoverDate ?? '']);
    if (!cachedHandler || cachedHandler.key !== cacheKey) {
      const authClient = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }) },
      });
      const handler = createTrialHandler({
        config: {
          // The ceiling for any one account; each account's own limit comes from
          // the database (app_config and approved_users). Out of range fails closed.
          maxAttempts,
          // Native iOS sends no Origin header; browser origins are rejected.
          allowedOrigins: [],
        },
        ledger: createDatabaseLedger({
          url, serviceRoleKey: key,
          legacy: createStorageLedger({ url, serviceRoleKey: key, bucket }),
          legacyCutoverDate,
        }),
        async authenticate(token) {
          return (await getAppUser(authClient.auth, token))?.id ?? null;
        },
        async access(userId) {
          const { data, error } = await authClient.rpc('ai_access', { p_user_id: userId });
          const answer = data as { approved?: unknown; daily_limit?: unknown } | null;
          if (error || !answer || typeof answer.approved !== 'boolean' || typeof answer.daily_limit !== 'number') throw new Error('Access unavailable');
          return { approved: answer.approved, dailyLimit: answer.daily_limit };
        },
        budget: {
          async status(date, userId) {
            const { data, error } = await authClient.rpc('ai_budget_status', { p_usage_date: date, p_user_id: userId });
            const answer = data as { enabled?: unknown; budget_micros?: unknown; committed_micros?: unknown; account_left_micros?: unknown; new_accounts_left_micros?: unknown } | null;
            if (error || !answer || typeof answer.enabled !== 'boolean') throw new Error('Budget unavailable');
            return {
              enabled: answer.enabled, budgetUsd: usd(answer.budget_micros), committedUsd: usd(answer.committed_micros),
              accountLeftUsd: usd(answer.account_left_micros),
              newAccountsLeftUsd: answer.new_accounts_left_micros === null ? null : usd(answer.new_accounts_left_micros),
            };
          },
          async claim({ userId, date, feature, reserveUsd, requestId, analysisVersion, slot, ticket }) {
            const { data, error } = await authClient.rpc('claim_food_analysis', {
              p_request_id: requestId, p_version: analysisVersion, p_slot: slot, p_ticket: ticket,
              p_user_id: userId, p_feature: feature, p_usage_date: date,
              p_reserve_micros: Math.ceil(reserveUsd * MICROS),
            });
            if (error || !['claimed', 'exhausted', 'account_exhausted', 'new_accounts_exhausted', 'disabled', 'duplicate', 'slot_taken'].includes(data as string)) throw new Error('Budget unavailable');
            return data as Awaited<ReturnType<SpendBudget['claim']>>;
          },
          async cancel(key, ticket) {
            const { error } = await authClient.rpc('cancel_food_analysis', { p_key: key, p_ticket: ticket });
            if (error) throw new Error('Budget cancellation unavailable');
          },
          async settle(key, costUsd, estimate) {
            const { error } = await authClient.rpc('apply_ai_cost', {
              p_claim_key: key, p_cost_micros: Math.ceil(costUsd * MICROS), p_estimate: estimate,
            });
            if (error) throw new Error('Budget not settled');
          },
        },
        analyze: (input, onProgress) => analyzeMeal(input, apiKey, tavilyKey, onProgress, budgetedGeminiFetch(FOOD_TRIAL_MODEL, 8192, 3)),
        // Supabase's runtime keeps the function alive for this work after the app disconnects.
        waitUntil: work => (globalThis as { EdgeRuntime?: { waitUntil(promise: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(work),
        interpretServing: input => interpretServing(input, apiKey, budgetedGeminiFetch(FOOD_TRIAL_MODEL, 2048, 1)),
        suggestTargets: input => suggestTargets(input, apiKey, budgetedGeminiFetch(FOOD_TRIAL_MODEL, 4096, 1)),
      });
      cachedHandler = { key: cacheKey, handler };
    }
    return cachedHandler.handler(request);
  } catch {
    // Avoid revealing missing secret names, upstream bodies or configuration values.
    return new Response(JSON.stringify({ code: 'analysis_not_configured', error: 'Hosted food analysis is not configured yet.' }), {
      status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
});
