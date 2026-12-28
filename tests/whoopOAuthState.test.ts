import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import {
  extractBearerToken,
  jsonResponse,
  optionsResponse,
  requireRequestUser,
} from '../supabase/functions/_shared/http';
import { signOAuthState, verifyOAuthState } from '../supabase/functions/_shared/oauth';
import {
  WHOOP_FETCH_TIMEOUT_MS,
  exchangeAuthorizationCode,
  refreshAccessToken,
} from '../supabase/functions/_shared/whoop';

describe('WHOOP OAuth state signing', () => {
  const secret = 'test-oauth-state-secret';
  const userId = '11111111-1111-4111-8111-111111111111';

  it('signs and verifies a user state token without unused returnTo plumbing', async () => {
    const { state } = await signOAuthState(secret, userId, 60_000);
    const payload = await verifyOAuthState(secret, state);
    expect(payload).not.toBeNull();
    expect(payload?.userId).toBe(userId);
    expect(typeof payload?.nonce).toBe('string');
    expect(payload?.expiresAtMs).toBeGreaterThan(Date.now());
    expect(payload).not.toHaveProperty('returnTo');
  });

  it('rejects tampered, wrong-secret, malformed, and expired state tokens', async () => {
    const { state } = await signOAuthState(secret, userId, 60_000);
    expect(await verifyOAuthState('wrong-secret', state)).toBeNull();
    expect(await verifyOAuthState(secret, `${state}x`)).toBeNull();
    expect(await verifyOAuthState(secret, 'not-a-valid-token')).toBeNull();
    expect(await verifyOAuthState(secret, `${state}.extra`)).toBeNull();

    const { state: expired } = await signOAuthState(secret, userId, -1000);
    expect(await verifyOAuthState(secret, expired)).toBeNull();
  });

  it('keeps dead returnTo plumbing out of whoop-oauth and upgrades WHOOP functions cleanly', () => {
    const oauthSource = readFileSync(new URL('../supabase/functions/whoop-oauth/index.ts', import.meta.url), 'utf8');
    const syncSource = readFileSync(new URL('../supabase/functions/whoop-sync/index.ts', import.meta.url), 'utf8');
    expect(oauthSource).not.toContain('returnTo');
    expect(oauthSource).not.toContain('withWhoopStatus');

    for (const source of [oauthSource, syncSource]) {
      expect(source).toContain('Deno.serve(');
      expect(source).toContain('@supabase/supabase-js@2.115.0');
      expect(source).toContain('../_shared/http.ts');
      expect(source).toContain('AbortSignal.timeout(WHOOP_FETCH_TIMEOUT_MS)');
      expect(source).toContain('Promise.all([');
      expect(source).not.toContain('deno.land/std@0.224.0');
      expect(source).not.toContain('@supabase/supabase-js@2.57.4');
    }
    // Final-page whoop_connections bookkeeping stays awaited in whoop-sync.
    expect(syncSource).toMatch(/if\s*\(!nextToken\)\s*\{\s*await\s+service\s*\.from\('whoop_connections'\)/);
  });

  it('passes AbortSignal.timeout(10_000) to WHOOP token exchange and refresh calls', async () => {
    expect(WHOOP_FETCH_TIMEOUT_MS).toBe(10_000);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      access_token: 'a',
      refresh_token: 'r',
      expires_in: 3600,
    }), { status: 200 }));

    await exchangeAuthorizationCode({
      code: 'c',
      clientId: 'id',
      clientSecret: 'sec',
      redirectUri: 'https://example.invalid/callback',
    }, fetcher as unknown as typeof fetch);
    await refreshAccessToken({
      refreshToken: 'r0',
      clientId: 'id',
      clientSecret: 'sec',
    }, fetcher as unknown as typeof fetch);

    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const call of fetcher.mock.calls) {
      const init = (call as unknown as [string, RequestInit])[1];
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

describe('shared Edge Function HTTP helpers', () => {
  it('builds CORS/JSON/OPTIONS responses and extracts Bearer tokens cleanly', async () => {
    const res = jsonResponse({ ok: true }, 201, { noStore: true });
    expect(res.status).toBe(201);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await res.json()).toEqual({ ok: true });

    const noCors = jsonResponse({ error: 'down' }, 503, { cors: false, noStore: true });
    expect(noCors.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(noCors.headers.get('Cache-Control')).toBe('no-store');

    const preflight = optionsResponse();
    expect(preflight.status).toBe(200);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    expect(extractBearerToken(new Request('https://example.invalid', { headers: { Authorization: 'Bearer tok-1' } }))).toBe('tok-1');
    expect(extractBearerToken(new Request('https://example.invalid', { headers: { Authorization: 'bearer tok-2' } }))).toBe('tok-2');
    expect(extractBearerToken(new Request('https://example.invalid', { headers: { Authorization: 'Basic abc' } }))).toBeNull();
    expect(extractBearerToken(new Request('https://example.invalid'))).toBeNull();

    const appToken = `e30.${btoa(JSON.stringify({ sub: 'u-1' }))}.signature`;
    const userId = await requireRequestUser(
      new Request('https://example.invalid', { headers: { Authorization: `Bearer ${appToken}` } }),
      () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }) } }),
    );
    expect(userId).toBe('u-1');
    const missing = await requireRequestUser(
      new Request('https://example.invalid'),
      () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }) } }),
    );
    expect(missing).toBeNull();
  });
});
