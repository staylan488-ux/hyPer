import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as signal from '@/lib/signal';
import { createTimedFetch } from '@/lib/timedFetch';
import { withTimeout } from '@/lib/withTimeout';
import { loadNativeModule } from './helpers/loadNativeModule';

// The app's own check for the signal (native/src/platform/supabase.ts).

const xhrFetch = vi.fn();
const watchSignal = vi.fn();
const getSession = vi.fn();
const load = (preview = false) => {
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://project.test');
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY', 'public-key');
  loadNativeModule('platform/supabase.ts', {
    '@supabase/supabase-js': { createClient: () => ({ auth: { getSession } }) }, 'react-native': { AppState: { addEventListener: vi.fn() } },
    '@/lib/authDiagnostics': { withRefreshDiagnostics: (send: unknown) => send }, '@/lib/authResume': {},
    '@/lib/nativeSecureStorage': { createSecureAuthStorage: vi.fn() }, '@/lib/signal': { watchSignal },
    '@/lib/timedFetch': { createTimedFetch: vi.fn() }, '@/lib/withTimeout': { withTimeout }, '../../modules/hyper-keychain': {},
    '@/preview/mockSupabase': { createMockClient: () => ({}) },
    './previewFlag': { isPreviewActive: () => preview }, './storageHelp': { withStorageHelp: (send: unknown) => send }, './xhrFetch': { xhrFetch },
  });
  return watchSignal.mock.lastCall?.[0] as () => Promise<boolean>;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  getSession.mockResolvedValue({ data: { session: {} }, error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('asks the server\'s health check, with nothing of the account', async () => {
  xhrFetch.mockResolvedValue({ status: 200 });
  expect(await load()()).toBe(true);
  expect(xhrFetch).toHaveBeenCalledExactlyOnceWith('https://project.test/auth/v1/health', { headers: { apikey: 'public-key' }, signal: expect.any(AbortSignal) });
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[401, true], [404, true], [500, false], [503, false]])('takes a %i for an answer: %s', async (status, answered) => {
  xhrFetch.mockResolvedValue({ status });
  expect(await load()()).toBe(answered);
});

it('gives up on a check after five seconds', async () => {
  xhrFetch.mockImplementation((_url, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const check = load()().catch(() => 'gave up');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await check).toBe('gave up');
});

it.each([
  ['signed in', { data: { session: {} }, error: null }, true],
  ['signed out', { data: { session: null }, error: null }, true],
  ['not renewed yet, for a sign-in that ran out', { data: { session: null }, error: new Error('Network request failed') }, false],
])('waits for the sign-in too: %s', async (_name, session, works) => {
  xhrFetch.mockResolvedValue({ status: 200 });
  getSession.mockResolvedValue(session);
  expect(await load()()).toBe(works);
});

it('leaves the sign-in alone while the server does not answer', async () => {
  xhrFetch.mockRejectedValue(new TypeError('Network request failed'));
  await expect(load()()).rejects.toThrow('Network request failed');
  xhrFetch.mockResolvedValue({ status: 503 });
  expect(await load()()).toBe(false);
  expect(getSession).not.toHaveBeenCalled();
});

it('gives up on a sign-in that stalls', async () => {
  xhrFetch.mockResolvedValue({ status: 200 });
  getSession.mockReturnValue(new Promise(() => {}));
  const check = load()().catch(() => 'gave up');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await check).toBe('gave up');
});

it('asks nothing in the preview, which has no server', () => {
  load(true);
  expect(watchSignal).not.toHaveBeenCalled();
});

it('asks again only once a sign-in that ran out with no signal is renewed', async () => {
  vi.setSystemTime(new Date('2026-12-25T10:00:00Z'));
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://project.test');
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY', 'public-key');
  const start = Date.now();
  const at = () => Math.round((Date.now() - start) / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signIn = (lasts: number) => {
    const exp = at() + start / 1000 + lasts;
    return { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'me', exp })}.sign`, refresh_token: 'again', expires_in: lasts, expires_at: exp, token_type: 'bearer', user: { id: 'me' } };
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  let online = false;
  const send = async (input: string | URL | Request, init?: RequestInit) => {
    if (!online) throw new TypeError('Network request failed');
    if (String(input).includes('/token')) return json(signIn(3_600));
    // Without the account, row-level security answers with no rows and no error.
    return json(new Headers(init?.headers).get('authorization') === 'Bearer public-key' ? [] : [{ id: 'mine' }]);
  };
  vi.stubGlobal('fetch', send);
  const phone = new Map([['sign-in', JSON.stringify(signIn(120))]]);
  let turnOff = () => {};
  const { supabase } = loadNativeModule<{ supabase: SupabaseClient }>('platform/supabase.ts', {
    '@supabase/supabase-js': { createClient: (url: string, key: string, options: { auth: object }) => createClient(url, key, { ...options, auth: { ...options.auth, storageKey: 'sign-in' } }) },
    'react-native': { AppState: { addEventListener: vi.fn() } },
    '@/lib/authDiagnostics': { withRefreshDiagnostics: (inner: unknown) => inner }, '@/lib/authResume': {},
    '@/lib/nativeSecureStorage': { createSecureAuthStorage: () => ({
      getItem: async (key: string) => phone.get(key) ?? null, setItem: async (key: string, value: string) => void phone.set(key, value), removeItem: async (key: string) => void phone.delete(key),
    }) },
    '@/lib/signal': { watchSignal: (check: () => Promise<boolean>) => { turnOff = signal.watchSignal(check); } },
    '@/lib/timedFetch': { createTimedFetch: () => createTimedFetch() }, '@/lib/withTimeout': { withTimeout }, '../../modules/hyper-keychain': {},
    './previewFlag': { isPreviewActive: () => false }, './storageHelp': { withStorageHelp: (send: unknown) => send }, './xhrFetch': { xhrFetch: send },
  });
  const rows: { at: number; rows: unknown }[] = [];
  const forget = signal.onSignalBack(() => void supabase.from('sets').select('*').then(({ data }) => rows.push({ at: at(), rows: data })));
  await supabase.auth.startAutoRefresh();
  // A page opened after the sign-in ran out, so the client has just failed to renew it.
  await vi.advanceTimersByTimeAsync(240_000);
  const page = supabase.from('sets').select('*').then(({ error }) => error);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await page).not.toBeNull();
  online = true;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(rows).toEqual([{ at: expect.any(Number), rows: [{ id: 'mine' }] }]);
  expect(rows[0].at).toBeLessThan(250 + 75);
  await supabase.auth.stopAutoRefresh();
  forget();
  turnOff();
});
