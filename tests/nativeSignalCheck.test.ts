import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { loadNativeModule } from './helpers/loadNativeModule';

// The app's own check for the signal (native/src/platform/supabase.ts).

const xhrFetch = vi.fn();
const watchSignal = vi.fn();
const load = (preview = false) => {
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://project.test');
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY', 'public-key');
  loadNativeModule('platform/supabase.ts', {
    '@supabase/supabase-js': { createClient: () => ({ auth: {} }) }, 'react-native': { AppState: { addEventListener: vi.fn() } },
    '@/lib/authDiagnostics': { withRefreshDiagnostics: (send: unknown) => send }, '@/lib/authResume': {},
    '@/lib/nativeSecureStorage': { createSecureAuthStorage: vi.fn() }, '@/lib/signal': { watchSignal },
    '@/lib/timedFetch': { createTimedFetch: vi.fn() }, '../../modules/hyper-keychain': {},
    '@/preview/mockSupabase': { createMockClient: () => ({}) },
    './previewFlag': { isPreviewActive: () => preview }, './xhrFetch': { xhrFetch },
  });
  return watchSignal.mock.lastCall?.[0] as () => Promise<boolean>;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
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

it('asks nothing in the preview, which has no server', () => {
  load(true);
  expect(watchSignal).not.toHaveBeenCalled();
});
