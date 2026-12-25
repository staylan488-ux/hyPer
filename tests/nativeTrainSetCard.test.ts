// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create, createStore, useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import * as accountScope from '@/lib/accountScope';
import * as movementOrder from '@/lib/movementOrder';
import * as programSummary from '@/lib/programSummary';
import * as restPreferences from '@/lib/restPreferences';
import * as restTimer from '@/lib/restTimer';
import * as setAutofill from '@/lib/setAutofill';
import { noAnswer, watchSignal } from '@/lib/signal';
import * as warmupPlates from '@/lib/warmupPlates';
import * as workoutFinish from '@/lib/workoutFinish';
import { useAppStore as realAppStore } from '@/stores/appStore';
import type { Workout, WorkoutSet } from '@/types';
import * as decimalText from '@/lib/decimalText';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as format from '../native/src/lib/format';
import * as sessionModel from '../native/src/lib/sessionModel';
import * as nativeSetTargets from '../native/src/lib/setTargets';
import type { MovementHistoryMap } from '@/lib/setTargets';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
/** Set writes on their way to the server, oldest first, for a test to answer. */
const writes = vi.hoisted(() => [] as { id: string; values: Record<string, unknown>; at: string; save: () => void; fail: () => void }[]);
vi.mock('@/lib/saveWorkoutSet', () => ({
  saveWorkoutSet: (target: { id: string; completed_at: string }, values: Record<string, unknown>) => new Promise((resolve, reject) => {
    writes.push({
      id: target.id, values, at: target.completed_at,
      save: () => resolve({ ...target, ...values, completed: true }),
      fail: () => reject(new Error('offline')),
    });
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Train's set card (native/src/app/(tabs)/train/index.tsx). Last time's
// figure is written under each field only while it says something new: "last
// 80" under an 80 only repeats the figure, so it hides (keeping its line, so
// the card doesn't move) and comes back once the field is edited away from it.
// The card's notes sit at one quiet level with the set line above them. Its
// quiet action names what it ends ("Skip last set" with one set to go), and
// the Movements row up now reads as current: a medium title over "Now".

type Props = Record<string, unknown> & { children?: ReactNode };

const Box = ({ children, pointerEvents }: Props) => createElement('div', { 'data-touch': pointerEvents as string | undefined }, children);
const Empty = () => null;
const flatten = (style: unknown): Record<string, unknown> =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === 'object' ? (style as Record<string, unknown>) : {};
// An animated view says when it is the one that fades with the scroll (its opacity driven by a shared value).
const AnimatedView = ({ children, style }: Props) =>
  createElement('div', { 'data-fades': 'opacity' in flatten(style) ? 'true' : undefined, 'data-position': flatten(style).position as string }, children);
// A pressable keeps what VoiceOver hears.
const Pressable = ({ children, accessibilityLabel, onPress }: Props) =>
  createElement('div', { onClick: onPress as () => void, 'data-pressable': 'true', 'aria-label': accessibilityLabel as string | undefined }, children);
const Text = ({ children, variant, tone, accessibilityLabel, accessibilityElementsHidden, style }: Props) =>
  createElement(
    'span',
    {
      'data-variant': (variant as string | undefined) ?? 'body',
      'data-tone': (tone as string | undefined) ?? 'ink',
      'aria-label': accessibilityLabel as string | undefined,
      'aria-hidden': accessibilityElementsHidden ? 'true' : undefined,
      'data-opacity': (style as { opacity?: number } | undefined)?.opacity,
    },
    children,
  );
/** Each figure field's typing, by its label, to type into from the test. */
const typeInto: Record<string, (text: string) => void> = {};
const FigureInput = ({ value, fontSize, onChangeText, onFocus, accessibilityLabel }: Props) => {
  typeInto[accessibilityLabel as string] = onChangeText as (text: string) => void;
  return createElement('span', { 'data-field': accessibilityLabel as string, 'data-size': fontSize as number, onClick: onFocus as () => void }, value as string);
};

const set = (id: string, setNumber: number, completed: boolean, weight: number | null = null, reps: number | null = null) =>
  ({ id, exercise_id: 'row', set_number: setNumber, weight, reps, rpe: null, completed, exercise: { id: 'row', name: 'Barbell Row', equipment: 'Barbell' } }) as unknown as WorkoutSet;

let previous: setAutofill.PreviousWorkoutSetMap;
let history: MovementHistoryMap;
/** Where a movement never trained before starts, by exercise id (see usePreviousStarts). */
let starts: Record<string, { weight: number; reps: number; from: string; step: number } | null>;
let notes: Record<string, { note: string; workoutId?: string }>;
let note: string | null;
let session: Record<string, unknown>;
let total: number;
/** What makes the movement more than a plain one: a superset or a swap. */
let pairing: Record<string, unknown>;
/** The movement's first set is up, with nothing of it logged yet. */
let fresh: boolean;
let largeText = false;
let screenHeight = 874;
let everySetLogged = false;
let screenOptions: { unstable_headerRightItems?: () => { label: string }[] } = {};
const Screen = ({ options }: { options: typeof screenOptions }) => {
  screenOptions = options;
  return null;
};
let laterMovements: Record<string, unknown>[] = [];
let dragListRenders = 0;
const push = vi.fn();
const stopRest = vi.fn();
const startRest = vi.fn();
const logSet = vi.fn();
const dismissKeyboard = vi.fn();
const announce = vi.fn();
const setSkipped = vi.fn(async (..._skip: unknown[]) => { void _skip; return true; });

/** Barbell Row, set 3 of 3 (or of `total`): two logged at 80 × 8, the third filled in from them. */
function liveSession(total = 3) {
  const sets = fresh
    ? Array.from({ length: total }, (_, index) => set(`s${index + 1}`, index + 1, false))
    : [set('s1', 1, true, 80, 8), set('s2', 2, true, 80, 8), ...Array.from({ length: total - 2 }, (_, index) => set(`s${index + 3}`, index + 3, false))];
  const done = fresh ? 0 : 2;
  const movement = {
    exerciseId: 'row',
    name: 'Barbell Row',
    sets,
    done,
    plan: { target_reps_min: 8, target_reps_max: 10 },
    superset: null,
    substitutesFor: null,
    note,
    skipped: false,
    endedEarly: false,
    added: false,
    ...pairing,
  };
  return {
    workoutId: 'w1',
    date: '2026-11-06',
    dayName: 'Upper A',
    flexible: false,
    startedAt: new Date('2026-11-06T00:23:00'),
    sets,
    doneCount: done,
    movements: [movement, ...laterMovements],
    current: everySetLogged ? null : { movement, set: sets[done], setNumber: done + 1, index: done, blocked: null },
  };
}

const { LARGE_TITLE_FOLD } = loadNativeModule<{ LARGE_TITLE_FOLD: number }>('lib/barTitle.ts', {});
const showActionSheet = vi.fn();
const setEntry = loadNativeModule<Record<string, unknown> & { useEffortScaleStore: { setState: (state: { scale: 'rir' | 'rpe' }) => void } }>('lib/setEntry.ts', {
  '~/lib/choices': { presentChoices: showActionSheet },
  '@/lib/decimalText': decimalText,
  'react-native': { ActionSheetIOS: { showActionSheetWithOptions: showActionSheet } },
  './haptics': { haptics: { tap: vi.fn(), select: vi.fn() } },
  zustand: { create },
});

// The real rule for the figures a set opens with, shared with the page before the workout.
const setDraft = loadNativeModule<Record<string, unknown>>('lib/setDraft.ts', {
  '@/lib/setAutofill': setAutofill,
  './setEntry': setEntry,
  './setTargets': nativeSetTargets,
});

// The real quiet word that skips, shared by the set page and the rest after it.
const { SkipAction } = loadNativeModule<{ SkipAction: (props: Props) => ReactNode }>('components/SkipAction.tsx', {
  'react-native': { Pressable },
  '~/lib/accessibility': { ...silentAccessibility, useLargeText: () => largeText },
  '~/lib/format': format,
  './BlancText': { BlancText: Text },
  './DailyPage': { tap: (run: () => void) => run() },
});

// The real list row, so the Movements list's type is the row's own.
const { Row } = loadNativeModule<{ Row: (props: Props) => ReactNode }>('components/Row.tsx', {
  'expo-symbols': { SymbolView: Empty },
  'react-native': { Pressable, StyleSheet: { hairlineWidth: 0.5 }, View: Box },
  '~/lib/accessibility': silentAccessibility,
  '~/lib/haptics': { haptics: { select: vi.fn(), tap: vi.fn() } },
  '~/theme/blanc': { useBlanc: () => ({}) },
  './BlancText': { BlancText: Text },
  './HoldMenu': { HoldMenu: Box, hasHoldMenu: false, menuAccessibility: () => null, showActionSheet: vi.fn() },
  './SwipeRow': { closeOpenSwipeRow: () => false, useSwipeActions: () => null },
});

// The page a workout was finished from, until its finished block is over it.
const useLeaving = create<{ page: { session: unknown; rest: null } | null }>(() => ({ page: null }));

// The store keeps a set whose save failed, with its numbers; the card reads it from there.
const useAppStore = create(() => ({
  currentWorkout: { id: 'w1', sets: [] },
  unsavedSets: {} as Record<string, unknown>,
  logSet: async (id: string, weight: number, reps: number, rpe?: number) => {
    const settle = (failed: boolean) => useAppStore.setState({
      unsavedSets: failed ? { [id]: { weight, reps, rpe: rpe ?? null, completed: true, completed_at: '2026-11-06T00:30:00.000Z', failed } } : {},
    });
    try {
      await logSet(id, weight, reps, rpe);
      settle(false);
    } catch (error) {
      settle(true);
      throw error;
    }
  },
}));

let root: Root;
let host: HTMLDivElement;

async function open(options: { compile?: boolean; adaptive?: boolean; restAfterLog?: boolean; imports?: Record<string, unknown> } = {}) {
  session = liveSession(total);
  const { default: TrainScreen } = loadNativeModule<{ default: () => ReactNode }>(
    'app/(tabs)/train/index.tsx',
    {
      '~/lib/adaptive': { adaptive: Boolean(options.adaptive) },
      '~/components/DailyTraining': {},
      '~/components/DailyPage': {},
      '~/components/TrainingChrome': { TrainingHeader: Empty },
      '~/components/RestBreak': {},
      '~/components/WorkoutNumbers': {
        WorkoutNumbers: ({ weight, reps, onFocus, bodyweight }: {
          weight: { value: string; onChange: (text: string) => void };
          reps: { value: string; onChange: (text: string) => void };
          onFocus: (field: string) => void;
          bodyweight: boolean;
        }) => createElement('div', null,
          createElement(FigureInput, { value: weight.value, onChangeText: weight.onChange, onFocus: () => onFocus('weight'), accessibilityLabel: bodyweight ? 'Added weight in pounds, optional' : 'Weight in pounds' }),
          createElement(FigureInput, { value: reps.value, onChangeText: reps.onChange, onFocus: () => onFocus('reps'), accessibilityLabel: 'Reps' }),
        ),
      },
      '~/components/WorkoutStage': {
        WorkoutStage: ({ children, editing, cancel, header }: Props) => createElement('div', null,
          header as ReactNode, children, editing ? createElement('button', { onClick: cancel as () => void }, 'Cancel') : null),
        // Busy, its button still takes the press here, as Magic Tap does: the page has to refuse it.
        WorkingSet: ({ line, numbers, cue, extras, message, failed, saving, log, ready }: Props) => createElement('div', { 'data-page': line },
          numbers as ReactNode, cue as ReactNode, extras as ReactNode, message as ReactNode,
          createElement('button', { disabled: !ready, 'aria-busy': Boolean(saving), onClick: log as () => void }, failed ? 'Retry' : 'Log set')),
        FinishStage: () => 'Finish stage',
        EffortChoices: ({ choose }: { choose: (value: number) => void }) => createElement('button', { onClick: () => choose(8) }, '2 left'),
      },
      'expo-router': { router: { push }, Stack: { Screen } },
      zustand: { createStore, useStore },
      'zustand/react/shallow': { useShallow },
      'expo-symbols': { SymbolView: Empty },
      'date-fns': dates,
      'react-native': {
        Alert: { alert: vi.fn(), prompt: vi.fn() },
        Keyboard: { dismiss: dismissKeyboard },
        Pressable,
        RefreshControl: Empty,
        ScrollView: Box,
        StyleSheet: { hairlineWidth: 0.5 },
        TextInput: Empty,
        useWindowDimensions: () => ({ width: 402, height: screenHeight, fontScale: 1, scale: 3 }),
        View: Box,
      },
      'react-native-gesture-handler': { Pressable },
      'react-native-keyboard-controller': { KeyboardStickyView: Box, useKeyboardState: () => 0 },
      'react-native-reanimated': {
        default: { View: AnimatedView },
        LayoutAnimationConfig: Box,
        FadeIn: { duration: () => ({}) },
        FadeOut: { duration: () => ({}) },
        useAnimatedScrollHandler: () => () => {},
        useAnimatedStyle: (style: () => Record<string, unknown>) => style(),
        useSharedValue: (value: number) => ({ value, get: () => value, set: () => undefined }),
      },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) },
      'react-native-worklets': {
        scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
        scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
      },
      '@/lib/accountScope': { captureAccountScope: () => () => true },
      '@/lib/workoutFinish': { hasPendingSetSaves: () => false },
      '~/components/SetSaveNotice': { SetSaveNotice: Empty },
      '@/lib/movementOrder': movementOrder,
      '@/lib/programSummary': programSummary,
      '@/lib/setAutofill': setAutofill,
      '@/lib/warmupPlates': warmupPlates,
      '@/lib/workoutSessions': { TRAINING_WEEK: { weekStartsOn: 1 } },
      '@/stores/appStore': { useAppStore },
      '~/components/BlancText': { BlancText: Text },
      '~/components/Capsule': { Capsule: ({ title, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, title as string) },
      '~/components/Chip': {
        Chip: ({ label, accessibilityLabel, onPress }: Props) =>
          createElement('button', { 'aria-label': accessibilityLabel as string | undefined, onClick: onPress as () => void }, label as string),
      },
      '~/components/DragList': {
        DragList: ({ items }: Props) => {
          dragListRenders += 1;
          return createElement(Box, null, ...(items as { node: ReactNode }[]).map((item) => item.node));
        },
      },
      '~/components/FigureInput': { FigureInput },
      '~/components/Form': { FormNote: Box },
      '~/components/Label': { Label: Box },
      '~/components/LiveClock': { LiveClock: Empty },
      '~/components/PlanCard': { PlanCard: Empty },
      '~/components/StartDay': {},
      '~/components/SkipAction': { SkipAction },
      '~/components/WorkoutDay': {},
      '~/components/Row': { Hairline: Empty, Row },
      '~/components/Section': { Section: Box },
      '~/components/SwipeRow': { SwipeRow: Box },
      '~/components/TabScroll': { scrolledFromRest: (offset: number) => offset + 165, TabScroll: Box, tabBarCover: () => 83 },
      '~/components/Tally': { COMPACT_RISE: 6, Tally: Empty },
      '~/components/UndoBar': { UndoBar: Empty },
      '~/lib/accessibility': { ...silentAccessibility, useLargeText: () => largeText },
      '~/lib/accountData': { useAccountDay: () => '2026-11-06', useAccountRefresh: () => ({ refreshing: false, refresh: vi.fn() }) },
      '~/lib/beatLastTime': { gainOnLastTime: () => null },
      '~/lib/barTitle': { LARGE_TITLE_FOLD },
      '~/lib/finishWorkout': { useFinishWorkout: () => ({ finish: vi.fn(), closing: false }), useLeaving },
      '~/lib/workoutBar': { useWorkoutBarShown: create(() => ({ shown: false })) },
      '~/lib/format': format,
      '~/lib/haptics': { haptics: { beat: vi.fn(), error: vi.fn(), select: vi.fn(), success: vi.fn(), tap: vi.fn() } },
      '~/lib/motion': { rowLayout: {} },
      '~/lib/movement': {
        confirmRemoveMovement: vi.fn(),
        errorMessage: () => '',
        renameSession: vi.fn(),
        reorderMovements: vi.fn(),
        setSkipped,
      },
      '~/lib/rest': {
        restSecondsFor: () => 90,
        startRest,
        stopRest,
        useRestStore: create(() => ({ session: options.adaptive ? null : { workoutId: 'w1', startedAt: 'earlier' } })),
      },
      '~/lib/session': {
        liveSessionModel: () => session,
        useFocusStore: create(() => ({ exerciseId: null, focus: vi.fn(), hold: vi.fn() })),
        usePreviousNotes: () => notes,
        usePreviousHistory: () => history,
        usePreviousStarts: () => starts,
        usePreviousTargets: () => previous,
        useSessionModel: () => session,
        useStartSession: () => ({ starting: null, start: vi.fn() }),
      },
      '~/lib/sessionModel': { afterLoggedSet: () => ({ nextExerciseId: null, rest: Boolean(options.restAfterLog) }) },
      '~/lib/setEntry': setEntry,
      '~/lib/setDraft': setDraft,
      '~/lib/setTargets': nativeSetTargets,
      '~/lib/today': { useFinishedToday: () => undefined, useTodayPlan: () => ({}) },
      '~/lib/weekFit': { useWeekFitLookup: () => undefined },
      '~/lib/warmup': { useBarWeight: () => 45 },
      '~/lib/earlyAccess': { useEarlyAccess: () => false },
      '~/platform/devLaunch': { devScrollTrace: { enabled: false } },
      '~/theme/blanc': { space: { gutter: 16, inset: 16, section: 26 }, type: { field: {} }, useBlanc: () => ({}) },
      ...options.imports,
    },
    options,
  );
  const redraw = async () => act(async () => {
    root.render(createElement(TrainScreen));
  });
  await redraw();
  return redraw;
}

/** The two captions under the figures, weight then reps: what is written, what VoiceOver hears, and whether they show. */
const captions = () =>
  [...host.querySelectorAll<HTMLElement>('[data-variant="meta"]')].map((caption) => ({
    text: caption.textContent?.trim() ?? '',
    spoken: caption.getAttribute('aria-label'),
    shown: caption.dataset.opacity === '1' && caption.getAttribute('aria-hidden') !== 'true',
  }));
const type = async (field: 'Weight in pounds' | 'Reps', text: string) => {
  await act(async () => typeInto[field](text));
};
const textNamed = (words: string) => [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent === words);

beforeEach(() => {
  screenHeight = 874;
  total = 3;
  fresh = false;
  dragListRenders = 0;
  push.mockClear();
  stopRest.mockClear();
  startRest.mockClear();
  logSet.mockReset();
  useAppStore.setState({ unsavedSets: {} });
  setSkipped.mockClear();
  pairing = {};
  note = null;
  notes = {};
  previous = { row: { 1: { weight: 80, reps: 8, rpe: null }, 2: { weight: 80, reps: 8, rpe: null }, 3: { weight: 80, reps: 8, rpe: null } } };
  history = {};
  starts = {};
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it.each([[667, 64], [874, 72]])('fits the set above the number pad at a screen height of %d', async (height, size) => {
  screenHeight = height;
  await open();
  const sizes = () => [...host.querySelectorAll<HTMLElement>('[data-field]')].map((field) => Number(field.dataset.size));
  expect(sizes()).toEqual([size, size]);
  await type('Weight in pounds', '122.5');
  await type('Reps', '10');
  expect(sizes()).toEqual([56, 56]);
});

describe('the "last" captions under Train\'s figures', () => {
  it('hide while the fields hold last time\'s figures, keeping their line', async () => {
    await open();
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('80');
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('8');
    const [weight, reps] = captions();
    expect(weight).toEqual({ text: '', spoken: null, shown: false });
    expect(reps).toEqual({ text: '', spoken: null, shown: false });
  });

  it('show, and are spoken, while a field differs from last time', async () => {
    previous.row[3] = { weight: 85, reps: 10, rpe: null };
    await open();
    expect(captions()).toEqual([
      { text: 'last 85', spoken: 'Last time, 85 pounds', shown: true },
      { text: 'last 10', spoken: 'Last time, 10 reps', shown: true },
    ]);
  });

  it('come back once a field is edited away from last time, and hide again on return', async () => {
    await open();
    await type('Reps', '9');
    expect(captions()[1]).toEqual({ text: 'last 8', spoken: 'Last time, 8 reps', shown: true });
    // The weight still matches: its caption stays hidden.
    expect(captions()[0].shown).toBe(false);
    await type('Reps', '8');
    expect(captions()[1].shown).toBe(false);
    await type('Weight in pounds', '');
    expect(captions()[0]).toEqual({ text: 'last 80', spoken: 'Last time, 80 pounds', shown: true });
    // "80,0" is still 80.
    await type('Weight in pounds', '80,0');
    expect(captions()[0].shown).toBe(false);
  });
});

describe('the set card\'s target', () => {
  const targetLine = () => [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent?.startsWith('Target'));

  beforeEach(() => {
    fresh = true;
    previous = { row: { 1: { weight: 80, reps: 9, rpe: null }, 2: { weight: 80, reps: 9, rpe: null }, 3: { weight: 80, reps: 8, rpe: null } } };
    history = { row: [{ workoutId: 'w0', date: '2026-11-03', sets: [{ weight: 80, reps: 9 }, { weight: 80, reps: 9 }, { weight: 80, reps: 8 }] }] };
  });

  it('fills the fields with the target and says why in one line, with no last-time captions', async () => {
    await open();
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('80');
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('10');
    expect(targetLine()?.textContent).toBe('Target · one more rep than last time');
    expect(captions().map((caption) => caption.shown)).toEqual([false, false]);
    const name = [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => pressable.getAttribute('aria-label')?.startsWith('Barbell Row'))!;
    expect(name.getAttribute('aria-label')).toContain('Target, one more rep than last time');
  });

  it('shows the target under a field edited away from it, in place of last time', async () => {
    await open();
    await type('Reps', '12');
    expect(targetLine()?.textContent).toBe('Target · one more rep than last time');
    expect(captions()[1]).toEqual({ text: 'target 10', spoken: 'Target, 10 reps', shown: true });
  });

  it('keeps the next set still and readable while acknowledging the last one', async () => {
    await open();
    const log = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Log set')!;
    await act(async () => log.click());
    const feedback = textNamed('Set 1 · Target hit');
    expect(feedback?.closest('[data-position="absolute"]')).toBeTruthy();
    expect(targetLine()?.textContent).toBe('Target · one more rep than last time');
    await type('Reps', '12');
    expect(textNamed('Set 1 · Target hit')).toBeUndefined();
    expect(captions()[1].text).toBe('target 10');
  });

  it('keeps the header block\'s fade with the target line inside it', async () => {
    await open();
    const faded = [...host.querySelectorAll<HTMLElement>('[data-fades]')];
    expect(faded[0].textContent).toContain('Target · one more rep than last time');
  });

  it('labels the planned range when the personalized target is outside it', async () => {
    pairing = { plan: { target_reps_min: 12, target_reps_max: 15 } };
    await open();
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('10');
    expect(host.textContent).toContain('12–15 reps planned');
  });

  it('keeps the reason at the accessibility sizes, free to wrap', async () => {
    largeText = true;
    try {
      await open();
      expect(targetLine()?.textContent).toBe('Target · one more rep than last time');
    } finally {
      largeText = false;
    }
  });

  it('gives the one quiet line to a note, the reason still in the spoken name', async () => {
    notes = { row: { note: 'Straps on the last set', workoutId: 'w0' } };
    await open();
    expect(targetLine()).toBeUndefined();
    expect(host.textContent).toContain('Straps on the last set');
    const name = [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => pressable.getAttribute('aria-label')?.startsWith('Barbell Row'))!;
    expect(name.getAttribute('aria-label')).toContain('Target, one more rep than last time');
  });

  it('shows last time\'s note only when it was written the last time, labelled as such', async () => {
    notes = { row: { note: 'Smith today.', workoutId: 'w-august' } };
    await open();
    expect(host.textContent).not.toContain('Smith today.');
    expect(targetLine()?.textContent).toBe('Target · one more rep than last time');
    act(() => root.unmount());
    root = createRoot(host);
    notes = { row: { note: 'Smith today.', workoutId: 'w0' } };
    await open();
    const shown = textNamed('Last time · Smith today.')!;
    expect(shown.getAttribute('aria-label')).toBe('Your note last time: Smith today.');
  });

  it('shows no target under a weight far from it', async () => {
    await open();
    await type('Weight in pounds', '30');
    expect(captions().map((caption) => caption.shown)).toEqual([false, false]);
    await type('Weight in pounds', '75');
    expect(captions()[0]).toEqual({ text: 'target 80', spoken: 'Target, 80 pounds', shown: true });
  });

  it('names a later movement\'s target in its row, spoken with units', async () => {
    const press = { ...set('p1', 1, false), exercise_id: 'press', exercise: { id: 'press', name: 'Overhead Press', equipment: 'Barbell' } } as unknown as WorkoutSet;
    laterMovements = [{
      exerciseId: 'press', name: 'Overhead Press', sets: [press], done: 0, plan: { target_reps_min: 8, target_reps_max: 12 },
      superset: null, substitutesFor: null, note: null, skipped: false, endedEarly: false,
    }];
    history = { ...history, press: [{ workoutId: 'w0', date: '2026-11-03', sets: [{ weight: 60, reps: 10 }] }] };
    try {
      await open();
      const row = [...host.querySelectorAll<HTMLElement>('[aria-label]')].find((element) => element.getAttribute('aria-label')?.startsWith('Overhead Press'))!;
      expect(row.textContent).toContain('target 60 × 11');
      expect(row.getAttribute('aria-label')).toContain('target 60 pounds × 11 reps');
    } finally {
      laterMovements = [];
    }
  });

  it('asks a movement never trained before for its own first weight, then follows that set', async () => {
    history = {};
    previous = {};
    starts = { row: null };
    await open();
    const line = [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent?.startsWith('First time'));
    expect(line?.textContent).toBe('First time · pick a weight you could do 10 times');
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('');
    expect(targetLine()).toBeUndefined();
    const name = [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => pressable.getAttribute('aria-label')?.startsWith('Barbell Row'))!;
    expect(name.getAttribute('aria-label')).toContain('First time, pick a weight you could do 10 times');
  });

  it('starts a movement never trained before from a close relative, named, as a start and not a target', async () => {
    history = {};
    previous = {};
    starts = { row: { weight: 100, reps: 8, from: 'Pendlay Row', step: 5 } };
    await open();
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('100');
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('8');
    const line = [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent?.startsWith('First time'));
    expect(line?.textContent).toBe('First time · light, from your Pendlay Row');
    expect(targetLine()).toBeUndefined();
    await type('Reps', '11');
    expect(captions()[1]).toEqual({ text: 'start 8', spoken: 'Start, 8 reps', shown: true });
  });

  it('is absent with no history, leaving last time in the fields', async () => {
    history = {};
    await open();
    expect(targetLine()).toBeUndefined();
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('9');
  });
});

describe('finishing', () => {
  const headerLabels = () => screenOptions.unstable_headerRightItems?.().map((item) => item.label) ?? [];

  it('keeps Finish in the bar while sets are left, to end early', async () => {
    await open();
    expect(headerLabels()).toContain('Finish');
  });

  it('gives one finish action once every set is logged: the card\'s, not the bar\'s', async () => {
    everySetLogged = true;
    try {
      await open();
      expect(host.textContent).toContain('All sets logged');
      expect(host.textContent).toContain('Finish workout');
      expect(headerLabels()).not.toContain('Finish');
      expect(headerLabels()).toContain('Rest timer');
    } finally {
      everySetLogged = false;
    }
  });

  it('stays up once the workout is closed, until the finished block is over it', async () => {
    const redraw = await open();
    const [finished, shown] = [session, host.textContent];
    try {
      useLeaving.setState({ page: { session: finished, rest: null } });
      session = null as never;
      await redraw();
      expect(shown).toContain('Barbell Row');
      expect(host.textContent).toBe(shown);
    } finally {
      session = finished;
      act(() => useLeaving.setState({ page: null }));
    }
  });
});

describe('the set card under the collapsed bar', () => {
  it('fades its whole header block (name, set line and notes) together, and not the figures', async () => {
    note = 'Bench at notch 4';
    notes = { row: { note: 'Straps on the last set', workoutId: 'w0' } };
    history = { row: [{ workoutId: 'w0', date: '2026-11-03', sets: [{ weight: 80, reps: 8 }] }] };
    await open();
    const faded = [...host.querySelectorAll<HTMLElement>('[data-fades]')];
    expect(faded).toHaveLength(1);
    const block = faded[0].textContent ?? '';
    for (const words of ['Barbell Row', 'Set 3 of 3', '8–10 reps', 'Bench at notch 4', 'Last time · Straps on the last set']) expect(block).toContain(words);
    expect(faded[0].querySelector('[data-field]')).toBeNull();
  });
});

describe('the set card\'s rep target', () => {
  it.each([
    ['a superset', { superset: { groupId: 'g1', role: 'A', partnerId: 'curl', partnerName: 'Hammer Curl' } }, 'superset with Hammer Curl'],
    ['a swapped movement', { substitutesFor: { exercise_id: 'bench', exercise_name: 'Bench Press', notes: null } }, 'instead of Bench Press'],
  ])('still shows, and says, the target reps for %s', async (_case, extra, context) => {
    pairing = extra;
    await open();
    const line = [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent?.startsWith('Set 3 of 3'))!;
    expect(line.textContent).toBe(`Set 3 of 3 · ${context} · 8–10 reps`);
    const name = [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => pressable.getAttribute('aria-label')?.startsWith('Barbell Row'))!;
    expect(name.getAttribute('aria-label')).toContain('8 to 10 reps');
  });
});

describe('the set card\'s type', () => {
  it('sets the notes at the set line\'s size and tone', async () => {
    note = 'Bench at notch 4';
    notes = { row: { note: 'Straps on the last set', workoutId: 'w0' } };
    history = { row: [{ workoutId: 'w0', date: '2026-11-03', sets: [{ weight: 80, reps: 8 }] }] };
    await open();
    const line = [...host.querySelectorAll<HTMLElement>('span')].find((span) => span.textContent?.startsWith('Set 3 of 3'))!;
    expect(line.dataset.variant).toBe('secondary');
    expect(line.dataset.tone).toBe('graphite');
    for (const words of ['Bench at notch 4', 'Last time · Straps on the last set']) {
      const shown = textNamed(words)!;
      expect({ variant: shown.dataset.variant, tone: shown.dataset.tone }).toEqual({ variant: line.dataset.variant, tone: line.dataset.tone });
    }
  });
});

describe('the set card\'s quiet action', () => {
  const action = () => [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => /^(Skip|End) /.test(pressable.getAttribute('aria-label') ?? ''))!;

  it('says "Skip last set" with one set of the movement to go, and names what it keeps', async () => {
    await open();
    expect(action().textContent).toBe('Skip last set');
    expect(action().getAttribute('aria-label')).toBe('Skip the last set of Barbell Row, keeping 2 of 3 sets');
  });

  it('keeps "End early" with more than one set to go', async () => {
    total = 4;
    await open();
    expect(action().textContent).toBe('End early');
    expect(action().getAttribute('aria-label')).toBe('End Barbell Row early, keeping 2 of 4 sets');
  });
});

describe('the Movements row up now', () => {
  it('reads as current: a medium title, as a row with a detail line has, over "Now" alone', async () => {
    await open();
    const row = [...host.querySelectorAll<HTMLElement>('[data-pressable]')].find((pressable) => pressable.getAttribute('aria-label')?.startsWith('Barbell Row, Now'))!;
    expect(row.getAttribute('aria-label')).toBe('Barbell Row, Now, 2 of 3 sets done');
    const [title, detail, ...more] = [...row.querySelectorAll<HTMLElement>('span')];
    expect({ text: title.textContent, variant: title.dataset.variant, tone: title.dataset.tone }).toEqual({ text: 'Barbell Row', variant: 'bodyStrong', tone: 'ink' });
    expect({ text: detail.textContent, variant: detail.dataset.variant, tone: detail.dataset.tone }).toEqual({ text: 'Now', variant: 'secondary', tone: 'graphite' });
    expect(more).toEqual([]);
  });
});

describe('the set card\'s warm-up and plates', () => {
  const chips = () => [...host.querySelectorAll<HTMLButtonElement>('button')].map((button) => button.textContent);
  const chip = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === label)!;

  it('offers warm-ups before a barbell movement\'s first set, opening them at the weight typed', async () => {
    fresh = true;
    await open();
    expect(chips()).toEqual(['Add RIR', 'Warm-up', 'Log set']);
    expect(chip('Warm-up').getAttribute('aria-label')).toBe('Warm-up sets');
    await act(async () => chip('Warm-up').click());
    expect(push).toHaveBeenCalledWith({ pathname: '/warm-up', params: { id: 'row', weight: '80' } });
  });

  it('never carries an RPE over from last time: the person rates each set', async () => {
    fresh = true;
    previous = { row: { 1: { weight: 80, reps: 8, rpe: 8 }, 2: { weight: 80, reps: 8, rpe: 8.5 }, 3: { weight: 80, reps: 8, rpe: 9 } } };
    await open();
    expect(chips()[0]).toBe('Add RIR');
  });

  it('offers the plates on later sets, and nothing at or under the bar', async () => {
    await open();
    expect(chips()).toEqual(['Add RIR', 'Plates', 'Log set']);
    expect(chip('Plates').getAttribute('aria-label')).toBe('Plates for 80 pounds');
    await type('Weight in pounds', '45');
    expect(chips()).toEqual(['Add RIR', 'Log set']);
    await type('Weight in pounds', '');
    expect(chips()).toEqual(['Add RIR', 'Log set']);
  });

  it('keeps warm-ups off a first set too light to ramp up to', async () => {
    fresh = true;
    await open();
    await type('Weight in pounds', '50');
    // Only 5 lb over the bar: no warm-up, but the plates still help.
    expect(chips()).toEqual(['Add RIR', 'Plates', 'Log set']);
  });
});

describe('adaptive set logging', () => {
  const control = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button, [data-pressable]')].find((button) => button.textContent === label)!;
  const field = (label: string) => host.querySelector<HTMLElement>(`[data-field="${label}"]`)!;

  it('cancels the entire keyboard visit, preserving a prior adjustment and the effort rating', async () => {
    await open({ adaptive: true, compile: true });
    await type('Weight in pounds', '85');
    await act(async () => control('Add RIR').click());
    await act(async () => control('2 left').click());
    await act(async () => field('Weight in pounds').click());
    await type('Weight in pounds', '102.5');
    await act(async () => field('Reps').click());
    await type('Reps', '12');
    await act(async () => control('Cancel').click());
    expect(field('Weight in pounds').textContent).toBe('85');
    expect(field('Reps').textContent).toBe('8');
    expect(logSet).not.toHaveBeenCalled();
    await act(async () => control('Log set').click());
    expect(logSet).toHaveBeenCalledExactlyOnceWith('s3', 85, 8, 8);
  });

  it('blocks incomplete entries, keeps a failed draft and only starts rest after a successful retry', async () => {
    await open({ adaptive: true, restAfterLog: true });
    await type('Weight in pounds', '1,2.5');
    expect(control('Log set').disabled).toBe(true);
    await type('Weight in pounds', '82,5');
    await type('Reps', '7.5');
    expect(control('Log set').disabled).toBe(true);
    await type('Reps', '9');
    logSet.mockRejectedValueOnce(new Error('offline'));
    await act(async () => control('Log set').click());
    expect(logSet).toHaveBeenCalledExactlyOnceWith('s3', 82.5, 9, undefined);
    expect(startRest).not.toHaveBeenCalled();
    // The logged number, written as the app writes it.
    expect(field('Weight in pounds').textContent).toBe('82.5');
    expect(field('Reps').textContent).toBe('9');
    await act(async () => control('Retry').click());
    expect(logSet).toHaveBeenCalledTimes(2);
    expect(startRest).toHaveBeenCalledExactlyOnceWith('row', 's3', expect.any(Date));
  });

  it('skips what is left of the movement from the set page, saying how much goes and what stays', async () => {
    total = 4;
    await open({ adaptive: true, compile: true });
    const skip = control('Skip last 2 sets');
    expect(skip.getAttribute('aria-label')).toBe('Skip last 2 sets of Barbell Row, keeping 2 of 4');
    await act(async () => skip.click());
    expect(setSkipped).toHaveBeenCalledExactlyOnceWith('w1', expect.objectContaining({ exerciseId: 'row' }), true);
    // Another movement is still up, so a rest in progress carries on for it.
    expect(stopRest).not.toHaveBeenCalled();
  });

  it('leaves rest handling to the shared skip so Undo can restore it', async () => {
    fresh = true;
    await open({ adaptive: true });
    setSkipped.mockImplementationOnce(async () => {
      session = { ...session, current: null };
      return true;
    });
    await act(async () => control('Skip movement').click());
    expect(setSkipped).toHaveBeenCalledOnce();
    expect(stopRest).not.toHaveBeenCalled();
  });
});

// The app's own store, session and rest under the card, with each save answered by the test.
describe('logging a set before its save has landed', () => {
  type Rest = {
    useRestStore: { getState: () => { session: restTimer.RestTimerSession | null } };
    startRest: (exerciseId: string | null) => void;
    stopRest: () => void;
    restSecondsFor: (exerciseId: string) => number;
  };
  type Session = { liveSessionModel: () => sessionModel.SessionModel | null } & Record<string, unknown>;
  const TAP = new Date('2026-12-24T18:00:00.000Z');
  let rest: Rest;
  let live: Session;

  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === label)!;
  const press = (label: string) => act(async () => button(label).click());
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const answer = (index: number, how: 'save' | 'fail') => act(async () => writes[index][how]());
  const up = () => live.liveSessionModel()?.current?.set.id;
  const field = (label: string) => host.querySelector<HTMLElement>(`[data-field="${label}"]`)?.textContent;
  const resting = () => rest.useRestStore.getState().session;
  /** The set the page shows, with its weight. */
  const page = () => [host.querySelector<HTMLElement>('[data-page]')?.dataset.page, field('Weight in pounds')];
  /** What a slow save holds the logged set's page for, before the next set comes up. */
  const HOLD = 1_200;
  const row = (id: string) => realAppStore.getState().currentWorkout!.sets.find((entry) => entry.id === id)!;

  async function start(adaptive = true) {
    const auth = { useAuthStore: create(() => ({ user: { id: 'me' } })) };
    live = loadNativeModule<Session>('lib/session.ts', {
      'react-native': { Alert: { alert: vi.fn() } }, zustand: { create }, '@/lib/appVisibility': {}, '@/lib/exerciseLibrary': {},
      '@/lib/firstTimeTargets': {}, '@/lib/movementHistory': {}, '@/lib/previousSetTargets': {},
      '@/stores/appStore': { useAppStore: realAppStore }, '@/stores/authStore': auth, './accountData': {}, './adaptive': { adaptive },
      './haptics': {}, './lineup': {}, './sessionModel': sessionModel,
    });
    rest = loadNativeModule<Rest>('lib/rest.ts', {
      'react-native': {}, zustand: { create }, '@/lib/exerciseLibrary': { peekExerciseLibrary: () => [] },
      '@/lib/restPreferences': restPreferences, '@/lib/restTimer': restTimer, '@/lib/restTimerWorkoutGuard': {},
      '@/stores/appStore': { useAppStore: realAppStore }, '@/stores/authStore': auth,
      '~/platform/liveActivity': {}, '~/platform/restNotifications': {}, '../../modules/hyper-activity': {},
      './session': live, './haptics': {}, './accessibility': silentAccessibility, './adaptive': { adaptive }, './restControls': {},
    });
    const { SetSaveNotice } = loadNativeModule<{ SetSaveNotice: (props: Props) => ReactNode }>('components/SetSaveNotice.tsx', {
      'react-native': { View: Box }, 'react-native-reanimated': { default: { View: Box }, FadeIn: { duration: () => ({}) } },
      './BlancText': { BlancText: Text },
      './DailyPage': { TextAction: ({ label, spoken, onPress }: Props) => createElement('button', { 'aria-label': spoken as string, onClick: onPress as () => void }, label as string) },
    });
    const redraw = await open({
      adaptive,
      imports: {
        '@/lib/accountScope': accountScope,
        '@/lib/workoutFinish': workoutFinish,
        '@/stores/appStore': { useAppStore: realAppStore },
        '~/lib/accessibility': { ...silentAccessibility, announce },
        '~/components/SetSaveNotice': { SetSaveNotice },
        '~/components/RestBreak': { RestBreak: () => 'Resting', toggleRest: vi.fn() },
        '~/components/TrainingChrome': { TrainingHeader: Empty },
        '~/lib/rest': rest,
        '~/lib/session': { ...live, usePreviousNotes: () => notes, usePreviousHistory: () => history, usePreviousStarts: () => starts, usePreviousTargets: () => previous },
        '~/lib/sessionModel': sessionModel,
      },
    });
    return redraw;
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: TAP });
    localStorage.clear();
    writes.length = 0;
    const press1 = { ...set('p1', 1, false), exercise_id: 'press', exercise: { id: 'press', name: 'Overhead Press', equipment: 'Barbell' } } as unknown as WorkoutSet;
    realAppStore.setState({
      unsavedSets: {},
      currentWorkout: {
        id: 'w1', user_id: 'me', split_day_id: 'day', date: '2026-12-24', notes: null, completed: false, created_at: TAP.toISOString(),
        sets: [set('s1', 1, false), set('s2', 2, false), set('s3', 3, false), press1].map((entry) => ({ ...entry, completed_at: null })),
      } as unknown as Workout,
    });
  });
  afterEach(async () => {
    act(() => root.unmount());
    // Nothing a test left on its way may land in the next one.
    writes.forEach((write) => write.fail());
    await vi.advanceTimersByTimeAsync(0);
    realAppStore.setState({ currentWorkout: null });
    vi.useRealTimers();
  });

  it('keeps a logged set up until its rest, so the next one never flashes by', async () => {
    await start();
    await type('Weight in pounds', '82.5');
    const seen: unknown[] = [];
    const stop = new MutationObserver(() => seen.push(...page()));
    stop.observe(host, { subtree: true, childList: true, characterData: true, attributes: true });
    await press('Log set');
    expect(row('s1')).toMatchObject({ weight: 82.5, reps: 8, completed: true });
    expect(page()).toEqual(['Set 1 of 3', '82.5']);
    expect(button('Log set').getAttribute('aria-busy')).toBe('true');
    await wait(HOLD - 100);
    expect(page()).toEqual(['Set 1 of 3', '82.5']);
    await answer(0, 'save');
    stop.disconnect();
    expect(host.textContent).toContain('Resting');
    expect(seen).not.toContain('Set 2 of 3');
    await act(async () => rest.stopRest());
    expect(page()[0]).toBe('Set 2 of 3');
    expect(button('Log set').getAttribute('aria-busy')).toBe('false');
  });

  it('brings up the next set when the save is slow, and its numbers can be changed', async () => {
    await start();
    await press('Log set');
    await wait(HOLD);
    expect(page()[0]).toBe('Set 2 of 3');
    await type('Weight in pounds', '95');
    expect(field('Weight in pounds')).toBe('95');
  });

  it('never leaves a set that fails at once for want of a signal', async () => {
    await start();
    await type('Weight in pounds', '82.5');
    await press('Log set');
    await wait(1_000);
    expect(page()).toEqual(['Set 1 of 3', '82.5']);
    await answer(0, 'fail');
    expect(page()).toEqual(['Set 1 of 3', '82.5']);
    expect(button('Retry').getAttribute('aria-busy')).toBe('false');
    expect(host.textContent).toContain('Not saved. Your numbers are kept.');
    // Theirs to change again, and logged as changed.
    await type('Weight in pounds', '85');
    await press('Retry');
    expect(writes[1]).toMatchObject({ id: 's1', values: { weight: 85, reps: 8 } });
  });

  it('keeps the set up now when an older save lands', async () => {
    await start();
    await press('Log set');
    await wait(5_000);
    await press('Log set');
    await answer(0, 'save');
    expect(page()[0]).toBe('Set 2 of 3');
    await answer(1, 'save');
    expect(host.textContent).toContain('Resting');
  });

  it('moves on at the tap when no rest follows the set', async () => {
    const { currentWorkout } = realAppStore.getState();
    // The last set planned: nothing is left to rest for.
    realAppStore.setState({ currentWorkout: { ...currentWorkout!, sets: currentWorkout!.sets.slice(0, 1) } });
    await start();
    await press('Log set');
    expect(host.querySelector('[data-page]')).toBeNull();
    expect(host.textContent).toContain('Finish stage');
  });

  it('counts a set as logged at the tap, and rests only once the save lands, counted from the tap', async () => {
    await start();
    await press('Log set');
    expect(row('s1')).toMatchObject({ weight: 80, reps: 8, completed: true });
    expect(up()).toBe('s2');
    await wait(1_500);
    expect(resting()).toBeNull();
    await answer(0, 'save');
    expect(resting()).toMatchObject({ startedAt: TAP.toISOString(), exerciseId: 'row', loggedSetId: 's1' });
    expect(host.textContent).toContain('Resting');
  });

  it('comes back to a set that did not save, with its numbers and Retry, and starts no rest', async () => {
    await start();
    await type('Weight in pounds', '82.5');
    await press('Log set');
    expect(field('Weight in pounds')).toBe('82.5');
    await wait(1_000);
    await answer(0, 'fail');
    expect(up()).toBe('s1');
    expect(row('s1')).toMatchObject({ weight: null, reps: null, completed: false, completed_at: null });
    expect([field('Weight in pounds'), field('Reps')]).toEqual(['82.5', '8']);
    expect(resting()).toBeNull();
    await wait(30_000);
    await press('Retry');
    expect(up()).toBe('s2');
    await answer(1, 'save');
    // Done when it was first logged, and the rest runs from the Retry that saved it.
    expect(writes.map(({ at }) => at)).toEqual([TAP.toISOString(), TAP.toISOString()]);
    expect(resting()?.startedAt).toBe(new Date(TAP.getTime() + 31_000).toISOString());
  });

  it('comes back from the next movement too, when nothing there was touched', async () => {
    const { currentWorkout } = realAppStore.getState();
    realAppStore.setState({ currentWorkout: { ...currentWorkout!, sets: currentWorkout!.sets.map((entry) => (/s[12]/.test(entry.id) ? { ...entry, weight: 80, reps: 8, completed: true, completed_at: '2026-12-24T17:50:00.000Z' } : entry)) } });
    await start();
    await press('Log set');
    expect(up()).toBe('p1');
    await answer(0, 'fail');
    expect(up()).toBe('s3');
    expect(button('Retry')).toBeTruthy();
  });

  it('marks the last set on the set page as saving until it lands', async () => {
    const { WorkoutStage } = loadNativeModule<{ WorkoutStage: (props: Props) => ReactNode }>('components/WorkoutStage.tsx', {
      'expo-router': { router: { push } }, 'expo-symbols': { SymbolView: ({ name }: Props) => createElement('i', null, name as string) },
      'react-native': { Keyboard: { addListener: () => ({ remove: () => undefined }) }, Pressable, View: Box },
      'react-native-reanimated': {
        default: { View: Box }, useAnimatedStyle: () => ({}), makeMutable: () => ({}),
        FadeIn: { delay: () => ({ duration: () => ({}) }) }, FadeOut: { duration: () => ({}) },
      },
      '~/lib/accessibility': silentAccessibility, '~/lib/haptics': {}, '~/lib/pourModel': {}, '~/lib/sessionModel': sessionModel,
      '~/lib/workoutBar': {}, '~/lib/setEntry': setEntry, '~/theme/blanc': { useBlanc: () => ({}) }, './BlancText': { BlancText: Text },
      './DailyPage': { usePageHeight: () => 700, Rule: Empty, row: {}, between: {}, pageInset: {} }, '~/lib/format': format,
      './TabScroll': { tabBarCover: () => 83, TabScroll: Box }, './Tally': { Tally: Empty }, './useKeyboardFrame': { useKeyboardFrame: () => ({}) }, './WorkoutGlass': {},
    });
    await start();
    await press('Log set');
    const page = document.createElement('div');
    const pageRoot = createRoot(page);
    const draw = () => act(async () => pageRoot.render(createElement(WorkoutStage, {
      session: live.liveSessionModel(), unsaved: realAppStore.getState().unsavedSets, list: false, resting: false, editing: null,
    })));
    const last = () => page.querySelector('[aria-label^="Edit last set"]')!;
    await draw();
    expect(last().getAttribute('aria-label')).toBe('Edit last set, Barbell Row, 80 lb × 8');
    await wait(2_100);
    await draw();
    expect(last().getAttribute('aria-label')).toBe('Edit last set, Barbell Row, 80 lb × 8, still saving');
    expect(last().textContent).toContain('Saving');
    expect(last().textContent).not.toContain('checkmark');
    await answer(0, 'save');
    await draw();
    expect(last().textContent).not.toContain('Saving');
    act(() => pageRoot.unmount());
  });

  it('keeps the set being filled in when an earlier one fails, and saves that one from its notice', async () => {
    await start();
    await press('Log set');
    await wait(HOLD);
    await type('Weight in pounds', '95');
    await answer(0, 'fail');
    expect(up()).toBe('s2');
    expect(field('Weight in pounds')).toBe('95');
    expect(host.textContent).toContain('Barbell Row, set 1 not saved');
    expect(button('Retry').getAttribute('aria-label')).toBe('Retry Barbell Row, set 1');
    await press('Retry');
    expect(writes[1]).toMatchObject({ id: 's1', values: { weight: 80, reps: 8 }, at: TAP.toISOString() });
    await answer(1, 'save');
    expect(host.textContent).not.toContain('not saved');
    expect(up()).toBe('s2');
    expect(field('Weight in pounds')).toBe('95');
    // They have been lifting since: this is not a new rest.
    expect(resting()).toBeNull();
  });

  it('starts no rest for a set already followed by another, then rests from the later one', async () => {
    await start();
    await press('Log set');
    await wait(5_000);
    await press('Log set');
    expect(up()).toBe('s3');
    await answer(0, 'save');
    expect(resting()).toBeNull();
    await answer(1, 'save');
    expect(resting()).toMatchObject({ startedAt: new Date(TAP.getTime() + 5_000).toISOString(), loggedSetId: 's2' });
  });

  it('starts no rest when an older set is saved after a later one was logged and rested', async () => {
    await start();
    await press('Log set');
    await wait(HOLD);
    await type('Weight in pounds', '95');
    await answer(0, 'fail');
    await wait(60_000);
    await press('Log set');
    await answer(1, 'save');
    expect(resting()?.loggedSetId).toBe('s2');
    await wait(100_000);
    await act(async () => rest.stopRest());
    expect(up()).toBe('s1');
    await press('Retry');
    await answer(2, 'save');
    expect(row('s1').completed).toBe(true);
    expect(resting()).toBeNull();
  });

  it('keeps a rest started after a set that is only saved by a later Retry', async () => {
    await start();
    await press('Log set');
    await answer(0, 'fail');
    await wait(10_000);
    await act(async () => rest.startRest('row'));
    const theirs = resting();
    await press('Retry');
    await answer(1, 'save');
    expect(resting()).toBe(theirs);
  });

  it.each([true, false])('keeps the figures in a field opened before an earlier set failed (new layout %s)', async (adaptive) => {
    previous = {};
    history = {};
    await start(adaptive);
    await type('Weight in pounds', '95');
    await type('Reps', '8');
    await press('Log set');
    await wait(HOLD);
    const figures = () => [field('Weight in pounds'), field('Reps')];
    // Taken from set 1: there is no target and no last time.
    expect([up(), ...figures()]).toEqual(['s2', '95', '8']);
    await act(async () => host.querySelector<HTMLElement>('[data-field="Reps"]')!.click());
    await answer(0, 'fail');
    expect([up(), ...figures()]).toEqual(['s2', '95', '8']);
    if (!adaptive) return;
    // Cancel goes back to what was there when it opened.
    await type('Reps', '12');
    await press('Cancel');
    expect(figures()).toEqual(['95', '8']);
  });

  it('offers the numbers a set was last corrected to, not the ones first logged on the card', async () => {
    await start();
    await press('Log set');
    await answer(0, 'fail');
    // From the movement's sheet, over this page.
    const correction = realAppStore.getState().logSet('s1', 110, 6).catch(() => undefined);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await answer(1, 'fail');
    await correction;
    expect([up(), field('Weight in pounds'), field('Reps')]).toEqual(['s1', '110', '6']);
  });

  describe('once the signal is back', () => {
    let stop: () => void;
    let signal: boolean;
    beforeEach(() => {
      signal = false;
      // With no signal iOS refuses the check at once.
      stop = watchSignal(async () => { if (!signal) throw new TypeError('Network request failed'); return true; });
    });
    afterEach(() => stop());
    /** A set logged with no signal, a second later. */
    const failed = async (index: number) => {
      await wait(1_000);
      noAnswer();
      await answer(index, 'fail');
    };
    const signalReturns = () => { signal = true; return wait(2_000); };
    /** A finger on Retry, or on whatever has taken its place. */
    const touchRetry = () => act(async () => {
      const target = button('Retry') ?? button('Log set');
      if (!target.closest('[data-touch="none"]')) target.click();
    });

    it('saves the set by itself, as it was logged, and rests for what is left from then', async () => {
      await start();
      await type('Weight in pounds', '82.5');
      await press('Log set');
      await failed(0);
      await wait(20_000);
      expect(writes).toHaveLength(1);
      expect(button('Retry')).toBeTruthy();
      await signalReturns();
      expect(writes[1]).toMatchObject({ id: 's1', at: TAP.toISOString(), values: { weight: 82.5, reps: 8 } });
      await answer(1, 'save');
      expect(row('s1')).toMatchObject({ weight: 82.5, completed: true });
      expect(resting()).toMatchObject({ startedAt: TAP.toISOString(), exerciseId: 'row', loggedSetId: 's1' });
      await act(async () => rest.stopRest());
      expect(page()[0]).toBe('Set 2 of 3');
      expect(host.textContent).not.toContain('Not saved');
    });

    it('keeps a tap meant for Retry from logging the next set', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await signalReturns();
      expect(page()[0]).toBe('Set 1 of 3');
      expect(button('Log set').getAttribute('aria-busy')).toBe('true');
      await touchRetry();
      // A slow one gives the page up after a while, as after any tap.
      await wait(HOLD);
      expect(page()[0]).toBe('Set 2 of 3');
      await touchRetry();
      await wait(300);
      await touchRetry();
      expect(writes.map(({ id }) => id)).toEqual(['s1', 's1']);
      await wait(400);
      await touchRetry();
      expect(writes.map(({ id }) => id)).toEqual(['s1', 's1', 's2']);
    });

    it('keeps it from finishing the workout after its last set too', async () => {
      const { currentWorkout } = realAppStore.getState();
      realAppStore.setState({ currentWorkout: { ...currentWorkout!, sets: currentWorkout!.sets.filter(({ id }) => id === 's1') } });
      await start();
      await press('Log set');
      await failed(0);
      await signalReturns();
      expect(page()[0]).toBe('Set 1 of 1');
      const untouchable = () => Boolean(host.querySelector('[data-touch="none"]'));
      await answer(1, 'save');
      expect(host.textContent).toContain('Finish stage');
      expect(untouchable()).toBe(true);
      await wait(600);
      expect(untouchable()).toBe(false);
    });

    it('leaves a set whose effort is being rated, and one rated since, to their own Retry', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await act(async () => host.querySelector<HTMLElement>('[aria-label="Add reps in reserve"]')!.click());
      await signalReturns();
      expect(writes).toHaveLength(1);
      await press('2 left');
      signal = false;
      noAnswer();
      signal = true;
      await wait(4_000);
      expect(writes).toHaveLength(1);
      await press('Retry');
      expect(writes[1].values).toMatchObject({ weight: 80, reps: 8, rpe: 8 });
    });

    it('saves one logged with its effort left unanswered', async () => {
      await start();
      await act(async () => host.querySelector<HTMLElement>('[aria-label="Add reps in reserve"]')!.click());
      await press('Log set');
      await failed(0);
      expect(button('2 left')).toBeUndefined();
      await signalReturns();
      expect(writes).toHaveLength(2);
    });

    it('sends it once when Retry was tapped just before', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await wait(1_000);
      await press('Retry');
      await signalReturns();
      expect(writes).toHaveLength(2);
    });

    it('does not bring back a rest the person took and ended', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await act(async () => rest.startRest('row'));
      await wait(20_000);
      await act(async () => rest.stopRest());
      await signalReturns();
      await answer(1, 'save');
      expect(row('s1').completed).toBe(true);
      expect(resting()).toBeNull();
    });

    it('leaves a rest the person started since', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await act(async () => rest.startRest('press'));
      const theirs = resting();
      await signalReturns();
      await answer(1, 'save');
      expect(row('s1').completed).toBe(true);
      expect(resting()).toBe(theirs);
    });

    it('starts no rest that would be over already', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await wait(600_000);
      await signalReturns();
      await answer(1, 'save');
      expect(row('s1').completed).toBe(true);
      expect(resting()).toBeNull();
    });

    it('leaves a set whose numbers were changed since, and one being typed, to their own Retry', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await type('Weight in pounds', '85');
      await signalReturns();
      expect(writes).toHaveLength(1);
      await type('Weight in pounds', '80');
      act(() => host.querySelector<HTMLElement>('[data-field="Weight in pounds"]')!.click());
      signal = false;
      noAnswer();
      signal = true;
      await wait(4_000);
      expect(writes).toHaveLength(1);
      expect(page()).toEqual(['Set 1 of 3', '80']);
      await press('Retry');
      expect(writes).toHaveLength(2);
    });

    it('saves every set left behind, without leaving the one that is up', async () => {
      await start();
      await press('Log set');
      await wait(HOLD);
      await type('Weight in pounds', '95');
      await press('Log set');
      await wait(HOLD);
      await type('Weight in pounds', '97.5');
      noAnswer();
      await answer(0, 'fail');
      await answer(1, 'fail');
      expect(host.textContent).toContain('2 sets not saved');
      await signalReturns();
      expect(writes.slice(2).map(({ id, values }) => [id, values.weight])).toEqual([['s1', 80], ['s2', 95]]);
      await answer(2, 'save');
      await answer(3, 'save');
      expect([row('s1').completed, row('s2').completed]).toEqual([true, true]);
      expect(host.textContent).not.toContain('not saved');
      expect(resting()).toBeNull();
      expect(page()).toEqual(['Set 3 of 3', '97.5']);
    });

    it('leaves the one that is up there when those left behind fail again', async () => {
      await start();
      await press('Log set');
      await wait(HOLD);
      await type('Weight in pounds', '95');
      noAnswer();
      await answer(0, 'fail');
      await signalReturns();
      expect(writes).toHaveLength(2);
      await answer(1, 'fail');
      expect(page()).toEqual(['Set 2 of 3', '95']);
      expect(host.textContent).toContain('not saved');
    });

    it('leaves the keyboard of another screen alone, and says how much of the rest is left', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await wait(20_000);
      dismissKeyboard.mockClear();
      announce.mockClear();
      await signalReturns();
      await answer(1, 'save');
      expect(resting()).not.toBeNull();
      expect(dismissKeyboard).not.toHaveBeenCalled();
      const seconds = restTimer.getRestTimerRemainingSeconds(resting()!, new Date());
      expect(seconds).toBeLessThan(rest.restSecondsFor('row') - 20);
      expect(announce).toHaveBeenCalledExactlyOnceWith(`Set 1 of 3 saved, rest ${silentAccessibility.spokenClock(seconds)}`);
    });

    it.each([
      ['takes the page from the next set for what is left of its rest', 1_000, true],
      ['leaves the next set being typed when its rest would be over', 600_000, false],
    ])('a slow one %s', async (_name, gone, rests) => {
      await start();
      await press('Log set');
      await failed(0);
      await wait(gone);
      await signalReturns();
      await wait(HOLD + 600);
      expect(page()[0]).toBe('Set 2 of 3');
      act(() => host.querySelector<HTMLElement>('[data-field="Weight in pounds"]')!.click());
      await type('Weight in pounds', '95');
      dismissKeyboard.mockClear();
      announce.mockClear();
      await answer(1, 'save');
      expect(Boolean(resting())).toBe(rests);
      expect(dismissKeyboard).toHaveBeenCalledTimes(rests ? 1 : 0);
      if (rests) return;
      expect(button('Cancel')).toBeTruthy();
      expect(page()).toEqual(['Set 2 of 3', '95']);
      expect(announce).toHaveBeenCalledExactlyOnceWith('Set 1 of 3 saved');
    });

    describe('in a superset', () => {
      const focus = (id: string) => act(async () => (live as unknown as { useFocusStore: { getState: () => { focus: (id: string) => void } } }).useFocusStore.getState().focus(id));
      const movement = () => live.liveSessionModel()?.current;
      beforeEach(() => {
        const { currentWorkout } = realAppStore.getState();
        const [first] = currentWorkout!.sets.filter(({ exercise_id }) => exercise_id === 'press');
        realAppStore.setState({
          currentWorkout: { ...currentWorkout!, sets: [...currentWorkout!.sets.filter(({ id }) => id !== 's3'), { ...first, id: 'p2', set_number: 2 }] },
          currentWorkoutDayPlan: { workout_id: 'w1', items: ['row', 'press'].map((exercise_id, order) => ({
            exercise_id, exercise_name: exercise_id, order, target_sets: 2, target_reps_min: 8, target_reps_max: 12, notes: null, hidden: false, superset_group_id: 'pair',
          })) } as unknown as ReturnType<typeof realAppStore.getState>['currentWorkoutDayPlan'],
        });
      });
      afterEach(() => realAppStore.setState({ currentWorkoutDayPlan: null }));
      /** A1 and B1 logged one after the other, and both failed. */
      const bothFail = async () => {
        await start();
        await press('Log set');
        await wait(HOLD);
        expect(up()).toBe('p1');
        await type('Weight in pounds', '60');
        await type('Reps', '12');
        await press('Log set');
        noAnswer();
        await answer(0, 'fail');
        await answer(1, 'fail');
      };

      it.each([['B', 'press', 'p1'], ['A', 'row', 's1']])('saves both sets of a round with %s up, and rests before the next', async (_role, exercise, set) => {
        await bothFail();
        await focus(exercise);
        expect(up()).toBe(set);
        await signalReturns();
        expect(writes.slice(2).map(({ id }) => id).sort()).toEqual(['p1', 's1']);
        await answer(2, 'save');
        await answer(3, 'save');
        expect([row('s1').completed, row('p1').completed]).toEqual([true, true]);
        await act(async () => rest.stopRest());
        await wait(600);
        expect(movement()).toMatchObject({ set: { id: 's2' }, blocked: null });
        expect(button('Log set').disabled).toBe(false);
      });

      it('goes on to B when A was saved behind a rest, and back if it was not', async () => {
        await start();
        await press('Log set');
        await failed(0);
        await act(async () => rest.startRest('row'));
        await signalReturns();
        expect(movement()).toMatchObject({ set: { id: 'p1' }, blocked: null });
        await answer(1, 'fail');
        expect(movement()).toMatchObject({ set: { id: 's1' } });
        noAnswer();
        await wait(4_000);
        await answer(2, 'save');
        expect(movement()).toMatchObject({ set: { id: 'p1' }, blocked: null });
      });

      it('leaves B waiting while A waits for its own Retry', async () => {
        await bothFail();
        await focus('row');
        await type('Weight in pounds', '90');
        await focus('press');
        await signalReturns();
        expect(writes).toHaveLength(2);
        expect(host.textContent).toContain('Not saved');
      });
    });

    it('leaves one whose numbers were changed before another movement was chosen', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await type('Weight in pounds', '85');
      await act(async () => (live as unknown as { useFocusStore: { getState: () => { focus: (id: string) => void } } }).useFocusStore.getState().focus('press'));
      expect(up()).toBe('p1');
      expect(host.textContent).toContain('not saved');
      await signalReturns();
      expect(writes).toHaveLength(1);
    });

    it('is back to Retry when it fails again', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await signalReturns();
      await answer(1, 'fail');
      expect(page()).toEqual(['Set 1 of 3', '80']);
      expect(button('Retry')).toBeTruthy();
      expect(resting()).toBeNull();
    });

    it('starts no rest in a workout that replaced the one the set was in', async () => {
      await start();
      await press('Log set');
      await failed(0);
      await signalReturns();
      await act(async () => realAppStore.setState({ currentWorkout: { ...realAppStore.getState().currentWorkout!, id: 'w2' } }));
      await answer(1, 'save');
      expect(resting()).toBeNull();
    });
  });

  it('leaves a rest the person started while the set was saving', async () => {
    await start();
    await press('Log set');
    await wait(3_000);
    await act(async () => rest.startRest('row'));
    const theirs = resting();
    await answer(0, 'save');
    expect(resting()).toBe(theirs);
  });

  it('logs one set for a double tap', async () => {
    await start();
    await act(async () => { button('Log set').click(); button('Log set').click(); });
    await wait(150);
    await press('Log set');
    expect(writes.map(({ id }) => id)).toEqual(['s1']);
    // Still on the first one, as Magic Tap would find it.
    await wait(600);
    await press('Log set');
    expect(writes.map(({ id }) => id)).toEqual(['s1']);
    await wait(HOLD);
    await press('Log set');
    expect(writes.map(({ id }) => id)).toEqual(['s1', 's2']);
  });

  it('starts no rest once the workout has been closed or replaced', async () => {
    await start();
    await press('Log set');
    await act(async () => realAppStore.setState({ currentWorkout: { ...realAppStore.getState().currentWorkout!, id: 'w2' } }));
    await answer(0, 'save');
    expect(resting()).toBeNull();
  });

  it.each([true, false])('names a set that is still saving after two seconds, wherever its own line is not up (new layout %s)', async (adaptive) => {
    await start(adaptive);
    await press('Log set');
    if (adaptive) await act(async () => rest.startRest('row'));
    await wait(1_900);
    expect(host.textContent).not.toContain('Saving');
    await wait(200);
    expect(host.textContent).toContain('Saving Barbell Row, set 1');
    await answer(0, 'save');
    expect(host.textContent).not.toContain('Saving');
  });
});

describe('LiveWorkout isolation and React Compiler', () => {
  it('offers reps alone on bodyweight sets and never fills the added weight with zero', async () => {
    fresh = true;
    previous = {};
    const redraw = await open();
    const original = liveSession();
    const sets = original.sets.map((entry) => ({ ...entry, weight: 0, exercise: { ...entry.exercise, equipment: 'Bodyweight', name: 'Pull-Up' } }));
    const movement = { ...original.movements[0], name: 'Pull-Up', sets };
    session = { ...original, sets, movements: [movement], current: { movement, set: sets[0], setNumber: 1, index: 0 } };
    await redraw();
    expect(host.querySelector('[data-field="Added weight in pounds, optional"]')?.textContent).toBe('');
    expect(host.textContent).toContain('Bodyweight · Reps are enough');
    await type('Reps', '8');
    const log = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Log set')!;
    await act(async () => log.click());
    expect(logSet).toHaveBeenCalledWith('s1', 0, 8, undefined);
  });

  it('retires the previous rest only after the next set saves without a new rest', async () => {
    await open();
    logSet.mockRejectedValueOnce(new Error('offline'));
    const log = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Log set')!;
    await act(async () => log.click());
    expect(stopRest).not.toHaveBeenCalled();
    await act(async () => log.click());
    expect(stopRest).toHaveBeenCalledTimes(1);
  });

  it('keeps edits on the right movement and set, only within this workout', async () => {
    const redraw = await open();
    const original = liveSession();
    await act(async () => host.querySelector<HTMLElement>('[data-field="Reps"]')!.click());
    expect(host.textContent).toContain('Done');
    await type('Weight in pounds', '82.5');
    await type('Reps', '11');
    const other = { ...set('p1', 1, false, 40, 8), exercise_id: 'press' };
    const press = { ...original.movements[0], exerciseId: 'press', name: 'Press', sets: [other], done: 0 };
    session = { ...original, movements: [...original.movements, press], current: { movement: press, set: other, setNumber: 1, index: 3 } };
    await redraw();
    // The native field can unmount without ever emitting blur.
    expect(host.textContent).not.toContain('Done');
    expect(host.textContent).toContain('next 82.5 lb × 11');
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('40');
    await type('Reps', '9');
    session = original;
    await redraw();
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('82.5');
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('11');
    session = { ...original, workoutId: 'other' };
    await redraw();
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('80');
  });

  it('compiles cleanly under React Compiler and does not re-render the movement list while typing weight or reps', async () => {
    await open({ compile: true });
    expect(dragListRenders).toBe(1);
    await type('Weight in pounds', '85');
    await type('Weight in pounds', '85.5');
    await type('Reps', '10');
    expect(host.querySelector('[data-field="Weight in pounds"]')?.textContent).toBe('85.5');
    expect(host.querySelector('[data-field="Reps"]')?.textContent).toBe('10');
    expect(dragListRenders).toBe(1);
  });
});
