import { beforeEach, describe, expect, it, vi } from 'vitest';

const supabaseMock = vi.hoisted(() => ({
  auth: { getSession: vi.fn(), getUser: vi.fn(), storageKey: 'key', storage: { getItem: vi.fn() } },
}));

vi.mock('@/lib/supabase', () => ({ supabase: supabaseMock }));

import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { getSessionUserId, noSignInMessage } from '@/lib/sessionUser';

beforeEach(() => {
  supabaseMock.auth.getSession.mockReset();
  supabaseMock.auth.getUser.mockReset();
  supabaseMock.auth.storage.getItem.mockReset().mockResolvedValue(null);
});

describe('getSessionUserId', () => {
  it('returns the stored session user id without an auth server lookup', async () => {
    supabaseMock.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 'token', user: { id: 'user-1' } } }, error: null,
    });

    await expect(getSessionUserId()).resolves.toBe('user-1');
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('returns null when signed out', async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(getSessionUserId()).resolves.toBeNull();
  });

  const expired = JSON.stringify({ user: { id: 'user-1' }, access_token: 'a', refresh_token: 'r', expires_at: 1 });

  it('still names the person when an expired sign-in could not be refreshed for lack of a connection', async () => {
    supabaseMock.auth.getSession.mockResolvedValue({
      data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0),
    });
    supabaseMock.auth.storage.getItem.mockResolvedValue(expired);
    await expect(getSessionUserId()).resolves.toBe('user-1');

    // Signed out meanwhile: nothing is saved any more.
    supabaseMock.auth.storage.getItem.mockResolvedValue(null);
    await expect(getSessionUserId()).resolves.toBeNull();
  });

  it('returns null when the server refused the sign-in', async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: null }, error: new Error('refresh_token_not_found') });
    supabaseMock.auth.storage.getItem.mockResolvedValue(expired);
    await expect(getSessionUserId()).resolves.toBeNull();
  });

  it('never falls back to the auth store user', async () => {
    const { useAuthStore } = await import('@/stores/authStore');
    useAuthStore.setState({ user: { id: 'stale-user' } as never });
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(getSessionUserId()).resolves.toBeNull();
  });
});

describe('noSignInMessage', () => {
  it('tells someone to sign in again only when their sign-in is gone, never for lack of a connection', () => {
    const gone = 'Your session expired. Sign out and back in.';
    expect(noSignInMessage(null, gone)).toBe(gone);
    expect(noSignInMessage(new Error('refresh_token_not_found'), gone)).toBe(gone);
    expect(noSignInMessage(new AuthRetryableFetchError('Failed to fetch', 0), gone)).toBe('Couldn’t reach hyPer. Check your connection and try again.');
  });
});
