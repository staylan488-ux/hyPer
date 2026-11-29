// Exchanges a native iOS Sign in with Apple authorization code for an Apple
// refresh token so delete-account can revoke it later (Guideline 5.1.1(v)).
// Deployed with verify_jwt = false (see config.toml): the bearer token is
// checked in-code with getUser, as in delete-account and analyze-food-trial.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { appleConfigFrom, exchangeAppleAuthorizationCode } from '../_shared/apple.ts';
import { createAppleAuthTokenHandler } from './handler.ts';

Deno.serve(async (request: Request) => {
  const url = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!url || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Apple token exchange is not configured.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  const apple = appleConfigFrom((name) => Deno.env.get(name));
  const service = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) }) },
  });

  const handler = createAppleAuthTokenHandler({
    async authenticate(token) {
      const { data, error } = await service.auth.getUser(token);
      if (error || !data.user?.id) return null;
      const hasAppleIdentity = Boolean(data.user.identities?.some((identity) => identity.provider === 'apple'));
      return { userId: data.user.id, hasAppleIdentity };
    },
    configuredClientId: apple?.clientId ?? null,
    async exchangeCode(authorizationCode) {
      if (!apple) throw new Error('Apple config missing');
      return exchangeAppleAuthorizationCode(authorizationCode, apple);
    },
    async saveRefreshToken(userId, refreshToken) {
      const { error } = await service
        .from('apple_sign_in_tokens')
        .upsert({ user_id: userId, refresh_token: refreshToken, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (error) throw error;
    },
    log: (message, error) => console.error(message, error instanceof Error ? error.message : error ?? ''),
  });
  return handler(request);
});
