// @vitest-environment happy-dom
import { act, createElement, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as analysisProgress from '@/lib/analysisProgress';
import { getRestTimerRemainingSeconds, type RestTimerSession } from '@/lib/restTimer';
import * as format from '../native/src/lib/format';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Record<string, unknown> & { children?: ReactNode };

let textRenders = 0;
const Text = ({ children, accessibilityLabel }: Props) => {
  textRenders += 1;
  return createElement('span', { 'data-text': 'true', 'aria-label': accessibilityLabel as string | undefined }, children);
};
const View = ({ children, accessible, accessibilityLabel }: Props) =>
  createElement(
    'div',
    { 'data-accessible': accessible ? 'true' : undefined, 'aria-label': accessibilityLabel as string | undefined },
    children,
  );
const Pressable = ({ children, accessibilityLabel, onPress }: Props) =>
  createElement(
    'button',
    { 'aria-label': accessibilityLabel as string | undefined, onClick: onPress as (() => void) | undefined },
    children,
  );

const spokenLabelSpy = vi.fn((text: string) => silentAccessibility.spokenLabel(text));

const { BlancText, plainText } = loadNativeModule<{
  BlancText: (props: Props) => ReactNode;
  plainText: (children: ReactNode) => string | null;
}>(
  'components/BlancText.tsx',
  {
    'react-native': { Text },
    '~/lib/accessibility': { spokenLabel: spokenLabelSpy },
    '~/theme/blanc': {
      type: { body: {}, bodyStrong: {}, secondary: {}, footnote: {} },
      useBlanc: () => ({ ink: '#000', graphite: '#666', upcoming: '#888', live: '#d00', onCapsule: '#fff' }),
    },
    '~/theme/textSize': { ROLE_MAX_SCALE: {}, ROLE_RAMPS: {} },
  },
  { compile: true },
);

const { Row } = loadNativeModule<{ Row: (props: Props) => ReactNode }>(
  'components/Row.tsx',
  {
    'expo-symbols': { SymbolView: () => null },
    'react-native': { Pressable, StyleSheet: { hairlineWidth: 0.5 }, View },
    '~/lib/accessibility': { speak: silentAccessibility.speak, useLargeText: () => false },
    '~/lib/haptics': { haptics: { tap: () => {}, select: () => {} } },
    '~/theme/blanc': { useBlanc: () => ({}) },
    './BlancText': { BlancText },
    './HoldMenu': { HoldMenu: View, hasHoldMenu: false, menuAccessibility: () => null, showActionSheet: () => {} },
    './SwipeRow': { closeOpenSwipeRow: () => false, useSwipeActions: () => null },
  },
  { compile: true },
);

const liveClockModule = loadNativeModule<{
  LiveClock: (props: { startedAt: Date; variant?: string; tone?: string; weight?: string; maxFontSizeMultiplier?: number }) => ReactNode;
  useSecondClock: (active?: boolean) => number;
}>(
  'components/LiveClock.tsx',
  {
    'react-native': { View },
    '~/lib/accessibility': { spokenClock: silentAccessibility.spokenClock },
    '~/lib/format': format,
    '~/theme/blanc': { useBlanc: () => ({ live: '#d00' }) },
    './BlancText': { BlancText },
  },
  { compile: true },
);

type MockSession = {
  dayName: string;
  startedAt: Date;
  movements: { name: string; sets: unknown[] }[];
  sets: unknown[];
  current: { movement: { name: string; sets: unknown[] }; setNumber: number } | null;
};

const sessionStore = create<{ session: MockSession | null }>(() => ({ session: null }));
let screenReader = false;
const placementSpy = vi.fn(() => 'regular');
const restStore = create<{ session: RestTimerSession | null }>(() => ({ session: null }));
const push = vi.fn();
const openTrain = vi.fn();

const loadAccessory = (adaptive: boolean) => loadNativeModule<{ WorkoutAccessory: () => ReactNode }>(
  'components/WorkoutAccessory.tsx',
  {
    'expo-router': { router: { push } },
    'expo-router/native-tabs': { NativeTabs: { BottomAccessory: { usePlacement: placementSpy } } },
    'expo-symbols': { SymbolView: () => null },
    'react-native': { Pressable, View },
    '~/lib/accessibility': {
      speak: silentAccessibility.speak,
      spokenClock: silentAccessibility.spokenClock,
      useScreenReader: () => screenReader,
    },
    '~/lib/adaptive': { adaptive },
    '~/lib/format': format,
    '~/lib/haptics': { haptics: { tap: vi.fn() } },
    '~/lib/rest': {
      restLeft: (session: RestTimerSession | null, now: number) =>
        !session || session.status === 'completed' ? null : getRestTimerRemainingSeconds(session, new Date(now)),
      useRestStore: restStore,
    },
    '~/lib/session': { useSessionModel: () => sessionStore((state) => state.session) },
    '~/theme/blanc': { useBlanc: () => ({ ink: '#000' }) },
    '~/lib/openTrain': { openTrain },
    './BlancText': { BlancText },
    './LiveClock': liveClockModule,
  },
  { compile: true },
);
const { WorkoutAccessory } = loadAccessory(true);

let sectionRenders = 0;
const { AnalysisProgress } = loadNativeModule<{
  AnalysisProgress: (props: { trail: analysisProgress.AnalysisTrail; startedAt: number }) => ReactNode;
}>(
  'fuel/AnalysisProgress.tsx',
  {
    'expo-symbols': { SymbolView: () => null },
    'react-native': { ActivityIndicator: () => null, StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} }, View },
    'react-native-reanimated': {
      default: { View },
      FadeIn: { delay: () => ({ duration: () => ({ reduceMotion: () => undefined }) }) },
      ReduceMotion: { Never: 'never' },
      withTiming: (value: number) => value,
      ZoomIn: { delay: () => ({ duration: () => undefined }) },
    },
    '@/lib/analysisProgress': analysisProgress,
    '~/components/BlancText': { BlancText },
    '~/components/Label': { Label: View },
    '~/components/Section': {
      Section: ({ children }: Props) => {
        sectionRenders += 1;
        return createElement(Fragment, null, children);
      },
    },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/format': format,
    '~/lib/motion': { rowEnter: undefined, rowLayout: undefined },
    '~/theme/blanc': { useBlanc: () => ({ ink: '#000', graphite: '#666' }) },
  },
  { compile: true },
);

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  spokenLabelSpy.mockClear();
  placementSpy.mockClear();
  sessionStore.setState({ session: null });
  screenReader = false;
  sectionRenders = 0;
  textRenders = 0;
  restStore.setState({ session: null });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('BlancText spoken opt-out and plainText fast path', () => {
  it('reads strings, numbers, empties and mixed text children cleanly', () => {
    expect(plainText('135 lb')).toBe('135 lb');
    expect(plainText(42)).toBe('42');
    expect(plainText(null)).toBe('');
    expect(plainText(undefined)).toBe('');
    expect(plainText(false)).toBe('');
    expect(plainText(['In progress · ', 12, ' min'])).toBe('In progress · 12 min');
    expect(plainText(['a', false, 'b'])).toBe('ab');
    expect(plainText(createElement('span', null, 'x'))).toBeNull();
  });

  it('expands shorthand by default and skips spokenLabel completely when spoken={false}', async () => {
    await act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(BlancText, null, '8–10 reps · 135 lb'),
          createElement(BlancText, { spoken: false }, '8–10 reps · 135 lb'),
          createElement(BlancText, { spoken: false, accessibilityLabel: 'Custom label' }, '8–10 reps'),
        ),
      );
    });

    const spans = [...host.querySelectorAll('span[data-text]')];
    expect(spans[0].getAttribute('aria-label')).toBe('8 to 10 reps, 135 pounds');
    expect(spans[1].getAttribute('aria-label')).toBeNull();
    expect(spans[2].getAttribute('aria-label')).toBe('Custom label');
    expect(spokenLabelSpy).toHaveBeenCalledTimes(1);
  });

  it('skips inner BlancText spokenLabel inside accessible Rows, but keeps it when a trailing control exposes children', async () => {
    await act(async () => {
      root.render(createElement(Row, { title: 'Bench press', detail: '3 × 8–12 · 135 lb', value: '12 min', onPress: () => {} }));
    });
    expect(spokenLabelSpy).not.toHaveBeenCalled();

    await act(async () => {
      root.render(
        createElement(Row, {
          title: 'Bench press',
          detail: '3 × 8–12 · 135 lb',
          trailing: createElement('button', null, 'Start'),
        }),
      );
    });
    const detail = [...host.querySelectorAll('span[data-text]')].find((node) => node.textContent === '3 × 8–12 · 135 lb');
    expect(detail?.getAttribute('aria-label')).toBe('3 × 8 to 12, 135 pounds');
    expect(spokenLabelSpy).toHaveBeenCalled();
  });
});

describe('shared 1 s clock ticker (LiveClock & WorkoutAccessory)', () => {
  it('shares a single setInterval across multiple LiveClocks and clears it when the last unmounts', async () => {
    vi.useFakeTimers();
    const base = Date.parse('2026-11-04T18:00:10Z');
    vi.setSystemTime(base);
    const startedAt = new Date('2026-11-04T18:00:00Z');
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');

    try {
      await act(async () => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(liveClockModule.LiveClock, { key: 'a', startedAt }),
            createElement(liveClockModule.LiveClock, { key: 'b', startedAt }),
          ),
        );
      });
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect([...host.querySelectorAll('span[data-text]')].map((node) => node.textContent)).toEqual(['0:10', '0:10']);
      expect(spokenLabelSpy).not.toHaveBeenCalled();

      await act(async () => { vi.advanceTimersByTime(1000); });
      expect([...host.querySelectorAll('span[data-text]')].map((node) => node.textContent)).toEqual(['0:11', '0:11']);

      await act(async () => {
        root.render(createElement(Fragment, null, createElement(liveClockModule.LiveClock, { key: 'a', startedAt })));
      });
      expect(clearSpy).not.toHaveBeenCalled();

      await act(async () => {
        root.render(null);
      });
      expect(clearSpy).toHaveBeenCalledTimes(1);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it('runs no timers in WorkoutAccessory when idle or paused, and isolates resting ticks in a leaf', async () => {
    vi.useFakeTimers();
    const base = Date.parse('2026-11-04T18:05:00Z');
    vi.setSystemTime(base);
    const setSpy = vi.spyOn(globalThis, 'setInterval');

    try {
      // No live workout: zero timers.
      await act(async () => { root.render(createElement(WorkoutAccessory)); });
      expect(host.textContent).toBe('');
      expect(setSpy).not.toHaveBeenCalled();

      // Paused rest: zero timers.
      await act(async () => {
        sessionStore.setState({
          session: {
            dayName: 'Push',
            startedAt: new Date('2026-11-04T18:00:00Z'),
            movements: [{ name: 'Bench', sets: [1, 2, 3] }],
            sets: [1, 2, 3],
            current: { movement: { name: 'Bench', sets: [1, 2, 3] }, setNumber: 2 },
          },
        });
        restStore.setState({
          session: {
            workoutId: 'w1',
            durationSeconds: 90,
            startedAt: new Date(base - 15_000).toISOString(),
            endsAt: new Date(base + 75_000).toISOString(),
            remainingSeconds: 75,
            status: 'paused',
            completedAt: null,
          },
        });
      });
      expect(host.textContent).toContain('Rest paused · 1:15');
      expect(setSpy).not.toHaveBeenCalled();

      // Running rest: ticks only the countdown leaf without re-rendering WorkoutAccessory.
      await act(async () => {
        restStore.setState({
          session: {
            workoutId: 'w1',
            durationSeconds: 90,
            startedAt: new Date(base - 15_000).toISOString(),
            endsAt: new Date(base + 75_000).toISOString(),
            remainingSeconds: 75,
            status: 'running',
            completedAt: null,
          },
        });
      });
      expect(host.textContent).toContain('Rest 1:15');
      expect(setSpy).toHaveBeenCalledTimes(1);
      const rendersBeforeTick = placementSpy.mock.calls.length;

      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(host.textContent).toContain('Rest 1:14');
      expect(placementSpy.mock.calls.length).toBe(rendersBeforeTick);
    } finally {
      setSpy.mockRestore();
    }
  });
});

describe('the workout bar during a rest', () => {
  it.each([[true, 0, 'Open workout.'], [false, 1, 'Open rest timer.']])('goes to the rest itself (adaptive %s)', async (adaptive, panels, says) => {
    push.mockClear();
    openTrain.mockClear();
    const Bar = loadAccessory(adaptive).WorkoutAccessory;
    sessionStore.setState({ session: { dayName: 'Push', startedAt: new Date(), movements: [], sets: [], current: null } });
    restStore.setState({ session: {
      workoutId: 'w1', durationSeconds: 90, startedAt: '', endsAt: '', remainingSeconds: 75, status: 'paused', completedAt: null,
    } });
    await act(async () => root.render(createElement(Bar)));
    const bar = host.querySelector('button')!;
    expect(bar.getAttribute('aria-label')).toContain(says);
    act(() => bar.click());
    expect(openTrain).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledTimes(panels);
  });
});

describe('AnalysisProgress whole-second clock', () => {
  it('does not re-render AnalysisProgress on sub-second or second ticks', async () => {
    vi.useFakeTimers();
    const startedAt = Date.parse('2026-11-04T18:00:00Z');
    vi.setSystemTime(startedAt);
    const trail = analysisProgress.startTrail({ photos: 1, hint: '' });

    await act(async () => {
      root.render(createElement(AnalysisProgress, { trail, startedAt }));
    });
    const initialTextRenders = textRenders;
    expect(host.textContent).toContain('0:00');
    expect(sectionRenders).toBe(1);

    await act(async () => { vi.advanceTimersByTime(750); });
    expect(host.textContent).toContain('0:00');
    expect(sectionRenders).toBe(1);
    expect(textRenders).toBe(initialTextRenders);

    await act(async () => { vi.advanceTimersByTime(250); });
    expect(host.textContent).toContain('0:01');
    expect(sectionRenders).toBe(1);
    expect(textRenders).toBe(initialTextRenders + 1);
  });
});
