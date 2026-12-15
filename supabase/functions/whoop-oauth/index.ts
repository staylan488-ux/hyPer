// WHOOP OAuth custodian. Deployed with verify_jwt = false (see config.toml)
// because the /callback leg is a browser redirect from WHOOP with no Supabase
// JWT. Auth is enforced in-code instead:
//   POST {action:'start'}      — Supabase JWT required; returns the authorize URL
//   GET  /callback?code&state  — authenticated by the HMAC-signed state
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
import { approvalRefusal, isApprovedUser } from '../_shared/approval.ts';

interface OAuthActionRequest {
  action?: 'start' | 'disconnect';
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
    const redirectTo = (status: 'connected' | 'error') =>
      new Response(null, {
        status: 302,
        headers: { ...corsHeaders, Location: `${APP_RETURN}?whoop=${status}` },
      });

    try {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!state) return redirectTo('error');

      const payload = await verifyOAuthState(env.stateSecret, state);
      if (!payload) return redirectTo('error');
      if (!code) return redirectTo('error');
      const service = createClient(env.supabaseUrl, env.serviceRoleKey);
      // Approved when the connection started; check again before taking WHOOP's
      // tokens (a failed check throws and lands in the error redirect below).
      if (!await isApprovedUser(service, payload.userId)) return redirectTo('error');

      const tokens = await exchangeAuthorizationCode({
        code,
        clientId: env.clientId,
        clientSecret: env.clientSecret,
        redirectUri: callbackUrl(env.supabaseUrl),
      });

      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();

      const [{ error: tokenError }, whoopUserId] = await Promise.all([
        service.from('whoop_tokens').upsert({
          user_id: payload.userId,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          expires_at: expiresAt,
          updated_at: nowIso,
        }),
        fetchWhoopUserId(tokens.access_token),
      ]);
      if (tokenError) throw tokenError;

      const { error: connectionError } = await service.from('whoop_connections').upsert({
        user_id: payload.userId,
        whoop_user_id: whoopUserId,
        scopes: tokens.scope ?? WHOOP_SCOPES,
        connected_at: nowIso,
        updated_at: nowIso,
      });
      if (connectionError) throw connectionError;

      return redirectTo('connected');
    } catch (error) {
      console.error('whoop-oauth callback failed:', error);
      return redirectTo('error');
    }
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const userId = await requireUser(req, env.supabaseUrl, env.anonKey);
  if (!userId) return jsonResponse({ error: 'Unauthorized' }, 401);

  const body = (await req.json().catch(() => ({}))) as OAuthActionRequest;

  /* ── POST {action:'start'} ── */
  if (body.action === 'start') {
    // Private beta: only approved accounts may connect WHOOP. Disconnect stays
    // open so an account that is not approved can still revoke its tokens.
    const refusal = await approvalRefusal(
      createClient(env.supabaseUrl, env.serviceRoleKey),
      userId,
      'WHOOP connection is temporarily unavailable.',
    );
    if (refusal) return jsonResponse(refusal.body, refusal.status);
    const state = await signOAuthState(env.stateSecret, userId);
    const authorize = new URL(WHOOP_AUTH_URL);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', env.clientId);
    authorize.searchParams.set('redirect_uri', callbackUrl(env.supabaseUrl));
    authorize.searchParams.set('scope', WHOOP_SCOPES);
    authorize.searchParams.set('state', state);
    return jsonResponse({ authorizeUrl: authorize.toString() });
  }

  /* ── POST {action:'disconnect'} ── */
  if (body.action === 'disconnect') {
    const service = createClient(env.supabaseUrl, env.serviceRoleKey);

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
    } catch (error) {
      console.error('whoop revoke failed (continuing with local delete):', error);
    }

    const [{ error: tokenDeleteError }, { error: connectionDeleteError }] = await Promise.all([
      service.from('whoop_tokens').delete().eq('user_id', userId),
      service.from('whoop_connections').delete().eq('user_id', userId),
    ]);
    if (tokenDeleteError || connectionDeleteError) {
      // Do not report success: the client would show "disconnected" while valid
      // tokens may still be stored, and the next sync would silently resume.
      console.error('whoop disconnect delete failed:', tokenDeleteError ?? connectionDeleteError);
      return jsonResponse({ error: 'Could not fully disconnect WHOOP. Please try again.' }, 500);
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Unknown action' }, 400);
});
