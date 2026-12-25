// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ComponentType, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as calendar from '@/lib/nutritionCalendar';
import * as macros from '@/lib/nutritionMacros';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Read = { data: { date: string }[] | null; error: unknown };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let root: Root | undefined;
afterEach(async () => {
  await act(async () => { root?.unmount(); root = undefined; });
  vi.useRealTimers();
});

/** The real month sheet; only views, the store and the date read are stand-ins. */
async function openMonthSheet(reads: Array<Promise<Read>>, selected = '2026-11-03', kept: Record<string, string[]> = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-04T10:00:00'));
  const read = vi.fn(() => reads.shift() ?? Promise.resolve({ data: [], error: null }));
  const query = { select: () => query, eq: () => query, gte: () => query, lte: read };
  const fuel = { selected, loadedMonth: '2026-11', logs: [{ date: '2026-11-02', food: { calories: 520 }, servings: 1 }], select: vi.fn() };
  const back = vi.fn();
  const prepareFuelMonth = vi.fn();
  const pan = { activeOffsetX: () => pan, failOffsetY: () => pan, runOnJS: () => pan, onEnd: () => pan };
  const Box = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  const Press = ({ accessibilityLabel, onPress, children }: { accessibilityLabel?: string; onPress?: () => void; children?: ReactNode }) =>
    createElement('button', { 'aria-label': accessibilityLabel, onClick: onPress }, children);
  const BlancText = ({ children }: { children?: ReactNode }) => createElement('span', null, children);
  const GlassButton = ({ accessibilityLabel, onPress }: { accessibilityLabel: string; onPress: () => void }) =>
    createElement('button', { 'aria-label': accessibilityLabel, onClick: onPress });
  const haptics = { tap: vi.fn(), select: vi.fn() };
  const { MonthCalendar } = loadNativeModule<{ MonthCalendar: ComponentType }>('components/MonthCalendar.tsx', {
    'date-fns': dates,
    'expo-symbols': { SymbolView: () => null },
    'react-native': { Pressable: Press, ScrollView: Box, View: Box },
    'react-native-gesture-handler': { Gesture: { Pan: () => pan }, GestureDetector: Box },
    '@/lib/nutritionCalendar': calendar,
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics },
    '~/theme/blanc': { useBlanc: () => ({}) },
    './BlancText': { BlancText },
    './GlassButton': { GlassButton },
    './Label': { Label: Box },
  });
  const Sheet = loadNativeModule<{ default: ComponentType }>('app/fuel-month.tsx', {
    '~/lib/adaptive': { adaptive: false },
    '~/components/SheetHeader': {},
    'date-fns': dates,
    'expo-router': { router: { back } },
    'react-native': { Pressable: Press, ScrollView: Box, View: Box },
    '@/lib/nutritionMacros': macros,
    '@/lib/sessionUser': { getSessionUserId: async () => 'user-a' },
    '@/lib/supabase': { supabase: { from: () => query } },
    '@/stores/appStore': { useAppStore: (select: (state: object) => unknown) => select({ macroTarget: null, nutritionProfile: null }) },
    '~/components/BlancText': { BlancText },
    '~/components/Capsule': { Capsule: ({ title, onPress }: { title: string; onPress?: () => void }) => createElement('button', { onClick: onPress }, title) },
    '~/components/MonthCalendar': { MonthCalendar },
    '~/fuel/DayMark': { DayMark: () => null },
    '~/lib/accountData': { useCurrentDayKey: () => dates.format(new Date(), 'yyyy-MM-dd') },
    '~/lib/fuel': {
      dayKey: (date: Date) => dates.format(date, 'yyyy-MM-dd'),
      keptFuelLogs: (month: string) => kept[month]?.map((date) => ({ date })) ?? null,
      prepareFuelMonth,
      useFuelStore: { getState: () => fuel },
    },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/format': { formatWhole: String },
    '~/lib/haptics': { haptics },
    '~/theme/blanc': { useBlanc: () => ({}) },
  }).default;
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => { root!.render(createElement(Sheet)); });
  const press = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((candidate) => candidate.getAttribute('aria-label') === label || candidate.textContent === label);
    expect(button, label).toBeDefined();
    await act(async () => { button!.click(); });
  };
  // A day with food says so: its kcal in the month Fuel holds, "food logged" in a month whose dates alone are read.
  const hasEntries = (day: string) => container.querySelector(`[aria-label="${day}, food logged"], [aria-label="${day}, 520 calories"]`) !== null;
  return { container, press, hasEntries, read, fuel, back, prepareFuelMonth };
}

const FAILED = 'Couldn’t load this month. Tap to try again.';

describe('Fuel month sheet', () => {
  it('starts its weeks on Monday, as the training week and History do: M T W T F S S', async () => {
    const sheet = await openMonthSheet([]);
    // November 2026 begins on a Sunday, so the 1st ends the first row after six empty places.
    const first = [...sheet.container.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Sunday, November 1')!;
    const cell = first.parentElement!;
    const grid = cell.parentElement!;
    expect([...grid.children].indexOf(cell)).toBe(6);
    expect([...grid.children].slice(0, 6).every((place) => place.textContent === '')).toBe(true);
    expect(grid.children[7].textContent).toBe('2');
    const header = grid.previousElementSibling!;
    expect([...header.children].map((letter) => letter.textContent)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
  });

  it('says another month could not load instead of showing it empty, and tries again on a tap', async () => {
    const sheet = await openMonthSheet([
      Promise.resolve({ data: null, error: new Error('offline') }),
      Promise.resolve({ data: [{ date: '2026-10-12' }], error: null }),
    ]);
    expect(sheet.hasEntries('Monday, November 2')).toBe(true);
    expect(sheet.container.textContent).not.toContain(FAILED);
    await sheet.press('Previous month');
    expect(sheet.container.textContent).toContain('October 2026');
    expect(sheet.container.textContent).toContain(FAILED);
    await sheet.press(FAILED);
    expect(sheet.read).toHaveBeenCalledTimes(2);
    expect(sheet.container.textContent).not.toContain(FAILED);
    expect(sheet.hasEntries('Monday, October 12')).toBe(true);
  });

  it('reads the food of a month once its days are marked, so choosing one shows it at once', async () => {
    const dates = deferred<Read>();
    const sheet = await openMonthSheet([dates.promise]);
    await sheet.press('Previous month');
    expect(sheet.prepareFuelMonth).not.toHaveBeenCalled();
    await act(async () => dates.resolve({ data: [{ date: '2026-10-12' }], error: null }));
    expect(sheet.prepareFuelMonth.mock.calls).toEqual([['2026-10']]);
  });

  it('reads no food for a month passed on the way to another', async () => {
    const passed = deferred<Read>();
    const sheet = await openMonthSheet([passed.promise, Promise.resolve({ data: [], error: null })]);
    await sheet.press('Previous month');
    await sheet.press('Previous month');
    await act(async () => passed.resolve({ data: [{ date: '2026-10-12' }], error: null }));
    expect(sheet.prepareFuelMonth.mock.calls).toEqual([['2026-09']]);
  });

  it('marks a month read before at once, keeps those marks when it cannot be read again, and follows a read that lands', async () => {
    const sheet = await openMonthSheet([Promise.resolve({ data: null, error: new Error('offline') })], undefined, { '2026-10': ['2026-10-12'] });
    await sheet.press('Previous month');
    expect(sheet.hasEntries('Monday, October 12')).toBe(true);
    expect(sheet.container.textContent).not.toContain(FAILED);
    await act(async () => { root!.unmount(); root = undefined; });

    const again = await openMonthSheet([Promise.resolve({ data: [{ date: '2026-10-13' }], error: null })], undefined, { '2026-10': ['2026-10-12'] });
    await again.press('Previous month');
    expect(again.hasEntries('Monday, October 12')).toBe(false);
    expect(again.hasEntries('Tuesday, October 13')).toBe(true);
  });

  it('drops the failure on the way back to the month Fuel has loaded', async () => {
    const sheet = await openMonthSheet([Promise.resolve({ data: null, error: new Error('offline') })]);
    await sheet.press('Previous month');
    expect(sheet.container.textContent).toContain(FAILED);
    await sheet.press('Next month');
    expect(sheet.container.textContent).toContain('November 2026');
    expect(sheet.container.textContent).not.toContain(FAILED);
    expect(sheet.hasEntries('Monday, November 2')).toBe(true);
  });

  it('tries again by itself once the signal is back', async () => {
    const sheet = await openMonthSheet([
      Promise.resolve({ data: null, error: new Error('offline') }),
      Promise.resolve({ data: [{ date: '2026-10-12' }], error: null }),
    ]);
    await sheet.press('Previous month');
    expect(sheet.container.textContent).toContain(FAILED);
    await signalReturns();
    expect(sheet.container.textContent).not.toContain(FAILED);
    expect(sheet.hasEntries('Monday, October 12')).toBe(true);
  });

  it('treats a read that throws as not loaded', async () => {
    const october = deferred<Read>();
    const sheet = await openMonthSheet([october.promise]);
    await sheet.press('Previous month');
    await act(async () => { october.reject(new Error('network')); });
    expect(sheet.container.textContent).toContain(FAILED);
  });

  it('offers Today to jump back when viewing another day or month, and hides it on today in this month', async () => {
    const onToday = await openMonthSheet([], '2026-11-04');
    expect(onToday.container.textContent).not.toContain('Today');
    await onToday.press('Previous month');
    expect(onToday.container.textContent).toContain('Today');
    await onToday.press('Today');
    expect(onToday.fuel.select).toHaveBeenCalledWith('2026-11-04');
    expect(onToday.back).toHaveBeenCalledTimes(1);
  });

  it('never marks the month on screen with a failure from a month left behind', async () => {
    const october = deferred<Read>();
    const sheet = await openMonthSheet([october.promise, Promise.resolve({ data: [{ date: '2026-09-30' }], error: null })]);
    await sheet.press('Previous month');
    await sheet.press('Previous month');
    expect(sheet.container.textContent).toContain('September 2026');
    await act(async () => { october.reject(new Error('late failure')); });
    expect(sheet.container.textContent).not.toContain(FAILED);
    expect(sheet.hasEntries('Wednesday, September 30')).toBe(true);
  });
});
