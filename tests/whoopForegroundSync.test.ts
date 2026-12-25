// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let earlyAccess = false;
  return {
    fetchWhoopConnection: vi.fn<() => Promise<{ last_synced_at: string | null } | null>>(),
    syncWhoop: vi.fn<() => Promise<unknown>>(),
    onAppVisible: vi.fn<(callback: () => void) => () => void>(),
    stopWatching: vi.fn(),
    visible: null as (() => void) | null,
    signalBack: null as ((lost: { reads: boolean }) => void) | null,
    getEarlyAccess: () => earlyAccess,
    setEarlyAccess: (value: boolean) => {
      earlyAccess = value;
      for (const listener of listeners) listener();
    },
    subscribeAuth: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
});

vi.mock('@/lib/appVisibility', () => ({
  onAppVisible: (callback: () => void) => {
    mocks.visible = callback;
    return mocks.onAppVisible(callback);
  },
}));
vi.mock('@/lib/signal', () => ({
  onSignalBack: (listener: (lost: { reads: boolean }) => void) => {
    mocks.signalBack = listener;
    return () => { mocks.signalBack = null; };
  },
}));
vi.mock('@/stores/authStore', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useAuthStore: <T,>(selector: (state: { earlyAccess: boolean }) => T) =>
      useSyncExternalStore(
        mocks.subscribeAuth,
        () => selector({ earlyAccess: mocks.getEarlyAccess() }),
      ),
  };
});
vi.mock('@/stores/appStore', () => ({
  useAppStore: <T,>(selector: (state: {
    fetchWhoopConnection: typeof mocks.fetchWhoopConnection;
    syncWhoop: typeof mocks.syncWhoop;
  }) => T) => selector({
    fetchWhoopConnection: mocks.fetchWhoopConnection,
    syncWhoop: mocks.syncWhoop,
  }),
}));

import { useWhoopForegroundSync } from '@/hooks/useWhoopForegroundSync';
import {
  WHOOP_AUTO_SYNC_INTERVAL_MS,
  shouldAttemptWhoopAutoSync,
} from '@/lib/whoopForegroundSync';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('WHOOP foreground sync throttling', () => {
  const now = Date.parse('2026-07-19T20:00:00Z');

  it('syncs a connection that has never synchronized', () => {
    expect(shouldAttemptWhoopAutoSync(now, undefined, null)).toBe(true);
  });

  it('does not duplicate a recent attempt or recent successful sync', () => {
    expect(shouldAttemptWhoopAutoSync(now, now - 1_000, null)).toBe(false);
    expect(shouldAttemptWhoopAutoSync(
      now,
      undefined,
      new Date(now - WHOOP_AUTO_SYNC_INTERVAL_MS + 1_000).toISOString(),
    )).toBe(false);
  });

  it('reconciles after the foreground interval elapses', () => {
    expect(shouldAttemptWhoopAutoSync(
      now,
      now - WHOOP_AUTO_SYNC_INTERVAL_MS,
      new Date(now - WHOOP_AUTO_SYNC_INTERVAL_MS).toISOString(),
    )).toBe(true);
  });
});

describe('useWhoopForegroundSync early-access gating', () => {
  let root: Root;
  let host: HTMLDivElement;

  function Probe({ userId, enabled }: { userId?: string; enabled?: boolean }) {
    useWhoopForegroundSync(userId, enabled);
    return null;
  }

  const render = async (props: { userId?: string; enabled?: boolean }) => {
    await act(async () => { root.render(createElement(Probe, props)); });
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.setEarlyAccess(false);
    mocks.fetchWhoopConnection.mockReset().mockResolvedValue(null);
    mocks.syncWhoop.mockReset().mockResolvedValue(null);
    mocks.stopWatching.mockReset();
    mocks.onAppVisible.mockReset().mockReturnValue(mocks.stopWatching);
    mocks.visible = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('does not query whoop_connections or subscribe to visibility for non-early-access users', async () => {
    await render({ userId: 'public-user' });

    expect(mocks.fetchWhoopConnection).not.toHaveBeenCalled();
    expect(mocks.onAppVisible).not.toHaveBeenCalled();
    expect(mocks.syncWhoop).not.toHaveBeenCalled();
  });

  it('queries and reconciles once earlyAccess is true and on foreground return', async () => {
    mocks.fetchWhoopConnection.mockResolvedValue({ last_synced_at: null });
    await render({ userId: 'early-user' });
    expect(mocks.fetchWhoopConnection).not.toHaveBeenCalled();

    await act(async () => { mocks.setEarlyAccess(true); });
    expect(mocks.fetchWhoopConnection).toHaveBeenCalledTimes(1);
    expect(mocks.onAppVisible).toHaveBeenCalledTimes(1);
    expect(mocks.syncWhoop).toHaveBeenCalledTimes(1);

    await act(async () => { mocks.visible?.(); });
    expect(mocks.fetchWhoopConnection).toHaveBeenCalledTimes(2);
  });

  it('syncs once the signal is back, when the connection could not be read without one', async () => {
    mocks.setEarlyAccess(true);
    await render({ userId: 'offline-user' });
    expect(mocks.syncWhoop).not.toHaveBeenCalled();
    mocks.fetchWhoopConnection.mockResolvedValue({ last_synced_at: null });
    await act(async () => { mocks.signalBack?.({ reads: false }); });
    expect(mocks.fetchWhoopConnection).toHaveBeenCalledTimes(1);
    await act(async () => { mocks.signalBack?.({ reads: true }); });
    expect(mocks.syncWhoop).toHaveBeenCalledTimes(1);
    await render({ userId: 'offline-user', enabled: false });
    expect(mocks.signalBack).toBeNull();
  });

  it('respects an explicit enabled override', async () => {
    mocks.setEarlyAccess(true);
    await render({ userId: 'override-off', enabled: false });
    expect(mocks.fetchWhoopConnection).not.toHaveBeenCalled();

    mocks.setEarlyAccess(false);
    await render({ userId: 'override-on', enabled: true });
    expect(mocks.fetchWhoopConnection).toHaveBeenCalledTimes(1);
  });
});
