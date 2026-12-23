// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as dates from 'date-fns';
import { act, createElement, Fragment, useEffect, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as chartGeometry from '@/lib/chartGeometry';
import * as weightDisplayCore from '@/lib/weightDisplayCore';
import * as weightHistory from '@/lib/weightHistory';
import type { WeightTrendPoint } from '@/lib/weightTrend';
import * as weightChartScale from '../native/src/lib/weightChartScale';
import { loadNativeModule } from './helpers/loadNativeModule';
import { nativeGestures } from './helpers/nativeGestures';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Body weight's chart (native/src/components/WeightChart.tsx): the weigh-in
// dots, a mis-read's ring and their key swatches are `mark` at full strength
// in every appearance (3:1 or more on the card), under the ink trend line.

/** A Blanc palette's solid colours, read from the theme's text (it imports React Native). */
function palette(name: string): Record<string, string> {
  const theme = readFileSync(path.join(__dirname, '../native/src/theme/blanc.ts'), 'utf8');
  const body = theme.match(new RegExp(`\\n {2}${name}: \\{([\\s\\S]*?)\\n {2}\\}`))?.[1] ?? '';
  return Object.fromEntries([...body.matchAll(/(\w+): '(#[0-9A-F]{6})'/g)].map((match) => [match[1], match[2]]));
}
/** WCAG contrast between two #RRGGBB colours. */
function contrast(a: string, b: string): number {
  const channel = (value: number) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(bl);
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

type Style = { backgroundColor?: string; borderColor?: string; opacity?: number };
type AccessibilityAction = (event: { nativeEvent: { actionName: string } }) => void;
const chartActions = new WeakMap<Element, AccessibilityAction>();
// A view that has a layout reports one, so the chart draws at a width.
const View = ({
  children,
  style,
  onLayout,
  accessibilityLabel,
  accessibilityRole,
  accessibilityValue,
  accessibilityActions,
  onAccessibilityAction,
}: PropsWithChildren<{
  style?: Style;
  onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityValue?: { text?: string };
  accessibilityActions?: Array<{ name: string; label?: string }>;
  onAccessibilityAction?: AccessibilityAction;
}>) => {
  useEffect(() => {
    onLayout?.({ nativeEvent: { layout: { width: 320, height: 160 } } });
  }, [onLayout]);
  return createElement(
    'div',
    {
      'data-bg': style?.backgroundColor,
      'data-border': style?.borderColor,
      'data-opacity': style?.opacity === undefined ? undefined : String(style.opacity),
      ...(accessibilityLabel !== undefined ? { 'aria-label': accessibilityLabel } : null),
      ...(accessibilityRole !== undefined ? { 'data-role': accessibilityRole } : null),
      ...(accessibilityValue?.text !== undefined ? { 'data-value': accessibilityValue.text } : null),
      ...(accessibilityActions !== undefined ? { 'data-actions': accessibilityActions.map((a) => `${a.name}:${a.label ?? ''}`).join(',') } : null),
      ref: (element: Element | null) => {
        if (element && onAccessibilityAction) chartActions.set(element, onAccessibilityAction);
      },
    },
    children,
  );
};
const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Circle = ({ fill, stroke, opacity }: { fill?: string; stroke?: string; opacity?: number }) =>
  createElement('i', { 'data-fill': fill, 'data-stroke': stroke, 'data-opacity': opacity === undefined ? undefined : String(opacity) });
const Text = ({ children }: PropsWithChildren) => createElement('span', null, children);
const gesture = () => {
  const chain: Record<string, () => typeof chain> = {};
  for (const name of ['minDistance', 'activateAfterLongPress', 'runOnJS', 'onStart', 'onUpdate', 'onEnd']) chain[name] = () => chain;
  return chain;
};

const LOOKS = [
  { name: 'light', dark: false, contrast: false },
  { name: 'dark', dark: true, contrast: false },
  { name: 'lightContrast', dark: false, contrast: true },
  { name: 'darkContrast', dark: true, contrast: true },
] as const;

// Ten days of weigh-ins about 80 kg, one of them a mis-read.
const points: WeightTrendPoint[] = Array.from({ length: 10 }, (_, index) => ({
  date: dates.format(dates.addDays(new Date(2026, 9, 20), index), 'yyyy-MM-dd'),
  dayIndex: index,
  ewmaKg: 80 + index * 0.05,
  observedKg: index === 4 ? 86 : 80 + ((index % 3) - 1) * 0.3,
  isOutlier: index === 4,
}));

let root: Root;
let host: HTMLDivElement;

async function draw(look: (typeof LOOKS)[number], props: Record<string, unknown> = { points, unit: 'kg', height: 160, summary: 'Down 0.4 kg' }, fontScale = 1) {
  const { WeightChart } = loadNativeModule<{ WeightChart: (props: Record<string, unknown>) => ReactNode }>('components/WeightChart.tsx', {
    'date-fns': dates,
    'react-native': { View, useWindowDimensions: () => ({ fontScale }) },
    ...nativeGestures({ Gesture: { Exclusive: () => ({}), Pan: gesture, Tap: gesture }, GestureDetector: Wrap }),
    'react-native-svg': { default: Wrap, Circle, Line: () => null, Path: () => null },
    '@/lib/chartGeometry': chartGeometry,
    '@/lib/weightDisplayCore': weightDisplayCore,
    '@/lib/weightHistory': weightHistory,
    '~/lib/accessibility': { ...silentAccessibility, useIncreaseContrast: () => look.contrast },
    '~/lib/haptics': { haptics: { select: () => {} } },
    '~/lib/weightChartScale': weightChartScale,
    '~/theme/blanc': { useBlanc: () => palette(look.name) },
    './BlancText': { BlancText: Text },
  });
  await act(async () => { root.render(createElement(WeightChart, props)); });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Body weight's marks", () => {
  for (const look of LOOKS) {
    it(`draws the weigh-ins and the mis-read's ring in mark at full strength, 3:1 or more on the card (${look.name})`, async () => {
      const c = palette(look.name);
      expect(contrast(c.mark, c.label)).toBeGreaterThanOrEqual(3);
      await draw(look);
      const dots = [...host.querySelectorAll<HTMLElement>('i')];
      const filled = dots.filter((dot) => dot.dataset.fill !== 'none');
      const rings = dots.filter((dot) => dot.dataset.fill === 'none');
      expect(filled.length).toBe(9);
      expect(rings.length).toBe(1);
      expect(filled.every((dot) => dot.dataset.fill === c.mark)).toBe(true);
      expect(rings[0].dataset.stroke).toBe(c.mark);
      expect(dots.every((dot) => dot.dataset.opacity === undefined)).toBe(true);
      // The key draws them the same.
      const swatch = (label: string) => [...host.querySelectorAll('span')].find((span) => span.textContent === label)?.previousElementSibling as HTMLElement | null;
      expect(swatch('Weigh-ins')?.dataset.bg).toBe(c.mark);
      expect(swatch('Mis-read')?.dataset.border).toBe(c.mark);
      expect(swatch('Weigh-ins')?.dataset.opacity).toBeUndefined();
      expect(swatch('Mis-read')?.dataset.opacity).toBeUndefined();
      expect(swatch('Trend')?.dataset.bg).toBe(c.ink);
    });
  }
});

describe("Body weight's date axis", () => {
  /** A weigh-in every day for the 90 days ending `last`, about 80 kg, drawn on the 3M range. */
  const threeMonths = (last: string) => {
    const end = dates.parseISO(last);
    const days: WeightTrendPoint[] = Array.from({ length: 90 }, (_, index) => ({
      date: dates.format(dates.subDays(end, 89 - index), 'yyyy-MM-dd'),
      dayIndex: index,
      ewmaKg: 80 + index * 0.01,
      observedKg: 80 + (index % 3) * 0.2,
      isOutlier: false,
    }));
    const calendar = weightHistory.weightChartWindow(days, 90, last);
    return { points: days, calendar, span: 'last 3 months', unit: 'kg', height: 168, summary: 'Up 0.9 kg' };
  };
  const labels = () => [...host.querySelectorAll('span')].map((span) => span.textContent ?? '').filter((text) => /^[A-Z][a-z]{2}$/.test(text));

  it('names the month a range runs into when its label fits before the weight scale', async () => {
    // Nov 1 sits five days before the end: its label runs on past the plot into the gap before the scale.
    await draw(LOOKS[0], threeMonths('2026-11-06'));
    expect(labels()).toEqual(['Sep', 'Oct', 'Nov']);
  });

  it('leaves the month out when its label would reach the weight scale', async () => {
    // Nov 1 the day before the end: no room before the scale's column.
    await draw(LOOKS[0], threeMonths('2026-11-02'));
    expect(labels()).toEqual(['Sep', 'Oct']);
    act(() => root.unmount());
    root = createRoot(host);
    // Nor at a larger text size, where the label is wider.
    await draw(LOOKS[0], threeMonths('2026-11-06'), 1.3);
    expect(labels()).toEqual(['Sep', 'Oct']);
  });
});

describe('Chart scrub isolation', () => {
  it('keeps WeightChart static circles and gesture instance untouched while scrubbing', async () => {
    const c = palette('light');
    let panStart: ((event: { x: number }) => void) | undefined;
    let panUpdate: ((event: { x: number }) => void) | undefined;
    let panEnd: (() => void) | undefined;
    let exclusiveCalls = 0;
    let circleRenders = 0;

    const CountedCircle = (props: { fill?: string; stroke?: string; opacity?: number }) => {
      circleRenders += 1;
      return Circle(props);
    };
    const makePan = () => {
      const chain: Record<string, (arg?: unknown) => typeof chain> = {
        minDistance: () => chain,
        activateAfterLongPress: () => chain,
        runOnJS: () => chain,
        onStart: (fn) => {
          panStart = fn as (event: { x: number }) => void;
          return chain;
        },
        onUpdate: (fn) => {
          panUpdate = fn as (event: { x: number }) => void;
          return chain;
        },
        onEnd: (fn) => {
          panEnd = fn as () => void;
          return chain;
        },
      };
      return chain;
    };

    const { WeightChart } = loadNativeModule<{ WeightChart: (props: Record<string, unknown>) => ReactNode }>(
      'components/WeightChart.tsx',
      {
        'date-fns': dates,
        'react-native': { View, useWindowDimensions: () => ({ fontScale: 1 }) },
        ...nativeGestures({
          Gesture: {
            Exclusive: () => {
              exclusiveCalls += 1;
              return {};
            },
            Pan: makePan,
            Tap: gesture,
          },
          GestureDetector: Wrap,
        }),
        'react-native-svg': { default: Wrap, Circle: CountedCircle, Line: () => null, Path: () => null },
        '@/lib/chartGeometry': chartGeometry,
        '@/lib/weightDisplayCore': weightDisplayCore,
        '@/lib/weightHistory': weightHistory,
        '~/lib/accessibility': { ...silentAccessibility, useIncreaseContrast: () => false },
        '~/lib/haptics': { haptics: { select: () => {} } },
        '~/lib/weightChartScale': weightChartScale,
        '~/theme/blanc': { useBlanc: () => c },
        './BlancText': { BlancText: Text },
      },
      { compile: true },
    );

    const year: WeightTrendPoint[] = Array.from({ length: 90 }, (_, index) => ({
      date: dates.format(dates.addDays(new Date(2026, 0, 1), index), 'yyyy-MM-dd'),
      dayIndex: index,
      ewmaKg: 80 + index * 0.02,
      observedKg: 80 + (index % 3) * 0.2,
      isOutlier: false,
    }));

    await act(async () => {
      root.render(createElement(WeightChart, { points: year, unit: 'kg', height: 160, summary: 'Up 1.8 kg' }));
    });
    expect(circleRenders).toBe(90);

    // Scrubbing across 4 distinct x positions renders only the 1 overlay dot per step, never the 90 static dots.
    exclusiveCalls = 0;
    circleRenders = 0;
    await act(async () => {
      panStart?.({ x: 40 });
    });
    await act(async () => {
      panUpdate?.({ x: 100 });
    });
    await act(async () => {
      panUpdate?.({ x: 160 });
    });
    await act(async () => {
      panUpdate?.({ x: 220 });
    });
    await act(async () => {
      panEnd?.();
    });
    expect(exclusiveCalls).toBe(0);
    expect(circleRenders).toBe(4);
  });

  it('keeps TrendChart static circles and gesture instance untouched while scrubbing', async () => {
    const c = palette('light');
    let panStart: ((event: { x: number }) => void) | undefined;
    let panUpdate: ((event: { x: number }) => void) | undefined;
    let panEnd: (() => void) | undefined;
    let exclusiveCalls = 0;
    let circleRenders = 0;

    const CountedCircle = (props: { fill?: string; stroke?: string; opacity?: number }) => {
      circleRenders += 1;
      return Circle(props);
    };
    const makePan = () => {
      const chain: Record<string, (arg?: unknown) => typeof chain> = {
        minDistance: () => chain,
        activateAfterLongPress: () => chain,
        runOnJS: () => chain,
        onStart: (fn) => {
          panStart = fn as (event: { x: number }) => void;
          return chain;
        },
        onUpdate: (fn) => {
          panUpdate = fn as (event: { x: number }) => void;
          return chain;
        },
        onEnd: (fn) => {
          panEnd = fn as () => void;
          return chain;
        },
      };
      return chain;
    };

    const { TrendChart } = loadNativeModule<{ TrendChart: (props: Record<string, unknown>) => ReactNode }>(
      'components/TrendChart.tsx',
      {
        'date-fns': dates,
        'react-native': { View, useWindowDimensions: () => ({ fontScale: 1 }) },
        ...nativeGestures({
          Gesture: {
            Exclusive: () => {
              exclusiveCalls += 1;
              return {};
            },
            Pan: makePan,
            Tap: gesture,
          },
          GestureDetector: Wrap,
        }),
        'react-native-svg': { default: Wrap, Circle: CountedCircle, Line: () => null, Path: () => null },
        '@/lib/chartGeometry': chartGeometry,
        '~/lib/accessibility': silentAccessibility,
        '~/lib/haptics': { haptics: { select: () => {} } },
        '~/lib/weightChartScale': weightChartScale,
        '~/theme/blanc': { useBlanc: () => c },
        './BlancText': { BlancText: Text },
      },
      { compile: true },
    );

    const sessions = Array.from({ length: 50 }, (_, index) => ({
      day: dates.format(dates.addDays(new Date(2026, 0, 1), index * 3), 'yyyy-MM-dd'),
      value: 100 + index,
      label: `${100 + index} kg × 5`,
    }));

    await act(async () => {
      root.render(createElement(TrendChart, { points: sessions, height: 160, summary: 'Up 49 kg', name: 'Bench press', minSpan: 5 }));
    });
    expect(circleRenders).toBe(50);

    exclusiveCalls = 0;
    circleRenders = 0;
    await act(async () => {
      panStart?.({ x: 30 });
    });
    await act(async () => {
      panUpdate?.({ x: 110 });
    });
    await act(async () => {
      panUpdate?.({ x: 190 });
    });
    await act(async () => {
      panEnd?.();
    });
    expect(exclusiveCalls).toBe(0);
    expect(circleRenders).toBe(3);
  });
});

describe("Body weight chart VoiceOver summary exit & empty guard", () => {
  it('exposes Show summary action, clears selection on stepping past latest day, and omits adjustable role when empty', async () => {
    await draw(LOOKS[0], { points, unit: 'kg', height: 160, summary: 'Down 0.4 kg' });
    const el = host.querySelector<HTMLElement>('[aria-label^="Body weight trend"]')!;
    const run = (actionName: string) => act(() => { chartActions.get(el)!({ nativeEvent: { actionName } }); });
    expect(el.dataset.role).toBe('adjustable');
    expect(el.dataset.value).toBe('Down 0.4 kilograms');
    expect(el.dataset.actions).not.toContain('summary:');

    // First swipe reads latest day and adds "Show summary" custom action.
    run('decrement');
    expect(el.dataset.value).toContain('October 29');
    expect(el.dataset.actions).toContain('summary:Show summary');

    // Stepping past the latest point returns cleanly to the summary.
    run('increment');
    expect(el.dataset.value).toBe('Down 0.4 kilograms');
    expect(el.dataset.actions).not.toContain('summary:');

    // Custom action "Show summary" clears selection from any earlier day.
    run('decrement');
    run('decrement');
    expect(el.dataset.value).toContain('October 28');
    run('summary');
    expect(el.dataset.value).toBe('Down 0.4 kilograms');

    // Empty calendar window exposes no adjustable role or adjustment actions.
    act(() => root.unmount());
    root = createRoot(host);
    const emptyCalendar = weightHistory.weightChartWindow([], 30, '2026-11-06');
    await draw(LOOKS[0], { points: [], calendar: emptyCalendar, span: 'last month', unit: 'kg', height: 160, summary: 'No weigh-ins' });
    const emptyEl = host.querySelector<HTMLElement>('[aria-label^="Body weight trend"]')!;
    expect(emptyEl.dataset.role).toBeUndefined();
    expect(emptyEl.dataset.actions).toBeUndefined();
    expect(emptyEl.dataset.value).toBe('No weigh-ins');
  });
});
