// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { todayKey } from '@/lib/todayRefresh';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What the stores could not load without a signal is asked for again once it is back.

const listeners = new Set<(lost: { reads: boolean }) => void>();
const auth = create<{ user: { id: string } | null; profile: object | null; earlyAccess: boolean; fetchProfile: () => Promise<void> }>(() => ({
  user: { id: 'user-1' }, profile: {}, earlyAccess: false, fetchProfile: () => again.profile(),
}));
const fuel = create(() => ({ status: 'ready', refresh: vi.fn(async () => {}) }));
const pastWorkouts = [{ id: 'w1' }];
const history = create(() => ({ failed: false, bestsFailed: false, workouts: pastWorkouts }));
const checkIn = create(() => ({ failed: false }));
const weights = create(() => ({ failed: false, allFailed: false }));
const meals = create(() => ({ failed: false }));
const grants = create(() => ({ failed: false }));
const actions = create(() => ({ failed: false }));
const targets = create(() => ({ status: 'ready' }));
const again = {
  account: vi.fn(async () => {}), relearn: vi.fn(), plan: vi.fn(), quickStarts: vi.fn(async () => {}), edits: vi.fn(async () => true),
  month: vi.fn(async () => {}), bests: vi.fn(async () => {}), week: vi.fn(async () => {}), weights: vi.fn(async () => {}), meals: vi.fn(async () => {}),
  targets: vi.fn(async () => true), grants: vi.fn(async () => {}), actions: vi.fn(async () => {}),
  profile: vi.fn(async () => {}), whoop: vi.fn(async () => {}),
};
const app = create<{ whoopConnection: object | null }>(() => ({ whoopConnection: null, fetchFlexTemplates: again.quickStarts, fetchWhoopConnection: again.whoop }));
const asked = () => Object.entries(again).filter(([, call]) => call.mock.calls.length > 0).map(([name]) => name).sort();
const back = async (reads: boolean) => {
  for (const listener of listeners) listener({ reads });
  await act(async () => {});
};

let root: Root;
beforeEach(async () => {
  vi.clearAllMocks();
  auth.setState({ user: { id: 'user-1' }, profile: {}, earlyAccess: false });
  app.setState({ whoopConnection: null });
  fuel.setState({ status: 'ready' });
  history.setState({ bestsFailed: false });
  for (const store of [history, checkIn, meals, grants, actions]) store.setState({ failed: false });
  weights.setState({ failed: false, allFailed: false });
  targets.setState({ status: 'ready' });
  const { useReloadWhenBack } = loadNativeModule<{ useReloadWhenBack: () => void }>('lib/backOnline.ts', {
    '@/lib/signal': { onSignalBack: (listener: (lost: { reads: boolean }) => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    '@/lib/todayRefresh': { todayKey },
    '@/stores/appStore': { useAppStore: app },
    '@/stores/authStore': { useAuthStore: auth },
    './accountData': { relearnTargets: again.relearn, reloadAccount: again.account },
    './fuel': { useFuelStore: fuel },
    './history': { loadHistoryBests: again.bests, loadHistoryMonth: again.month, useHistoryStore: history },
    './targetEdits': { saveTargetEdits: again.edits },
    './today': { refreshTodayPlan: again.plan },
    './weekCheckIn': { loadWeekCheckIn: again.week, useWeekCheckInStore: checkIn },
    './you': {
      loadAgentActions: again.actions, useAgentActionsStore: actions, loadAgentGrants: again.grants, loadTargets: again.targets, loadWeights: again.weights, loadYouMeals: again.meals,
      useAgentGrantsStore: grants, useTargetsStore: targets, useWeightStore: weights, useYouMealsStore: meals,
    },
  });
  const Probe = () => { useReloadWhenBack(); return null; };
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); });
});
afterEach(() => {
  act(() => root.unmount());
  expect(listeners.size).toBe(0);
});

describe('the signal is back', () => {
  it('loads the account again when something failed to load', async () => {
    await back(true);
    expect(asked()).toEqual(['account', 'edits', 'plan', 'quickStarts', 'relearn']);
    expect(fuel.getState().refresh).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['profile', () => auth.setState({ profile: null })],
    ['whoop', () => app.setState({ whoopConnection: {} })],
  ])('asks for the %s with it, which goes missing without a word', async (name, missing) => {
    missing();
    await back(true);
    expect(asked()).toEqual(['account', 'edits', 'plan', name, 'quickStarts', 'relearn'].sort());
    vi.clearAllMocks();
    await back(false);
    expect(asked()).toEqual(['edits']);
  });

  it('only sends held target changes when nothing had failed to load', async () => {
    await back(false);
    expect(asked()).toEqual(['edits']);
  });

  it.each<[string, () => void]>([
    ['month', () => history.setState({ failed: true })],
    ['bests', () => history.setState({ bestsFailed: true })],
    ['weights', () => weights.setState({ failed: true })],
    ['weights', () => weights.setState({ allFailed: true })],
    ['meals', () => meals.setState({ failed: true })],
    ['targets', () => targets.setState({ status: 'error' })],
    ['week', () => checkIn.setState({ failed: true })],
    ['grants', () => grants.setState({ failed: true })],
    ['actions', () => actions.setState({ failed: true })],
  ])('loads %s again when it says it failed', async (name, fail) => {
    fail();
    await back(false);
    expect(asked()).toEqual(['edits', name].sort());
  });

  it('leaves the whoop to its own sync in early access', async () => {
    auth.setState({ earlyAccess: true });
    app.setState({ whoopConnection: {} });
    await back(true);
    expect(again.whoop).not.toHaveBeenCalled();
  });

  it('loads the month Fuel shows when the account load did not bring it', async () => {
    fuel.setState({ status: 'error' });
    await back(true);
    expect(fuel.getState().refresh).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing once signed out', async () => {
    auth.setState({ user: null });
    history.setState({ failed: true });
    await back(true);
    expect(asked()).toEqual([]);
  });
});
