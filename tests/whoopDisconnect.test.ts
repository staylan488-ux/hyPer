import { afterEach, expect, it, vi } from 'vitest';
import { WHOOP_TOKEN_URL } from '../supabase/functions/_shared/whoop';
import { deferred } from './helpers/deferred';

vi.mock('https://esm.sh/@supabase/supabase-js@2.115.0', () => import('@supabase/supabase-js'));
afterEach(() => vi.unstubAllGlobals());

it.each(['disconnect', 'reconnect', 'parallel refresh'])('finishes a slow WHOOP refresh after %s', async (event) => {
  const user = crypto.randomUUID();
  const root = 'https://hyper-test.invalid';
  const slow = deferred<Response>();
  const refreshing = deferred<void>();
  const original = { connection_id: crypto.randomUUID(), access_token: 'old', refresh_token: 'old', expires_at: new Date(0) };
  let pair: typeof original | null = original;
  let fetches = 0;
  let revocations = 0;
  let rotate: Record<string, unknown> | undefined;
  type Handler = (request: Request) => Promise<Response>;
  let handle!: Handler;
  vi.resetModules();
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => name === 'SUPABASE_URL' ? root : 'fixture' },
    serve: (handler: Handler) => { handle = handler; },
  });
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.href === WHOOP_TOKEN_URL) {
      refreshing.resolve();
      return slow.promise;
    }
    if (url.pathname.endsWith('/user/access')) {
      revocations++;
      return new Response(null, { status: 503 });
    }
    if (url.pathname.endsWith('/activity/workout')) {
      fetches++;
      return Response.json({ records: [] });
    }
    if (url.origin !== root) throw new Error('Unexpected network call');
    if (url.pathname === '/auth/v1/user') return Response.json({ id: user });
    if (url.pathname === '/rest/v1/approved_users') return Response.json([{ user_id: user }]);
    if (url.pathname.endsWith('/whoop_sync_tokens')) return Response.json(pair);
    if (url.pathname.endsWith('/disconnect_whoop')) {
      pair = null;
      return Response.json('old');
    }
    if (url.pathname.endsWith('/rotate_whoop_tokens')) {
      rotate = JSON.parse(String(init.body));
      return Response.json(false);
    }
    if (url.pathname.endsWith('/finish_whoop_page')) return Response.json(true);
    throw new Error('Unexpected storage operation');
  });
  const post = (fn: Handler, body: object) => fn(new Request(root, {
    method: 'POST', body: JSON.stringify(body),
    headers: { Authorization: 'Bearer e30.' + btoa(JSON.stringify({ sub: user })) + '.fixture' },
  }));
  await import(new URL('../supabase/functions/whoop-sync/index.ts', import.meta.url).href);
  const sync = post(handle, {});
  await refreshing.promise;
  if (event !== 'parallel refresh') {
    await import(new URL('../supabase/functions/whoop-oauth/index.ts', import.meta.url).href);
    expect((await post(handle, { action: 'disconnect' })).status).toBe(200);
    expect(revocations).toBe(1);
    expect(pair).toBeNull();
  }
  if (event !== 'disconnect') {
    pair = {
      connection_id: event === 'reconnect' ? crypto.randomUUID() : original.connection_id,
      access_token: 'winner', refresh_token: 'winner', expires_at: new Date(Date.now() + 3600_000),
    };
  }
  slow.resolve(Response.json({ access_token: 'late', refresh_token: 'late', expires_in: 3600 }));
  expect((await sync).ok).toBe(event === 'parallel refresh');
  expect(rotate).toMatchObject({ p_user: user, p_connection: original.connection_id, p_previous: 'old' });
  expect(fetches).toBe(event === 'parallel refresh' ? 1 : 0);
  expect(pair?.access_token ?? null).toBe(event === 'disconnect' ? null : 'winner');
});
