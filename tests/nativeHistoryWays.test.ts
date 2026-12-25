// @vitest-environment happy-dom
// The ways to a lift's history: Train's masthead in words, a movement's name in
// a past workout, and what is left in that movement's menu.
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as activitySessions from '@/lib/activitySessions';
import * as historyMonth from '@/lib/historyMonth';
import * as workoutNotes from '@/lib/workoutNotes';
import * as workoutSessions from '@/lib/workoutSessions';

import * as format from '../native/src/lib/format';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Record<string, unknown> & { children?: ReactNode };
const Box = ({ children }: Props) => createElement('div', null, children);
const Text = ({ children }: Props) => createElement('span', null, children);
const Empty = () => null;
const Press = ({ children, accessibilityLabel, accessibilityHint, accessibilityRole, accessibilityActions, hitSlop, onPress }: Props) =>
  createElement('div', {
    'aria-label': accessibilityLabel as string, title: accessibilityHint as string, role: accessibilityRole as string,
    'data-actions': (accessibilityActions as Array<{ label: string }> | undefined)?.map(({ label }) => label).join(','),
    'data-slop': hitSlop ? JSON.stringify(hitSlop) : undefined, onClick: onPress as () => void,
  }, children);

const router = { push: vi.fn(), navigate: vi.fn(), back: vi.fn() };
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
let rowOpen = false;
let root: Root;
let host: HTMLDivElement;
const show = (node: ReactNode) => act(async () => { root.render(node); });

beforeEach(() => {
  vi.clearAllMocks();
  rowOpen = false;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Train's masthead", () => {
  it('says History in words, not with a clock to guess at', async () => {
    const actions: Props[] = [];
    const { TrainMasthead } = loadNativeModule<{ TrainMasthead: () => ReactNode }>('components/TrainingChrome.tsx', {
      '@expo/ui/swift-ui': {}, '@expo/ui/swift-ui/modifiers': {}, 'expo-router': { router },
      'react-native': { Keyboard: {}, Pressable: Press, View: Box },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/earlyAccess': { useEarlyAccess: () => false },
      '~/lib/haptics': { haptics },
      '~/theme/blanc': { useBlanc: () => ({}) },
      './BrandMark': {}, './LiveClock': {}, './RestBreak': {}, './BlancText': { BlancText: Text },
      './DailyPage': { between: {}, row: {}, pageInset: {}, Masthead: Box, tap: (run: () => void) => run(), TextAction: (props: Props) => { actions.push(props); return null; } },
    }, { compile: true });
    await show(createElement(TrainMasthead));
    const history = actions.find(({ label }) => label === 'History')!;
    expect(history.iconOnly).toBeUndefined();
    expect(history.symbol).toBeUndefined();
    (history.onPress as () => void)();
    expect(router.push).toHaveBeenCalledWith('/train/history');
  });
});

const section = () => loadNativeModule<{ Section: (props: Props) => ReactNode }>('components/Section.tsx', {
  'expo-symbols': { SymbolView: ({ name }: Props) => createElement('i', { 'data-symbol': name }) },
  'react-native': { Pressable: Press, View: Box },
  '~/lib/accessibility': silentAccessibility,
  '~/lib/haptics': { haptics },
  '~/theme/blanc': { space: { gutter: 16 }, useBlanc: () => ({}) },
  './BlancText': { BlancText: Text }, './Capsule': {}, './Disclosure': {},
  './SwipeRow': { closeOpenSwipeRow: () => rowOpen },
}, { compile: true });

describe("a movement's name in a past workout", () => {
  const press = vi.fn();
  const open = () => show(createElement(section().Section, { title: 'Back Squat', note: '4 × 8', opens: { hint: 'Shows its progress over time', onPress: press } }));
  const heading = () => host.querySelector<HTMLElement>('[role="header"]')!;

  it('is a heading that opens its history, with room for a thumb', async () => {
    await open();
    expect(heading().getAttribute('aria-label')).toBe('Back Squat, 4 × 8');
    expect(heading().title).toBe('Shows its progress over time');
    expect(heading().querySelector('[data-symbol="chevron.right"]')).not.toBeNull();
    // 36 points tall, and 4 more each way.
    expect(JSON.parse(heading().dataset.slop!)).toMatchObject({ top: 4, bottom: 4 });
    await act(async () => heading().click());
    expect(press).toHaveBeenCalledTimes(1);
    expect(haptics.tap).toHaveBeenCalledTimes(1);
  });

  it('only closes a row left swiped open', async () => {
    rowOpen = true;
    await open();
    await act(async () => heading().click());
    expect(press).not.toHaveBeenCalled();
  });

  it('is a plain heading everywhere else', async () => {
    await show(createElement(section().Section, { title: 'Records' }));
    expect(heading()).toBeNull();
    expect(host.querySelector('[data-symbol]')).toBeNull();
  });
});

describe('a past workout', () => {
  const day = '2026-08-03';
  const set = (id: string, exercise: string, name: string) => ({ id, exercise_id: exercise, set_number: 1, weight: 135, reps: 6, completed: true, exercise: { id: exercise, name } });
  const workout = { id: 'w1', date: day, created_at: `${day}T18:00:00`, completed: true, notes: null, sets: [set('a', 'squat', 'Back Squat'), set('b', 'incline', 'Incline Press')] };
  const presentChoices = vi.fn<(sheet: { options: string[]; destructiveButtonIndex: number }, choose: (index: number) => void) => void>();
  const confirmRemoveMovement = vi.fn(async () => true);
  const loadPlan = vi.fn(async () => {});
  const fetchPreviousSetTargets = vi.fn<() => Promise<object | null>>(async () => null);
  const store = create<{ plans: Record<string, object | null> }>(() => ({ workouts: [workout], plans: {}, activities: [], loading: false, failed: false }));
  let home = '/train';

  async function open() {
    store.setState({ plans: {} });
    const { default: Past } = loadNativeModule<{ default: () => ReactNode }>('app/(tabs)/train/past.tsx', {
      'date-fns': dates,
      'expo-router': { router, Stack: { Screen: Empty }, useFocusEffect: () => undefined, useIsFocused: () => true, useLocalSearchParams: () => ({ id: 'w1' }) },
      'expo-symbols': { SymbolView: Empty },
      'react-native': { Alert: {}, Pressable: Press, View: Box },
      'react-native-reanimated': { default: { View: Box } },
      '@/lib/activitySessions': activitySessions, '@/lib/historyMonth': historyMonth, '@/lib/workoutNotes': workoutNotes, '@/lib/workoutSessions': workoutSessions,
      '@/lib/workoutWhoop': { activityHasStats: () => false, workoutHasWhoopStats: () => false, searchWhoopForWorkout: () => null },
      '@/lib/previousSetTargets': { fetchPreviousSetTargets },
      '@/stores/appStore': { useAppStore: Object.assign(() => null, { getState: () => ({}) }) },
      '@/stores/authStore': { useAuthStore: () => 'me' },
      '~/lib/choices': { presentChoices },
      '~/components/BlancText': { BlancText: Text }, '~/components/Label': { Label: Box }, '~/components/LoggedSetRow': { LoggedSetRow: Empty },
      '~/components/Row': { Hairline: Empty, Row: Empty }, '~/components/SwipeRow': { SwipeRow: Box }, '~/components/TabScroll': { TabScroll: Box }, '~/components/Tally': { Tally: Empty },
      '~/components/Section': {
        Section: ({ title, opens, accessory, children }: Props) => createElement('section', { 'data-title': title as string },
          opens ? createElement('button', { onClick: (opens as { onPress: () => void }).onPress }) : null, accessory as ReactNode, children),
      },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/beatLastTime': { gainOnLastTime: () => null },
      '~/lib/format': format,
      '~/lib/haptics': { haptics },
      '~/lib/history': { useHistoryStore: store, loadPlan, loadHistoryMonth: vi.fn() },
      '~/lib/historyActions': { confirmRemoveMovement },
      '~/lib/historyRoutes': { useHistoryBase: () => home },
      '~/lib/motion': {},
      '~/lib/program': { planTarget: () => null },
      '~/theme/blanc': { space: {}, useBlanc: () => ({}) },
    });
    await show(createElement(Past));
  }
  const movement = (name: string) => host.querySelector<HTMLElement>(`section[data-title="${name}"]`)!;

  it("opens a movement's history from its name, in the tab the workout is in", async () => {
    for (const tab of ['/train', '/you']) {
      home = tab;
      await open();
      await act(async () => movement('Incline Press').querySelector('button')!.click());
      expect(router.push).toHaveBeenLastCalledWith({ pathname: `${tab}/exercise`, params: { id: 'incline', name: 'Incline Press' } });
    }
  });

  it('reads its plan and last time’s numbers again once the signal is back, and the plan only until it is there', async () => {
    await open();
    loadPlan.mockClear();
    fetchPreviousSetTargets.mockClear();
    await signalReturns({ reads: true });
    expect(loadPlan).toHaveBeenCalledExactlyOnceWith('w1');
    expect(fetchPreviousSetTargets).toHaveBeenCalledTimes(1);
    // It has none of its own.
    await act(async () => store.setState({ plans: { w1: null } }));
    await signalReturns({ reads: true });
    expect(loadPlan).toHaveBeenCalledTimes(1);
  });

  it('keeps the menu for changes, and removes a movement the same careful way its history does', async () => {
    await open();
    await act(async () => movement('Incline Press').querySelector<HTMLElement>('[aria-label="Incline Press options"]')!.click());
    const [sheet, choose] = presentChoices.mock.calls[0];
    expect(sheet.options).toEqual(['Add set', 'Add note', 'Move up', 'Superset with…', 'Remove movement', 'Cancel']);
    expect(sheet.options[sheet.destructiveButtonIndex]).toBe('Remove movement');
    choose(sheet.options.indexOf('Remove movement'));
    expect(confirmRemoveMovement).toHaveBeenCalledWith({
      workoutId: 'w1',
      exerciseId: 'incline',
      name: 'Incline Press',
      when: null,
      stillHere: expect.any(Function),
    });
  });
});

describe("a session's VoiceOver actions", () => {
  it('offer removing it once, in the words that say from what', async () => {
    const { Row } = loadNativeModule<{ Row: (props: Props) => ReactNode }>('components/Row.tsx', {
      'expo-symbols': { SymbolView: Empty },
      'react-native': { Pressable: Press, StyleSheet: { hairlineWidth: 0.33 }, View: Box },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/haptics': { haptics },
      '~/theme/blanc': { useBlanc: () => ({}) },
      './BlancText': { BlancText: Text },
      './HoldMenu': { HoldMenu: Box, hasHoldMenu: true, menuAccessibility: (menu: Array<{ title: string }>) => ({ actions: menu.map(({ title }) => ({ name: title, label: title })), run: () => false }) },
      './SwipeRow': { closeOpenSwipeRow: () => false, useSwipeActions: () => [{ label: 'Remove', onPress: () => undefined }, { label: 'Re', onPress: () => undefined }] },
    }, { compile: true });
    await show(createElement(Row, { title: 'Mon, Aug 3', onPress: () => undefined, menu: [{ title: 'Open workout' }, { title: 'Remove from workout' }] }));
    // "Re" is another action, not the start of a word that is already there.
    expect(host.querySelector<HTMLElement>('[role="button"]')!.dataset.actions).toBe('Open workout,Remove from workout,Re');
  });
});
