import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { parseNativeOAuthCallback } from '@/lib/nativeOAuthCallback';

import { loadNativeModule } from './helpers/loadNativeModule';

type NativeAuthMod = {
  SIGN_IN_CANCELLED: string;
  signInWithOAuthProvider: (provider: 'apple' | 'google') => Promise<{ error: Error | null }>;
};

const mocks = {
  isAvailableAsync: vi.fn(async () => true),
  signInAsync: vi.fn(),
  getRandomBytesAsync: vi.fn(async () => Uint8Array.from({ length: 32 }, (_, i) => i + 1)),
  digestStringAsync: vi.fn(async (_alg: string, value: string) => createHash('sha256').update(value).digest('hex')),
  openAuthSessionAsync: vi.fn(),
  signInWithIdToken: vi.fn(),
  signInWithOAuth: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  exchangeNativeAppleCode: vi.fn(async () => {}),
  saveAppleDisplayNameIfEmpty: vi.fn(async () => {}),
  bundleId: 'app.hyper.mobile',
};

function load(): NativeAuthMod {
  return loadNativeModule<NativeAuthMod>('platform/nativeAuth.ts', {
    'expo-apple-authentication': {
      isAvailableAsync: mocks.isAvailableAsync,
      signInAsync: mocks.signInAsync,
      AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    },
    'expo-crypto': {
      getRandomBytesAsync: mocks.getRandomBytesAsync,
      digestStringAsync: mocks.digestStringAsync,
      CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    },
    'expo-web-browser': {
      openAuthSessionAsync: mocks.openAuthSessionAsync,
    },
    '../../modules/hyper-keychain/bundle': {
      runningBundleIdentifier: () => mocks.bundleId,
    },
    './nativeBridge': {
      NATIVE_AUTH_REDIRECT_URL: 'app.hyper.mobile://auth/callback',
    },
    '@/lib/nativeBridge': {
      NATIVE_AUTH_REDIRECT_URL: 'app.hyper.mobile://auth/callback',
    },
    '@/lib/nativeOAuthCallback': {
      parseNativeOAuthCallback,
    },
    '@/lib/appleSignIn': {
      exchangeNativeAppleCode: mocks.exchangeNativeAppleCode,
      formatAppleFullName: (name: { givenName?: string | null; familyName?: string | null } | null | undefined) => {
        if (!name) return null;
        const parts = [name.givenName, name.familyName].map((p) => (p ?? '').trim()).filter(Boolean);
        return parts.length > 0 ? parts.join(' ') : null;
      },
      saveAppleDisplayNameIfEmpty: mocks.saveAppleDisplayNameIfEmpty,
    },
    '@/lib/supabase': {
      supabase: {
        auth: {
          signInWithIdToken: mocks.signInWithIdToken,
          signInWithOAuth: mocks.signInWithOAuth,
          exchangeCodeForSession: mocks.exchangeCodeForSession,
        },
      },
    },
  });
}

const EXPECTED_RAW_NONCE = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
const EXPECTED_HASHED_NONCE = createHash('sha256').update(EXPECTED_RAW_NONCE).digest('hex');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAvailableAsync.mockResolvedValue(true);
  mocks.bundleId = 'app.hyper.mobile';
});

describe('native iOS Sign in with Apple', () => {
  it('passes SHA-256 nonce to Apple, raw nonce to Supabase, exchanges code, and saves first-time name', async () => {
    const auth = load();
    mocks.signInAsync.mockResolvedValueOnce({
      identityToken: 'apple-id-jwt',
      authorizationCode: 'apple-auth-code',
      fullName: { givenName: 'Sinan', familyName: 'Taylan' },
    });
    mocks.signInWithIdToken.mockResolvedValueOnce({
      data: { user: { id: 'user-apple-1' }, session: {} },
      error: null,
    });

    const result = await auth.signInWithOAuthProvider('apple');
    expect(result).toEqual({ error: null });
    expect(mocks.openAuthSessionAsync).not.toHaveBeenCalled();

    expect(mocks.signInAsync).toHaveBeenCalledWith({
      requestedScopes: [0, 1],
      nonce: EXPECTED_HASHED_NONCE,
    });
    expect(mocks.signInWithIdToken).toHaveBeenCalledWith({
      provider: 'apple',
      token: 'apple-id-jwt',
      nonce: EXPECTED_RAW_NONCE,
    });
    expect(mocks.exchangeNativeAppleCode).toHaveBeenCalledWith('apple-auth-code', 'app.hyper.mobile');
    expect(mocks.saveAppleDisplayNameIfEmpty).toHaveBeenCalledWith('user-apple-1', { givenName: 'Sinan', familyName: 'Taylan' });
  });

  it('treats ERR_REQUEST_CANCELED as a quiet cancel', async () => {
    const auth = load();
    mocks.signInAsync.mockRejectedValueOnce(Object.assign(new Error('canceled'), { code: 'ERR_REQUEST_CANCELED' }));
    const result = await auth.signInWithOAuthProvider('apple');
    expect(result.error?.message).toBe(auth.SIGN_IN_CANCELLED);
    expect(mocks.signInWithIdToken).not.toHaveBeenCalled();
  });

  it('errors cleanly when Apple returns no identityToken or is unavailable', async () => {
    const auth = load();
    mocks.isAvailableAsync.mockResolvedValueOnce(false);
    expect((await auth.signInWithOAuthProvider('apple')).error?.message).toContain('not available');

    mocks.signInAsync.mockResolvedValueOnce({ identityToken: null, authorizationCode: 'c', fullName: null });
    expect((await auth.signInWithOAuthProvider('apple')).error?.message).toContain('identity token');
  });

  it('keeps Google on ASWebAuthenticationSession PKCE OAuth', async () => {
    const auth = load();
    mocks.signInWithOAuth.mockResolvedValueOnce({ data: { url: 'https://accounts.google.com/auth' }, error: null });
    mocks.openAuthSessionAsync.mockResolvedValueOnce({
      type: 'success',
      url: 'app.hyper.mobile://auth/callback?code=google-pkce',
    });
    mocks.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: {} }, error: null });

    const result = await auth.signInWithOAuthProvider('google');
    expect(result).toEqual({ error: null });
    expect(mocks.signInAsync).not.toHaveBeenCalled();
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith('google-pkce');
  });
});
