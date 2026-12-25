// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WeeklyNutritionData } from '@/hooks/useWeeklyNutrition';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// useWeeklyNutrition (src/hooks/useWeeklyNutrition.ts): seven days of calories
// and protein. Progress asks for the seven ending yesterday, so today (which
// Today and Fuel show) is never in its average; with no day given, the seven
// end today, as before.

type Log = { date: string; servings: number; food_id: string; food: { id: string; calories: number; protein: number } };
let logs: Log[] = [];
const fetchNutritionLogsWithFoods = vi.fn(async (_user: string, range: { from: string; to?: string }) => ({
  // As the query does: only the logs within the range.
  data: logs.filter((log) => log.date >= range.from && (range.to === undefined || log.date <= range.to)),
  error: null,
}));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => 'me' }));
vi.mock('@/lib/nutritionLogQueries', () => ({ fetchNutritionLogsWithFoods: (...args: Parameters<typeof fetchNutritionLogsWithFoods>) => fetchNutritionLogsWithFoods(...args) }));

const { averageLoggedDays, fetchWeeklyNutrition, lastNutritionDays, useWeeklyNutrition } = await import('@/hooks/useWeeklyNutrition');
const { getDailyIntake } = await import('@/lib/nutritionIntake');
const { invalidateAccountScope } = await import('@/lib/accountScope');

const log = (date: string, calories: number, protein = 0): Log => ({ date, servings: 1, food_id: date, food: { id: date, calories, protein } });

let root: Root;
let host: HTMLDivElement;
const seen: { current: WeeklyNutritionData | null } = { current: null };

function Probe({ lastDay }: { lastDay?: string }) {
  const data = useWeeklyNutrition(lastDay);
  useEffect(() => {
    seen.current = data;
  });
  return null;
}
async function read(lastDay?: string) {
  await act(async () => { root.render(createElement(Probe, { lastDay })); });
  await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
  return seen.current!;
}

beforeEach(() => {
  // Every test is an account of its own: nothing read before it is kept.
  invalidateAccountScope();
  logs = [];
  seen.current = null;
  fetchNutritionLogsWithFoods.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('useWeeklyNutrition', () => {
  it('gives no averages built on a brand food it could not read, and says the totals did not load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    logs = [log('2026-11-01', 2000)];
    fetchNutritionLogsWithFoods.mockImplementationOnce(async () => ({ data: logs, error: null, incomplete: true }));
    const data = await read('2026-11-02');
    expect(data.weeklyNutrition).toEqual([]);
    expect(data.error).toContain('Couldn’t load nutrition totals');
  });

  it('loads by itself once the signal is back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    logs = [log('2026-11-01', 2000)];
    fetchNutritionLogsWithFoods.mockImplementationOnce(async () => { throw new Error('offline'); });
    expect((await read('2026-11-02')).error).not.toBeNull();
    await signalReturns();
    expect(seen.current).toMatchObject({ error: null, loading: false, lastKey: '2026-11-02' });
    expect(seen.current!.weeklyNutrition).toHaveLength(7);
  });

  it('reads the seven days ending the day it is given, oldest first, across a month', async () => {
    logs = [log('2026-10-28', 9999), log('2026-10-29', 1800, 120), log('2026-11-02', 2400, 150), log('2026-11-04', 2000, 130), log('2026-11-05', 700, 40)];
    const week = await read('2026-11-04');
    expect(fetchNutritionLogsWithFoods.mock.calls[0][1]).toEqual({ from: '2026-10-29', to: '2026-11-04' });
    expect(week.loading).toBe(false);
    expect(week.firstKey).toBe('2026-10-29');
    expect(week.lastKey).toBe('2026-11-04');
    expect(week.weeklyNutrition.map((day) => day.date)).toEqual(['2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
    // Today's 700 (Nov 5) and the day before the seven are left out of the average.
    expect(averageLoggedDays(week.weeklyNutrition, 'calories')).toBe((1800 + 2400 + 2000) / 3);
    expect(averageLoggedDays(week.weeklyNutrition, 'protein')).toBe((120 + 150 + 130) / 3);
  });

  it('gives nothing to chart when nothing is logged in those days, even with today logged', async () => {
    logs = [log('2026-11-05', 700)];
    const week = await read('2026-11-04');
    expect(week.weeklyNutrition).toEqual([]);
    expect(week.firstKey).toBe('2026-10-29');
    expect(week.lastKey).toBe('2026-11-04');
    expect(week.error).toBeNull();
  });

  it('keeps the loaded date range anchored to stale data if a midnight rollover read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    logs = [log('2026-11-04', 2100, 150)];
    const initial = await read('2026-11-04');
    expect(initial.firstKey).toBe('2026-10-29');
    expect(initial.lastKey).toBe('2026-11-04');

    fetchNutritionLogsWithFoods.mockImplementationOnce(async () => ({ data: [], error: new Error('offline') as never }));
    const afterMidnight = await read('2026-11-05');
    expect(afterMidnight.error).toContain('Couldn’t load nutrition totals');
    expect(afterMidnight.firstKey).toBe('2026-10-29');
    expect(afterMidnight.lastKey).toBe('2026-11-04');
    expect(afterMidnight.weeklyNutrition.at(-1)?.date).toBe('2026-11-04');
  });

  describe('opened again', () => {
    const reopen = () => {
      act(() => root.unmount());
      root = createRoot(host);
      seen.current = null;
    };
    /** Opens it and stops before the read answers. */
    async function open(lastDay: string) {
      let land!: (result: Awaited<ReturnType<typeof fetchNutritionLogsWithFoods>>) => void;
      fetchNutritionLogsWithFoods.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
      await act(async () => { root.render(createElement(Probe, { lastDay })); });
      return async (data: Log[]) => {
        await act(async () => { land({ data, error: null }); for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
      };
    }

    it('shows what it last read at once, then what the new read finds', async () => {
      logs = [log('2026-11-04', 2000, 140)];
      await read('2026-11-04');
      reopen();
      const land = await open('2026-11-04');
      expect(seen.current).toMatchObject({ loading: false, refreshing: false, error: null, firstKey: '2026-10-29', lastKey: '2026-11-04' });
      expect(seen.current!.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2000, protein: 140 });
      await land([log('2026-11-04', 2300, 150)]);
      expect(seen.current!.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2300, protein: 150 });
    });

    it('keeps it with no signal, and says it could not load', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      logs = [log('2026-11-04', 2000, 140)];
      await read('2026-11-04');
      reopen();
      fetchNutritionLogsWithFoods.mockImplementationOnce(async () => ({ data: [], error: new Error('offline') as never }));
      const data = await read('2026-11-04');
      expect(data.weeklyNutrition.at(-1)?.calories).toBe(2000);
      expect(data.error).toContain('Couldn’t load nutrition totals');
      reopen();
      await open('2026-11-04');
      expect(seen.current!.weeklyNutrition.at(-1)?.calories).toBe(2000);
    });

    it('waits for other days, and for another account', async () => {
      logs = [log('2026-11-04', 2000, 140)];
      await read('2026-11-04');
      expect(lastNutritionDays('2026-11-04', 91)).toBeNull();
      reopen();
      await open('2026-11-05');
      expect(seen.current).toMatchObject({ loading: true, weeklyNutrition: [] });
      invalidateAccountScope();
      reopen();
      await open('2026-11-04');
      expect(seen.current).toMatchObject({ loading: true, weeklyNutrition: [] });
    });

    it('keeps nothing from a read that finished after its account signed out', async () => {
      const land = await open('2026-11-04');
      invalidateAccountScope();
      await land([log('2026-11-04', 2000)]);
      expect(lastNutritionDays('2026-11-04')).toBeNull();
    });

    it('waits, rather than say nothing is logged, when the last read found nothing', async () => {
      await read('2026-11-04');
      expect(seen.current).toMatchObject({ loading: false, weeklyNutrition: [] });
      reopen();
      await open('2026-11-04');
      expect(seen.current).toMatchObject({ loading: true });
    });

    it('keeps the few spans asked for last', async () => {
      logs = [log('2026-11-01', 2000)];
      for (const day of ['01', '02', '03', '04', '05', '06']) await fetchWeeklyNutrition(`2026-11-${day}`);
      await fetchWeeklyNutrition('2026-11-01');
      await fetchWeeklyNutrition('2026-11-07');
      expect(['01', '02', '03', '07'].map((day) => lastNutritionDays(`2026-11-${day}`) !== null)).toEqual([true, false, true, true]);
    });
  });

  it('still ends today when no day is given', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 5, 12));
    logs = [log('2026-11-05', 700)];
    const week = await read();
    expect(fetchNutritionLogsWithFoods.mock.calls[0][1]).toEqual({ from: '2026-10-30', to: '2026-11-05' });
    expect(week.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-05', calories: 700, protein: 0 });
  });

  it('reads again when the day it ends on moves on', async () => {
    await read('2026-11-04');
    await read('2026-11-05');
    expect(fetchNutritionLogsWithFoods.mock.calls.map((call) => call[1].to)).toEqual(['2026-11-04', '2026-11-05']);
  });

  it('refetch keeps previous data visible while refreshing in background and updates smoothly in place', async () => {
    logs = [log('2026-11-04', 2000, 140)];
    const initial = await read('2026-11-04');
    expect(initial.loading).toBe(false);
    expect(initial.refreshing).toBe(false);
    expect(initial.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2000, protein: 140 });

    let finishRefresh!: (result: { data: Log[]; error: null }) => void;
    fetchNutritionLogsWithFoods.mockImplementationOnce(
      () => new Promise((resolve) => { finishRefresh = resolve; }),
    );

    let pending!: Promise<void>;
    await act(async () => {
      pending = seen.current!.refetch();
      await Promise.resolve();
    });

    // Stale-while-revalidate: previous data stays visible, loading stays false, refreshing is true.
    expect(seen.current!.loading).toBe(false);
    expect(seen.current!.refreshing).toBe(true);
    expect(seen.current!.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2000, protein: 140 });

    await act(async () => {
      finishRefresh({ data: [log('2026-11-04', 2450, 165)], error: null });
      await pending;
    });

    expect(seen.current!.loading).toBe(false);
    expect(seen.current!.refreshing).toBe(false);
    expect(seen.current!.error).toBeNull();
    expect(seen.current!.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2450, protein: 165 });
  });

  it('keeps previous data when a background refetch fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    logs = [log('2026-11-04', 2000, 140)];
    await read('2026-11-04');

    fetchNutritionLogsWithFoods.mockImplementationOnce(async () => ({ data: [], error: new Error('offline') as never }));
    await act(async () => {
      await seen.current!.refetch();
    });

    expect(seen.current!.loading).toBe(false);
    expect(seen.current!.refreshing).toBe(false);
    expect(seen.current!.error).toContain('Couldn’t load nutrition totals');
    expect(seen.current!.weeklyNutrition.at(-1)).toEqual({ date: '2026-11-04', calories: 2000, protein: 140 });
  });

  it('chunks 35-day reads across 28-day windows for both weekly nutrition and adaptive daily intake', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 4, 12)); // 2026-11-04
    logs = [
      log('2026-10-01', 2100, 150),
      log('2026-10-28', 2200, 155),
      log('2026-10-29', 2300, 160),
      log('2026-11-04', 2400, 165),
    ];

    const weekly = await fetchWeeklyNutrition('2026-11-04', 35);
    expect(fetchNutritionLogsWithFoods.mock.calls.map((call) => call[1])).toEqual([
      { from: '2026-10-01', to: '2026-10-28' },
      { from: '2026-10-29', to: '2026-11-04' },
    ]);
    expect(weekly?.weeklyNutrition.filter((day) => day.calories > 0)).toEqual([
      { date: '2026-10-01', calories: 2100, protein: 150 },
      { date: '2026-10-28', calories: 2200, protein: 155 },
      { date: '2026-10-29', calories: 2300, protein: 160 },
      { date: '2026-11-04', calories: 2400, protein: 165 },
    ]);

    fetchNutritionLogsWithFoods.mockClear();
    const intake = await getDailyIntake('me', '2026-10-01');
    expect(fetchNutritionLogsWithFoods.mock.calls.map((call) => call[1])).toEqual([
      { from: '2026-10-01', to: '2026-10-28' },
      { from: '2026-10-29' },
    ]);
    expect(intake).toEqual([
      { date: '2026-10-01', calories: 2100 },
      { date: '2026-10-28', calories: 2200 },
      { date: '2026-10-29', calories: 2300 },
      { date: '2026-11-04', calories: 2400 },
    ]);
  });
});
