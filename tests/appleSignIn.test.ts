import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn(async () => ({ data: true, error: null })));
const invoke = vi.hoisted(() => vi.fn(async () => ({ data: { ok: true }, error: null })));
const isNull = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const eq = vi.hoisted(() => vi.fn(() => ({ is: isNull })));
const update = vi.hoisted(() => vi.fn(() => ({ eq })));
const from = vi.hoisted(() => vi.fn(() => ({ update })));
const updateUser = vi.hoisted(() => vi.fn(async () => ({ data: { user: null }, error: null })));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc,
    functions: { invoke },
    from,
    auth: { updateUser },
  },
}));

import {
  exchangeNativeAppleCode,
  formatAppleFullName,
  rememberAppleRefreshToken,
  saveAppleDisplayNameIfEmpty,
} from '@/lib/appleSignIn';

const session = (token?: string) => ({ provider_refresh_token: token }) as never;

beforeEach(() => {
  rpc.mockClear();
  invoke.mockClear();
  from.mockClear();
  update.mockClear();
  eq.mockClear();
  isNull.mockClear();
  updateUser.mockClear();
});

describe('the Apple refresh token after web OAuth sign-in', () => {
  it('goes to the server after an Apple sign-in', async () => {
    await rememberAppleRefreshToken('apple', session('apple-refresh'));
    expect(rpc).toHaveBeenCalledWith('save_apple_refresh_token', { p_refresh_token: 'apple-refresh' });
  });

  it('is not sent for Google, or when Supabase passed none', async () => {
    await rememberAppleRefreshToken('google', session('google-refresh'));
    await rememberAppleRefreshToken('apple', session());
    await rememberAppleRefreshToken('apple', null);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('never throws into sign-in', async () => {
    rpc.mockRejectedValueOnce(new Error('offline'));
    await expect(rememberAppleRefreshToken('apple', session('apple-refresh'))).resolves.toBeUndefined();
  });
});

describe('native Apple authorization code exchange', () => {
  it('invokes apple-auth-token with the trimmed code and clientId', async () => {
    await exchangeNativeAppleCode('  code-123  ', 'app.hyper.mobile');
    expect(invoke).toHaveBeenCalledWith('apple-auth-token', {
      method: 'POST',
      body: { authorizationCode: 'code-123', clientId: 'app.hyper.mobile' },
    });
  });

  it('skips when there is no authorization code and never throws', async () => {
    await exchangeNativeAppleCode(null, 'app.hyper.mobile');
    await exchangeNativeAppleCode('   ', 'app.hyper.mobile');
    expect(invoke).not.toHaveBeenCalled();

    invoke.mockRejectedValueOnce(new Error('offline'));
    await expect(exchangeNativeAppleCode('code-123', 'app.hyper.mobile')).resolves.toBeUndefined();
  });
});

describe('Apple first-time display name', () => {
  it('formats given and family names cleanly', () => {
    expect(formatAppleFullName({ givenName: 'Sinan', familyName: 'Taylan' })).toBe('Sinan Taylan');
    expect(formatAppleFullName({ givenName: '  Alex ', familyName: null })).toBe('Alex');
    expect(formatAppleFullName({ givenName: ' ', familyName: '' })).toBeNull();
    expect(formatAppleFullName(null)).toBeNull();
  });

  it('updates profiles only when display_name is null and mirrors auth metadata', async () => {
    await saveAppleDisplayNameIfEmpty('user-1', { givenName: 'Sinan', familyName: 'Taylan' });
    expect(from).toHaveBeenCalledWith('profiles');
    expect(update).toHaveBeenCalledWith({ display_name: 'Sinan Taylan' });
    expect(eq).toHaveBeenCalledWith('id', 'user-1');
    expect(isNull).toHaveBeenCalledWith('display_name', null);
    expect(updateUser).toHaveBeenCalledWith({ data: { display_name: 'Sinan Taylan', full_name: 'Sinan Taylan' } });
  });

  it('skips empty names or missing user ids and never throws', async () => {
    await saveAppleDisplayNameIfEmpty(undefined, { givenName: 'Sinan' });
    await saveAppleDisplayNameIfEmpty('user-1', { givenName: null, familyName: null });
    expect(from).not.toHaveBeenCalled();

    isNull.mockRejectedValueOnce(new Error('offline'));
    await expect(saveAppleDisplayNameIfEmpty('user-1', { givenName: 'Sinan' })).resolves.toBeUndefined();
  });
});
