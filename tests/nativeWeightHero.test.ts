// @vitest-environment happy-dom
// You's weight in glass: what the glass is told to draw, and what the words over it say.
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as weightDisplayCore from '@/lib/weightDisplayCore';
import type { WeightChartPoint, WeightChartWindow } from '@/lib/weightHistory';
import * as weightChartScale from '../native/src/lib/weightChartScale';
import { weightGlass } from '../native/src/lib/weightGlass';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const point = (slot: number, ewmaKg: number, observedKg: number | null = ewmaKg, isOutlier = false) =>
  ({ date: `2026-12-${String(slot + 1).padStart(2, '0')}`, slot, ewmaKg, observedKg, isOutlier }) as WeightChartPoint;
const days = (...series: WeightChartPoint[]): WeightChartWindow => ({ startDay: '2026-12-01', endDay: '2026-12-31', slots: 31, series });

describe("the weight glass's levels", () => {
  it('runs from the lowest to the highest, with a little room at each end', () => {
    const { line, marks } = weightGlass(days(point(0, 80), point(1, 81), point(2, 82)), 'kg');
    expect(line[0]).toBeGreaterThan(0);
    expect(line[0]).toBeLessThan(0.06);
    expect(line[1]).toBeCloseTo(0.5);
    expect(line[2]).toBeLessThan(1);
    expect(marks).toEqual(line);
  });

  it('keeps every weigh-in inside, leaves out mis-reads, and marks days without one', () => {
    const { line, marks } = weightGlass(days(point(0, 80, 78), point(1, 80, null), point(2, 80, 120, true), point(3, 80, 82)), 'kg');
    expect(marks[0]).toBeGreaterThanOrEqual(0);
    expect(marks[3]).toBeLessThanOrEqual(1);
    expect(marks.slice(1, 3)).toEqual([-1, -1]);
    // The 120 kg mis-read would have pressed the line flat against the foot.
    expect(line[0]).toBeCloseTo(0.5);
  });

  it('leaves a steady weight nearly level', () => {
    const { line } = weightGlass(days(point(0, 80), point(1, 80.05)), 'kg');
    expect(Math.abs(line[1] - line[0])).toBeLessThan(0.12);
  });

  it('goes straight across days the line skips, a day each', () => {
    const { line, marks } = weightGlass(days(point(2, 80), point(6, 84)), 'kg');
    expect(line).toHaveLength(5);
    expect(line[2]).toBeCloseTo((line[0] + line[4]) / 2);
    expect(marks.slice(1, 4)).toEqual([-1, -1, -1]);
  });

  it('draws the same shape in either unit, and lies level with one weigh-in or none', () => {
    const series = [point(0, 80), point(1, 82), point(2, 81)];
    weightGlass(days(...series), 'lb').line.forEach((level, index) => expect(level).toBeCloseTo(weightGlass(days(...series), 'kg').line[index]));
    expect(weightGlass(days(point(4, 80)), 'lb').line).toEqual([0.5]);
    expect(weightGlass(days(), 'lb')).toEqual({ line: [0.5], marks: [-1] });
  });
});

describe("You's weight", () => {
  let host: HTMLElement;
  let root: Root;
  let focused = true;
  let glass: { line: number[]; lit: boolean; revision?: number; active: boolean } | null = null;
  const weightStore = create(() => ({ loggedRevision: 0 }));
  const onOpen = vi.fn();
  const onLog = vi.fn();

  type Hero = (props: Record<string, unknown>) => ReactNode;
  let WeightHero: Hero;
  const show = async (props: Record<string, unknown>) => {
    await act(async () => {
      root.render(createElement(WeightHero, { weight: null, unit: 'lb', line: null, calendar: days(), loading: false, failed: false, onOpen, onLog, ...props }));
    });
  };
  let large = false;
  const wraps: unknown[] = [];
  const load = (compile = false) => {
    const text = ({ children }: { children: ReactNode }) => createElement('span', null, children);
    ({ WeightHero } = loadNativeModule<{ WeightHero: Hero }>('components/WeightHero.tsx', {
      'expo-router': { useIsFocused: () => focused },
      'react-native': {
        View: ({ children, style }: { children?: ReactNode; style?: { flexWrap?: string } | unknown[] }) => { if (style && 'flexWrap' in style) wraps.push(style); return createElement('div', null, children); },
        Pressable: ({ children, onPress, accessibilityLabel, accessibilityHint }: { children: ReactNode; onPress: () => void; accessibilityLabel: string; accessibilityHint: string }) =>
          createElement('button', { onClick: onPress, 'aria-label': accessibilityLabel, title: accessibilityHint }, children),
      },
      '@/lib/weightDisplayCore': weightDisplayCore,
      '~/lib/accessibility': { speak: (value: string) => value, useLargeText: () => large },
      '~/lib/weightGlass': { weightGlass },
      '~/lib/weightChartScale': weightChartScale,
      '~/lib/you': { useWeightStore: weightStore },
      '~/theme/blanc': { restingFigure: {}, useBlancTheme: () => ({ dark: true, contrast: false }) },
      '../../modules/hyper-glass-field': { HyperTrendView: (given: NonNullable<typeof glass>) => { glass = given; return null; } },
      './BlancText': { BlancText: text },
      './RollingText': { RollingText: text },
      './DailyPage': {
        Headline: ({ children }: { children: string }) => createElement('h1', null, children),
        MainAction: ({ title, onPress }: { title: string; onPress: () => void }) => createElement('button', { onClick: onPress }, title),
        pageInset: {},
        tap: (action: () => void) => action(),
      },
    }, { compile }));
  };
  const buttons = () => [...host.querySelectorAll('button')];

  beforeEach(() => {
    glass = null;
    focused = true;
    large = false;
    wraps.length = 0;
    weightStore.setState({ loggedRevision: 0 });
    load();
    onOpen.mockReset();
    onLog.mockReset();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('says the weight and its rate, opens Body weight anywhere on it, and logs from its button', async () => {
    load(true);
    await show({ weight: '172.8', line: '+0.3 lb/wk since Sep 23', calendar: days(point(0, 77), point(1, 78)) });
    const [open, log] = buttons();
    expect(open.textContent).toBe('172.8lb+0.3 lb/wk since Sep 23');
    expect(open.getAttribute('aria-label')).toBe('Body weight 172.8 lb, +0.3 lb a week since Sep 23');
    expect(glass).toMatchObject({ lit: true, active: true });
    expect(glass!.line).toHaveLength(2);
    act(() => { open.click(); });
    expect(onOpen).toHaveBeenCalledTimes(1);
    act(() => { log.click(); });
    expect(onLog).toHaveBeenCalledTimes(1);
  });

  it('keeps the old number and glass until the page over it has closed', async () => {
    vi.useFakeTimers();
    await show({ weight: '172.8', line: 'Today', calendar: days(point(0, 78)) });
    focused = false;
    const next = { weight: '79.2', unit: 'kg', line: 'Today', calendar: days(point(0, 78), point(1, 79)) };
    await show(next);
    expect(buttons()[0].textContent).toBe('172.8lbToday');
    focused = true;
    await show(next);
    expect(buttons()[0].textContent).toBe('172.8lbToday');
    expect(glass!.line).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(400); });
    expect(buttons()[0].textContent).toBe('79.2kgToday');
    expect(glass!.line).toHaveLength(2);
  });

  it('shows a change at once while it is in front, and the first weight it reads even when it is not', async () => {
    await show({ weight: '172.8', line: 'Today' });
    await show({ weight: '78.4', unit: 'kg', line: 'Today' });
    expect(buttons()[0].textContent).toBe('78.4kgToday');
    focused = false;
    load();
    await show({ loading: true });
    await show({ weight: '172.8', line: 'Today' });
    expect(buttons()[0].textContent).toBe('172.8lbToday');
  });

  it('lies cold and asks for a first weigh-in', async () => {
    await show({});
    expect(host.textContent).toContain('No weigh-ins yet');
    expect(host.textContent).toContain('Log one to start your trend.');
    expect(glass).toMatchObject({ lit: false, line: [0.5] });
  });

  it('says nothing is missing while it loads, and says so when it could not', async () => {
    await show({ loading: true });
    expect(host.textContent).toBe('Log weight');
    expect(buttons()[0].getAttribute('aria-label')).toBe('Body weight, loading');
    await show({ failed: true });
    expect(host.textContent).toContain('Weight not loaded');
    // The page it opens is what tries again.
    expect(host.textContent).toContain('Open to try again.');
    expect(buttons()[0].title).toBe('Opens weight history to try again');
  });

  it('lets the unit go under the figure at the largest text sizes, and only there', async () => {
    await show({ weight: '172.8', line: 'Today' });
    expect(wraps).toEqual([]);
    large = true;
    load();
    await show({ weight: '172.8', line: 'Today' });
    expect(wraps.at(-1)).toMatchObject({ flexWrap: 'wrap', justifyContent: 'center' });
  });

  it('wires loggedRevision to HyperTrendView in sync with slide-back arrival, and keeps it steady on corrections', async () => {
    vi.useFakeTimers();
    await show({ weight: '172.8', line: 'Today', calendar: days(point(0, 78)) });
    expect(glass).toMatchObject({ revision: 0 });
    // User opens Log weight (behind), saves a new weigh-in quickly (< 2.5s), and comes back.
    focused = false;
    await act(async () => { weightStore.setState({ loggedRevision: 1 }); });
    const next = { weight: '173.2', line: 'Today', calendar: days(point(0, 78), point(1, 78.6)) };
    await show(next);
    expect(glass).toMatchObject({ revision: 0 });
    focused = true;
    await show(next);
    // Still held during the 380 ms slide-back so digits, line and flare arrive together.
    expect(glass).toMatchObject({ revision: 0 });
    act(() => { vi.advanceTimersByTime(400); });
    expect(glass).toMatchObject({ revision: 1 });
    // Deleting or refreshing does not increment loggedRevision: revision stays steady (no flare).
    await show({ weight: '172.8', line: 'Today', calendar: days(point(0, 78)) });
    expect(glass).toMatchObject({ revision: 1 });
  });
});
