import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import type { FoodLog } from '../native/src/lib/fuel';
import { loadNativeModule } from './helpers/loadNativeModule';
import { nativeFuelStore } from './helpers/nativeFuelStore';

const DAY = '2026-11-04';
const log: FoodLog = {
  id: 'entry', user_id: 'user-1', date: DAY, food_id: 'food', servings: 1, logged_at: null,
  food: { id: 'food', name: 'Meal', calories: 1950, protein: 120, carbs: 0, fat: 0 } as FoodLog['food'],
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 4, 13));
});
afterEach(() => vi.useRealTimers());

describe('reconciling nutrition writes', () => {
  it.each([false, true])('drops a pre-write response, including a day-only read (%s)', async (dayOnly) => {
    const real = nativeFuelStore();
    const store = real.useFuelStore;
    if (dayOnly) store.setState({ selected: '2026-10-01' });
    real.read.mockResolvedValue({ data: [log], error: null });
    await store.getState().loadToday(DAY);
    let finish!: (value: { data: FoodLog[]; error: null }) => void;
    real.read.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = store.getState().loadToday(DAY);
    await vi.waitFor(() => expect(finish).toBeDefined());

    real.read.mockResolvedValue({ data: null, error: new Error('offline') });
    await store.getState().refreshAfterWrite();
    finish({ data: [log], error: null });
    await pending;
    expect(store.getState().totalsNeedRefresh).toBe(true);
    expect(store.getState().todayTotals.calories).toBe(1950);

    real.read.mockResolvedValue({ data: [{ ...log, servings: 2 }], error: null });
    await store.getState().refresh();
    expect(store.getState().totalsNeedRefresh).toBe(false);
    expect(store.getState().todayTotals.calories).toBe(3900);
  });

  it('keeps a confirmed move successful when the refresh throws, with reminders invalidated', async () => {
    const real = nativeFuelStore();
    real.read.mockResolvedValue({ data: [log], error: null });
    await real.useFuelStore.getState().loadToday(DAY);
    real.read.mockRejectedValue(new Error('offline'));
    expect(await real.useFuelStore.getState().moveEntryToYesterday(log.id)).toBe(true);
    expect(real.useFuelStore.getState().totalsNeedRefresh).toBe(true);
  });

  it('does not invalidate a failed copy, and resets invalidation with the account', async () => {
    const real = nativeFuelStore();
    real.read.mockResolvedValue({ data: [log], error: null });
    await real.useFuelStore.getState().loadToday(DAY);
    real.copy.mockResolvedValue({ ok: false });
    expect(await real.useFuelStore.getState().copyToToday([log], null)).toBe(false);
    expect(real.useFuelStore.getState().totalsNeedRefresh).toBe(false);
    real.read.mockRejectedValue(new Error('offline'));
    await real.useFuelStore.getState().refreshAfterWrite();
    real.resetFuel();
    expect(real.useFuelStore.getState().totalsNeedRefresh).toBe(false);
    expect(real.useFuelStore.getState().writeRevision).toBe(0);
  });

  it('hands each read of the recent foods to the phone, and never offers the phone’s copy to picks or reminders', async () => {
    const real = nativeFuelStore('user-1');
    const noteRecentLogs = vi.fn();
    const recent = loadNativeModule<{ loadRecentCache: (userId: string) => Promise<void>; readRecentCache: (userId: string) => unknown }>('fuel/recent.ts', {
      '@/lib/recentFoods': { loadRecentLogs: async () => ({ logs: [log], error: null }), pruneHiddenRecentFoods: (x: unknown) => x },
      '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'user-1' } })) },
      '~/lib/fuel': { useFuelStore: real.useFuelStore },
      '~/lib/launchCache': { noteRecentLogs, readKeptRecentLogs: () => [log] },
    });
    expect(recent.readRecentCache('user-1')).toBeNull();
    await recent.loadRecentCache('user-1');
    expect(noteRecentLogs).toHaveBeenCalledExactlyOnceWith('user-1', [log]);
    expect(recent.readRecentCache('user-1')).toMatchObject({ logs: [log] });
  });

  it('reads the recent foods again when food was saved while they were first being read', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const real = nativeFuelStore('user-1');
    const auth = create(() => ({ user: { id: 'user-1' } as { id: string } | null }));
    const finish: Array<() => void> = [];
    const loadRecentLogs = vi.fn(() => new Promise((resolve) => { finish.push(() => resolve({ logs: [log], error: null })); }));
    const recent = loadNativeModule<{ loadRecentCache: (userId: string) => Promise<void> }>('fuel/recent.ts', {
      '@/lib/recentFoods': { loadRecentLogs, pruneHiddenRecentFoods: (x: unknown) => x },
      '@/stores/authStore': { useAuthStore: auth },
      '~/lib/fuel': { useFuelStore: real.useFuelStore },
      '~/lib/launchCache': { noteRecentLogs: () => {}, readKeptRecentLogs: () => null },
    });
    const first = recent.loadRecentCache('user-1');
    real.useFuelStore.getState().invalidateTotals(); // saved before the answer: the answer may lack it
    finish[0]();
    await first;
    await vi.advanceTimersByTimeAsync(1500);
    expect(loadRecentLogs).toHaveBeenCalledTimes(2);
    // Nothing was saved during the second read: it is the last.
    finish[1]();
    await vi.advanceTimersByTimeAsync(3000);
    expect(loadRecentLogs).toHaveBeenCalledTimes(2);

    // Signed out before the answer: nothing more is read for that account.
    const last = recent.loadRecentCache('user-1');
    real.useFuelStore.getState().invalidateTotals();
    await vi.advanceTimersByTimeAsync(1500);
    auth.setState({ user: null });
    finish[2]();
    await last;
    await vi.advanceTimersByTimeAsync(3000);
    expect(loadRecentLogs).toHaveBeenCalledTimes(3);
  });

  it('refreshes the recent-foods cache on nutrition writeRevision bumps only, never on pure reads or resets', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 10, 4, 13));

    const real = nativeFuelStore('user-1');
    const auth = create(() => ({ user: { id: 'user-1' } as { id: string } | null }));
    const loadRecentLogs = vi.fn(async () => ({ logs: [log], error: null }));
    const recent = loadNativeModule<{ loadRecentCache: (userId: string) => Promise<void> }>('fuel/recent.ts', {
      '@/lib/recentFoods': { loadRecentLogs, pruneHiddenRecentFoods: (x: unknown) => x },
      '@/stores/authStore': { useAuthStore: auth },
      '~/lib/fuel': { useFuelStore: real.useFuelStore },
      '~/lib/launchCache': { noteRecentLogs: () => {}, readKeptRecentLogs: () => null },
    });

    // Seed the recent cache once.
    await recent.loadRecentCache('user-1');
    expect(loadRecentLogs).toHaveBeenCalledTimes(1);

    // Pure reads (loadToday, month switch, pull-to-refresh) change logs array identity
    // but must NOT increment writeRevision or re-trigger recent-foods refresh.
    real.read.mockResolvedValue({ data: [log], error: null });
    await real.useFuelStore.getState().loadToday(DAY);
    real.useFuelStore.getState().select('2026-10-15');
    await real.useFuelStore.getState().refresh();
    expect(real.useFuelStore.getState().writeRevision).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(loadRecentLogs).toHaveBeenCalledTimes(1);

    // A confirmed write increments writeRevision and schedules one debounced refresh.
    await real.useFuelStore.getState().refreshAfterWrite();
    expect(real.useFuelStore.getState().writeRevision).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(loadRecentLogs).toHaveBeenCalledTimes(2);

    // Consecutive writes debounce cleanly into a single recent-cache refresh.
    real.useFuelStore.getState().invalidateTotals();
    real.useFuelStore.getState().invalidateTotals();
    expect(real.useFuelStore.getState().writeRevision).toBe(3);
    await vi.advanceTimersByTimeAsync(1500);
    expect(loadRecentLogs).toHaveBeenCalledTimes(3);

    // resetFuel resets writeRevision to 0 without triggering a background read.
    real.resetFuel();
    expect(real.useFuelStore.getState().writeRevision).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(loadRecentLogs).toHaveBeenCalledTimes(3);
  });
});
