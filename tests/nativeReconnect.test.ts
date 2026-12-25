// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Auth = { user: { id: string } | null; reconnecting: boolean };
const auth = create<Auth>(() => ({ user: { id: 'user-1' }, reconnecting: true }));
const reloadAccount = vi.fn(async () => {});
const refreshTodayPlan = vi.fn();
const saveTargetEdits = vi.fn(async () => true);
const relearnTargets = vi.fn();
const loadYou = vi.fn(async () => {});
const loadHistoryMonth = vi.fn(async () => {});
const fetchFlexTemplates = vi.fn(async () => {});
const history = create(() => ({ failed: false }));

let root: Root;
beforeEach(async () => {
  auth.setState({ user: { id: 'user-1' }, reconnecting: true });
  history.setState({ failed: false });
  const { useReloadOnReconnect } = loadNativeModule<{ useReloadOnReconnect: () => void }>('lib/reconnect.ts', {
    '@/stores/appStore': { useAppStore: create(() => ({ fetchFlexTemplates })) },
    '@/stores/authStore': { useAuthStore: auth },
    './accountData': { relearnTargets, reloadAccount },
    './history': { loadHistoryMonth, useHistoryStore: history },
    './targetEdits': { saveTargetEdits },
    './today': { refreshTodayPlan },
    './you': { loadYou },
  });
  function Probe() {
    useReloadOnReconnect();
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); });
});
afterEach(() => act(() => root.unmount()));

describe('an app opened offline once its sign-in is back', () => {
  it('reads everything again, once', async () => {
    auth.setState({ user: { id: 'user-1' }, reconnecting: false });
    for (const again of [reloadAccount, refreshTodayPlan, saveTargetEdits, loadYou, fetchFlexTemplates]) {
      expect(again).toHaveBeenCalledTimes(1);
    }
    expect(relearnTargets).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(relearnTargets).toHaveBeenCalledTimes(1);
    // History was not opened, or read fine.
    expect(loadHistoryMonth).not.toHaveBeenCalled();
    // Each later token refresh brings a new user object.
    auth.setState({ user: { id: 'user-1' } });
    expect(reloadAccount).toHaveBeenCalledTimes(1);
  });

  it('reads History again when it had failed', () => {
    history.setState({ failed: true });
    auth.setState({ user: { id: 'user-1' }, reconnecting: false });
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Auth]>([
    ['signs out', { user: null, reconnecting: false }],
    ['becomes another account', { user: { id: 'user-2' }, reconnecting: false }],
    ['is still waiting', { user: { id: 'user-1' }, reconnecting: true }],
  ])('reads nothing when it %s', (_name, next) => {
    auth.setState(next);
    expect(reloadAccount).not.toHaveBeenCalled();
  });

  it('stops with the tabs', () => {
    act(() => root.unmount());
    auth.setState({ reconnecting: false });
    expect(reloadAccount).not.toHaveBeenCalled();
    root = createRoot(document.createElement('div'));
  });
});
