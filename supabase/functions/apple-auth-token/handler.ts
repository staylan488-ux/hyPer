// Exchanges a native iOS Sign in with Apple authorization code for an Apple
// refresh token and stores it in apple_sign_in_tokens so delete-account can
// revoke it later (Guideline 5.1.1(v)). Kept free of Deno imports for Vitest.

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export interface AuthenticatedAppleUser {
  userId: string;
  hasAppleIdentity: boolean;
}

export interface AppleAuthTokenServices {
  /** Validates the bearer JWT and reports whether the user has an Apple identity. */
  authenticate(token: string): Promise<AuthenticatedAppleUser | null>;
  /** Configured Apple client_id (app.hyper.mobile), or null when secrets aren't set. */
  configuredClientId: string | null;
  /** Exchanges the short-lived Apple authorization code for a refresh token. */
  exchangeCode(authorizationCode: string): Promise<string>;
  /** Stores the refresh token for later revocation on account deletion. */
  saveRefreshToken(userId: string, refreshToken: string): Promise<void>;
  log?(message: string, error?: unknown): void;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function bearer(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

export function createAppleAuthTokenHandler(services: AppleAuthTokenServices) {
  const log = services.log ?? (() => {});
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    const token = bearer(request);
    let user: AuthenticatedAppleUser | null = null;
    try {
      user = token ? await services.authenticate(token) : null;
    } catch (error) {
      log('apple-auth-token: sign-in check failed', error);
      return json({ error: 'Could not check your sign-in.' }, 503);
    }
    if (!user) return json({ error: 'Unauthorized' }, 401);
    if (!user.hasAppleIdentity) return json({ error: 'Forbidden' }, 403);

    let payload: { authorizationCode?: unknown; clientId?: unknown } | null = null;
    try {
      payload = (await request.json()) as { authorizationCode?: unknown; clientId?: unknown };
    } catch {
      return json({ error: 'Invalid JSON body.' }, 400);
    }

    const authorizationCode = typeof payload?.authorizationCode === 'string' ? payload.authorizationCode.trim() : '';
    if (!authorizationCode || authorizationCode.length > 2000) {
      return json({ error: 'Missing or invalid authorizationCode.' }, 400);
    }
    const requestedClientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : '';
    if (requestedClientId.length > 200) {
      return json({ error: 'Invalid clientId.' }, 400);
    }

    if (!services.configuredClientId) {
      log('apple-auth-token: Apple secrets not configured; skipping exchange');
      return json({ ok: false, skipped: true }, 200);
    }
    if (requestedClientId && requestedClientId !== services.configuredClientId) {
      log(`apple-auth-token: skipping non-matching clientId (${requestedClientId})`);
      return json({ ok: false, skipped: true }, 200);
    }

    let refreshToken: string;
    try {
      refreshToken = await services.exchangeCode(authorizationCode);
    } catch (error) {
      log('apple-auth-token: exchange failed', error);
      return json({ error: 'Could not exchange Apple authorization code.' }, 502);
    }
    if (!refreshToken || refreshToken.length > 2000) {
      log('apple-auth-token: Apple returned an unusable refresh token');
      return json({ error: 'Invalid Apple refresh token.' }, 502);
    }

    try {
      await services.saveRefreshToken(user.userId, refreshToken);
    } catch (error) {
      log('apple-auth-token: could not store refresh token', error);
      return json({ error: 'Could not save Apple token.' }, 500);
    }

    return json({ ok: true }, 200);
  };
}
