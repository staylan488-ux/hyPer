// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const Page = ({ failed, retry }: { failed: boolean; retry: () => void }) => {
  useRetryWhenBack(failed, retry);
  return null;
};
const show = (failed: boolean, retry: () => void) => act(async () => root.render(createElement(Page, { failed, retry })));

beforeEach(() => {
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
});

it('tries again when the signal is back, only while the page says it failed, with the retry it has then', async () => {
  const first = vi.fn(), latest = vi.fn();
  await show(false, first);
  await signalReturns();
  expect(first).not.toHaveBeenCalled();
  await show(true, first);
  await show(true, latest);
  await signalReturns();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
});

it('asks for nothing once the page is gone', async () => {
  const retry = vi.fn();
  await show(true, retry);
  await act(async () => root.render(null));
  await signalReturns();
  expect(retry).not.toHaveBeenCalled();
});

it('brings the recent foods that could not load', async () => {
  const milk = { id: 'log', date: '2026-12-25', food_id: 'milk', food: { id: 'milk', name: 'Milk' } };
  const loadRecentLogs = vi.fn(async (): Promise<{ logs: unknown[] | null }> => ({ logs: [milk] }));
  loadRecentLogs.mockResolvedValueOnce({ logs: null });
  const { useRecentLogs } = loadNativeModule<typeof import('../native/src/fuel/recent')>('fuel/recent.ts', {
    '@/lib/recentFoods': { loadRecentLogs }, '@/stores/authStore': { useAuthStore: { subscribe: () => () => {} } }, '~/lib/fuel': { useFuelStore: { getState: () => ({ writeRevision: 0 }), subscribe: () => () => {} } },
  });
  const seen: { current: ReturnType<typeof useRecentLogs> | null } = { current: null };
  const Recent = () => {
    const recent = useRecentLogs('user-1');
    useEffect(() => { seen.current = recent; });
    return null;
  };
  await act(async () => root.render(createElement(Recent)));
  expect(seen.current).toMatchObject({ logs: null, failed: true });
  await signalReturns();
  expect(seen.current).toMatchObject({ logs: [milk], failed: false });
});
