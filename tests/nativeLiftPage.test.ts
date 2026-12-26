// @vitest-environment happy-dom
// One lift's page (native/src/app/(tabs)/train/exercise.tsx and
// components/LiftHero.tsx): the words over the glass and what it is told to
// draw, reading a session by finger and by VoiceOver, and taking the lift out
// of one workout without touching the rest of it. Compiled as shipped.
import { format, addDays, parseISO } from 'date-fns';
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import { buildMovementHistory, type MovementHistory, type MovementSetRow } from '@/lib/movementHistory';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import * as movementGlass from '../native/src/lib/movementGlass';
import * as movementLines from '../native/src/lib/movementLines';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

type Props = Record<string, unknown> & { children?: ReactNode };
type Button = { text: string; style?: string; onPress?: () => void };
const TODAY = '2026-12-23';
const WIDTH = 400;
const NAME = 'Incline Dumbbell Bench Press';

const rows = (...list: Array<[day: string, weight: number, reps: number]>): MovementSetRow[] => list.map(([day, weight, reps], index) => ({
  id: `s${index}`, workout_id: `w${index}`, exercise_id: 'incline', set_number: 1, weight, reps, completed: true,
  workout: { date: day, created_at: `${day}T18:00:00`, completed: true },
}));
const history = (...list: Parameters<typeof rows>) => buildMovementHistory(rows(...list), { now: new Date(2026, 11, 23, 20) });
/** The barbell bench logged under incline on August 3 is the peak. */
const lifted = () => history(['2026-07-20', 60, 6], ['2026-08-03', 135, 6], ['2026-11-30', 65, 6], [TODAY, 70, 6]);

const router = { push: vi.fn() };
const alert = vi.fn();
const announce = vi.fn();
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
const inspectWorkoutMovementRemoval = vi.fn<(workoutId: string, exerciseId: string) => Promise<{ otherMovementCount: number } | null>>();
const removePastMovement = vi.fn<(workoutId: string, exerciseId: string) => Promise<boolean>>();
const showWorkoutInHistory = vi.fn();
const refresh = vi.fn(async () => {});
let read: { history: MovementHistory | null; loading: boolean; failed: boolean };
let large = false;
let home: '/train' | '/you' = '/train';
let withGlass = true;
let glass: Props | null = null;
let gesture: { select: (x: number) => void; tap: (x: number) => void; clear: () => void };
let Page: () => ReactNode;
let root: Root;
let host: HTMLDivElement;

const Box = ({ children, accessible, accessibilityLabel, accessibilityRole, accessibilityValue, accessibilityActions, onAccessibilityAction, accessibilityElementsHidden }: Props) =>
  createElement('div', {
    'data-hero': accessible ? 'true' : undefined,
    'aria-label': accessibilityLabel as string | undefined,
    'aria-hidden': accessibilityElementsHidden ? 'true' : undefined,
    role: accessibilityRole as string | undefined,
    'aria-valuetext': (accessibilityValue as { text: string } | undefined)?.text,
    'data-actions': (accessibilityActions as Array<{ name: string }> | undefined)?.map(({ name }) => name).join(','),
    // A test acts as VoiceOver does, by the action's name.
    onClick: onAccessibilityAction
      ? (event: { target: EventTarget }) => (onAccessibilityAction as (event: unknown) => void)({ nativeEvent: { actionName: (event.target as HTMLElement).dataset.act } })
      : undefined,
  }, children);
const Text = ({ children }: Props) => createElement('span', null, children);
const Empty = () => null;
const animation = { duration: () => animation, reduceMotion: () => undefined };
const reanimated = {
  default: { View: Box }, FadeIn: animation, ReduceMotion: { Never: 'never' }, useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ get: () => value, set: () => undefined }),
};

function loadPage() {
  const accessibility = { ...silentAccessibility, announce, useLargeText: () => large };
  const actions = loadNativeModule('lib/historyActions.ts', {
    'expo-router': { router },
    'react-native': { Alert: { alert } },
    '@/lib/accountScope': { captureAccountScope },
    '@/stores/appStore': { useAppStore: () => null },
    '~/platform/previewFlag': { isPreviewActive: () => false },
    '@/lib/activitySessions': {}, '@/lib/historyMonth': {}, '~/components/HoldMenu': {},
    './accessibility': accessibility,
    './haptics': { haptics },
    './history': { inspectWorkoutMovementRemoval, removePastMovement },
    './historyDay': {},
  });
  const mark = { BestMark: () => createElement('i', { 'data-best': 'true' }) };
  const page = { Headline: ({ children }: Props) => createElement('h1', null, children), pageInset: {}, pageTop: 62 };
  const blanc = { restingFigure: {}, space: {}, useBlanc: () => ({}), useBlancTheme: () => ({ c: {}, dark: true, contrast: false }) };
  const hero = loadNativeModule('components/LiftHero.tsx', {
    'expo-router': { useIsFocused: () => true },
    'react-native': { View: Box, useWindowDimensions: () => ({ width: WIDTH, fontScale: 1 }) },
    'react-native-gesture-handler': { GestureDetector: Box },
    'react-native-reanimated': reanimated,
    '~/lib/accessibility': accessibility,
    '~/lib/gestures': { chartGesture: (select: (x: number) => void, tap: (x: number) => void, clear: () => void) => { gesture = { select, tap, clear }; return gesture; } },
    '~/lib/haptics': { haptics },
    '~/lib/movementGlass': movementGlass,
    '~/lib/movementLines': movementLines,
    '~/theme/blanc': blanc,
    '../../modules/hyper-glass-field': { HyperTrendView: withGlass ? (props: Props) => { glass = props; return null; } : null },
    './BestMark': mark,
    './BlancText': { BlancText: Text },
    './DailyPage': page,
    './Label': { Label: Box },
    './RollingText': { RollingText: ({ children }: Props) => createElement('b', null, children) },
    './TrendChart': { TrendChart: ({ name, summary }: Props) => createElement('div', { 'data-chart': name as string }, summary as string) },
  }, { compile: true });
  return loadNativeModule<{ default: () => ReactNode }>('app/(tabs)/train/exercise.tsx', {
    'date-fns': dates,
    'expo-router': { router, Stack: { Screen: Empty }, useIsFocused: () => true, useLocalSearchParams: () => ({ id: 'incline', name: NAME }) },
    'react-native': { ActivityIndicator: ({ accessibilityLabel }: Props) => createElement('div', { 'aria-label': accessibilityLabel }), RefreshControl: Empty, View: Box },
    'react-native-reanimated': reanimated,
    '~/components/BestMark': mark,
    '~/components/BlancText': { BlancText: Text },
    '~/components/Capsule': { Capsule: ({ title, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, title as string) },
    '~/components/DailyPage': page,
    '~/components/Label': { Label: Box },
    '~/components/LiftHero': hero,
    '~/components/Row': {
      Hairline: Empty,
      Row: ({ title, detail, value, detailMark, accessibilityLabel, disabled, onPress, menu }: Props) =>
        createElement('div', {
          'data-row': title as string, 'data-detail': detail as string, 'data-value': value as string, 'aria-label': accessibilityLabel as string,
          'data-disabled': disabled ? 'true' : undefined,
          'data-menu': (menu as Array<{ title: string }> | undefined)?.map((item) => item.title).join(','),
          onClick: onPress as () => void,
          onContextMenu: () => (menu as Array<{ run: () => void }>)[1].run(),
        }, detailMark as ReactNode),
    },
    '~/components/Section': { Section: ({ title, children }: Props) => createElement('section', { 'data-title': title as string }, children) },
    '~/components/SwipeRow': {
      SwipeRow: ({ name, actions: swipe, children }: Props) => createElement('div', null, children,
        ...(swipe as Array<{ label: string; destructive?: boolean; onPress: () => void }>).map(({ label, destructive, onPress }) =>
          createElement('button', { key: label, 'aria-label': `${label} ${name as string}`, 'data-destructive': String(destructive), onClick: onPress }))),
    },
    '~/components/TabScroll': { TabScroll: Box },
    '~/lib/accessibility': accessibility,
    '~/lib/accountData': { useCurrentDayKey: () => TODAY },
    '~/lib/history': { showWorkoutInHistory },
    '~/lib/historyActions': actions,
    '~/lib/historyRoutes': { useHistoryBase: () => home },
    '~/lib/historyMotion': { step: () => 1 },
    '~/lib/motion': { rowEnter: {}, rowExit: {}, rowLayout: {} },
    '~/lib/movementLines': movementLines,
    '~/lib/records': { useMovementHistory: () => ({ ...read, refreshing: false, refresh }) },
    '~/theme/blanc': blanc,
  }, { compile: true }).default;
}

async function open(given: MovementHistory | null, state: Partial<typeof read> = {}) {
  read = { history: given, loading: false, failed: false, ...state };
  Page = loadPage();
  await act(async () => { root.render(createElement(Page)); });
}
const section = (title: string) => host.querySelector<HTMLElement>(`section[data-title="${title}"]`);
const list = (title: string) => [...(section(title)?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
const hero = () => host.querySelector<HTMLElement>('[data-hero]')!;
const words = () => [...hero().querySelectorAll('b, span')].map((word) => word.textContent);
const finger = (move: (from: typeof gesture) => void) => act(async () => move(gesture));
const swipeRemove = (when: string) => act(async () => host.querySelector<HTMLElement>(`[aria-label="Remove ${when}"]`)!.click());
const voice = (action: string) => act(async () => {
  const act = document.createElement('i');
  act.dataset.act = action;
  hero().appendChild(act);
  act.click();
  act.remove();
});
const question = () => {
  const [title, message, buttons] = alert.mock.calls.at(-1) as [string, string, Button[]];
  return { title, message, buttons, press: (text: string) => act(async () => buttons.find((button) => button.text === text)!.onPress!()) };
};

beforeEach(() => {
  vi.clearAllMocks();
  inspectWorkoutMovementRemoval.mockResolvedValue({ otherMovementCount: 4 });
  removePastMovement.mockResolvedValue(true);
  large = false;
  home = '/train';
  withGlass = true;
  glass = null;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('the glass', () => {
  it('leads with the latest session and how far it has come, copper under the best', async () => {
    await open(lifted());
    expect(host.querySelector('h1')!.textContent).toBe(NAME);
    expect(words()).toEqual(['84', 'lb', 'Est. max · 70 lb × 6 · Today', '+12 lb since Jul 20']);
    const { positions } = movementGlass.movementGlass(lifted());
    expect(glass).toMatchObject({ lit: true, peak: positions[1], selected: -1, active: true, light: false });
  });

  it('reads the session under a finger, ticks once for each, and lets go', async () => {
    await open(lifted());
    const { positions } = movementGlass.movementGlass(lifted());
    const at = (index: number) => positions[index] * movementGlass.TREND_ENDS * WIDTH;
    await finger((hold) => hold.select(at(0)));
    expect(words()).toEqual(['72', 'lb', 'Est. max · 60 lb × 6 · Mon, Jul 20', '+12 lb since then']);
    expect(glass!.selected).toBe(positions[0]);
    await finger((hold) => hold.select(at(0) + 2));
    expect(haptics.select).toHaveBeenCalledTimes(1);
    await finger((hold) => hold.select(at(1)));
    expect(haptics.select).toHaveBeenCalledTimes(2);
    expect(words().at(-1)).toBe('All-time best');
    expect(hero().querySelector('[data-best]')).not.toBeNull();
    await finger((hold) => hold.clear());
    expect(words()[0]).toBe('84');
    expect(glass!.selected).toBe(-1);
  });

  it('keeps a tapped session until it is tapped again', async () => {
    await open(lifted());
    const x = movementGlass.movementGlass(lifted()).positions[2] * movementGlass.TREND_ENDS * WIDTH;
    await finger((hold) => hold.tap(x));
    expect(words()[2]).toContain('Mon, Nov 30');
    await finger((hold) => hold.tap(x));
    expect(words()[2]).toContain('Today');
  });

  it('steps through the sessions with VoiceOver, and back to the summary', async () => {
    await open(lifted());
    expect(hero().getAttribute('role')).toBe('adjustable');
    expect(hero().getAttribute('aria-label')).toBe('Estimated max by session, 4 sessions');
    expect(hero().getAttribute('aria-valuetext')).toBe('84 pounds, estimated max, 70 pounds × 6, Today, +12 pounds since Jul 20');
    expect(hero().dataset.actions).toBe('increment,decrement');
    await voice('increment');
    await voice('decrement');
    expect(hero().getAttribute('aria-valuetext')).toContain('Mon, Nov 30');
    expect(hero().dataset.actions).toBe('increment,decrement,summary');
    await voice('summary');
    expect(hero().getAttribute('aria-valuetext')).toContain('Today');
  });

  it('lies level with a single session, with nothing to step through or repeat', async () => {
    await open(history([TODAY, 70, 6]));
    expect(words()).toEqual(['84', 'lb', 'Est. max · 70 lb × 6 · Today']);
    expect(hero().getAttribute('role')).toBeNull();
    expect(hero().dataset.actions).toBeUndefined();
    expect(glass).toMatchObject({ line: [0.5], lit: true, peak: -1, selected: -1 });
    await finger((hold) => hold.tap(100));
    expect(glass!.selected).toBe(-1);
    expect(section('Records')).toBeNull();
    expect(list('Sessions')).toHaveLength(1);
  });

  it('counts reps for bodyweight work', async () => {
    await open(history(['2026-12-16', 0, 12], [TODAY, 0, 14]));
    expect(words()).toEqual(['14', 'reps', 'Most reps · Today', 'New best · +2 reps since Dec 16']);
  });

  it('is left out for holds and misses, which are still listed', async () => {
    await open(history(['2026-12-16', 0, 0], [TODAY, 0, 0]));
    expect(glass).toBeNull();
    expect(list('Sessions')).toHaveLength(2);
  });

  it('lies cold before the first session', async () => {
    await open(history());
    expect(glass).toMatchObject({ line: [0.5], lit: false });
    expect(host.textContent).toContain('No sessions yet');
  });

  it('is a line in a build without it', async () => {
    withGlass = false;
    await open(lifted());
    expect(host.querySelector('[data-chart="Estimated max by session"]')!.textContent).toBe('+12 lb since Jul 20');
    expect(words()).toEqual(['84', 'lb', 'Est. max · 70 lb × 6 · Today']);
  });

  it('takes a line for each part at the accessibility text sizes', async () => {
    large = true;
    await open(lifted());
    expect(words()).toEqual(['84', 'lb', 'Est. max', '70 lb × 6', 'Today', '+12 lb since Jul 20']);
  });
});

describe('records and sessions', () => {
  it('mark the best in copper, once in each', async () => {
    await open(lifted());
    expect(list('Records').map((record) => record.dataset.row)).toEqual(['Est. max']);
    expect(list('Records')[0].querySelector('[data-best]')).not.toBeNull();
    expect(list('Sessions').map((session) => [session.dataset.row, Boolean(session.querySelector('[data-best]'))])).toEqual([
      ['Today', false], ['Mon, Nov 30', false], ['Mon, Aug 3', true], ['Mon, Jul 20', false],
    ]);
    expect(list('Sessions')[2].getAttribute('aria-label')).toBe('Mon, Aug 3, all-time best, 135 × 6');
  });

  it("open a session's workout in the tab the page is in", async () => {
    home = '/you';
    await open(lifted());
    await act(async () => list('Sessions')[2].click());
    expect(showWorkoutInHistory).toHaveBeenCalledWith('w1', parseISO('2026-08-03'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/you/past', params: { id: 'w1' } });
  });

  it('list the recent ones first and the rest when asked', async () => {
    await open(history(...Array.from({ length: 20 }, (_, index): [string, number, number] => [format(addDays(new Date(2026, 6, 1), index * 7), 'yyyy-MM-dd'), 60, 6])));
    expect(list('Sessions')).toHaveLength(13);
    const more = list('Sessions').at(-1)!;
    expect(more.dataset.row).toBe('Show all 20 sessions');
    await act(async () => more.click());
    expect(list('Sessions')).toHaveLength(20);
  });

  it('try again when they could not be read, and stay when a refresh fails', async () => {
    await open(null, { failed: true });
    expect(host.textContent).toContain('History couldn’t load.');
    await act(async () => host.querySelector('button')!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await open(lifted(), { failed: true });
    expect(host.textContent).toContain('Couldn’t refresh this history.');
    expect(list('Sessions')).toHaveLength(4);
  });
});

describe('taking the lift out of one workout', () => {
  it('asks from a swipe, saying the rest of that workout stays, and removes only this lift', async () => {
    await open(lifted());
    expect(host.querySelector<HTMLElement>('[aria-label="Remove Mon, Aug 3"]')!.dataset.destructive).toBe('true');
    await swipeRemove('Mon, Aug 3');
    expect(inspectWorkoutMovementRemoval).toHaveBeenCalledWith('w1', 'incline');
    const asked = question();
    expect(asked.title).toBe(`Remove ${NAME}?`);
    expect(asked.message).toBe(`Only ${NAME} is removed from Mon, Aug 3. The rest of that workout stays.`);
    expect(asked.buttons.map(({ text, style }) => [text, style])).toEqual([['Cancel', 'cancel'], ['Remove', 'destructive']]);
    expect(removePastMovement).not.toHaveBeenCalled();
    await asked.press('Remove');
    expect(removePastMovement).toHaveBeenCalledTimes(1);
    expect(removePastMovement).toHaveBeenCalledWith('w1', 'incline');
    expect(haptics.success).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(`${NAME} removed from Mon, Aug 3`);
  });

  it('says when it is the only lift there, and when that is not known', async () => {
    await open(lifted());
    inspectWorkoutMovementRemoval.mockResolvedValueOnce({ otherMovementCount: 0 });
    await swipeRemove('Today');
    expect(question().message).toBe('It’s the only movement in today’s workout. Removing it leaves that workout empty.');
    inspectWorkoutMovementRemoval.mockResolvedValueOnce(null);
    await swipeRemove('Mon, Aug 3');
    expect(question().message).toBe('Its sets are removed from Mon, Aug 3’s workout.');
  });

  it('asks without knowing when the lookup hangs, and only once however often it is asked', async () => {
    vi.useFakeTimers();
    await open(lifted());
    inspectWorkoutMovementRemoval.mockReturnValue(new Promise(() => {}));
    await swipeRemove('Mon, Aug 3');
    await swipeRemove('Mon, Aug 3');
    expect(alert).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(question().message).toBe('Its sets are removed from Mon, Aug 3’s workout.');
  });

  it('changes nothing when cancelled', async () => {
    await open(lifted());
    await swipeRemove('Mon, Aug 3');
    await question().press('Cancel');
    expect(removePastMovement).not.toHaveBeenCalled();
    expect(list('Sessions')).toHaveLength(4);
    expect(host.querySelector('[data-disabled]')).toBeNull();
  });

  it('dims the row while it goes, and gives it back with a reason when it did not', async () => {
    let settle!: (removed: boolean) => void;
    removePastMovement.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    await open(lifted());
    await swipeRemove('Mon, Aug 3');
    await question().press('Remove');
    expect(list('Sessions').map((session) => session.dataset.disabled)).toEqual([undefined, undefined, 'true', undefined]);
    expect(host.querySelector('[aria-label="Remove Mon, Aug 3"]')).toBeNull();
    await act(async () => settle(false));
    expect(host.querySelector('[data-disabled]')).toBeNull();
    expect(host.querySelector('[aria-label="Remove Mon, Aug 3"]')).not.toBeNull();
    expect(haptics.error).toHaveBeenCalledTimes(1);
    expect(haptics.success).not.toHaveBeenCalled();
    expect(question()).toMatchObject({ title: 'Not removed', message: 'Check your connection and try again.' });
  });

  it('drops a stale removal prompt if the account switches or the page unmounts during lookup', async () => {
    let settleAccount!: (value: { otherMovementCount: number } | null) => void;
    inspectWorkoutMovementRemoval.mockReturnValueOnce(new Promise((resolve) => { settleAccount = resolve; }));
    await open(lifted());
    await swipeRemove('Mon, Aug 3');
    invalidateAccountScope();
    await act(async () => settleAccount({ otherMovementCount: 2 }));
    expect(alert).not.toHaveBeenCalled();

    let settleUnmount!: (value: { otherMovementCount: number } | null) => void;
    inspectWorkoutMovementRemoval.mockReturnValueOnce(new Promise((resolve) => { settleUnmount = resolve; }));
    await swipeRemove('Today');
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => settleUnmount({ otherMovementCount: 2 }));
    expect(alert).not.toHaveBeenCalled();
  });

  it('is the same from the held menu', async () => {
    await open(lifted());
    const session = list('Sessions')[2];
    expect(session.dataset.menu).toBe('Open workout,Remove from workout');
    await act(async () => session.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
    expect(question().message).toContain('The rest of that workout stays.');
  });

  it("lets go of a reading when the session being read leaves", async () => {
    await open(lifted());
    await finger((hold) => hold.tap(movementGlass.movementGlass(lifted()).positions[1] * movementGlass.TREND_ENDS * WIDTH));
    expect(words()[0]).toBe('162');
    const without = lifted();
    read = { ...read, history: { ...without, trend: without.trend.filter(({ workoutId }) => workoutId !== 'w1'), sessions: without.sessions.filter(({ workoutId }) => workoutId !== 'w1') } };
    // The page is drawn again with what is left, as the read behind it does.
    await act(async () => { root.render(createElement(Page as (props: { again?: boolean }) => ReactNode, { again: true })); });
    expect(list('Sessions')).toHaveLength(3);
    expect(words()[0]).toBe('84');
    expect(glass!.selected).toBe(-1);
  });
});
