// WHOOP OAuth custodian. Deployed with verify_jwt = false (see config.toml)
// because the /callback leg is a browser redirect from WHOOP with no Supabase
// JWT. Auth is enforced in-code instead:
//   POST {action:'start'}      — Supabase JWT required; returns the authorize URL
//   GET  /callback?code&state  — stage a code for a live, signed start only
//   POST {action:'confirm'}    — app JWT + start proof + one-time receipt
//   POST {action:'disconnect'} — Supabase JWT required; revokes + deletes tokens
// Tokens are written only here, with the service role; they never reach the client.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { corsHeaders, jsonResponse, optionsResponse, requireRequestUser } from '../_shared/http.ts';
import {
  WHOOP_API_BASE,
  WHOOP_AUTH_URL,
  WHOOP_FETCH_TIMEOUT_MS,
  WHOOP_SCOPES,
  exchangeAuthorizationCode,
  signOAuthState,
  verifyOAuthState,
} from '../_shared/whoop.ts';
import { NOT_APPROVED } from '../_shared/approval.ts';

interface OAuthActionRequest {
  action?: 'start' | 'confirm' | 'disconnect';
  proof?: string;
  receipt?: string;
}

function getEnv() {
  const env = {
    clientId: Deno.env.get('WHOOP_CLIENT_ID') ?? '',
    clientSecret: Deno.env.get('WHOOP_CLIENT_SECRET') ?? '',
    stateSecret: Deno.env.get('WHOOP_STATE_SECRET') ?? '',
    supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
    anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  };
  const missing = Object.entries(env)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  return { env, missing };
}

function callbackUrl(supabaseUrl: string): string {
  return `${supabaseUrl}/functions/v1/whoop-oauth/callback`;
}

// The only place WHOOP's consent screen sends people back to: the app. The
// retired web app's address (APP_BASE_URL) is no longer a destination.
const APP_RETURN = 'app.hyper.mobile://settings';

function requireUser(req: Request, supabaseUrl: string, anonKey: string): Promise<string | null> {
  return requireRequestUser(req, (authHeader) =>
    createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    }),
  );
}

async function fetchWhoopUserId(accessToken: string): Promise<string | null> {
  try {
    const response = await fetch(`${WHOOP_API_BASE}/v2/user/profile/basic`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(WHOOP_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const profile = (await response.json()) as { user_id?: number | string };
    return profile.user_id != null ? String(profile.user_id) : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return optionsResponse(corsHeaders);
  }

  const { env, missing } = getEnv();
  if (missing.length > 0) {
    return jsonResponse({ error: `whoop-oauth is not configured. Missing: ${missing.join(', ')}` }, 500);
  }

  const url = new URL(req.url);

  /* ── GET /callback — browser redirect from WHOOP consent ── */
  if (req.method === 'GET' && url.pathname.endsWith('/callback')) {
    const redirectTo = (receipt?: string) => {
      const destination = new URL(APP_RETURN);
      destination.searchParams.set('whoop', receipt ? 'pending' : 'error');
      if (receipt) destination.searchParams.set('receipt', receipt);
      return new Response(null, {
        status: 302,
        headers: { Location: destination.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      });
    };

    try {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!state || !code || code.length > 2048 || url.searchParams.has('error')
        || url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1) {
        return redirectTo();
      }
      const payload = await verifyOAuthState(env.stateSecret, state);
      if (!payload) return redirectTo();

      // A forwarded consent URL can only stage a code. Never exchange it
      // here, and never return an existing receipt if the browser retries.
      const service = createClient(env.supabaseUrl, env.serviceRoleKey);
      const receipt = crypto.randomUUID();
      const { data, error } = await service.from('whoop_link_requests')
        .update({ receipt, authorization_code: code })
        .eq('user_id', payload.userId).eq('nonce', payload.nonce)
        .is('receipt', null).gt('expires_at', new Date().toISOString())
        .select('user_id').maybeSingle();
      return redirectTo(!error && data ? receipt : undefined);
    } catch {
      return redirectTo();
    }
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const userId = await requireUser(req, env.supabaseUrl, env.anonKey);
  if (!userId) return jsonResponse({ error: 'Unauthorized' }, 401);

  const body = (await req.json().catch(() => ({}))) as OAuthActionRequest;

  const service = createClient(env.supabaseUrl, env.serviceRoleKey);
  const unavailable = () => jsonResponse({ error: 'WHOOP connection is temporarily unavailable.' }, 503);
  const invalid = () => jsonResponse({ error: 'Start the WHOOP connection again.' }, 400);

  /* ── POST {action:'start'} ── */
  if (body?.action === 'start') {
    const { data: access, error } = await service.from('approved_users')
      .select('early_access').eq('user_id', userId).maybeSingle();
    if (error) return unavailable();
    if (!access) return jsonResponse(NOT_APPROVED, 403);
    if (access.early_access !== true) return jsonResponse({ error: 'WHOOP requires early access.' }, 403);

    const { state, nonce, expiresAtMs } = await signOAuthState(env.stateSecret, userId);
    const proof = crypto.randomUUID();
    const { error: startError } = await service.from('whoop_link_requests').upsert({
      user_id: userId, nonce, app_proof: proof, expires_at: new Date(expiresAtMs).toISOString(),
      receipt: null, authorization_code: null, claimed: false,
    });
    if (startError) return unavailable();

    const authorize = new URL(WHOOP_AUTH_URL);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', env.clientId);
    authorize.searchParams.set('redirect_uri', callbackUrl(env.supabaseUrl));
    authorize.searchParams.set('scope', WHOOP_SCOPES);
    authorize.searchParams.set('state', state);
    return jsonResponse({ authorizeUrl: authorize.toString(), proof }, 200, { noStore: true });
  }

  /* ── POST {action:'confirm'} ── */
  if (body?.action === 'confirm') {
    const { proof, receipt } = body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof proof !== 'string' || !uuid.test(proof) || typeof receipt !== 'string' || !uuid.test(receipt)) {
      return invalid();
    }
    try {
      const { data: code, error } = await service.rpc('claim_whoop_link', {
        p_user: userId, p_proof: proof, p_receipt: receipt,
      });
      if (error) return unavailable();
      if (!code) return invalid();

      const tokens = await exchangeAuthorizationCode({
        code, clientId: env.clientId, clientSecret: env.clientSecret, redirectUri: callbackUrl(env.supabaseUrl),
      });
      const { data: saved, error: saveError } = await service.rpc('finish_whoop_link', {
        p_user: userId, p_receipt: receipt, p_access: tokens.access_token, p_refresh: tokens.refresh_token,
        p_expires: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
        p_whoop_user: await fetchWhoopUserId(tokens.access_token), p_scopes: tokens.scope ?? WHOOP_SCOPES,
      });
      if (saveError) return unavailable();
      return saved === true ? jsonResponse({ ok: true }) : invalid();
    } catch {
      // Token endpoint errors can include sensitive response text.
      return unavailable();
    }
  }

  /* ── POST {action:'disconnect'} ── */
  if (body?.action === 'disconnect') {
    // Invalidate even a confirmation currently waiting for WHOOP.
    const { error: cancelError } = await service.from('whoop_link_requests').delete().eq('user_id', userId);

    // best-effort remote revoke; local deletion is the source of truth
    try {
      const { data: tokenRow } = await service
        .from('whoop_tokens')
        .select('access_token')
        .eq('user_id', userId)
        .maybeSingle();
      if (tokenRow?.access_token) {
        await fetch(`${WHOOP_API_BASE}/v2/user/access`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tokenRow.access_token}` },
          signal: AbortSignal.timeout(WHOOP_FETCH_TIMEOUT_MS),
        });
      }
    } catch {
      console.error('whoop revoke failed (continuing with local delete)');
    }

    const [{ error: tokenDeleteError }, { error: connectionDeleteError }] = await Promise.all([
      service.from('whoop_tokens').delete().eq('user_id', userId),
      service.from('whoop_connections').delete().eq('user_id', userId),
    ]);
    if (cancelError || tokenDeleteError || connectionDeleteError) {
      // Do not report success: the client would show "disconnected" while valid
      // tokens may still be stored, and the next sync would silently resume.
      console.error('whoop disconnect delete failed');
      return jsonResponse({ error: 'Could not fully disconnect WHOOP. Please try again.' }, 500);
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Unknown action' }, 400);
});
