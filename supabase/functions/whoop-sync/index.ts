// Dumb WHOOP fetch proxy (verify_jwt = true). Loads the caller's tokens with
// the service role, refreshes them when close to expiry (persisting the
// ROTATED pair before any workout fetch), and returns one raw page of v2
// workout records. All normalization/grouping happens client-side so the
// sandbox and production share one pipeline.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { jsonResponse, optionsResponse, requireRequestUser } from '../_shared/http.ts';
import { WHOOP_API_BASE, WHOOP_FETCH_TIMEOUT_MS, refreshAccessToken } from '../_shared/whoop.ts';
import { approvalRefusal } from '../_shared/approval.ts';

interface SyncTokens {
  connection_id: string;
  access_token: string;
  refresh_token: string;
  expires_at: string;
}

interface SyncRequest {
  start?: string;
  end?: string;
  nextToken?: string | null;
}

interface WhoopWorkoutPage {
  records?: unknown[];
  next_token?: string | null;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return optionsResponse();
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const clientId = Deno.env.get('WHOOP_CLIENT_ID') ?? '';
  const clientSecret = Deno.env.get('WHOOP_CLIENT_SECRET') ?? '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !clientId || !clientSecret) {
    return jsonResponse({ error: 'whoop-sync is not configured' }, 500);
  }

  const userId = await requireRequestUser(req, (authHeader) =>
    createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    }),
  );
  if (!userId) return jsonResponse({ error: 'Unauthorized' }, 401);

  const service = createClient(supabaseUrl, serviceRoleKey);
  // Private beta: the service role skips RLS, so check approval here.
  // Overlap approval and token reads, still gating on approval first.
  const [refusal, { data: tokenRow, error: tokenError }] = await Promise.all([
    approvalRefusal(service, userId, 'WHOOP sync is temporarily unavailable.'),
    service.rpc('whoop_sync_tokens', { p_user: userId }).maybeSingle<SyncTokens>(),
  ]);
  if (refusal) return jsonResponse(refusal.body, refusal.status);
  if (tokenError) {
    console.error('whoop token load failed');
    return jsonResponse({ error: 'WHOOP sync is temporarily unavailable.' }, 503);
  }
  if (!tokenRow) return jsonResponse({ error: 'not_connected' }, 400);

  let accessToken = tokenRow.access_token as string;

  // WHOOP rotates refresh tokens — persist the new pair BEFORE fetching, or a
  // crash mid-sync would strand us with a dead refresh token
  const refresh = async (): Promise<boolean> => {
    try {
      const rotated = await refreshAccessToken({
        refreshToken: tokenRow.refresh_token as string,
        clientId,
        clientSecret,
      });
      const { data: saved, error } = await service.rpc('rotate_whoop_tokens', {
        p_user: userId,
        p_connection: tokenRow.connection_id,
        p_previous: tokenRow.refresh_token,
        p_access: rotated.access_token,
        p_refresh: rotated.refresh_token,
        p_expires: new Date(Date.now() + rotated.expires_in * 1000).toISOString(),
      });
      if (error || saved !== true) throw new Error('WHOOP credentials changed');
      accessToken = rotated.access_token;
      tokenRow.refresh_token = rotated.refresh_token;
      return true;
    } catch {
      // Concurrency: WHOOP invalidates a refresh token on first use, so if a
      // parallel sync (e.g. foreground auto-sync racing a manual sync) already
      // rotated it, our refresh fails on a now-dead token. Re-read the row —
      // if a fresh, unexpired token is now stored, adopt it instead of forcing
      // the user to reconnect. (A tiny window remains if the winner hasn't
      // persisted yet; the next sync then succeeds.)
      const { data: latest } = await service.rpc('whoop_sync_tokens', { p_user: userId }).maybeSingle<SyncTokens>();
      if (latest && latest.connection_id === tokenRow.connection_id &&
        latest.refresh_token !== tokenRow.refresh_token && Date.parse(latest.expires_at) > Date.now() + REFRESH_MARGIN_MS) {
        accessToken = latest.access_token as string;
        tokenRow.refresh_token = latest.refresh_token as string;
        return true;
      }
      return false;
    }
  };

  if (Date.parse(tokenRow.expires_at as string) < Date.now() + REFRESH_MARGIN_MS) {
    const ok = await refresh();
    if (!ok) return jsonResponse({ error: 'reauth_required' }, 401);
  }

  const body = (await req.json().catch(() => ({}))) as SyncRequest;
  const workoutsUrl = new URL(`${WHOOP_API_BASE}/v2/activity/workout`);
  workoutsUrl.searchParams.set('limit', '25');
  if (body.start) workoutsUrl.searchParams.set('start', body.start);
  if (body.end) workoutsUrl.searchParams.set('end', body.end);
  if (body.nextToken) workoutsUrl.searchParams.set('nextToken', body.nextToken);

  const fetchPage = () =>
    fetch(workoutsUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(WHOOP_FETCH_TIMEOUT_MS),
    });

  let response: Response;
  try {
    response = await fetchPage();
    if (response.status === 401) {
      // stale access token despite the margin — refresh once and retry
      const ok = await refresh();
      if (!ok) return jsonResponse({ error: 'reauth_required' }, 401);
      response = await fetchPage();
    }
  } catch {
    console.error('whoop workouts fetch failed');
    return jsonResponse({ error: 'whoop_error' }, 502);
  }

  if (response.status === 429) {
    return jsonResponse({ error: 'rate_limited' }, 429);
  }
  if (!response.ok) {
    console.error('whoop workouts fetch failed:', response.status);
    return jsonResponse({ error: 'whoop_error', status: response.status }, 502);
  }

  const page = (await response.json()) as WhoopWorkoutPage;
  const nextToken = page.next_token ?? null;

  const { data: current, error } = await service.rpc('finish_whoop_page', {
    p_user: userId, p_connection: tokenRow.connection_id, p_last: !nextToken,
  });
  if (error) return jsonResponse({ error: 'WHOOP sync is temporarily unavailable.' }, 503);
  if (current !== true) return jsonResponse({ error: 'not_connected' }, 400);

  return jsonResponse({ records: page.records ?? [], nextToken });
});
