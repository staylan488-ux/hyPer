// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import type { SplitDay } from '../src/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as format from '../native/src/lib/format';
import { lineupSession } from '../native/src/lib/lineupModel';
import * as pourModel from '../native/src/lib/pourModel';

// Today in the Adaptive layout: each part is a few words and what to do next,
// beside the thing being made (native/src/components/DayScene.tsx,
// DailyTraining.tsx, WeekShelf.tsx). Finishing is in nativeSessionDone.test.ts.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Record<string, unknown> & { children?: ReactNode };
const View = ({ children, accessibilityElementsHidden }: Props) => createElement('div', { 'aria-hidden': accessibilityElementsHidden ? 'true' : undefined }, children);
const Text = ({ children }: Props) => createElement('span', null, children);
const Pressable = ({ children, accessible, onPress, accessibilityLabel, accessibilityHint }: Props) =>
  createElement('button', {
    onClick: onPress as () => void, 'aria-label': accessibilityLabel as string, title: accessibilityHint as string, 'aria-hidden': accessible === false ? 'true' : undefined,
  }, children);
const MainAction = ({ title, accessibilityLabel, onPress }: Props) => createElement('button', { onClick: onPress as () => void, 'aria-label': accessibilityLabel as string }, title as string);

let host: HTMLDivElement;
let root: Root;
const glass: Record<string, unknown>[] = [];
const openTrain = vi.fn();
const lines = () => [...host.querySelectorAll('span')].map((span) => span.textContent);
const named = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  glass.length = 0;
  openTrain.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const exercise = (id: string, name: string, order: number, sets: number) => ({
  id: `e-${id}`, split_day_id: 'upper', exercise_id: id, exercise_order: order, target_sets: sets, target_reps_min: 8, target_reps_max: 12, notes: null,
  exercise: { id, name, muscle_group: 'back' },
});
const upper = { id: 'upper', split_id: 's', day_name: 'Upper A', day_order: 1, exercises: [exercise('row', 'Barbell Row', 0, 3), exercise('curl', 'Curl', 1, 2)] } as unknown as SplitDay;

function training(rest: object | null = null, glassAvailable = true) {
  const page = { row: {}, pageInset: {}, tap: (run: () => void) => run(), moveActions: () => ({}), MainAction, Headline: Text, ActionLine: ({ children, action }: { children: ReactNode; action: ReactNode }) => createElement('div', null, children, action) };
  const shared = {
    'expo-symbols': { SymbolView: () => null },
    'react-native': { View, Pressable, useWindowDimensions: () => ({ width: 402, fontScale: 1 }) },
    '~/lib/accessibility': silentAccessibility,
    '~/theme/blanc': { useBlanc: () => ({}) },
    './BlancText': { BlancText: Text },
    './DailyPage': page,
  };
  return loadNativeModule<{ WorkoutPlan: (props: Props) => ReactNode; LiveCover: (props: Props) => ReactNode }>('components/DailyTraining.tsx', {
    ...shared,
    'react-native-reanimated': { default: { View }, FadeIn: { duration: () => undefined } },
    '~/lib/finished': {},
    '../../modules/hyper-glass-field': { HyperPourView: glassAvailable ? View : null },
    '@/lib/movementHistory': {}, '~/lib/history': {}, '~/lib/historyShelves': {},
    '~/lib/format': format,
    '~/lib/lineup': { useLineup: (day?: SplitDay) => (day ? { session: lineupSession(day, null, '2026-11-04') } : null) },
    '~/lib/openTrain': { openTrain },
    '~/lib/pourModel': pourModel,
    '~/lib/rest': { useRestStore: create(() => ({ session: rest })), restLeft: () => 95 },
    './DayScene': loadNativeModule('components/DayScene.tsx', shared),
    './LiveClock': { useSecondClock: () => 0 },
    './WorkoutGlass': {
      Glass: (props: Record<string, unknown>) => { glass.push(props); return null; },
      WorkoutGlass: (props: Record<string, unknown>) => { glass.push(props); return null; },
    },
  }, { compile: true });
}
const plan = { place: 'today', title: 'Upper A', detail: null, action: { title: 'Start', onPress: vi.fn() }, rest: false, reading: false, next: null };
const show = async (element: ReactNode) => act(async () => root.render(element));

describe('Today’s training', () => {
  it('shows a planned day as an empty block with its sets etched in, and what comes first', async () => {
    await show(createElement(training().WorkoutPlan, { ...plan, day: upper }));
    expect(lines()).toEqual(['Upper A', '2 movements · 5 sets', 'First up · Barbell Row']);
    expect(glass.at(-1)).toMatchObject({ tones: [], ahead: [0, 0, 0, 1, 1], total: 5 });
    act(() => named('Start workout')!.click());
    expect(plan.action.onPress).toHaveBeenCalledOnce();
    act(() => named('Upper A, 2 movements, 5 sets, First up, Barbell Row')!.click());
    expect(openTrain).toHaveBeenCalledOnce();
  });

  it('is only words on a rest day, with what comes next', async () => {
    await show(createElement(training().WorkoutPlan, { ...plan, title: 'Rest day', action: null, rest: true, next: 'Tomorrow · Upper A' }));
    expect(lines()).toEqual(['Rest day', 'Tomorrow · Upper A']);
    expect(glass).toEqual([]);
  });

  it('keeps a finished day’s place while its workout is read', async () => {
    await show(createElement(training().WorkoutPlan, { ...plan, title: 'Trained today', action: null, reading: true }));
    expect(lines()).toEqual(['Trained today']);
    expect(glass).toEqual([]);
  });

  it('has no empty glass button or column on older builds', async () => {
    await show(createElement(training(null, false).WorkoutPlan, { ...plan, day: upper }));
    expect(glass).toEqual([]);
    expect(host.querySelector('button[aria-hidden]')).toBeNull();
    expect(host.textContent).toContain('Barbell Row');
  });

  it('shows the live workout at its level, counting down a rest', async () => {
    const session = { ...lineupSession(upper, null, '2026-11-04'), workoutId: 'w', doneCount: 2 };
    const live = { session, title: 'Barbell Row', line: 'Set 3 of 3 · 80 lb × 9', action: { title: 'Resume', onPress: openTrain } };
    await show(createElement(training().LiveCover, live));
    expect(lines()).toEqual(['Barbell Row', 'Set 3 of 3 · 80 lb × 9', 'Upper A · 2 of 5 sets']);
    expect(glass.at(-1)).toMatchObject({ today: true, rest: null });
    const rest = { workoutId: 'w', status: 'running' };
    await show(createElement(training(rest).LiveCover, live));
    expect(lines()).toContain('Rest · 1:35');
    expect(glass.at(-1)).toMatchObject({ rest });
  });
});

describe('the week’s shelf', () => {
  const block = (date: string, tones: number[], id = date) => ({ id, date, tones });
  function shelf(blocks: ReturnType<typeof block>[], glassAvailable = true) {
    return loadNativeModule<{ WeekShelf: (props: Props) => ReactNode }>('components/WeekShelf.tsx', {
      'date-fns': dates,
      'react-native': { View: ({ children, style, ...props }: Props) => createElement('div', { ...props, 'data-place': (style as { borderWidth?: number })?.borderWidth ? 'true' : undefined, 'data-height': (style as { height?: number })?.height }, children) },
      'react-native-reanimated': { default: { View }, FadeIn: { duration: () => undefined } },
      '~/lib/accountData': { useCurrentDayKey: () => '2026-11-04' },
      '~/lib/pourModel': pourModel,
      '../../modules/hyper-glass-field': { HyperPourView: glassAvailable ? View : null },
      '~/lib/weekBlocks': { useWeekBlocks: () => blocks },
      '~/theme/blanc': { useBlanc: () => ({}) },
      './BlancText': { BlancText: Text },
      './DailyPage': { Rule: () => null },
      './WorkoutGlass': { Glass: (props: Record<string, unknown>) => { glass.push(props); return null; } },
    }, { compile: true }).WeekShelf;
  }
  const places = () => host.querySelectorAll('[data-place]').length;

  it('stands each workout on its day as the block it was finished as', async () => {
    await show(createElement(shelf([block('2026-11-02', [0, 0, 1]), block('2026-11-03', [0]), block('2026-11-03', [0, 1], 'evening')]), { dates: ['2026-11-02', '2026-11-03', '2026-11-03'] }));
    expect(lines()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    // Finished blocks at rest: none of them runs on.
    expect(glass.map(({ tones, finished }) => ({ tones, finished }))).toEqual([{ tones: [0, 0, 1] }, { tones: [0] }, { tones: [0, 1] }].map((piece) => ({ ...piece, finished: undefined })));
    expect(places()).toBe(0);
  });

  it('keeps a place for today and the planned days after it, and says nothing about one that passed', async () => {
    // Monday, Wednesday (today) and Friday. Monday was not trained.
    await show(createElement(shelf([]), { dates: [], weekdays: [1, 3, 5] }));
    expect(places()).toBe(2);
  });

  it('still shows a trained day while its sets are read, or if they cannot be', async () => {
    await show(createElement(shelf([]), { dates: ['2026-11-02'] }));
    expect(places()).toBe(1);
    expect(glass).toEqual([]);
  });

  it('keeps the fallback tile for a completed day on an older build', async () => {
    await show(createElement(shelf([block('2026-11-02', [0, 1])], false), { dates: ['2026-11-02'] }));
    expect(places()).toBe(1);
    expect(glass).toEqual([]);
  });

  it('evicts stale glass after deletion of the week’s last workout', async () => {
    const read = vi.fn().mockResolvedValueOnce([{ id: 'workout', date: '2026-11-02', sets: [] }])
      .mockReturnValueOnce(new Promise(() => {}));
    const { useWeekBlocks } = loadNativeModule<{ useWeekBlocks: (days: string[]) => object[] }>('lib/weekBlocks.ts', {
      zustand: { create },
      '@/lib/weekSessions': { readWeekWorkouts: read, trainingWeekRange: () => ({ from: '2026-11-02' }) },
      '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'u' } })) },
      './accountData': { useAccountDay: create(() => ({ dayKey: '2026-11-04', refreshedAt: 1 })), useWorkoutsRevision: () => 0 },
      './pourModel': pourModel,
    }, { compile: true });
    function Count({ dates }: { dates: string[] }) {
      return createElement('span', null, useWeekBlocks(dates).length);
    }
    await show(createElement(Count, { dates: ['2026-11-02'] }));
    expect(host.textContent).toBe('1');
    await show(createElement(Count, { dates: [] }));
    expect(host.textContent).toBe('0');
    await show(createElement(Count, { dates: ['2026-11-03'] }));
    expect(host.textContent).toBe('0');
  });

  it('takes no room before there is anything to put on it', async () => {
    await show(createElement(shelf([]), { dates: [] }));
    expect(host.querySelector('[data-height="0"]')).not.toBeNull();
    expect(host.querySelector('[data-height="48"]')).toBeNull();
  });
});
