// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, Children, createElement, Fragment, isValidElement, useEffect, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';
import { create } from 'zustand';

import * as libDates from '@/lib/dates';
import * as fuelSummary from '@/lib/fuelSummary';
import * as muscleProgress from '@/lib/muscleProgress';
import * as muscleVolume from '@/lib/muscleVolume';
import type { UsualWeek } from '@/lib/muscleVolume';
import * as nutritionRange from '@/lib/nutritionRange';
import * as weeklyVolume from '@/lib/weeklyVolume';
import * as workoutSessions from '@/lib/workoutSessions';
import type { MuscleVolume, Split, SplitDay } from '@/types';
import * as anatomy from '../native/src/lib/anatomy';
import * as bodyGlass from '../native/src/lib/bodyGlass';
import { formatMinutes } from '../native/src/lib/format';
import * as orbDays from '../native/src/lib/orbDays';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { nativeGestures } from './helpers/nativeGestures';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Progress (native/src/app/(tabs)/today/progress.tsx): a read that fails keeps
// what the screen shows, rather than reading as no training at all.

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};
// Text and views keep what the checks read: whether text may shrink to fit,
// a box's height and place, its fill and edge (a palette token's name,
// below) and what VoiceOver hears for it and can do with it. A view that
// asks for its layout is told it is 320 pt wide.
const Text = ({ children, adjustsFontSizeToFit }: PropsWithChildren<{ adjustsFontSizeToFit?: boolean }>) =>
  createElement('span', adjustsFontSizeToFit ? { 'data-shrinks': 'true' } : null, children);
type AccessibilityAction = (event: { nativeEvent: { actionName: string } }) => void;
/** Each adjustable view's increment and decrement, by its element. */
const actions = new WeakMap<Element, AccessibilityAction>();
const LAYOUT_WIDTH = 320;
const View = ({
  children,
  style,
  accessibilityLabel,
  accessibilityRole,
  accessibilityValue,
  accessibilityActions,
  onAccessibilityAction,
  onLayout,
}: PropsWithChildren<{
  style?: { height?: number | string; width?: number | string; bottom?: number | string; alignItems?: string; backgroundColor?: string; borderColor?: string };
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityValue?: { text?: string };
  accessibilityActions?: Array<{ name: string; label?: string }>;
  onAccessibilityAction?: AccessibilityAction;
  onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
}>) => {
  useEffect(() => {
    onLayout?.({ nativeEvent: { layout: { width: LAYOUT_WIDTH, height: 100 } } });
  }, [onLayout]);
  return createElement(
    'div',
    {
      ...(style?.height !== undefined ? { 'data-height': String(style.height) } : null),
      ...(style?.width !== undefined ? { 'data-width': String(style.width) } : null),
      ...(style?.bottom !== undefined ? { 'data-bottom': String(style.bottom) } : null),
      ...(style?.alignItems !== undefined ? { 'data-align': style.alignItems } : null),
      ...(style?.backgroundColor !== undefined ? { 'data-fill': style.backgroundColor } : null),
      ...(style?.borderColor !== undefined ? { 'data-edge': style.borderColor } : null),
      ...(accessibilityLabel !== undefined ? { 'aria-label': accessibilityLabel } : null),
      ...(accessibilityRole !== undefined ? { 'data-role': accessibilityRole } : null),
      ...(accessibilityValue?.text !== undefined ? { 'data-value': accessibilityValue.text } : null),
      ...(accessibilityActions !== undefined ? { 'data-actions': accessibilityActions.map((a) => `${a.name}:${a.label ?? ''}`).join(',') } : null),
      ref: (element: Element | null) => {
        if (element && onAccessibilityAction) actions.set(element, onAccessibilityAction);
      },
    },
    children,
  );
};
// A gesture keeps its handlers, so a check can touch, slide and let go.
type GestureEvent = { x: number };
type Handlers = { start?: (event: GestureEvent) => void; update?: (event: GestureEvent) => void; end?: (event: GestureEvent) => void };
const chain = () => {
  const handlers: Handlers = {};
  const self = {
    handlers,
    minDistance: (distance: number) => { expect(distance).toBeGreaterThan(10); return self; },
    activateAfterLongPress: () => self,
    runOnJS: () => self,
    onStart: (fn: Handlers['start']) => ((handlers.start = fn), self),
    onUpdate: (fn: Handlers['update']) => ((handlers.update = fn), self),
    onEnd: (fn: Handlers['end']) => ((handlers.end = fn), self),
  };
  return self;
};
type BarGesture = { pan: ReturnType<typeof chain>; tap: ReturnType<typeof chain> };
/** Each chart's latest gesture, by the element it was attached to. */
const gestures = new WeakMap<Element, BarGesture>();
const GestureDetector = ({ gesture, children }: PropsWithChildren<{ gesture: BarGesture }>) =>
  createElement(
    'section',
    {
      ref: (element: Element | null) => {
        if (element) gestures.set(element, gesture);
      },
    },
    children,
  );
const Spinner = ({ color, accessibilityLabel }: { color?: string; accessibilityLabel?: string }) =>
  createElement('progress', { 'data-color': color, 'aria-label': accessibilityLabel });
// The palette by token name, so a check reads which token a mark is drawn in.
const palette = { label: 'label', graphite: 'graphite', ink: 'ink', mark: 'mark', live: 'live', fill: 'fill', track: 'track', hairline: 'hairline', pressed: 'pressed' };

let pull: () => void;
let nutritionLoading = false;
let nutritionError: string | null = null;
let nutritionFirstKey: string | null | undefined = undefined;
let nutritionLastKey: string | null | undefined = undefined;
let nutritionMounts = 0;
const nutritionRefetch = vi.fn<() => Promise<void>>(async () => {});
const fetchTrainingHours = vi.fn();
const calculateWeeklyVolume = vi.fn();
const announced = vi.fn();
const hapticSelect = vi.fn();
let lastBodyPress: ((event: { nativeEvent: { locationX: number; locationY: number } }) => void) | null = null;
// The store's never-read list; resetAppData puts this same array back.
const initialAppData = { weeklyVolume: [] as MuscleVolume[] };
const appStore = create(() => ({
  weeklyVolume: initialAppData.weeklyVolume,
  historyRevision: 0,
  activeSplit: null as Split | null,
  workoutMode: 'split' as 'split' | 'flexible',
  macroTarget: null as { calories: number; protein: number } | null,
  nutritionProfile: null,
  calculateWeeklyVolume,
  fetchMacroTarget: async () => {},
}));

// Today's plan for the week, as Today reads it.
let plan: { weekDone: number | null; weekTarget: number | null; upNext: SplitDay | null; schedule: null; scheduleWorkouts: never[]; adaptiveSchedulingEnabled: boolean } = {
  weekDone: null, weekTarget: null, upNext: null, schedule: null, scheduleWorkouts: [], adaptiveSchedulingEnabled: true,
};
// The usual week's read: none by default.
const readUsualWeek = vi.fn<(userId: string, dayKey: string) => Promise<UsualWeek | null>>();

// The account's day, which the midnight refresh moves on.
const accountDay = create(() => ({ dayKey: dates.format(new Date(), 'yyyy-MM-dd') }));
const workoutsRevision = create<{ revision: number; bump: () => void }>((set) => ({
  revision: 0,
  bump: () => set((state) => ({ revision: state.revision + 1 })),
}));

// Eight weeks with 90 minutes this week.
const trained = () => workoutSessions.buildWeeklyTrainingHours([
  { date: dates.format(new Date(), 'yyyy-MM-dd'), completed: true, created_at: new Date(Date.now() - 90 * 60_000).toISOString(), completed_at: new Date().toISOString() },
]);

// The seven days of eating the screen reads; none by default. Each read's last day is kept.
type Day = { date: string; calories: number; protein: number };
let nutrition: Day[] = [];
let askedFor: Array<string | undefined> = [];
let askedDays: Array<number | undefined> = [];
const averageLoggedDays = (days: Day[], key: 'calories' | 'protein') => {
  const logged = days.filter((day) => day[key] > 0);
  return logged.length ? logged.reduce((sum, day) => sum + day[key], 0) / logged.length : 0;
};
/** The seven days before `today` (by default the account's day), as the hook gives them: calories eaten so many days ago. */
const weekBefore = (eaten: Record<number, number>, today = accountDay.getState().dayKey): Day[] =>
  [7, 6, 5, 4, 3, 2, 1].map((ago) => ({ date: dates.format(dates.subDays(dates.parseISO(today), ago), 'yyyy-MM-dd'), calories: eaten[ago] ?? 0, protein: 0 }));

let root: Root;
let host: HTMLDivElement;
const shown = () => host.textContent ?? '';
const push = vi.fn();
let params: { muscle?: string } = {};
/** The next screen `open` shows. */
let page = 'app/(tabs)/today/progress.tsx';
/** What the glass body was last told to show. */
let body: { shares: number[]; warmth: number[]; chosen: number; active: boolean } | null = null;
/** What the row of days was last told to show. */
let orbs: { levels: number[]; lit: number[]; over: number[]; chosen: number; active: boolean } | null = null;
let olderBinary = false;
/** The real choosing, from the flat figure's file. */
const figure = () => loadNativeModule<{ choosing: unknown }>('components/MuscleFigure.tsx', {
  'react-native': {}, 'react-native-svg': {}, '@/lib/maquette': {}, '@/lib/muscleProgress': muscleProgress, '@/lib/muscleVolume': muscleVolume,
  '~/lib/anatomy': anatomy, '~/lib/accessibility': silentAccessibility, '~/theme/blanc': {}, '~/theme/muscleTones': {}, './BlancText': {},
});

/** Shared loaded instances across open() calls when testing cross-screen caching. */
let sharedModules: { weekMuscles?: Record<string, unknown>; trainingHours?: Record<string, unknown>; charts?: Record<string, unknown> } | null = null;

async function open({ adaptive = false, reuseCache = false, ...options }: { compile?: boolean; adaptive?: boolean; reuseCache?: boolean } = {}) {
  const dependencies: Record<string, unknown> = {
    'date-fns': dates,
    'expo-router': { router: { navigate: noop, push }, Stack: { Screen: Empty }, useIsFocused: () => true, useLocalSearchParams: () => params },
    'expo-symbols': { SymbolView: Empty },
    'react-native': {
      ActivityIndicator: Spinner,
      Pressable: ({
        children,
        onPress,
        onLayout,
        accessibilityLabel,
        accessibilityRole,
      }: {
        children: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: (event: { nativeEvent: { locationX: number; locationY: number } }) => void;
        onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
        accessibilityLabel?: string;
        accessibilityRole?: string;
      }) => {
        useEffect(() => {
          onLayout?.({ nativeEvent: { layout: { width: 420, height: 387 } } });
          // Report initial layout once, as native onLayout does when dimensions don't change.
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);
        if (!accessibilityLabel && onPress) lastBodyPress = onPress;
        return createElement(
          'div',
          {
            onClick: onPress ? () => onPress({ nativeEvent: { locationX: 0, locationY: 0 } }) : undefined,
            ...(accessibilityLabel ? { 'aria-label': accessibilityLabel, 'data-press': 'true' } : null),
            ...(accessibilityRole ? { 'data-role': accessibilityRole } : null),
          },
          typeof children === 'function' ? children({ pressed: false }) : children,
        );
      },
      RefreshControl: ({ onRefresh }: { onRefresh: () => void }) => {
        pull = onRefresh;
        return null;
      },
      View,
    },
    ...nativeGestures({ Gesture: { Exclusive: (pan: unknown, tap: unknown) => ({ pan, tap }), Pan: chain, Tap: chain }, GestureDetector }),
    'react-native-svg': { default: Wrap, Line: Empty },
    'react-native-reanimated': {
      default: { View: Wrap },
      FadeIn: { duration: () => undefined },
      LinearTransition: { duration: () => undefined },
    },
    '@/hooks/useWeeklyNutrition': {
      averageLoggedDays,
      useWeeklyNutrition: (lastDay?: string, days?: number) => {
        useEffect(() => {
          nutritionMounts += 1;
        }, []);
        askedFor.push(lastDay);
        askedDays.push(days);
        return {
          weeklyNutrition: nutritionLoading ? [] : nutrition,
          firstKey: nutritionFirstKey ?? null,
          lastKey: nutritionLastKey ?? null,
          loading: nutritionLoading,
          refreshing: false,
          error: nutritionError,
          refetch: nutritionRefetch,
        };
      },
    },
    '@/lib/dates': libDates,
    '@/lib/fuelSummary': fuelSummary,
    '@/lib/nutritionRange': nutritionRange,
    // The range picker: a button per option, which chooses it.
    '@expo/ui/swift-ui': {
      Host: Wrap,
      Picker: ({ children, selection, onSelectionChange }: PropsWithChildren<{ selection: string; onSelectionChange: (value: string) => void }>) =>
        createElement(
          'div',
          { 'data-picker': selection },
          Children.map(children, (child) =>
            isValidElement<PropsWithChildren<{ modifiers: Array<{ tag: string }> }>>(child)
              ? createElement('button', { 'data-option': child.props.modifiers[0].tag, onClick: () => onSelectionChange(child.props.modifiers[0].tag) }, child.props.children)
              : null,
          ),
        ),
      Text: Wrap,
    },
    '@expo/ui/swift-ui/modifiers': { pickerStyle: () => ({}), tag: (value: string) => ({ tag: value }) },
    zustand,
    '@/lib/trainingHours': { fetchTrainingHours },
    '@/lib/muscleProgress': muscleProgress,
    '@/lib/muscleVolume': muscleVolume,
    '@/lib/usualWeekRead': { readUsualWeek },
    '@/lib/weeklyVolume': weeklyVolume,
    '@/lib/workoutSessions': workoutSessions,
    '@/stores/appStore': { initialAppData, useAppStore: appStore },
    '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'me' } })) },
    '~/components/BlancText': { BlancText: Text },
    '~/components/Capsule': { Capsule: ({ title, onPress }: { title: string; onPress: () => void }) => createElement('button', { onClick: onPress }, title) },
    '~/components/Disclosure': { Disclosure: Empty },
    '~/components/Label': { Label: Wrap },
    '~/components/MuscleFigure': { MuscleFigure: Empty },
    '~/components/Row': { Hairline: Empty },
    // A section shows its title and the span it covers.
    '~/components/Section': {
      Section: ({ title, note, children }: PropsWithChildren<{ title: string; note?: string }>) => createElement(Fragment, null, createElement('h2', null, title, note ? ` ${note}` : ''), children),
    },
    '~/components/TabScroll': { TabScroll: ({ children, refreshControl }: { children: ReactNode; refreshControl: ReactNode }) => createElement(Fragment, null, refreshControl, children) },
    '~/lib/accountData': {
      useAccountDay: accountDay,
      useCurrentDayKey: () => accountDay((state) => state.dayKey),
      useWorkoutsRevision: workoutsRevision,
    },
    '~/lib/bodyGlass': bodyGlass,
    '~/lib/format': { formatMinutes, formatWhole: (value: number) => String(Math.round(value)) },
    '~/lib/accessibility': { ...silentAccessibility, announce: announced },
    '~/lib/haptics': { haptics: { select: hapticSelect } },
    '~/lib/openTrain': { openTrain: () => undefined },
    '~/theme/blanc': { space: { gutter: 20 }, useBlanc: () => palette },
    '~/lib/today': { useTodayPlan: () => plan },
    '~/components/Track': { Track: ({ progress, warnOver }: { progress: number; warnOver?: boolean }) => createElement('meter', { 'data-progress': String(progress), 'data-warn': String(warnOver ?? true) }) },
  };
  // This app's own pieces, run as they are: the week's muscles, a muscle's row and the glass body with its words.
  const own = (file: string, more: Record<string, unknown> = {}) => loadNativeModule<Record<string, unknown>>(file, { ...dependencies, ...more }, options);
  const accountData = dependencies['~/lib/accountData'];
  const weekMuscles = (reuseCache && sharedModules?.weekMuscles)
    || own('lib/weekMuscles.ts', { './accountData': accountData, './today': dependencies['~/lib/today'] });
  dependencies['~/lib/weekMuscles'] = weekMuscles;
  const muscleRow = own('components/MuscleRow.tsx', {
    './BlancText': dependencies['~/components/BlancText'], './Disclosure': { Disclosure: Empty }, './Track': dependencies['~/components/Track'],
  });
  dependencies['~/components/MuscleRow'] = muscleRow;
  dependencies['~/lib/adaptive'] = { adaptive };
  const trainingHours = (reuseCache && sharedModules?.trainingHours)
    || own('lib/trainingHours.ts', { './accountData': accountData, './format': dependencies['~/lib/format'] });
  dependencies['~/lib/trainingHours'] = trainingHours;
  const charts = (reuseCache && sharedModules?.charts)
    || own('components/ProgressCharts.tsx', {
      './BlancText': dependencies['~/components/BlancText'], './Capsule': dependencies['~/components/Capsule'], './Label': dependencies['~/components/Label'], './Section': dependencies['~/components/Section'],
    });
  dependencies['~/components/ProgressCharts'] = charts;
  if (reuseCache) sharedModules = { weekMuscles, trainingHours, charts };
  const button = ({ title, value, onPress }: { title: string; value?: string; onPress: () => void }) => createElement('button', { onClick: onPress, 'data-value': value }, title);
  dependencies['~/components/DailyPage'] = { DailyLink: button };
  const session = { useNow: () => Date.now() };
  dependencies['~/components/WeekBody'] = own('components/WeekBody.tsx', {
    '~/lib/session': session,
    './BlancText': dependencies['~/components/BlancText'],
    './DailyPage': { DailyLink: button, MainAction: button, Headline: ({ children }: { children: string }) => createElement('h1', null, children), pageInset: {} },
    './MuscleRow': muscleRow,
    './GlassBody': own('components/GlassBody.tsx', {
      '~/lib/anatomy': anatomy,
      '~/lib/bodyGlass': bodyGlass,
      '~/lib/session': session,
      '~/theme/blanc': { useBlancTheme: () => ({ dark: true, contrast: false }) },
      './MuscleFigure': { MuscleFigure: Empty, choosing: figure().choosing },
      '../../modules/hyper-glass-field': {
        HyperBodyView: ({ shares, warmth, chosen, active }: { shares: number[]; warmth: number[]; chosen: number; active: boolean }) => {
          body = { shares, warmth, chosen, active };
          return null;
        },
      },
    }),
  });
  dependencies['~/components/WeekOrbs'] = own('components/WeekOrbs.tsx', {
    'react-native': { ...(dependencies['react-native'] as object), useWindowDimensions: () => ({ width: 402 }) },
    '~/lib/orbDays': orbDays,
    '~/theme/blanc': { space: { gutter: 20 }, useBlancTheme: () => ({ dark: true, contrast: false }) },
    '../../modules/hyper-glass-field': {
      HyperOrbsView: olderBinary ? null : (props: NonNullable<typeof orbs>) => {
        orbs = props;
        return null;
      },
    },
    './BlancText': dependencies['~/components/BlancText'],
    './DailyPage': { DailyLink: button, Headline: ({ children }: { children: string }) => createElement('h1', null, children), pageInset: {} },
    './ProgressCharts': charts,
    './Section': dependencies['~/components/Section'],
  });
  const { default: Screen } = own(page) as { default: () => ReactNode };
  page = 'app/(tabs)/today/progress.tsx';
  await act(async () => { root.render(createElement(Screen)); });
  return { weekMuscles, trainingHours, charts };
}
const refresh = () => act(async () => { pull(); });

beforeEach(() => {
  body = null;
  orbs = null;
  olderBinary = false;
  params = {};
  sharedModules = null;
  lastBodyPress = null;
  announced.mockReset();
  hapticSelect.mockReset();
  push.mockReset();
  nutrition = [];
  nutritionLoading = false;
  nutritionError = null;
  nutritionFirstKey = undefined;
  nutritionLastKey = undefined;
  nutritionMounts = 0;
  nutritionRefetch.mockReset().mockResolvedValue(undefined);
  askedFor = [];
  askedDays = [];
  appStore.setState({ macroTarget: null, nutritionProfile: null, historyRevision: 0 });
  accountDay.setState({ dayKey: dates.format(new Date(), 'yyyy-MM-dd') });
  workoutsRevision.setState({ revision: 0 });
  appStore.setState({ weeklyVolume: initialAppData.weeklyVolume, activeSplit: null, workoutMode: 'split' });
  plan = { weekDone: null, weekTarget: null, upNext: null, schedule: null, scheduleWorkouts: [], adaptiveSchedulingEnabled: true };
  readUsualWeek.mockReset().mockResolvedValue(null);
  fetchTrainingHours.mockReset().mockResolvedValue(trained());
  // A read that worked writes a new list, even an empty one.
  calculateWeeklyVolume.mockReset().mockImplementation(async () => { appStore.setState({ weeklyVolume: [] }); });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Progress after a failed read', () => {
  it('keeps the training time chart when a pull to refresh cannot read it', async () => {
    await open();
    expect(shown()).toContain('Week to date');
    expect(shown()).toContain('1 h 30 min');

    fetchTrainingHours.mockResolvedValueOnce(null);
    await refresh();
    expect(shown()).toContain('1 h 30 min');
    expect(shown()).not.toContain('Week to date0 min');
    // the chart stays, and says it is not fresh
    expect(shown()).toContain('Couldn’t refresh. Pull down to try again.');
  });

  it('draws no chart of empty weeks when the first read fails, says so, and offers Retry', async () => {
    fetchTrainingHours.mockResolvedValueOnce(null);
    await open();
    expect(shown()).not.toContain('Week to date');
    expect(shown()).toContain('Training time couldn’t load.');
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Retry');
    expect(retry).toBeDefined();
    await act(async () => { retry!.click(); });
    await act(async () => { for (let tick = 0; tick < 10; tick += 1) await Promise.resolve(); });
    expect(shown()).toContain('Week to date');
    expect(shown()).not.toContain('Training time couldn’t load.');
  });

  it('never says nothing was trained when this week’s volume could not be read', async () => {
    // A failed read leaves the store as it was.
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open();
    expect(shown()).not.toContain('Nothing trained yet this week');

    calculateWeeklyVolume.mockImplementation(async () => { appStore.setState({ weeklyVolume: [] }); });
    await refresh();
    expect(shown()).toContain('Nothing trained yet this week');
  });

  it('says nothing was trained once another read finds an empty week after its own failed', async () => {
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open();
    expect(shown()).not.toContain('Nothing trained yet this week');

    // Back online, the account load on foreground reads the week and finds nothing.
    await act(async () => { appStore.setState({ weeklyVolume: [] }); });
    expect(shown()).toContain('Nothing trained yet this week');
  });

  it('says the muscles could not load, in the figure card’s place, and Retry reads the week again', async () => {
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open();
    expect(shown()).toContain('Muscles couldn’t load.');
    expect(host.querySelector('progress[aria-label="Loading muscles"]')).toBeNull();
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Retry');
    expect(retry).toBeDefined();

    // Retry waits with the spinner while the read runs, then shows the week.
    let finishRead = noop;
    calculateWeeklyVolume.mockImplementation(() => new Promise<void>((resolve) => {
      finishRead = () => { appStore.setState({ weeklyVolume: [] }); resolve(); };
    }));
    await act(async () => { retry!.click(); });
    expect(calculateWeeklyVolume).toHaveBeenCalledTimes(2);
    expect(shown()).not.toContain('Muscles couldn’t load.');
    expect(host.querySelector('progress[aria-label="Loading muscles"]')).not.toBeNull();
    await act(async () => { finishRead(); });
    expect(shown()).toContain('Nothing trained yet this week');
    expect(host.querySelector('progress[aria-label="Loading muscles"]')).toBeNull();
  });

  it('says the muscles could not load when the read throws', async () => {
    calculateWeeklyVolume.mockRejectedValue(new Error('offline'));
    await open();
    expect(shown()).toContain('Muscles couldn’t load.');
    expect(shown()).not.toContain('Nothing trained yet this week');
  });

  it('keeps a week already read when its refresh fails: no failure line over it', async () => {
    appStore.setState({ weeklyVolume: [{ muscle_group: 'side_delts', weekly_sets: 14 }] });
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open();
    expect(shown()).toContain('Side delts');
    expect(shown()).not.toContain('Muscles couldn’t load.');
  });

  it('still says nothing was trained when an earlier read found an empty week', async () => {
    // The account load read the week and found nothing; Progress's own read fails.
    appStore.setState({ weeklyVolume: [] });
    let finishRead = noop;
    calculateWeeklyVolume.mockImplementation(() => new Promise<void>((resolve) => { finishRead = resolve; }));
    await open();
    expect(shown()).toContain('Nothing trained yet this week');

    await act(async () => { finishRead(); });
    expect(shown()).toContain('Nothing trained yet this week');
  });
});

describe("Progress's week", () => {
  it("is the account's day's week, and moves on with it while the screen stays open", async () => {
    accountDay.setState({ dayKey: '2026-11-04' });
    await open();
    expect(shown()).toContain('Week of November 2');
    // Monday's refresh, the screen still on top
    await act(async () => { accountDay.setState({ dayKey: '2026-11-09' }); });
    expect(shown()).toContain('Week of November 9');
  });
});

describe("Progress's nutrition window", () => {
  const count = (text: string) => shown().split(text).length - 1;
  /** What VoiceOver hears for a macro's chart: its name, then its value. */
  const spoken = (macro: string) => {
    const chart = host.querySelector(`[aria-label="${macro}"]`);
    return chart ? `${macro}, ${chart.getAttribute('data-value')}` : undefined;
  };

  it('reads the seven days ending yesterday, and moves on with the day while the screen stays open', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    await open();
    expect(askedFor.at(-1)).toBe('2026-11-04');
    // Past midnight, the screen still on top
    await act(async () => { accountDay.setState({ dayKey: '2026-11-06' }); });
    expect(askedFor.at(-1)).toBe('2026-11-05');
    expect(shown()).toContain('Nutrition Oct 30–Nov 5');
  });

  it('names its dates across two months, and says once how many days are logged', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    await open();
    expect(shown()).toContain('Nutrition Oct 29–Nov 4 · 2 days logged');
    expect(count('days logged')).toBe(1);
    expect(shown()).not.toContain('Last 7 days');
  });

  it('names one month once when the seven days are within it', async () => {
    accountDay.setState({ dayKey: '2026-11-08' });
    nutrition = weekBefore({ 1: 2000, 2: 2000, 3: 2000, 4: 2000, 5: 2000, 6: 2000, 7: 2000 });
    await open();
    expect(shown()).toContain('Nutrition Nov 1–7');
    // Every day is logged, so no count.
    expect(shown()).not.toMatch(/\d+ days? logged/);
  });

  it('heads each chart with the daily average of the logged days, and says so to VoiceOver', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    await open();
    expect(shown()).toContain('Avg 2200 kcal');
    expect(spoken('Calories')).toContain('Calories, 2200 calories, the daily average of the logged days, October 29 to November 4');
    expect(shown()).not.toContain('Today');
  });

  it('gives one logged day as its figure, named by its date', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 2: 1342 });
    await open();
    expect(shown()).toContain('Nov 3 1342 kcal');
    expect(shown()).not.toContain('Avg 1342');
    expect(shown()).not.toContain('Today');
    expect(shown()).toContain('Oct 29–Nov 4 · 1 day logged');
    expect(count('1 day logged')).toBe(1);
    expect(spoken('Calories')).toContain('Calories, 1342 calories on November 3, the only day logged');
  });

  it('says none logged for a macro with nothing in the seven days', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    await open();
    // Calories are logged; protein is not.
    expect(count('None logged')).toBe(1);
    expect(spoken('Protein')).toContain('Protein, none logged, October 29 to November 4');
  });

  it('still names its dates with nothing logged in them, and says when a day shows here', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    await open();
    expect(shown()).toContain('Nutrition Oct 29–Nov 4');
    expect(shown()).toContain('Days you log in Fuel show here once they’re over.');
  });

  it('keys the nothing-recorded mark once while a day is missing, and not when none is', async () => {
    // Only Nutrition draws the ring: Training time's weeks at 0 h are zero bars. Left unread here.
    fetchTrainingHours.mockResolvedValue(null);
    nutrition = weekBefore({ 1: 1342 });
    await open();
    expect(count('No entry')).toBe(1);
    act(() => root.unmount());
    root = createRoot(host);
    nutrition = weekBefore({ 1: 500, 2: 2000, 3: 2000, 4: 2000, 5: 2000, 6: 2000, 7: 2000 }).map((day) => ({ ...day, protein: 150 }));
    await open();
    expect(shown()).not.toContain('No entry');
  });
});

describe("Progress's nutrition ranges", () => {
  /** Days before `today` as the hook gives them, oldest first: calories eaten so many days ago, protein a tenth of it. */
  const daysBefore = (count: number, eaten: (ago: number) => number, today = accountDay.getState().dayKey): Day[] =>
    Array.from({ length: count }, (_, index) => count - index).map((ago) => ({
      date: dates.format(dates.subDays(dates.parseISO(today), ago), 'yyyy-MM-dd'),
      calories: eaten(ago),
      protein: eaten(ago) / 10,
    }));
  const choose = (range: string) => act(async () => { (host.querySelector(`[data-option="${range}"]`) as HTMLButtonElement).click(); });
  const spoken = (macro: string) => host.querySelector(`[aria-label="${macro}"]`)?.getAttribute('data-value');

  it('reads the longest range once, ending yesterday, and opens on the week', async () => {
    accountDay.setState({ dayKey: '2026-11-14' });
    await open();
    expect(askedFor.at(-1)).toBe('2026-11-13');
    // Thirteen weeks from a Monday: Aug 17 to Nov 13.
    expect(askedDays.at(-1)).toBe(89);
    expect(host.querySelector('[data-picker]')).toBeNull();
    nutrition = daysBefore(89, () => 2000);
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    expect(host.querySelector('[data-picker]')?.getAttribute('data-picker')).toBe('week');
    expect([...host.querySelectorAll('[data-option]')].map((option) => option.textContent)).toEqual(['Week', '2 weeks', 'Month', '3 months']);
  });

  it('averages two weeks of logged days, leaving out a day with nothing logged', async () => {
    accountDay.setState({ dayKey: '2026-11-14' });
    nutrition = daysBefore(89, (ago) => (ago === 5 ? 0 : ago <= 14 ? (ago % 2 ? 2600 : 2800) : 1000));
    await open();
    await choose('twoWeeks');
    expect(shown()).toContain('Nutrition Oct 31–Nov 13 · 13 days logged');
    // 7 days at 2,600 (odd days ago, but not the 5th) and 6 at 2,800, over 13 days.
    expect(shown()).toContain('Avg 2708 kcal');
    expect(spoken('Calories')).toContain(`${Math.round((6 * 2600 + 7 * 2800) / 13)} calories, the daily average of the logged days, October 31 to November 13`);
    // Dated at its two ends, not by weekday.
    expect(shown()).toContain('Oct 31');
    expect(shown()).toContain('Nov 13');
  });

  it('starts a range longer than the logging at the first day logged, and says since when', async () => {
    accountDay.setState({ dayKey: '2026-11-14' });
    nutrition = daysBefore(89, (ago) => (ago <= 14 ? 2600 : 0));
    await open();
    await choose('month');
    expect(shown()).toContain('Nutrition Since Oct 31');
    expect(shown()).not.toContain('days logged');
    expect(shown()).not.toContain('No entry');
    expect(spoken('Calories')).toContain('2600 calories, the daily average of the logged days, since October 31');
  });

  it('draws three months as a bar per week, each the average of its logged days', async () => {
    accountDay.setState({ dayKey: '2026-11-14' });
    // The week of Nov 9 (Mon to Fri) at 2,500 on average; the week of Nov 2 at 2,500 with Thursday unlogged.
    nutrition = daysBefore(89, (ago) => (ago <= 4 ? (ago % 2 ? 3000 : 2000) : ago <= 12 ? (ago === 9 ? 0 : 2500) : 0));
    await open();
    await choose('threeMonths');
    expect(shown()).toContain('Nutrition Since Nov 2');
    expect(shown()).toContain('Each bar is a week: the average of its logged days.');
    const step = (actionName: string) => actions.get(host.querySelector('[aria-label="Calories"]')!)!({ nativeEvent: { actionName } });
    // VoiceOver's first step reads the latest week.
    await act(async () => { step('increment'); });
    expect(spoken('Calories')).toContain('Week of November 9, average 2500 calories');
    await act(async () => { step('decrement'); });
    expect(spoken('Calories')).toContain('Week of November 2, average 2500 calories');
  });

  it('never colours a bulking week past target, as a cutting one is', async () => {
    accountDay.setState({ dayKey: '2026-11-14' });
    appStore.setState({ macroTarget: { calories: 2000, protein: 100 } as never, nutritionProfile: { goal: 'bulk' } as never });
    nutrition = daysBefore(89, (ago) => (ago <= 14 ? 3000 : 0));
    await open();
    await choose('threeMonths');
    expect(host.querySelectorAll('[data-fill="live"]').length).toBe(0);
    act(() => root.unmount());
    root = createRoot(host);
    appStore.setState({ nutritionProfile: { goal: 'cut' } as never });
    await open();
    await choose('threeMonths');
    expect(host.querySelectorAll('[data-fill="live"]').length).toBeGreaterThan(0);
  });
});

describe("Progress's chart marks", () => {
  const fills = (token: string) => host.querySelectorAll(`[data-fill="${token}"]`).length;

  it("draws past weeks in mark and this week in ink, with no faded bars", async () => {
    const today = new Date();
    const session = (daysAgo: number) => {
      const day = dates.subDays(today, daysAgo);
      return { date: dates.format(day, 'yyyy-MM-dd'), completed: true, created_at: new Date(day.getTime() - 60 * 60_000).toISOString(), completed_at: day.toISOString() };
    };
    fetchTrainingHours.mockResolvedValue(workoutSessions.buildWeeklyTrainingHours([session(0), session(14), session(21)]));
    await open();
    // This week's bar is the one ink mark; the two past weeks are mark, and so are the five weeks at 0 h.
    expect(fills('ink')).toBe(1);
    expect(fills('mark')).toBe(7);
    expect(host.querySelectorAll('[data-fill="mark"][data-height="2"]').length).toBe(5);
    expect(fills('graphite')).toBe(0);
  });

  it('draws a week without training as a zero bar, a 2 pt tick in mark, with no ring and no key', async () => {
    const today = new Date();
    const day = dates.subDays(today, 14);
    fetchTrainingHours.mockResolvedValue(workoutSessions.buildWeeklyTrainingHours([
      { date: dates.format(day, 'yyyy-MM-dd'), completed: true, created_at: new Date(day.getTime() - 60 * 60_000).toISOString(), completed_at: day.toISOString() },
    ]));
    await open();
    const hours = host.querySelector('[aria-label="Training time, last 8 weeks"]')!;
    const ticks = hours.querySelectorAll('[data-height="2"]');
    // Seven weeks at 0 h; this week, at 0 h too, is the ink one.
    expect(ticks.length).toBe(7);
    expect([...ticks].filter((tick) => tick.getAttribute('data-fill') === 'ink').length).toBe(1);
    expect(hours.querySelectorAll('[data-edge]').length).toBe(0);
    expect(hours.textContent).not.toContain('No entry');
    // This week so far says so in words, not "0 min".
    expect(hours.textContent).toContain('Week to dateNo time logged');
    expect(hours.getAttribute('data-value')).toBe('Week to date, no time logged');
  });

  it('draws every one of the seven days in mark, red only past target where that warns', async () => {
    fetchTrainingHours.mockResolvedValue(null);
    nutrition = weekBefore({ 1: 2000, 3: 2400, 5: 3400 });
    appStore.setState({ macroTarget: { calories: 2600, protein: 190 } });
    await open();
    expect(fills('mark')).toBe(2);
    expect(fills('live')).toBe(1);
    expect(fills('ink')).toBe(0);
  });
});

describe("Progress's muscles, done of planned", () => {
  const movement = (id: string, name: string, muscle_group: string, muscle_group_secondary: string | null, target_sets: number) => ({
    id, split_day_id: 'day', exercise_id: id, target_sets, target_reps_min: 8, target_reps_max: 12, exercise_order: 0, notes: null,
    exercise: { id, name, muscle_group, muscle_group_secondary, equipment: 'dumbbells', is_compound: true },
  }) as unknown as SplitDay['exercises'][number];
  const pushA: SplitDay = { id: 'push-a', split_id: 'ppl', day_name: 'Push A', day_order: 0, exercises: [movement('bench', 'Bench', 'chest', 'triceps', 3)] };
  const legsA: SplitDay = { id: 'legs-a', split_id: 'ppl', day_name: 'Legs A', day_order: 1, exercises: [movement('squat', 'Squat', 'quads', 'glutes', 4)] };
  const pushB: SplitDay = { ...pushA, id: 'push-b', day_name: 'Push B', day_order: 2 };
  const split = { id: 'ppl', user_id: 'me', name: 'PPL', description: null, days_per_week: 3, is_active: true, days: [pushA, legsA, pushB] } as Split;
  const row = (label: string) => [...host.querySelectorAll<HTMLElement>('[data-press]')].find((element) => element.getAttribute('aria-label')?.startsWith(`${label},`));

  beforeEach(() => {
    calculateWeeklyVolume.mockImplementation(async () => {});
    appStore.setState({ activeSplit: split, weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 3 }, { muscle_group: 'triceps', weekly_sets: 1.5 }] });
    plan = { ...plan, weekDone: 1, weekTarget: 3, upNext: legsA };
  });

  it('says what is done and what is next', async () => {
    await open();
    expect(shown()).toContain('1 session done. Legs A is next.');
    act(() => root.unmount());
    root = createRoot(host);
    plan = { ...plan, weekDone: 3, upNext: pushA };
    await open();
    expect(shown()).toContain('All 3 sessions done.');
  });

  it.each([
    [[], 'Nothing logged yet this week'],
    [[{ muscle_group: 'chest', weekly_sets: 1 }], '1 muscle group trained'],
    [[{ muscle_group: 'chest', weekly_sets: 1 }, { muscle_group: 'triceps', weekly_sets: 0.5 }], '2 muscle groups trained'],
  ] as const)('accounts for live sets before the first session is done (%j)', async (volume, caption) => {
    plan = { ...plan, weekDone: 0, upNext: null };
    appStore.setState({ weeklyVolume: [...volume] });
    await open();
    expect(shown()).toContain(caption);
  });

  it('shows each muscle as done of planned with a track that never warns', async () => {
    await open();
    // The week is Push A, Legs A, Push B once: chest 6, quads 4, triceps 3, glutes 2.
    expect(shown()).toContain('3 of 6 planned');
    expect(shown()).toContain('0 of 4 planned');
    const meters = [...host.querySelectorAll<HTMLElement>('meter')];
    expect(meters.map((meter) => meter.dataset.progress)).toContain('0.5');
    expect(meters.every((meter) => meter.dataset.warn === 'false')).toBe(true);
    expect(row('Chest')?.getAttribute('aria-label')).toBe('Chest, 3 of 6 planned');
  });

  it('opens a row on the program’s week with its band, and the usual week as a plain figure', async () => {
    readUsualWeek.mockResolvedValue({ weekStarts: ['2026-11-02', '2026-10-26'], sets: new Map([['chest', 3.5]]) });
    await open();
    expect(shown()).not.toContain('a week in the program');
    await act(async () => { row('Chest')!.click(); });
    expect(shown()).toContain('6 sets a week in the program, solid');
    expect(shown()).toContain('About 3.5 sets a week lately');
    expect(readUsualWeek).toHaveBeenCalledTimes(1);
  });

  it('shows no usual week when its read fails, and no failure either', async () => {
    readUsualWeek.mockRejectedValue(new Error('offline'));
    await open();
    await act(async () => { row('Chest')!.click(); });
    expect(shown()).toContain('6 sets a week in the program, solid');
    expect(shown()).not.toContain('lately');
    expect(shown()).not.toContain('couldn’t');
    // It joins the open row once the signal is back.
    readUsualWeek.mockClear().mockResolvedValue({ weekStarts: ['2026-11-02', '2026-10-26'], sets: new Map([['chest', 3.5]]) });
    await signalReturns();
    expect(shown()).toContain('About 3.5 sets a week lately');
    await signalReturns();
    expect(readUsualWeek).toHaveBeenCalledTimes(1);
  });

  it('with no plan, counts what was done', async () => {
    appStore.setState({ workoutMode: 'flexible' });
    plan = { ...plan, weekDone: 2, weekTarget: null, upNext: null };
    await open();
    expect(shown()).toContain('2 sessions done.');
    expect(shown()).toContain('3 sets');
    expect(shown()).not.toContain('planned');
    expect(host.querySelectorAll('meter').length).toBe(0);
  });

  it('never grades the week, and draws nothing in red', async () => {
    plan = { ...plan, weekDone: 0, upNext: pushA };
    appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 12 }] });
    await open();
    expect(shown()).toContain('Push A is next.');
    expect(shown()).toContain('12 of 6 planned');
    expect(shown()).not.toMatch(/ceiling|range|under|behind|missed|low\b/i);
    expect(host.querySelectorAll('[data-fill="live"]').length).toBe(0);
  });
});

describe("Progress's glass body", () => {
  const share = (muscle: string) => body!.shares[anatomy.BODY_MUSCLES.findIndex((name) => name === muscle)];
  const warmth = (muscle: string) => body!.warmth[anatomy.BODY_MUSCLES.findIndex((name) => name === muscle)];
  const button = (title: string) => [...host.querySelectorAll('button')].find((element) => element.textContent === title);
  const step = (actionName: string) => act(async () => {
    actions.get(host.querySelector('[aria-label="Muscle figure"]')!)!({ nativeEvent: { actionName } });
  });
  const bench = {
    exercise: { id: 'bench', name: 'Bench', muscle_group: 'chest', muscle_group_secondary: 'triceps' }, target_sets: 6, notes: null,
  } as unknown as SplitDay['exercises'][number];
  const push1 = { id: 'push', split_id: 'p', day_name: 'Push', day_order: 0, exercises: [bench] } as SplitDay;

  beforeEach(() => {
    calculateWeeklyVolume.mockImplementation(async () => {});
    appStore.setState({
      activeSplit: { id: 'p', days_per_week: 1, days: [push1] } as unknown as Split,
      weeklyVolume: [
        { muscle_group: 'chest', weekly_sets: 3, last_set_at: new Date().toISOString(), movements: ['Bench', 'Fly'] },
        { muscle_group: 'triceps', weekly_sets: 3 },
      ],
    });
    plan = { ...plan, weekDone: 1, weekTarget: 3, upNext: push1 };
  });

  it('fills each muscle by its plan, warms what was trained today and says so', async () => {
    await open({ adaptive: true, compile: true });
    expect(share('chest')).toBe(0.5);
    expect(share('triceps')).toBe(1);
    expect(share('back')).toBe(0);
    expect(warmth('chest')).toBe(1);
    expect(warmth('triceps')).toBe(0);
    expect(body).toMatchObject({ chosen: -1, active: true });
    expect(shown()).toContain('2 muscles trained');
    expect(shown()).toContain('Chest today');
    // The numbers for every muscle are one tap away, not under the body.
    expect(shown()).not.toContain('planned');
  });

  it('says what is done and what is next when nothing was trained today', async () => {
    appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 3, last_set_at: dates.subDays(new Date(), 2).toISOString() }] });
    await open({ adaptive: true });
    expect(warmth('chest')).toBe(0);
    expect(shown()).toContain('1 muscle trained');
    expect(shown()).toContain('1 session done. Push is next.');
  });

  it('gives a chosen muscle’s sets, its plan and what trained it, and opens All muscles there', async () => {
    await open({ adaptive: true });
    await step('increment');
    expect(body!.chosen).toBe(anatomy.BODY_MUSCLES.indexOf('chest'));
    expect(shown()).toContain('3 of 6 planned');
    expect(shown()).toContain('Bench and Fly');
    await act(async () => { button('All muscles')!.click(); });
    expect(push).toHaveBeenCalledWith({ pathname: '/today/muscles', params: { muscle: 'chest' } });
    await step('decrement');
    expect(body!.chosen).toBe(-1);
    expect(shown()).toContain('2 muscles trained');
  });

  it('is bare before anything is trained, with a way to start when there is no plan', async () => {
    appStore.setState({ activeSplit: null, weeklyVolume: [] });
    await open({ adaptive: true });
    expect(body!.shares.every((value) => value === 0)).toBe(true);
    expect(shown()).toContain('Nothing trained yet this week');
    expect(button('Start training')).toBeDefined();
    expect(button('All muscles')).toBeUndefined();
  });

  it('says the muscles could not load, and Retry reads them again', async () => {
    appStore.setState({ weeklyVolume: initialAppData.weeklyVolume });
    await open({ adaptive: true });
    expect(shown()).toContain('Muscles couldn’t load.');
    expect(shown()).not.toContain('Nothing trained');
    calculateWeeklyVolume.mockImplementation(async () => { appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 6 }] }); });
    await act(async () => { button('Retry')!.click(); });
    expect(share('chest')).toBe(1);
    expect(shown()).toContain('1 muscle trained');
  });

  it('lists every muscle on its own page, open on the one that was chosen', async () => {
    params = { muscle: 'chest' };
    page = 'app/(tabs)/today/muscles.tsx';
    await open({ compile: true });
    expect(shown()).toContain('3 of 6 planned');
    expect(shown()).toContain('3 of 3 planned');
    expect(shown()).toContain('6 sets a week in the program, solid');
  });
});

describe("Progress's training time", () => {
  const session = (daysAgo: number, minutes: number) => {
    const start = dates.addHours(dates.subDays(dates.startOfWeek(new Date(), { weekStartsOn: 1 }), daysAgo), 1);
    return { completed: true, date: dates.format(start, 'yyyy-MM-dd'), created_at: start.toISOString(), completed_at: dates.addMinutes(start, minutes).toISOString() };
  };
  const weeks = (...sessions: Array<ReturnType<typeof session>>) => workoutSessions.buildWeeklyTrainingHours(sessions);
  const row = () => [...host.querySelectorAll('button')].find((element) => element.textContent === 'Training time')!;

  it('is one row that says how much, and opens the chart', async () => {
    fetchTrainingHours.mockResolvedValue(weeks(session(0, 95), session(7, 60)));
    await open({ adaptive: true, compile: true });
    expect(row().dataset.value).toBe('1 h 35 min this week');
    expect(host.querySelector('[aria-label="Training time, last 8 weeks"]')).toBeNull();
    await act(async () => { row().click(); });
    expect(push).toHaveBeenCalledWith('/today/training-time');
  });

  it('tells of last week until this one has some, and never of a week without any', async () => {
    fetchTrainingHours.mockResolvedValue(weeks(session(7, 60)));
    await open({ adaptive: true });
    expect(row().dataset.value).toBe('1 h last week');
    act(() => root.unmount());
    root = createRoot(host);
    fetchTrainingHours.mockResolvedValue(weeks(session(21, 60)));
    await open({ adaptive: true });
    expect(row().dataset.value).toBe('Last 8 weeks');
  });

  it('says so in the row when it could not be read, and keeps what it had when a refresh fails', async () => {
    fetchTrainingHours.mockResolvedValue(null);
    await open({ adaptive: true });
    expect(row().dataset.value).toBe('Couldn’t load');
    fetchTrainingHours.mockResolvedValueOnce(weeks(session(0, 30)));
    await refresh();
    expect(row().dataset.value).toBe('30 min this week');
    await refresh();
    expect(row().dataset.value).toBe('30 min this week');
  });

  it('has the chart on a page of its own, with a way to try again', async () => {
    fetchTrainingHours.mockRejectedValueOnce(new Error('offline'));
    page = 'app/(tabs)/today/training-time.tsx';
    await open({ compile: true });
    expect(shown()).toContain('Training time couldn’t load.');
    fetchTrainingHours.mockResolvedValue(weeks(session(0, 90)));
    await act(async () => { [...host.querySelectorAll('button')].find((element) => element.textContent === 'Retry')!.click(); });
    expect(shown()).toContain('Last 8 weeks');
    expect(host.querySelector('[aria-label="Training time, last 8 weeks"]')?.getAttribute('data-value')).toContain('Week to date');
    fetchTrainingHours.mockResolvedValueOnce(null);
    await refresh();
    expect(shown()).toContain('Couldn’t refresh.');
  });
});

describe("Progress's week of orbs", () => {
  const day = () => [...host.querySelectorAll<HTMLElement>('[aria-label="Calories by day"]')][0];
  const step = (actionName: string) => act(async () => { actions.get(day())!({ nativeEvent: { actionName } }); });
  const eat = (eaten: Record<number, number>) => weekBefore(eaten).map((entry) => ({ ...entry, protein: entry.calories > 0 ? 150 : 0 }));
  const name = (ago: number) => dates.format(dates.subDays(dates.parseISO(accountDay.getState().dayKey), ago), 'EEEE');

  beforeEach(() => {
    appStore.setState({ macroTarget: { calories: 2000, protein: 180 }, nutritionProfile: { goal: 'cut' } as never });
  });

  it('fills each day toward the target, keeps the days that reached it lit, and says the average day', async () => {
    nutrition = eat({ 7: 1000, 6: 1950, 4: 2050, 1: 3000 });
    await open({ adaptive: true, compile: true });
    expect(orbs!.levels).toEqual([0.5, 0.975, 0, 1, 0, 0, 1]);
    expect(orbs!.lit).toEqual([1, 3, 6]);
    expect(orbs!.over).toEqual([6]);
    expect(orbs).toMatchObject({ chosen: -1, active: true });
    expect(shown()).toContain('2000 kcal a day');
    expect(shown()).toContain('150 g protein a day');
    expect(shown()).toContain('4 days logged');
    // Only the week is read here: the longer ranges are a page of their own.
    expect(askedDays.at(-1)).toBe(7);
    expect(day().dataset.value).toMatch(/^Average 2000 calories a day, 150 gram/);
  });

  it('reads one day at a time, the latest first, with what it came to', async () => {
    nutrition = eat({ 7: 1000, 1: 3000 });
    await open({ adaptive: true });
    await step('increment');
    expect(orbs!.chosen).toBe(6);
    expect(shown()).toContain(name(1));
    expect(shown()).toContain('3000 of 2000 kcal');
    expect(shown()).toContain('1000 over');
    expect(shown()).toContain('150 of 180 g protein');
    await step('decrement');
    expect(shown()).toContain(name(2));
    expect(shown()).toContain('Nothing logged');
  });

  it('never calls a day over while gaining', async () => {
    appStore.setState({ nutritionProfile: { goal: 'bulk' } as never });
    nutrition = eat({ 1: 3000, 2: 2000 });
    await open({ adaptive: true });
    await step('increment');
    expect(orbs!.over).toEqual([]);
    expect(shown()).not.toContain('over');
  });

  it('gives a single logged day as its figure, not an average', async () => {
    nutrition = eat({ 2: 1342 });
    await open({ adaptive: true });
    expect(shown()).toContain(`1342 kcal on ${dates.format(dates.subDays(dates.parseISO(accountDay.getState().dayKey), 2), 'MMM d')}`);
    expect(shown()).not.toContain('a day');
  });

  it('stands empty with nothing logged, and still opens the charts', async () => {
    await open({ adaptive: true });
    expect(orbs!.levels).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(shown()).toContain('Days you log in Fuel show here once they’re over.');
    const link = [...host.querySelectorAll('button')].find((element) => element.textContent === 'Calories and protein')!;
    await act(async () => { link.click(); });
    expect(push).toHaveBeenCalledWith('/today/nutrition');
  });

  it('says so when the week could not be read, and keeps a week already read', async () => {
    nutritionError = 'offline';
    await open({ adaptive: true });
    expect(shown()).toContain("Couldn't load your nutrition.");
    expect(orbs).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    nutrition = eat({ 1: 1800 });
    await open({ adaptive: true });
    expect(orbs!.levels.at(-1)).toBe(0.9);
    expect(shown()).toContain('Couldn’t refresh.');
  });

  it('shows the bar charts in their place in an older binary, and on their own page', async () => {
    olderBinary = true;
    nutrition = eat({ 1: 1800, 2: 2000 });
    await open({ adaptive: true });
    expect(shown()).toContain('Avg');
    act(() => root.unmount());
    root = createRoot(host);
    page = 'app/(tabs)/today/nutrition.tsx';
    await open({ compile: true });
    expect(shown()).toContain('Calories');
    expect(shown()).toContain('Protein');
    expect(host.querySelectorAll('[data-option]').length).toBe(4);
  });

  it('stands the days against each other when there is no target', () => {
    const { levels, lit, over } = orbDays.orbDays(eat({ 1: 2000, 2: 1000 }), 0, true);
    expect(levels[6]).toBeCloseTo(2000 / 2400);
    expect(levels[5]).toBeCloseTo(1000 / 2400);
    expect([lit, over]).toEqual([[], []]);
    // A logged day is never an empty orb, however little it was.
    expect(orbDays.orbDays([{ date: '2026-12-20', calories: 3, protein: 0 }], 2000, true).levels[0]).toBeGreaterThan(0);
  });
});

describe("Progress's scale and target figures", () => {
  /** The span showing exactly this text. */
  const figure = (text: string) => [...host.querySelectorAll('span')].find((span) => span.textContent === text);
  /** The height of the nearest box around an element that sets one. */
  const boxHeight = (element: Element | undefined) => {
    for (let at = element?.parentElement; at; at = at.parentElement) if (at.dataset.height !== undefined) return at.dataset.height;
    return undefined;
  };

  it("names the training chart's top and each nutrition target, in boxes with room for them", async () => {
    nutrition = weekBefore({ 1: 1342 }).map((day) => ({ ...day, protein: day.calories ? 130 : 0 }));
    appStore.setState({ macroTarget: { calories: 2600, protein: 190 } });
    await open();
    // 90 minutes this week puts the chart's top at 2 hours.
    for (const text of ['2 h', '2600', '190']) {
      const label = figure(text);
      expect(label, text).toBeDefined();
      // iOS shrank a figure that could shrink to fit a box of no height to nothing.
      expect(label?.dataset.shrinks, text).toBeUndefined();
      expect(Number(boxHeight(label)), text).toBeGreaterThan(0);
    }
  });

  it('keeps a target figure at its line, in a column of its own beside the bars, when days run past it', async () => {
    // Days at both ends well past 2,600, so no end of the line is clear.
    nutrition = weekBefore({ 1: 3400, 2: 3300, 7: 3200, 6: 3100 }).map((day) => ({ ...day, protein: 0 }));
    appStore.setState({ macroTarget: { calories: 2600, protein: 190 } });
    await open();
    const label = figure('2600');
    expect(label).toBeDefined();
    // the box that places it: at the target's own height...
    let box = label?.parentElement;
    while (box && box.dataset.bottom === undefined) box = box.parentElement;
    const max = Math.max(1, 2600 * 1.3, 3400);
    expect(box?.dataset.bottom).toBe(`${(2600 / max) * 100}%`);
    // ...inside the figure column, which holds no bars.
    let column = box?.parentElement;
    while (column && column.dataset.width === undefined) column = column.parentElement;
    expect(Number(column?.dataset.width)).toBeGreaterThanOrEqual(50);
    expect(column?.querySelector('[data-fill="mark"], [data-fill="live"]')).toBeNull();
    // The dashed line is named once, in the key under both charts.
    expect(shown()).toContain('Target');
  });

  it('names no target while none is set', async () => {
    nutrition = weekBefore({ 1: 1342 });
    await open();
    expect(shown()).not.toContain('target');
  });
});

describe('Progress while it reads', () => {
  const spinner = (label: string) => host.querySelector<HTMLElement>(`progress[aria-label="${label}"]`);

  it('shows one quiet spinner in each chart’s space until its read arrives', async () => {
    fetchTrainingHours.mockReturnValue(new Promise(() => {}));
    nutritionLoading = true;
    await open();
    expect(host.querySelectorAll('progress').length).toBe(2);
    expect(spinner('Loading training time')?.dataset.color).toBe('graphite');
    expect(spinner('Loading nutrition')?.dataset.color).toBe('graphite');
    // In the space the chart will take.
    expect(spinner('Loading training time')?.parentElement?.dataset.height).toBe('150');
    expect(spinner('Loading nutrition')?.parentElement?.dataset.height).toBe('120');
  });

  it('shows one quiet spinner in the muscle figure’s space while the week is first read', async () => {
    calculateWeeklyVolume.mockReturnValue(new Promise(() => {}));
    await open();
    const muscles = spinner('Loading muscles');
    expect(muscles?.dataset.color).toBe('graphite');
    // The figure card's caption line and figure.
    expect(muscles?.parentElement?.dataset.height).toBe('232');
    // Under the Muscles title, before Training time.
    const text = shown();
    expect(text.indexOf('Muscles')).toBeLessThan(text.indexOf('Training time'));
    expect(shown()).not.toContain('Nothing trained yet this week');
    expect(shown()).not.toContain('Muscles couldn’t load.');
  });

  it('puts the failure and Retry in the spinner’s place when a read fails', async () => {
    fetchTrainingHours.mockResolvedValueOnce(null);
    await open();
    expect(spinner('Loading training time')).toBeNull();
    expect(shown()).toContain('Training time couldn’t load.');
  });
});

describe("Progress's charts, one bar at a time", () => {
  /** A chart's one accessible element, by what VoiceOver calls it. */
  const chart = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
  const gestureOf = (name: string) => gestures.get(chart(name).querySelector('section')!)!;
  const fills = (within: Element, token: string) => within.querySelectorAll(`[data-fill="${token}"]`).length;
  const step = (name: string, actionName: 'increment' | 'decrement') => act(() => { actions.get(chart(name))!({ nativeEvent: { actionName } }); });
  /** The middle of bar `index` of `count`, `gap` apart, across the 320 pt the views are laid out in. */
  const middle = (index: number, count: number, gap: number) => {
    const pitch = (LAYOUT_WIDTH + gap) / count;
    return index * pitch + (pitch - gap) / 2;
  };
  const weeks = () => {
    const today = new Date();
    const session = (daysAgo: number, minutes: number) => {
      const day = dates.subDays(today, daysAgo);
      return { date: dates.format(day, 'yyyy-MM-dd'), completed: true, created_at: new Date(day.getTime() - minutes * 60_000).toISOString(), completed_at: day.toISOString() };
    };
    return workoutSessions.buildWeeklyTrainingHours([session(0, 90), session(14, 60), session(21, 70)]);
  };

  it('reads the week under a finger in the header, in ink, while it holds and slides, and puts the summary back on letting go', async () => {
    const points = weeks();
    fetchTrainingHours.mockResolvedValue(points);
    await open();
    const hours = chart('Training time, last 8 weeks');
    const { pan } = gestureOf('Training time, last 8 weeks');
    expect(hours.textContent).toContain('Week to date');
    // Three weeks ago: 1 h 10 min.
    const third = points.findIndex((point) => point.totalMinutes === 70);
    await act(async () => { pan.handlers.start!({ x: middle(third, 8, 6) }); });
    expect(hours.textContent).toContain(`Week of ${points[third].label}1 h 10 min`);
    expect(hours.textContent).not.toContain('Week to date');
    // The week read is the one ink bar; this week goes to mark while it is read, as the five weeks at 0 h are.
    expect(fills(hours, 'ink')).toBe(1);
    expect(fills(hours, 'mark')).toBe(7);
    // Sliding on to a week without training says so, and its zero bar goes ink.
    await act(async () => { pan.handlers.update!({ x: middle(0, 8, 6) }); });
    expect(hours.textContent).toContain(`Week of ${points[0].label}No time logged`);
    expect(hours.querySelectorAll('[data-fill="ink"][data-height="2"]').length).toBe(1);
    expect(fills(hours, 'ink')).toBe(1);
    expect(hours.querySelectorAll('[data-edge]').length).toBe(0);
    // In a gap, the nearest bar; past the end, the last.
    await act(async () => { pan.handlers.update!({ x: LAYOUT_WIDTH + 40 }); });
    expect(hours.textContent).toContain(`Week of ${points[7].label}1 h 30 min`);
    await act(async () => { pan.handlers.end!({ x: 0 }); });
    expect(hours.textContent).toContain('Week to date1 h 30 min');
    expect(hours.querySelectorAll('[data-fill="ink"][data-height="2"]').length).toBe(0);
  });

  it('reads a day on a tap and lets go on a second tap of the same day', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    // Oct 29 to Nov 4: 2,400 on Monday, Nov 2.
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    appStore.setState({ macroTarget: { calories: 2600, protein: 190 } });
    await open();
    const calories = chart('Calories');
    const { tap } = gestureOf('Calories');
    expect(calories.textContent).toContain('Avg 2200 kcal');
    await act(async () => { tap.handlers.end!({ x: middle(4, 7, 8) }); });
    expect(calories.textContent).toContain('Mon, Nov 2\u00a0· 2400 kcal');
    expect(calories.textContent).not.toContain('Avg');
    expect(fills(calories, 'ink')).toBe(1);
    expect(calories.dataset.value).toBe('Monday, November 2, 2400 calories');
    // The other chart keeps its own summary.
    expect(chart('Protein').textContent).toContain('None logged');
    // A day with nothing logged says so.
    await act(async () => { tap.handlers.end!({ x: middle(0, 7, 8) }); });
    expect(calories.textContent).toContain('Thu, Oct 29\u00a0· Nothing logged');
    expect(calories.dataset.value).toBe('Thursday, October 29, nothing logged');
    await act(async () => { tap.handlers.end!({ x: middle(0, 7, 8) + 10 }); });
    expect(calories.textContent).toContain('Avg 2200 kcal');
    expect(calories.dataset.value).toBe('2200 calories, the daily average of the logged days, October 29 to November 4, target 2600');
  });

  it('lets VoiceOver swipe through the bars, the latest first, as Body weight reads its days', async () => {
    const points = weeks();
    fetchTrainingHours.mockResolvedValue(points);
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 3400 });
    appStore.setState({ macroTarget: { calories: 2600, protein: 190 } });
    await open();
    const name = 'Training time, last 8 weeks';
    expect(chart(name).dataset.role).toBe('adjustable');
    expect(chart(name).dataset.value).toBe('Week to date, 1 hour 30 minutes');
    await step(name, 'decrement');
    expect(chart(name).dataset.value).toBe(`Week of ${dates.format(dates.parseISO(points[7].weekStart), 'MMMM d')}, 1 hour 30 minutes`);
    await step(name, 'decrement');
    expect(chart(name).dataset.value).toBe(`Week of ${dates.format(dates.parseISO(points[6].weekStart), 'MMMM d')}, no time logged`);
    await step(name, 'increment');
    expect(chart(name).dataset.value).toBe(`Week of ${dates.format(dates.parseISO(points[7].weekStart), 'MMMM d')}, 1 hour 30 minutes`);
    expect(chart(name).dataset.actions).toContain('summary:Show summary');
    // Stepping past the latest week returns cleanly to the summary.
    await step(name, 'increment');
    expect(chart(name).dataset.value).toBe('Week to date, 1 hour 30 minutes');

    expect(chart('Calories').dataset.role).toBe('adjustable');
    await step('Calories', 'increment');
    expect(chart('Calories').dataset.value).toBe('Wednesday, November 4, 2000 calories');
    expect(chart('Calories').dataset.actions).toContain('summary:Show summary');
    await step('Calories', 'decrement');
    await step('Calories', 'decrement');
    // Past target where that warns.
    expect(chart('Calories').dataset.value).toBe('Monday, November 2, 3400 calories, over');
    // Custom action "Show summary" returns directly to the daily average.
    await act(async () => { actions.get(chart('Calories'))!({ nativeEvent: { actionName: 'summary' } }); });
    expect(chart('Calories').dataset.value).toContain('daily average of the logged days');
  });

  it('dates the training chart at its two ends only, and keys the ring on Nutrition alone', async () => {
    const points = weeks();
    fetchTrainingHours.mockResolvedValue(points);
    nutrition = weekBefore({ 1: 1342 });
    await open();
    const hours = chart('Training time, last 8 weeks');
    const dated = [...hours.querySelectorAll('span')].filter((span) => points.some((point) => point.label === span.textContent)).map((span) => span.textContent);
    expect(dated).toEqual([points[0].label, points[7].label]);
    // Weeks at 0 h are zero bars, which need no key; an unlogged day keeps its ring, keyed once.
    expect(hours.textContent).not.toContain('No entry');
    expect(shown().split('No entry').length - 1).toBe(1);
  });
});

describe('Progress pull-to-refresh without nutrition remount', () => {
  it('invokes nutrition refetch in place without unmounting NutritionSection or losing charts, and compiles under React Compiler', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    await open({ compile: true });
    expect(nutritionMounts).toBe(1);
    expect(shown()).toContain('Avg 2200 kcal');

    await refresh();
    expect(nutritionRefetch).toHaveBeenCalledTimes(1);
    // NutritionSection stayed mounted (no key-based unmount/flicker).
    expect(nutritionMounts).toBe(1);
    expect(shown()).toContain('Avg 2200 kcal');
    expect(host.querySelector('progress[aria-label="Loading nutrition"]')).toBeNull();
  });

  it('keeps nutrition charts visible with a quiet refresh note when a refresh fails', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 });
    nutritionError = "Couldn't load nutrition totals.";
    await open();
    expect(shown()).toContain('Avg 2200 kcal');
    expect(shown()).toContain('Couldn’t refresh. Pull down to try again.');
  });
});

describe('Progress Area 4 rollover, caching, deferred fetch, untrained tap & accessibility', () => {
  const stepOn = (selector: string, actionName: string) => act(async () => {
    actions.get(host.querySelector(selector)!)!({ nativeEvent: { actionName } });
  });

  it('defers the 8-week usual-week read on adaptive Progress, and runs it on All muscles', async () => {
    appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 4 }] });
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open({ adaptive: true });
    expect(readUsualWeek).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(host);
    page = 'app/(tabs)/today/muscles.tsx';
    await open();
    expect(readUsualWeek).toHaveBeenCalledTimes(1);
  });

  it('caches training hours and week muscles for instant drill-downs and clears them via reset exports', async () => {
    const start = dates.addHours(dates.startOfWeek(new Date(), { weekStartsOn: 1 }), 1);
    const points = workoutSessions.buildWeeklyTrainingHours([
      { completed: true, date: dates.format(start, 'yyyy-MM-dd'), created_at: start.toISOString(), completed_at: dates.addMinutes(start, 75).toISOString() },
    ]);
    fetchTrainingHours.mockResolvedValueOnce(points);
    appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 5 }] });
    calculateWeeklyVolume.mockImplementation(async () => {});
    const mods = await open({ adaptive: true, reuseCache: true });
    const trainingRow = [...host.querySelectorAll('button')].find((el) => el.textContent === 'Training time')!;
    expect(trainingRow.dataset.value).toBe('1 h 15 min this week');

    // Drill down to Training time while the second read is still pending: cached chart renders immediately without blank flash.
    act(() => root.unmount());
    root = createRoot(host);
    fetchTrainingHours.mockReturnValueOnce(new Promise(() => {}));
    page = 'app/(tabs)/today/training-time.tsx';
    await open({ reuseCache: true });
    expect(shown()).toContain('1 h 15 min');
    expect(host.querySelector('progress[aria-label="Loading training time"]')).toBeNull();

    // Reset exports clear cached state cleanly on sign-out.
    const resetHours = mods.trainingHours.resetTrainingHours as () => void;
    const resetMuscles = mods.weekMuscles.resetWeekMuscles as () => void;
    const resetRange = mods.charts.resetNutritionRange as () => void;
    act(() => {
      resetHours();
      resetMuscles();
      resetRange();
    });
    act(() => root.unmount());
    root = createRoot(host);
    fetchTrainingHours.mockReturnValueOnce(new Promise(() => {}));
    page = 'app/(tabs)/today/training-time.tsx';
    await open({ reuseCache: true });
    expect(host.querySelector('progress[aria-label="Loading training time"]')).not.toBeNull();
  });

  it('never describes last week’s training hours as "this week" after an offline Monday rollover, and reloads on day/workout changes', async () => {
    accountDay.setState({ dayKey: '2026-11-08' }); // Sunday of week 2026-11-02
    const nov2 = dates.parseISO('2026-11-02');
    const lastWeekPoints = workoutSessions.buildWeeklyTrainingHours(
      [{ completed: true, date: '2026-11-04', created_at: '2026-11-04T10:00:00.000Z', completed_at: '2026-11-04T11:30:00.000Z' }],
      dates.addDays(nov2, 6),
    );
    fetchTrainingHours.mockResolvedValueOnce(lastWeekPoints);
    await open({ adaptive: true });
    const trainingButton = () => [...host.querySelectorAll('button')].find((el) => el.textContent === 'Training time')!;
    expect(trainingButton().dataset.value).toBe('1 h 30 min this week');

    // Monday arrives while offline: refresh fails, so cached hours are now "last week", never "this week".
    fetchTrainingHours.mockResolvedValueOnce(null);
    await act(async () => { accountDay.setState({ dayKey: '2026-11-09' }); });
    expect(fetchTrainingHours).toHaveBeenCalledTimes(2);
    expect(trainingButton().dataset.value).toBe('1 h 30 min last week');
    expect(trainingButton().dataset.value).not.toContain('this week');

    // Workout changes also trigger a reload.
    fetchTrainingHours.mockResolvedValueOnce(lastWeekPoints);
    await act(async () => { workoutsRevision.getState().bump(); });
    expect(fetchTrainingHours).toHaveBeenCalledTimes(3);
  });

  it('never pairs last week’s muscle sets with the new week’s plan when Monday refresh fails', async () => {
    accountDay.setState({ dayKey: '2026-11-08' }); // Sunday of week 2026-11-02
    const oldVolume: MuscleVolume[] = [{ muscle_group: 'chest', weekly_sets: 8 }];
    appStore.setState({ weeklyVolume: oldVolume });
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open({ adaptive: true });
    expect(shown()).toContain('1 muscle trained');

    // Monday arrives (week 2026-11-09), and calculateWeeklyVolume fails leaving oldVolume untouched.
    await act(async () => { accountDay.setState({ dayKey: '2026-11-09' }); });
    expect(shown()).toContain('Muscles couldn’t load.');
    expect(shown()).not.toContain('1 muscle trained');

    // Once Monday's read lands with an empty week, Progress recovers cleanly.
    calculateWeeklyVolume.mockImplementation(async () => { appStore.setState({ weeklyVolume: [] }); });
    const retry = [...host.querySelectorAll('button')].find((el) => el.textContent === 'Retry')!;
    await act(async () => { retry.click(); });
    expect(shown()).toContain('Nothing trained yet this week');
  });

  it('keeps WeekOrbs heading and labels aligned with displayed orbs after midnight rollover', async () => {
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 }, '2026-11-05');
    nutritionFirstKey = '2026-10-29';
    nutritionLastKey = '2026-11-04';
    await open({ adaptive: true });
    expect(shown()).toContain('Nutrition Oct 29–Nov 4');

    // Midnight rolls over to Nov 6, while useWeeklyNutrition still holds Oct 29–Nov 4 (in flight or offline).
    await act(async () => { accountDay.setState({ dayKey: '2026-11-06' }); });
    // Heading MUST stay Oct 29–Nov 4 to match the 7 displayed orbs, never Oct 30–Nov 5!
    expect(shown()).toContain('Nutrition Oct 29–Nov 4');
    expect(shown()).not.toContain('Oct 30–Nov 5');
  });

  it('allows tapping an untrained muscle (calves) on GlassBody, shows calm copy, and announces it to VoiceOver', async () => {
    appStore.setState({ weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 3 }] });
    calculateWeeklyVolume.mockImplementation(async () => {});
    await open({ adaptive: true });
    expect(lastBodyPress).not.toBeNull();

    // Tap right on the back figure's calves (front/back layout at 420x387).
    const half = anatomy.FIGURE.right - 50 + anatomy.GLASS_FIGURE.margin;
    const scale = Math.min(420 / bodyGlass.BODY_BOX.width, 387 / bodyGlass.BODY_BOX.height);
    const calvesX = 420 / 2 + (half + anatomy.GLASS_FIGURE.gap / 2 + 12) * scale;
    const calvesY = 387 / 2 + (165 - (anatomy.FIGURE.top + anatomy.FIGURE.bottom) / 2) * scale;
    expect(bodyGlass.bodyMuscleAt(calvesX, calvesY, 420, 387)).toBe('calves');

    await act(async () => { lastBodyPress!({ nativeEvent: { locationX: calvesX, locationY: calvesY } }); });
    expect(body!.chosen).toBe(anatomy.BODY_MUSCLES.indexOf('calves'));
    expect(shown()).toContain('Calves');
    expect(shown()).toContain('Nothing this week');
    expect(host.querySelector('[aria-label="Muscle figure"]')?.getAttribute('data-value')).toBe('Calves, nothing this week');
    expect(announced).toHaveBeenCalledWith('Calves, nothing this week');

    // Tapping calves again clears back to the week summary.
    await act(async () => { lastBodyPress!({ nativeEvent: { locationX: calvesX, locationY: calvesY } }); });
    expect(body!.chosen).toBe(-1);
    expect(shown()).toContain('1 muscle trained');
  });

  it('shows loading indicator, empty state, and non-interactive rows on All muscles', async () => {
    // Loading state when volume has not landed yet.
    calculateWeeklyVolume.mockReturnValueOnce(new Promise(() => {}));
    page = 'app/(tabs)/today/muscles.tsx';
    await open();
    expect(host.querySelector('progress[aria-label="Loading muscles"]')).not.toBeNull();

    // Calm empty state when loaded with no rows.
    act(() => root.unmount());
    root = createRoot(host);
    calculateWeeklyVolume.mockImplementation(async () => { appStore.setState({ weeklyVolume: [] }); });
    page = 'app/(tabs)/today/muscles.tsx';
    await open();
    expect(shown()).toContain('Nothing trained yet this week');

    // Flexible mode with no usual-week details: MuscleRow is plain readable content (no button role, no tap haptic).
    act(() => root.unmount());
    root = createRoot(host);
    appStore.setState({ workoutMode: 'flexible', activeSplit: null, weeklyVolume: [{ muscle_group: 'chest', weekly_sets: 4 }] });
    calculateWeeklyVolume.mockImplementation(async () => {});
    readUsualWeek.mockResolvedValue(null);
    page = 'app/(tabs)/today/muscles.tsx';
    await open();
    const chestRow = host.querySelector<HTMLElement>('[aria-label="Chest, 4 sets"]')!;
    expect(chestRow).not.toBeNull();
    expect(chestRow.dataset.role).toBeUndefined();
    expect(chestRow.dataset.press).toBeUndefined();
    await act(async () => { chestRow.click(); });
    expect(hapticSelect).not.toHaveBeenCalled();
  });

  it('guards WeekOrbs adjustable role when loading or empty, and supports Show summary exit when populated', async () => {
    // Loading: no adjustable role or actions.
    nutritionLoading = true;
    await open({ adaptive: true });
    const loadingOrbs = host.querySelector<HTMLElement>('[aria-label="Calories by day"]')!;
    expect(loadingOrbs.dataset.role).toBeUndefined();
    expect(loadingOrbs.dataset.actions).toBeUndefined();

    // Empty (nothing logged): no adjustable role or actions.
    act(() => root.unmount());
    root = createRoot(host);
    nutritionLoading = false;
    nutrition = [];
    await open({ adaptive: true });
    const emptyOrbs = host.querySelector<HTMLElement>('[aria-label="Calories by day"]')!;
    expect(emptyOrbs.dataset.role).toBeUndefined();
    expect(emptyOrbs.dataset.actions).toBeUndefined();

    // Populated: adjustable with Show summary custom action + step past latest clears selection.
    act(() => root.unmount());
    root = createRoot(host);
    accountDay.setState({ dayKey: '2026-11-05' });
    nutrition = weekBefore({ 1: 2000, 3: 2400 }, '2026-11-05').map((d) => ({ ...d, protein: d.calories ? 150 : 0 }));
    await open({ adaptive: true });
    const activeOrbs = () => host.querySelector<HTMLElement>('[aria-label="Calories by day"]')!;
    expect(activeOrbs().dataset.role).toBe('adjustable');
    expect(activeOrbs().dataset.actions).not.toContain('summary:');

    await stepOn('[aria-label="Calories by day"]', 'increment');
    expect(orbs!.chosen).toBe(6);
    expect(activeOrbs().dataset.actions).toContain('summary:Show summary');

    // Step past latest returns to summary.
    await stepOn('[aria-label="Calories by day"]', 'increment');
    expect(orbs!.chosen).toBe(-1);

    // Custom action "Show summary" returns from any selected day.
    await stepOn('[aria-label="Calories by day"]', 'decrement');
    await stepOn('[aria-label="Calories by day"]', 'decrement');
    expect(orbs!.chosen).toBe(5);
    await stepOn('[aria-label="Calories by day"]', 'summary');
    expect(orbs!.chosen).toBe(-1);
  });
});
