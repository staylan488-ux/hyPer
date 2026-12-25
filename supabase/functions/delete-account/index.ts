// Deletes the signed-in account (App Store guideline 5.1.1(v)). Deployed with
// verify_jwt = false (see config.toml): the bearer token is checked in-code
// with getAppUser, which works with Supabase's current signing keys and refuses
// a connected assistant's token, as in analyze-food-trial. The service role
// never reaches the app.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { getAppUser, jsonResponse } from '../_shared/http.ts';
import { WHOOP_API_BASE, WHOOP_FETCH_TIMEOUT_MS } from '../_shared/whoop.ts';
import { appleConfigFrom, revokeAppleRefreshToken } from '../_shared/apple.ts';
import { createDeleteAccountHandler, removeFilesUnder } from './handler.ts';

Deno.serve(async (request: Request) => {
  const url = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  const foodBucket = Deno.env.get('FOOD_ANALYSIS_BUCKET')?.trim();
  // Enable only after the new writer is deployed and old Storage writes have
  // quiesced; see docs/food-analysis-ledger.md. A deploy alone is not a drain.
  const ledgerReady = Deno.env.get('FOOD_ANALYSIS_DATABASE_LEDGER_READY') === 'true';
  if (!url || !serviceKey || !foodBucket || !ledgerReady) {
    return jsonResponse({ error: 'Account deletion is not configured.' }, 503, { cors: false, noStore: true });
  }
  // Optional: without these secrets an Apple account is still deleted, and
  // only the revoke is skipped (logged).
  const apple = appleConfigFrom(name => Deno.env.get(name));
  const service = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) }) },
  });

  const handler = createDeleteAccountHandler({
    async authenticate(token) {
      return (await getAppUser(service.auth, token))?.id ?? null;
    },
    async whoopAccess(userId) {
      const { data, error } = await service.from('whoop_tokens').select('access_token').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data?.access_token ?? null;
    },
    async revokeWhoop(accessToken) {
      await fetch(`${WHOOP_API_BASE}/v2/user/access`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(WHOOP_FETCH_TIMEOUT_MS),
      });
    },
    async appleRefreshToken(userId) {
      const { data, error } = await service.from('apple_sign_in_tokens').select('refresh_token').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data?.refresh_token ?? null;
    },
    async revokeApple(refreshToken) {
      if (!apple) throw new Error('Apple revoke is not configured (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_CLIENT_ID, APPLE_PRIVATE_KEY)');
      await revokeAppleRefreshToken(refreshToken, apple);
    },
    async removeFoodRecords(userId) {
      const bucket = service.storage.from(foodBucket);
      // The ledger names each account's folder by its lower-case id (gateway.ts).
      await removeFilesUnder(async (prefix, offset) => {
        const { data, error } = await bucket.list(prefix, { limit: 1000, offset });
        if (error) throw error;
        return (data ?? []).map((entry) => ({ name: entry.name, id: entry.id ?? null }));
      }, async (paths) => {
        const { error } = await bucket.remove(paths);
        if (error) throw error;
      }, `food-v1/${userId.toLowerCase()}`);
    },
    async deleteUser(userId) {
      const { error } = await service.auth.admin.deleteUser(userId);
      if (error) throw error;
    },
    log: (message, error) => console.error(message, error instanceof Error ? error.message : error ?? ''),
  });
  return handler(request);
});
