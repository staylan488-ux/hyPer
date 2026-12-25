// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, Fragment, type ComponentType, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DailyNutrition } from '@/hooks/useWeeklyNutrition';
import { averageLoggedDays } from '@/hooks/useWeeklyNutrition';
import * as fuelHistory from '../native/src/lib/fuelHistory';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Fuel's history (native/src/app/(tabs)/fuel/history.tsx): the logged days by
// week, newest first, each week headed by its averages; a day opens in Fuel.

type Read = { weeklyNutrition: DailyNutrition[]; firstKey?: string; loading: false; error: null } | null;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => { root?.unmount(); root = undefined; });
});

const TODAY = '2026-11-14';

/** Days before today, oldest first: calories eaten so many days ago (0 for none), protein a twentieth of it. */
const daysBefore = (count: number, eaten: (ago: number) => number): DailyNutrition[] =>
  Array.from({ length: count }, (_, index) => count - index).map((ago) => ({
    date: dates.format(dates.subDays(dates.parseISO(TODAY), ago), 'yyyy-MM-dd'),
    calories: eaten(ago),
    protein: eaten(ago) / 20,
  }));

/** Days ending on `lastKey` (inclusive), oldest first. */
const daysEnding = (lastKey: string, count: number, eaten: (date: string) => number): DailyNutrition[] =>
  Array.from({ length: count }, (_, index) => count - 1 - index).map((offset) => {
    const date = dates.format(dates.subDays(dates.parseISO(lastKey), offset), 'yyyy-MM-dd');
    const calories = eaten(date);
    return { date, calories, protein: calories / 20 };
  });

type SectionListProps<T, S extends { data: T[] }> = {
  sections: S[];
  keyExtractor: (item: T, index: number) => string;
  renderSectionHeader?: (info: { section: S }) => ReactNode;
  renderItem: (info: { item: T; index: number; section: S }) => ReactNode;
  ListHeaderComponent?: ReactNode;
  ListEmptyComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
  refreshControl?: ReactNode;
};

/** Whether the spinner of a pull has shown on the page last opened. */
let pulled = false;

function MockSectionList<T, S extends { data: T[] }>({
  sections,
  keyExtractor,
  renderSectionHeader,
  renderItem,
  ListHeaderComponent,
  ListEmptyComponent,
  ListFooterComponent,
  refreshControl,
}: SectionListProps<T, S>) {
  const empty = sections.length === 0;
  return createElement(
    Fragment,
    null,
    refreshControl,
    ListHeaderComponent,
    empty
      ? ListEmptyComponent
      : sections.map((section, sectionIndex) =>
          createElement(
            Fragment,
            { key: sectionIndex },
            renderSectionHeader?.({ section }),
            section.data.map((item, index) => createElement(Fragment, { key: keyExtractor(item, index) }, renderItem({ item, index, section }))),
          ),
        ),
    ListFooterComponent,
  );
}

async function openHistory(reads: Read[], firstLogged: string | null | undefined = '2026-10-20', options: { compile?: boolean; last?: Read; lastFirstLogged?: string | null } = {}) {
  // Each read is answered in turn; what it asked for is checked by its arguments.
  const fetchWeeklyNutrition = vi.fn<(last?: string, days?: number) => Promise<Read>>(async () => reads.shift() ?? null);
  const lastNutritionDays = vi.fn(() => options.last ?? null);
  const fuel = { select: vi.fn() };
  const back = vi.fn();
  let triggerRefresh: (() => void) | undefined;
  pulled = false;
  const Box = ({ children }: PropsWithChildren) => createElement('div', null, children);
  const Screen = loadNativeModule<{ default: ComponentType }>('app/(tabs)/fuel/history.tsx', {
    'date-fns': dates,
    'expo-router': { router: { back }, Stack: { Screen: () => null } },
    'react-native': {
      ActivityIndicator: () => createElement('progress'),
      Platform: { OS: 'ios' },
      RefreshControl: ({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) => {
        triggerRefresh = onRefresh;
        pulled ||= refreshing;
        return null;
      },
      SectionList: MockSectionList,
      View: Box,
    },
    'react-native-safe-area-context': { initialWindowMetrics: { insets: { top: 59, bottom: 34, left: 0, right: 0 } } },
    '@/hooks/useWeeklyNutrition': { averageLoggedDays, fetchWeeklyNutrition, lastNutritionDays },
    '~/components/BlancText': { BlancText: ({ children }: PropsWithChildren) => createElement('span', null, children) },
    '~/components/Capsule': {
      Capsule: ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, title),
    },
    '~/components/GlassField': { makeGlassScrollStir: () => () => {} },
    '~/components/Label': { Label: Box },
    '~/components/Row': {
      Hairline: () => null,
      Row: ({ title, value, onPress }: { title: string; value: string; onPress: () => void }) => createElement('button', { 'data-row': title, onClick: onPress }, `${title} ${value}`),
    },
    '~/components/Section': {
      Section: ({ title, note, children }: PropsWithChildren<{ title: string; note?: string }>) =>
        createElement('section', null, createElement('h2', null, note ? `${title} ${note}` : title), children),
    },
    '~/components/SwipeRow': { dismissOpenSwipeRow: () => {} },
    '~/components/TabScroll': { tabBarCover: () => 83 },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/accountData': { useCurrentDayKey: () => TODAY },
    '~/lib/format': { formatWhole: (value: number) => Math.round(value).toLocaleString('en-US') },
    '~/lib/fuel': { useFuelStore: { getState: () => fuel } },
    '~/lib/fuelHistory': { ...fuelHistory, readFirstLoggedDay: async () => firstLogged, lastFirstLoggedDay: () => options.lastFirstLogged },
    '~/lib/scrollRoom': { scrollRoomExtra: () => 0 },
    '~/lib/workoutBar': { useWorkoutBarShown: () => false },
    '~/theme/blanc': { space: { gutter: 16 }, useBlanc: () => ({ graphite: 'graphite' }) },
  }, { compile: options.compile }).default;
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => { root!.render(createElement(Screen)); });
  const settle = async () => { await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); }); };
  await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
  const headings = () => [...container.querySelectorAll('h2')].map((heading) => heading.textContent);
  const rows = () => [...container.querySelectorAll('[data-row]')].map((row) => row.textContent);
  const press = async (text: string) => {
    const button = [...container.querySelectorAll('button')].find((candidate) => candidate.getAttribute('data-row') === text || candidate.textContent === text);
    expect(button, text).toBeDefined();
    await act(async () => { button!.click(); });
    await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
  };
  const pullRefresh = async () => {
    expect(triggerRefresh).toBeDefined();
    await act(async () => { triggerRefresh!(); });
    await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
  };
  return { container, headings, rows, press, pullRefresh, settle, fetchWeeklyNutrition, lastNutritionDays, fuel, back };
}

describe("Fuel's history", () => {
  it('reads twelve whole weeks ending yesterday, and lists only logged days, newest first, by week', async () => {
    // Nov 9 to 13 (this week) and Nov 2 to 8, with Nov 11 and Nov 5 unlogged; one day in the week of Oct 26.
    const history = await openHistory([{ weeklyNutrition: daysBefore(82, (ago) => (ago === 3 || ago === 9 ? 0 : ago <= 12 ? 2600 + ago * 10 : ago === 15 ? 2000 : 0)), loading: false, error: null }], '2026-10-20', { compile: true });
    expect(history.fetchWeeklyNutrition).toHaveBeenCalledWith('2026-11-13', 82);
    expect(history.headings()).toEqual([
      // (2610 + 2620 + 2640 + 2650) / 4 and (2660 + 2670 + 2680 + 2700 + 2710 + 2720) / 6
      'This week Avg 2,630 kcal · 132 g',
      'Last week Avg 2,690 kcal · 135 g',
      // One day: its row says it, so no average.
      'Oct 26–Nov 1',
    ]);
    expect(history.rows().slice(0, 4)).toEqual(['Fri, Nov 13 2,610 kcal · 131 g', 'Thu, Nov 12 2,620 kcal · 131 g', 'Tue, Nov 10 2,640 kcal · 132 g', 'Mon, Nov 9 2,650 kcal · 133 g']);
    expect(history.container.textContent).not.toContain('Wed, Nov 11');
    expect(history.container.textContent).not.toContain('Today');
  });

  it('opens a day in Fuel', async () => {
    const history = await openHistory([{ weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2400 : 0)), loading: false, error: null }]);
    await history.press('Thu, Nov 12');
    expect(history.fuel.select).toHaveBeenCalledWith('2026-11-12');
    expect(history.back).toHaveBeenCalled();
  });

  it('fetches only the newly requested older slice on Show earlier weeks and appends it until the first logged day', async () => {
    const reads: Read[] = [
      { weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2400 : 0)), loading: false, error: null },
      { weeklyNutrition: daysEnding('2026-08-23', 84, (date) => (date === '2026-07-17' ? 2400 : 0)), loading: false, error: null },
    ];
    const history = await openHistory(reads, '2026-07-17');
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-11-13', 82);

    await history.press('Show earlier weeks');
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-08-23', 84);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g', 'Fri, Jul 17 2,400 kcal · 120 g']);
    expect(history.container.textContent).not.toContain('Show earlier weeks');
  });

  it('keeps existing days and retries the same older slice if Show earlier weeks fails, and reloads loaded weeks on pull-to-refresh', async () => {
    const reads: Read[] = [
      { weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2400 : 0)), loading: false, error: null },
      null,
      { weeklyNutrition: daysEnding('2026-08-23', 84, (date) => (date === '2026-07-17' ? 2200 : 0)), loading: false, error: null },
      { weeklyNutrition: daysEnding('2026-05-31', 84, (date) => (date === '2026-04-10' ? 2100 : 0)), loading: false, error: null },
      { weeklyNutrition: daysBefore(250, (ago) => (ago === 2 ? 2500 : 0)), loading: false, error: null },
    ];
    const history = await openHistory(reads, '2026-04-10');

    // First older slice fails: keeps loaded days and leaves Show earlier weeks available for retry.
    await history.press('Show earlier weeks');
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-08-23', 84);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g']);
    expect(history.container.textContent).toContain('Show earlier weeks');

    // Retry loads the same slice without re-fetching recent days.
    await history.press('Show earlier weeks');
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-08-23', 84);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g', 'Fri, Jul 17 2,200 kcal · 110 g']);

    // Next page requests only the slice before Jun 1.
    await history.press('Show earlier weeks');
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-05-31', 84);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g', 'Fri, Jul 17 2,200 kcal · 110 g', 'Fri, Apr 10 2,100 kcal · 105 g']);
    expect(history.container.textContent).not.toContain('Show earlier weeks');

    // Pull-to-refresh refreshes the loaded span cleanly.
    await history.pullRefresh();
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-11-13', 250);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,500 kcal · 125 g']);
  });

  it('opens on the weeks it last read, then shows what the new read finds', async () => {
    let land!: (read: Read) => void;
    const reading = new Promise<Read>((resolve) => { land = resolve; });
    const last: Read = { weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2400 : 0)), firstKey: '2026-08-24', loading: false, error: null };
    const history = await openHistory([reading as unknown as Read], new Promise(() => {}) as never, { last, lastFirstLogged: '2026-11-01', compile: true });
    expect(history.lastNutritionDays).toHaveBeenCalledWith('2026-11-13', 82);
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g']);
    expect(history.container.querySelector('progress')).toBeNull();
    // The logging began inside these weeks, known from last time too.
    expect(history.container.textContent).not.toContain('Show earlier weeks');
    land({ weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2500 : 0)), loading: false, error: null });
    await history.settle();
    expect(history.rows()).toEqual(['Thu, Nov 12 2,500 kcal · 125 g']);
  });

  it('keeps the weeks it last read when there is no signal, and says so', async () => {
    const last: Read = { weeklyNutrition: daysBefore(82, (ago) => (ago === 2 ? 2400 : 0)), firstKey: '2026-08-24', loading: false, error: null };
    const history = await openHistory([null], undefined, { last });
    expect(history.rows()).toEqual(['Thu, Nov 12 2,400 kcal · 120 g']);
    expect(history.container.textContent).toContain('Couldn’t refresh your history. Pull down to try again.');
  });

  it('says when nothing is logged yet, and when the days could not load', async () => {
    const empty = await openHistory([{ weeklyNutrition: [], loading: false, error: null }], null);
    expect(empty.container.textContent).toContain('Days you log show here once they’re over.');
    expect(empty.container.textContent).not.toContain('Show earlier weeks');
    await act(async () => { root?.unmount(); root = undefined; });
    const failed = await openHistory([null]);
    expect(failed.container.textContent).toContain('Couldn’t load your history. Pull down to try again.');
  });

  it('leaves earlier weeks that are on their way when the signal is back', async () => {
    const first: Read = { weeklyNutrition: daysBefore(82, (ago) => (ago <= 3 ? 2600 : 0)), loading: false, error: null };
    const history = await openHistory([first, null], '2025-01-01');
    await history.press('Show earlier weeks');
    expect(history.container.textContent).toContain('Couldn’t refresh');
    const shown = history.rows().length;
    let answer!: (read: Read) => void;
    history.fetchWeeklyNutrition.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await history.press('Show earlier weeks');
    await signalReturns();
    expect(history.fetchWeeklyNutrition).toHaveBeenCalledTimes(3);
    await act(async () => answer({ weeklyNutrition: daysEnding('2026-08-23', 84, () => 2000), loading: false, error: null }));
    expect(history.rows().length).toBeGreaterThan(shown);
    expect(history.container.textContent).not.toContain('Couldn’t');
  });

  it('loads by itself once the signal is back, without the spinner of a pull', async () => {
    const history = await openHistory([null]);
    expect(history.rows()).toEqual([]);
    let answer!: (read: Read) => void;
    history.fetchWeeklyNutrition.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await signalReturns();
    expect(history.fetchWeeklyNutrition).toHaveBeenLastCalledWith('2026-11-13', 82);
    expect(pulled).toBe(false);
    await act(async () => answer({ weeklyNutrition: daysBefore(82, (ago) => (ago <= 3 ? 2600 : 0)), loading: false, error: null }));
    expect(history.container.textContent).not.toContain('Couldn’t load');
    expect(history.rows().length).toBeGreaterThan(0);
  });
});
