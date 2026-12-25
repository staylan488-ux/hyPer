// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, useEffect, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import * as activitySessions from '@/lib/activitySessions';
import * as historyMonth from '@/lib/historyMonth';
import * as workoutSessions from '@/lib/workoutSessions';
import type { WorkoutSet } from '@/types';

import * as format from '../native/src/lib/format';
import * as historyDay from '../native/src/lib/historyDay';
import * as historyShelves from '../native/src/lib/historyShelves';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as keptMonths from '../native/src/lib/keptMonths';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// History as the app opens it (native/src/components/HistoryShelves.tsx and
// HistoryClose.tsx): a tap lifts a day's piece up close, where it is named and
// can be opened, held, stepped past and put back. The glass and the motion are
// native; the rest of the page's behaviour is here, compiled as the app ships it.

type Props = Record<string, unknown> & { children?: ReactNode };
type Item = { type: string; label: string; onPress?: () => void; menu?: { items: Array<{ label: string; onPress: () => void }> } };
type Options = { headerBackVisible: boolean; gestureEnabled: boolean; unstable_headerLeftItems?: () => Item[]; unstable_headerRightItems: () => Item[] };
type Menu = Array<{ title: string; run?: () => void; children?: Menu }>;

/** A view, with what it would say, whether it is hidden and what a tap or a hold on it does. */
const Box = ({ children, accessibilityLabel, accessibilityElementsHidden, accessibilityValue, accessibilityActions, pointerEvents, importantForAccessibility, onPress, disabled }: Props) =>
  createElement('div', {
    'aria-label': accessibilityLabel as string | undefined,
    'aria-valuetext': (accessibilityValue as { text?: string } | undefined)?.text,
    'aria-hidden': accessibilityElementsHidden ? 'true' : undefined,
    'data-actions': (accessibilityActions as Array<{ label: string }> | undefined)?.map((item) => item.label).join(','),
    'data-touch': pointerEvents as string | undefined,
    'data-important': importantForAccessibility as string | undefined,
    'data-disabled': disabled ? 'true' : undefined,
    onClick: disabled ? undefined : (onPress as (() => void) | undefined),
  }, children);
const Text = ({ children }: Props) => createElement('span', null, children);
const Button = ({ title, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, title as string);
const Empty = () => null;

let options: Options;
let glass: Props;
let menus: Array<{ enabled: boolean; actions: Menu; press: (x: number, y: number) => void }>;

const HoldTap = ({ actions, enabled = true, onPress, children }: Props) => {
  menus.push({ enabled: enabled as boolean, actions: actions as Menu, press: onPress as () => void });
  return createElement('div', { 'data-hold': (actions as Menu).map((action) => action.title).join(','), 'data-enabled': String(enabled), onClick: () => (onPress as (x: number, y: number) => void)(0, 0) }, children);
};

// A value both threads share, and springs that arrive at once.
const useSharedValue = <T,>(initial: T) => {
  const [value] = useState(() => {
    let now = initial;
    const watching = new Set<() => void>();
    return { get: () => now, set: (next: T) => { now = next; watching.forEach((tell) => tell()); }, watch: (tell: () => void) => { watching.add(tell); return () => watching.delete(tell); } };
  });
  return value;
};
let delayed: Array<(finished: boolean) => void> | null;
const arrive = (value: number, _config?: unknown, done?: (finished: boolean) => void) => {
  if (done && delayed) delayed.push(done);
  else if (done) queueMicrotask(() => act(() => done(true)));
  return value;
};
// Every setting of a gesture gives the gesture back.
const pan: unknown = new Proxy({}, { get: () => () => pan });
const reanimated = {
  default: { View: Box, createAnimatedComponent: (component: unknown) => component },
  FadeIn: { duration: () => undefined, delay: () => ({ duration: () => undefined }) },
  ReduceMotion: { Never: 'never' },
  useAnimatedProps: () => ({}),
  useAnimatedReaction: () => undefined,
  useAnimatedStyle: () => ({}),
  useSharedValue,
  cancelAnimation: vi.fn(),
  withSpring: arrive,
  withTiming: arrive,
};

const day = '2026-11-12';
const clock = create(() => ({ today: day }));
const followToday = vi.fn(() => false);
const useNow = vi.fn(() => new Date(`${day}T20:00:00`).getTime());
const alert = vi.fn();
const history = loadNativeModule<{ historyActivityName: unknown; useHistoryStore: UseBoundStore<StoreApi<State>>; confirmDeleteActivity: (entry: State) => void }>('lib/history.ts', {
  'date-fns': dates, 'react-native': { Alert: { alert } }, zustand: { create },
  './keptMonths': keptMonths, '@/lib/accountScope': {}, '@/lib/activitySessions': activitySessions, '@/lib/historyMonth': historyMonth,
  '@/lib/movementHistory': {}, '@/lib/supabase': {}, '@/lib/whoopStatus': {}, '@/lib/workoutEdit': {},
  '@/lib/workoutNotes': {}, '@/stores/appStore': {}, './accountData': {}, './haptics': {},
});
const set = (id: string, exercise: string, completed = true) =>
  ({ id, exercise_id: exercise, set_number: 1, weight: 185, reps: 6, completed, completed_at: completed ? `${day}T18:20:00` : null, exercise: { id: exercise, name: 'Bench Press' } }) as unknown as WorkoutSet;
const workout = (id: string, date: string, name: string, sets = [set(`${id}-1`, 'bench'), set(`${id}-2`, 'bench')], completed = true) => ({
  id, date, created_at: `${date}T18:00:00`, started_at: `${date}T18:00:00`, completed_at: completed ? `${date}T19:06:00` : null, completed, notes: null, sets, split_day: { day_name: name },
});
const run = (id: string, date: string, title: string) => ({ id, title, started_at: `${date}T07:00:00`, duration_seconds: 1800, segments: [], kind: 'cardio' });

type State = Record<string, unknown>;
let store: UseBoundStore<StoreApi<State>>;
let session: State | null;
let root: Root;
let host: HTMLDivElement;
const router = { push: vi.fn(), dismissTo: vi.fn() };
const openTrain = vi.fn();
// The tab History is open in, and the lifts it lists instead of the days.
let home: '/train' | '/you';
const lifts = { lifts: [], loaded: true, loading: false, failed: false, refreshing: false, refresh: vi.fn(async () => {}) };
const useLiftsSummary = vi.fn<(on: boolean) => typeof lifts>(() => lifts);
let refreshControl: { onRefresh: () => void };
const loadHistoryMonth = vi.fn(async () => {});
const loadHistoryBests = vi.fn(async () => {});
const prepareHistoryNeighbours = vi.fn();
// Another month is empty until it has been read.
const selectHistoryDay = vi.fn((date: Date) => {
  const another = !dates.isSameMonth(date, store.getState().month as Date);
  store.setState({ day: dates.format(date, 'yyyy-MM-dd'), ...(another ? { month: dates.startOfMonth(date), loaded: false, loading: true, workouts: [], activities: [] } : {}) });
});
const read = (state: State) => act(async () => { store.setState({ loaded: !state.failed, loading: false, ...state }); });
const lookAtHistoryDay = vi.fn((key: string) => store.setState({ day: key }));
const remove = vi.fn();

async function open(state: State = {}, tab: 'days' | 'lifts' = 'days') {
  store = create<State>(() => ({
    month: new Date('2026-11-01T00:00:00'), day, loaded: !state.loading && !state.failed, loading: false, failed: false, bests: {}, joined: {},
    workouts: [workout('w3', '2026-11-03', 'Lower A'), workout('w9', '2026-11-09', 'Upper A')],
    activities: [run('r9', '2026-11-09', 'Morning run')],
    ...state,
  }));
  const haptics = { tap: vi.fn(), select: vi.fn(), land: vi.fn(), success: vi.fn(), error: vi.fn() };
  const worklets = { scheduleOnRN: (call: (...args: unknown[]) => void, ...args: unknown[]) => call(...args) };
  const motion = loadNativeModule('lib/historyMotion.ts', { 'react-native-reanimated': reanimated });
  const gesture = { Gesture: { Pan: () => pan }, GestureDetector: Box };
  const MonthCalendar = { MonthArrow: ({ label, onPress, disabled }: Props) => createElement(Box, { accessibilityLabel: label, onPress, disabled }), WEEKDAYS: ['M', 'T', 'W', 'T', 'F', 'S', 'S'] };
  const common = {
    'date-fns': dates,
    'react-native-gesture-handler': gesture,
    'react-native-reanimated': reanimated,
    'react-native-worklets': worklets,
    '@/lib/activitySessions': activitySessions,
    '@/lib/historyMonth': historyMonth,
    '~/lib/historyMotion': motion,
    '~/lib/historyShelves': historyShelves,
    './BlancText': { BlancText: Text },
    './MonthCalendar': MonthCalendar,
    './DailyPage': { pageTop: 62, Rule: Empty },
  };
  const reactNative = { Pressable: Box, RefreshControl: (props: typeof refreshControl) => { refreshControl = props; return null; }, StyleSheet: { absoluteFill: {} }, View: Box, useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1 }) };
  const { HistoryClose } = loadNativeModule<{ HistoryClose: unknown }>('components/HistoryClose.tsx', {
    ...common,
    'react-native': reactNative,
    '@/lib/workoutSessions': workoutSessions,
    '~/lib/accessibility': silentAccessibility,
    '~/lib/format': format,
    '~/lib/historyDay': historyDay,
    '~/theme/blanc': { editorial: { headline: () => ({}) }, useBlanc: () => ({}) },
    './Capsule': { Capsule: Button },
    './HoldMenu': { HoldTap, menuAccessibility: (actions: Menu) => ({ actions: actions.map(({ title }) => ({ name: title, label: title })), run: vi.fn() }) },
  }, { compile: true });
  const { HistoryShelves } = loadNativeModule<{ HistoryShelves: (props: { tab: 'days' | 'lifts'; onTab: (tab: 'days' | 'lifts') => void }) => ReactNode }>('components/HistoryShelves.tsx', {
    ...common,
    'react-native': reactNative,
    'zustand/react/shallow': { useShallow },
    'expo-router': { router, Stack: { Screen: (props: { options: Options }) => { options = props.options; return null; } }, useFocusEffect: (callback: () => void) => useEffect(callback, [callback]), useIsFocused: () => true },
    '@/stores/appStore': { useAppStore: Object.assign(create(() => ({ whoopConnection: null })), { getState: () => ({ whoopConnection: null, fetchWhoopConnection: vi.fn() }) }) },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/accountData': { useCurrentDayKey: () => clock().today },
    '~/lib/haptics': { haptics },
    '~/lib/history': { historyActivityName: history.historyActivityName, followToday, loadHistoryBests, loadHistoryMonth, lookAtHistoryDay, prepareHistoryNeighbours, selectHistoryDay, useHistoryStore: store },
    '~/lib/historyActions': {
      useWhoopSync: () => ({ syncing: false, sync: vi.fn() }),
      workoutActions: ({ id }: { id: string }, base: string) => ({ open: () => router.push(base === '/train' ? `open ${id}` : `open ${id} in ${base}`), menu: [{ title: 'Open', run: vi.fn() }, { title: 'Delete workout', run: () => remove(id) }] }),
      activityActions: ({ id }: { id: string }) => ({ open: () => router.push(`open ${id}`), menu: [{ title: 'Open', run: vi.fn() }, { title: 'Delete', run: () => remove(id) }] }),
    },
    '~/lib/historyRoutes': { useHistoryBase: () => home },
    '~/lib/motion': { rowLayout: {} },
    '~/lib/openTrain': { openTrain },
    '~/lib/records': { useLiftsSummary },
    '~/lib/session': { useNow, useSessionModel: () => session },
    '~/lib/workoutBar': { useWorkoutBarShown: () => false },
    '~/platform/previewFlag': { isPreviewActive: () => false },
    '~/theme/blanc': { useBlancTheme: () => ({ c: {}, dark: true, contrast: false }) },
    '../../modules/hyper-glass-field': { HyperShelfView: (props: Props) => { glass = props; return null; } },
    './HistoryClose': { HistoryClose },
    './HistoryLifts': { HistoryLifts: () => createElement('div', { 'data-lifts': 'true' }) },
    './HistorySwitch': { HistorySwitch: ({ tab: chosen, onTab }: { tab: string; onTab: (tab: 'days' | 'lifts') => void }) => createElement('div', { 'data-switch': chosen },
      createElement(Button, { title: 'Days', onPress: () => onTab('days') }), createElement(Button, { title: 'Lifts', onPress: () => onTab('lifts') })) },
    './HoldMenu': { HoldTap, menuAccessibility: (actions: Menu) => ({ actions: actions.map(({ title }) => ({ name: title, label: title })), run: vi.fn() }) },
    './Row': { Row: ({ title, detail, onPress }: Props) => createElement(Button, { title: `${title as string} · ${detail as string}`, onPress }) },
    './TabScroll': { TabScroll: ({ refreshControl: control, children }: Props) => createElement('div', null, control as ReactNode, children), tabBarCover: () => 83 },
  }, { compile: true });
  // As the screen holds it, so the switch stays put while what is under it changes.
  const Screen = () => {
    const [shown, setShown] = useState(tab);
    return createElement(HistoryShelves, { tab: shown, onTab: setShown });
  };
  await act(async () => { root.render(createElement(Screen)); });
}

const cell = (label: string) => host.querySelector<HTMLElement>(`[aria-label^="${label}"]`)!;
const tap = async (element: Element) => { menus = []; await act(async () => { (element as HTMLElement).click(); }); };
/** The part up close: the last of the page's children, hidden until something is lifted. */
const upClose = () => host.firstElementChild!.lastElementChild!;
const lift = (label: string) => tap(cell(label).querySelector('[data-hold]') ?? cell(label));
const items = () => options.unstable_headerRightItems().map(({ label }) => label);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(`${day}T20:00:00`), toFake: ['Date'] });
  session = null;
  home = '/train';
  delayed = null;
  clock.setState({ today: day });
  menus = [];
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('the shelves', () => {
  it('name every day by what is on it, and leave days to come alone', async () => {
    await open();
    expect(host.textContent).toContain('November');
    expect(host.textContent).toContain('2 workouts');
    expect(cell('Monday, November 9').getAttribute('aria-label')).toBe('Monday, November 9, Morning run, Upper A');
    expect(cell('Thursday, November 12').getAttribute('aria-label')).toBe('Thursday, November 12, today, nothing logged');
    expect(cell('Friday, November 13')).toBeNull();
    expect(JSON.parse(glass.pieces as string).map((piece: { id: string }) => piece.id)).toEqual(['w3', 'r9', 'w9']);
  });

  it('hold a menu for the day, each entry its own when there are several', async () => {
    await open();
    expect(cell('Tuesday, November 3').querySelector('[data-hold]')!.getAttribute('data-hold')).toBe('Open,Delete workout');
    expect(cell('Tuesday, November 3').dataset.actions).toBe('Open,Delete workout');
    expect(cell('Monday, November 9').querySelector('[data-hold]')!.getAttribute('data-hold')).toBe('Morning run,Upper A');
  });

  it('distinguishes WHOOP names in the menu, the spoken day and the actual delete question', async () => {
    const first = { ...run('a', day, 'Swim'), source: 'whoop' };
    const second = { ...first, id: 'b', started_at: `${day}T16:45:00` };
    await open({ activities: [first, second] });
    const swims = cell('Thursday, November 12');
    expect(swims.getAttribute('aria-label')).toContain('Swim · 7:00 AM, Swim · 4:45 PM');
    expect(swims.querySelector<HTMLElement>('[data-hold]')!.dataset.hold).toBe('Swim · 7:00 AM,Swim · 4:45 PM');
    history.useHistoryStore.setState({ activities: [first, second] });
    const { activityActions } = loadNativeModule<{ activityActions: (item: State, all: State[]) => { remove: () => void; menu: Menu } }>('lib/historyActions.ts', {
      'expo-router': { router }, 'react-native': { Alert: { alert } }, '@/lib/accountScope': { captureAccountScope: () => () => true },
      '@/lib/activitySessions': activitySessions,
      '@/lib/historyMonth': historyMonth, '~/components/HoldMenu': {}, './history': history, './historyDay': historyDay,
      './accessibility': silentAccessibility, './haptics': {},
    });
    const actions = activityActions(second, [first, second]);
    expect(actions.menu.find((item) => item.title === 'Merge with')!.children![0].title).toBe('Swim · 7:00 AM');
    actions.remove();
    expect(alert.mock.calls[0][0]).toBe('Delete Swim · 4:45 PM?');
    history.useHistoryStore.setState({ activities: [second] });
    history.confirmDeleteActivity(second);
    expect(alert.mock.calls[1][0]).toBe('Delete Swim?');
    const shorter = { ...first, started_at: null, date: day, duration_seconds: 600 };
    history.useHistoryStore.setState({ activities: [shorter, { ...second, started_at: null, date: day }] });
    history.confirmDeleteActivity(shorter);
    expect(alert.mock.calls[2][0]).toBe('Delete Swim · 10 min?');
  });

  it('does not redraw the shelves when only the day being looked at changes', async () => {
    await open();
    const renders = useNow.mock.calls.length;
    expect(renders).toBeGreaterThan(0);
    await act(async () => store.setState({ day: '2026-11-04' }));
    expect(useNow.mock.calls).toHaveLength(renders);
  });

  it('checks whether to follow today across midnight without needing a refocus', async () => {
    await open();
    followToday.mockClear();
    await act(async () => clock.setState({ today: '2026-12-01' }));
    expect(followToday).toHaveBeenCalledWith(new Date(2026, 11, 1));
  });

  it('keeps unread days out of reach and shows a refresh failure beside existing data', async () => {
    await open({ loading: true, workouts: [], activities: [] });
    expect(cell('Thursday, November 5')).toBeNull();
    await read({ failed: true });
    expect(cell('Thursday, November 5')).toBeNull();
    expect(host.textContent).not.toContain('Nothing logged');
    await read({ failed: false, activities: [run('a', day, 'Swim')] });
    expect(cell('Thursday, November 5').getAttribute('aria-label')).toContain('nothing logged');
    await act(async () => store.setState({ failed: true }));
    expect(host.textContent).toContain("Couldn't refresh");
    expect(cell('Thursday, November 12').getAttribute('aria-label')).toContain('Swim');
  });

  it('ignores a cancelled month swipe', async () => {
    await open();
    delayed = [];
    await tap(cell('Previous month'));
    expect(delayed).toHaveLength(1);
    await act(async () => delayed![0](false));
    expect(selectHistoryDay).not.toHaveBeenCalled();
  });

  it('look for the month\'s bests whenever its workouts change', async () => {
    await open();
    expect(loadHistoryBests).toHaveBeenCalledTimes(1);
    await act(async () => { store.setState({ workouts: [workout('w3', '2026-11-03', 'Lower A')] }); });
    expect(loadHistoryBests).toHaveBeenCalledTimes(2);
  });

  it('say when a month could not be read, and try again', async () => {
    await open({ workouts: [], activities: [], failed: true });
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent!.includes('Couldn\'t load this month'))!;
    loadHistoryMonth.mockClear();
    await tap(retry);
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
  });

  it('go no further than this month, and offer Today from any other', async () => {
    await open();
    expect(cell('Next month').dataset.disabled).toBe('true');
    expect(items()).toEqual(['Add an activity']);
    await tap(cell('Previous month'));
    await act(async () => { await Promise.resolve(); });
    expect(selectHistoryDay).toHaveBeenCalled();
    expect(dates.format(store.getState().month as Date, 'yyyy-MM')).toBe('2026-10');
    expect(items()).toEqual(['Today', 'Add an activity']);
  });
});

describe('the switch under the title', () => {
  const choose = (title: string) => tap([...host.querySelectorAll('[data-switch] button')].find((button) => button.textContent === title)!);

  it('swaps the month for the lifts and back, and the bar goes with it', async () => {
    await open();
    expect(host.querySelector('[data-switch]')!.getAttribute('data-switch')).toBe('days');
    expect(useLiftsSummary).toHaveBeenLastCalledWith(false);
    expect(items()).toEqual(['Add an activity']);
    const control = host.querySelector('[data-switch]');
    await choose('Lifts');
    // The same control, so its thumb slides instead of starting over.
    expect(host.querySelector('[data-switch]')).toBe(control);
    expect(host.querySelector('[data-lifts]')).not.toBeNull();
    expect(host.textContent).not.toContain('November');
    expect(items()).toEqual([]);
    expect(useLiftsSummary).toHaveBeenLastCalledWith(true);
    await choose('Days');
    expect(host.querySelector('[data-lifts]')).toBeNull();
    expect(host.textContent).toContain('November');
    expect(items()).toEqual(['Add an activity']);
  });

  it('can be opened on the lifts, and a pull reads what is on screen', async () => {
    await open({}, 'lifts');
    expect(host.querySelector('[data-lifts]')).not.toBeNull();
    loadHistoryMonth.mockClear();
    await act(async () => refreshControl.onRefresh());
    expect(lifts.refresh).toHaveBeenCalledTimes(1);
    expect(loadHistoryMonth).not.toHaveBeenCalled();
    await choose('Days');
    await act(async () => refreshControl.onRefresh());
    expect(lifts.refresh).toHaveBeenCalledTimes(1);
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
  });

  it('steps out of the way of a piece up close', async () => {
    await open();
    const header = () => host.querySelector('[data-switch]')!.closest('[data-touch]')!;
    expect(header().getAttribute('data-touch')).toBe('auto');
    await lift('Tuesday, November 3');
    expect(header().getAttribute('data-touch')).toBe('none');
    expect(header().getAttribute('aria-hidden')).toBe('true');
  });

  // The title is above the part that slides, and the glass still has to start at the top of the page.
  it('leaves the glass at the top of the page, behind the title', async () => {
    await open();
    const style = glass.style as { top: number; height: number };
    expect(style.top).toBeLessThan(0);
    const [piece] = JSON.parse(glass.pieces as string) as Array<{ shelf?: { y: number }; y?: number }>;
    expect(piece).toBeDefined();
    expect(style.height).toBeGreaterThanOrEqual(874);
  });
});

describe('opened from You', () => {
  it('opens a workout in You, and the one under way in Train', async () => {
    home = '/you';
    session = { workoutId: 'now', sets: [set('a', 'bench')] };
    await open({ workouts: [workout('w3', '2026-11-03', 'Lower A'), workout('now', day, 'Upper B', [set('a', 'bench')], false)], activities: [] });
    await lift('Tuesday, November 3');
    await tap(upClose().querySelector('[aria-label^="Lower A"] [data-hold]')!);
    expect(router.push).toHaveBeenCalledWith('open w3 in /you');
    await act(async () => options.unstable_headerLeftItems!()[0].onPress!());
    await lift('Thursday, November 12');
    await tap(upClose().querySelector('[aria-label^="Upper B"] [data-hold]')!);
    expect(openTrain).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).not.toHaveBeenCalled();
  });
});

describe('a piece up close', () => {
  it('keeps an empty day in front as its new activity replaces it, then forgets the placeholder', async () => {
    await open();
    await lift('Thursday, November 5');
    await tap(upClose().querySelector('button')!);
    await read({ activities: [run('added', '2026-11-05', 'Swim')] });
    expect(upClose().querySelector('[aria-label^="Swim, Thursday, November 5"]')).not.toBeNull();
    await read({ activities: [] });
    expect(upClose().textContent).not.toContain('Nothing logged');
    expect(upClose().querySelector('[aria-label^="Upper A"]')).not.toBeNull();
  });

  it('removes the still-mounted empty day from touch and VoiceOver when a neighbor comes forward', async () => {
    await open();
    await lift('Thursday, November 5');
    expect(upClose().querySelector('button')!.closest('[aria-hidden]')).toBeNull();
    delayed = [];
    await act(async () => options.unstable_headerLeftItems!()[0].onPress!());
    await lift('Tuesday, November 3');
    expect(upClose().querySelector('button')!.closest('[aria-hidden="true"][data-touch="none"][data-important="no-hide-descendants"]')).not.toBeNull();
  });

  it('does not turn on interruption or on a late completion after Back', async () => {
    await open();
    await lift('Tuesday, November 3');
    delayed = [];
    await tap(upClose().querySelector('[aria-label="Previous month"]')!);
    await act(async () => delayed![0](false));
    await tap(upClose().querySelector('[aria-label="Previous month"]')!);
    await act(async () => options.unstable_headerLeftItems!()[0].onPress!());
    expect(reanimated.cancelAnimation).toHaveBeenCalled();
    await act(async () => { delayed![1](true); delayed![2](false); });
    expect(selectHistoryDay).not.toHaveBeenCalled();
    expect(options.headerBackVisible).toBe(true);
  });

  it('keeps the month explanation readable to VoiceOver even without an action', async () => {
    await open();
    await lift('Tuesday, November 3');
    await tap(upClose().querySelector('[aria-label="Previous month"]')!);
    const visible = (text: string) => [...upClose().querySelectorAll('span')].some((item) => item.textContent === text && !item.closest('[aria-hidden]'));
    expect(visible('Loading…')).toBe(true);
    await read({ failed: true });
    expect(visible("Couldn't load this month")).toBe(true);
    await read({ failed: false });
    expect(visible('Nothing logged')).toBe(true);
  });
  it('is the one that was tapped, named with its best', async () => {
    await open({ bests: { w3: [{ exerciseId: 'bench', kind: 'max', set: { weight: 185, reps: 6 } }] } });
    expect(upClose().getAttribute('aria-hidden')).toBe('true');
    await lift('Tuesday, November 3');
    expect(upClose().getAttribute('aria-hidden')).toBeNull();
    const piece = upClose().querySelector('[aria-label^="Lower A"]')!;
    expect(piece.getAttribute('aria-label')).toContain('Tuesday, November 3');
    expect(upClose().textContent).toContain('1 h 6 min · 2 sets');
    expect(upClose().textContent).toContain('New best · Bench Press 185 lb × 6');
    await tap(piece.querySelector('[data-hold]')!);
    expect(router.push).toHaveBeenCalledWith('open w3');
  });

  // A hold that landed just after the tap reached the day under the piece, and offered to delete that day's workout.
  it('takes every tap and hold: the shelves under it stop listening', async () => {
    await open();
    await lift('Tuesday, November 3');
    const shelves = [...host.querySelectorAll('[data-hold]')].filter((hold) => !upClose().contains(hold));
    expect(shelves.length).toBeGreaterThan(0);
    shelves.forEach((hold) => expect(hold.getAttribute('data-enabled')).toBe('false'));
    const [held] = [...upClose().querySelectorAll('[data-hold]')];
    expect(held.getAttribute('data-enabled')).toBe('true');
    menus.filter(({ enabled }) => enabled).forEach(({ actions }) => actions.find(({ title }) => title === 'Delete workout')?.run?.());
    expect(new Set(remove.mock.calls.map(([id]) => id))).toEqual(new Set(['w3']));
    // A second tap that was already on its way changes nothing.
    await tap(shelves[1]);
    expect(upClose().querySelector('[aria-label^="Lower A"]')).not.toBeNull();
  });

  it('is put back by Back, which is the page\'s own only on the shelves', async () => {
    await open();
    expect(options.headerBackVisible).toBe(true);
    expect(options.unstable_headerLeftItems).toBeUndefined();
    await lift('Tuesday, November 3');
    expect(options.headerBackVisible).toBe(false);
    expect(options.gestureEnabled).toBe(false);
    const [back] = options.unstable_headerLeftItems!();
    expect(back.label).toBe('Back');
    await act(async () => back.onPress!());
    expect(upClose().getAttribute('aria-hidden')).toBe('true');
    expect(options.headerBackVisible).toBe(true);
    await lift('Monday, November 9');
    expect(upClose().getAttribute('aria-hidden')).toBeNull();
  });

  it('adds to the day in front, and to today from the shelves', async () => {
    await open();
    const add = () => options.unstable_headerRightItems().find(({ label }) => label === 'Add an activity')!.onPress!();
    add();
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/activity', params: { day } });
    await lift('Tuesday, November 3');
    add();
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/activity', params: { day: '2026-11-03' } });
  });

  it('can be a day with nothing on it, which offers to add something', async () => {
    await open();
    await lift('Thursday, November 5');
    expect(upClose().textContent).toContain('Nothing logged');
    expect(upClose().textContent).toContain('Thursday, November 5');
    await tap([...upClose().querySelectorAll('button')].find((button) => button.textContent === 'Add activity')!);
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/activity', params: { day: '2026-11-05' } });
  });

  it('gives its place to the next one when it is deleted', async () => {
    await open();
    await lift('Tuesday, November 3');
    await act(async () => { store.setState({ workouts: [workout('w9', '2026-11-09', 'Upper A')] }); });
    expect(upClose().getAttribute('aria-hidden')).toBeNull();
    expect(upClose().querySelector('[aria-label^="Lower A"]')).toBeNull();
    expect(upClose().querySelector('[aria-label^="Morning run"]')).not.toBeNull();
  });

  it('stays on the one it was merged into, not the next along', async () => {
    const [first, second, after] = [run('s1', '2026-11-04', 'First swim'), run('s2', '2026-11-05', 'Second swim'), run('s3', '2026-11-06', 'Lake loop')];
    await open({ activities: [first, second, after] });
    await lift('Thursday, November 5');
    expect(upClose().querySelector('[aria-label^="Second swim"]')).not.toBeNull();
    await act(async () => { store.setState({ activities: [first, after], joined: { s2: 's1' } }); });
    expect(upClose().querySelector('[aria-label^="First swim"]')).not.toBeNull();
  });

  it('comes from the end of the month before that is nearest, and Today goes to the newest one', async () => {
    await open();
    await lift('Tuesday, November 3');
    await tap(upClose().querySelector('[aria-label="Previous month"]')!);
    await act(async () => { await Promise.resolve(); });
    expect(upClose().textContent).toContain('Loading…');
    await read({ workouts: [workout('o1', '2026-10-05', 'Lower A'), workout('o2', '2026-10-30', 'Upper B')] });
    expect(upClose().querySelector('[aria-label^="Upper B"]')).not.toBeNull();
    await act(async () => options.unstable_headerRightItems().find(({ label }) => label === 'Today')!.onPress!());
    await act(async () => { await Promise.resolve(); });
    await read({ workouts: [workout('w3', '2026-11-03', 'Lower A'), workout('w9', '2026-11-09', 'Upper A')] });
    expect(upClose().querySelector('[aria-label^="Upper A"]')).not.toBeNull();
  });

  it('offers to try again when the month it went to cannot be read', async () => {
    await open();
    await lift('Tuesday, November 3');
    await tap(upClose().querySelector('[aria-label="Previous month"]')!);
    await act(async () => { await Promise.resolve(); });
    await read({ failed: true });
    expect(upClose().textContent).toContain('Couldn\'t load this month');
    loadHistoryMonth.mockClear();
    await tap([...upClose().querySelectorAll('button')].find((button) => button.textContent === 'Try again')!);
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
  });

  it('leads back to Train when it is the workout under way, with nothing to delete', async () => {
    const sets = [set('a', 'bench'), set('b', 'bench', false), set('c', 'bench', false)];
    session = { workoutId: 'now', sets };
    await open({ workouts: [workout('now', day, 'Upper B', [sets[0]], false)] });
    await lift('Thursday, November 12');
    expect(upClose().textContent).toContain('In progress · 1 of 3 sets');
    const hold = upClose().querySelector('[data-hold]')!;
    expect(hold.getAttribute('data-hold')).toBe('Open');
    await tap(hold);
    expect(router.dismissTo).toHaveBeenCalledWith('/train');
  });
});
