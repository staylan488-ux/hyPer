// @vitest-environment happy-dom
import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import * as range from '@/lib/setRangeNotes';
import * as splitDraft from '@/lib/splitDraft';
import * as programSummary from '@/lib/programSummary';
import * as targets from '../native/src/lib/programTargets';
import * as pour from '../native/src/lib/pourModel';
import * as days from '../native/src/lib/programDays';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Component = (props: Record<string, unknown>) => ReactNode;
const Wrap = ({ children }: PropsWithChildren) => createElement('div', null, children);
const Empty = () => null;
const Button = ({ children, onPress }: PropsWithChildren<{ onPress: () => void }>) => createElement('button', { onClick: onPress }, children);
const shared = {
  '~/lib/programDays': days, '~/lib/accessibility': silentAccessibility,
  '~/theme/blanc': { useBlanc: () => ({}), useBlancTheme: () => ({}) },
  '~/lib/haptics': { haptics: { select: vi.fn() } }, './BlancText': { BlancText: Wrap },
};

it('opens Set range on the existing paired prescription and only writes on a deliberate step', async () => {
  const animation = { duration: () => animation, reduceMotion: () => animation };
  const { ProgramChange } = loadNativeModule<{ ProgramChange: Component }>('components/ProgramChange.tsx', {
    ...shared, 'expo-symbols': { SymbolView: Empty }, 'react-native': { View: Wrap },
    'react-native-gesture-handler': { Pressable: Button },
    'react-native-reanimated': { default: { View: Wrap }, FadeIn: animation, FadeOut: animation, ReduceMotion: {} },
    '@/lib/setRangeNotes': range, './RollingText': { RollingText: Wrap },
    './RoundStep': { RoundStep: ({ step, symbol, enabled }: { step: () => void; symbol: string; enabled: boolean }) =>
      createElement('button', { onClick: step, disabled: !enabled }, symbol) },
  }, { compile: true });
  const host = document.createElement('div'), root = createRoot(host), onChange = vi.fn();
  const row = { target_sets: 4, target_sets_min: 4, target_sets_max: 4, target_reps_min: 8, target_reps_max: 10 };
  const tap = (name: string) => act(() => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === name)!.click());
  try {
    await act(async () => root.render(createElement(ProgramChange, { row, paired: true, onChange })));
    tap('Set range');
    expect(host.textContent).toContain('minus4plustominus4plus');
    expect(onChange).not.toHaveBeenCalled();
    tap('minus');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ target_sets_min: 3, target_sets: 4, target_sets_max: 4 });
  } finally { act(() => root.unmount()); }
});

it('fits the measured recommendation above All muscles and pauses the small body under the editor', async () => {
  type Layout = { nativeEvent: { layout: { height: number } } };
  let measure!: (layout: Layout) => void;
  let bodyHeight = 0, wordsEnd = 0, linkTop = 0;
  const View = ({ children, onLayout, style }: PropsWithChildren<{ onLayout?: typeof measure; style?: Record<string, number | string> }>) => {
    if (style?.flexDirection === 'row' && onLayout) measure = onLayout;
    if (style?.alignSelf === 'center' && style.height) bodyHeight = Number(style.height);
    if (style?.justifyContent === 'flex-end') wordsEnd = Number(style.height);
    if (children === 'All muscles') linkTop = Number(style?.top);
    return createElement('div', null, children);
  };
  const views = { View, ScrollView: Wrap, Pressable: Wrap, RefreshControl: Empty, useWindowDimensions: () => ({ width: 375, height: 760, fontScale: 1.4 }) };
  const glass = { HyperPlanView: null, HyperBodyView: Empty };
  const { ProgramWeek } = loadNativeModule<{ ProgramWeek: Component }>('components/ProgramWeek.tsx', {
    ...shared, 'react-native': views, '../../modules/hyper-glass-field': glass,
    '@/lib/exerciseLibrary': { getExerciseLibrary: async () => [], peekExerciseLibrary: () => [] },
    '@/lib/muscleProgress': {}, '@/lib/muscleVolume': { programVolume: () => new Map(), lowMainMuscles: () => [], volumeRows: () => [] },
    '@/lib/volumeSuggestions': { volumeSuggestions: () => [{ label: 'Chest', title: 'Add another movement to the second day of the week.' }] },
    '~/lib/anatomy': { BODY_MUSCLES: [] }, '~/lib/bodyGlass': { BODY_BOX: { width: 1, height: 2 } },
    './Capsule': { Capsule: Empty }, './MuscleFigure': { choosing: () => ({ element: {} }) },
  }, { compile: true });
  const pan = { enabled: () => pan, activeOffsetX: () => pan, failOffsetY: () => pan, onStart: () => pan, onUpdate: () => pan, onEnd: () => pan };
  const { PlanPage } = loadNativeModule<{ PlanPage: Component }>('components/PlanPage.tsx', {
    ...shared, 'expo-router': { useIsFocused: () => true }, 'react-native': views,
    'react-native-gesture-handler': { Gesture: { Pan: () => pan }, GestureDetector: Wrap },
    'react-native-reanimated': {
      default: { View: Wrap }, ReduceMotion: {}, useAnimatedProps: Empty, useAnimatedStyle: Empty,
      useSharedValue: () => ({ set: Empty }), withTiming: Empty,
    },
    'react-native-worklets': {}, '~/lib/historyMotion': {}, '~/lib/pourModel': pour, '~/lib/workoutBar': { useWorkoutBarShown: Empty },
    '../../modules/hyper-glass-field': glass, './DailyPage': { pageTop: 4, Rule: Empty },
    './HoldMenu': { HoldTap: Wrap, menuAccessibility: () => ({}) }, './ProgramDay': { Along: Wrap, StopTitle: Empty },
    './TabScroll': { tabBarCover: () => 80 },
  }, { compile: true });
  const root = createRoot(document.createElement('div'));
  const small = vi.fn(() => null);
  let head = 0;
  const week = { line: '3 days', link: 'All muscles', small, body: (props: { head: number }) => {
    head = props.head;
    return createElement(ProgramWeek, { ...props, width: 375, program: { days: [] } });
  } };
  const show = (chosen: string | null) => act(async () => root.render(createElement(PlanPage, { place: { front: 0, last: 0 }, week, stops: [], chosen })));
  try {
    await show(null);
    expect(small).toHaveBeenLastCalledWith(50, true);
    const initialHeight = bodyHeight;
    for (const height of [112.4, 420]) {
      act(() => measure({ nativeEvent: { layout: { height } } }));
      expect(bodyHeight).toBeLessThan(initialHeight);
      expect(bodyHeight).toBeGreaterThan(0);
      expect(head + bodyHeight + height).toBeLessThan(wordsEnd);
      expect(wordsEnd).toBeLessThan(linkTop);
    }
    await show('bench');
    expect(small).toHaveBeenLastCalledWith(50, false);
  } finally { act(() => root.unmount()); }
});

it('suggests a movement to add once the signal is back, when the library could not load without one', async () => {
  let library: object[] | null = null;
  const { ProgramWeek } = loadNativeModule<{ ProgramWeek: Component }>('components/ProgramWeek.tsx', {
    ...shared, 'react-native': { View: Wrap, ScrollView: Wrap, Pressable: Wrap }, '../../modules/hyper-glass-field': { HyperPlanView: null, HyperBodyView: Empty },
    '@/lib/exerciseLibrary': { getExerciseLibrary: async () => { if (!library) throw new Error('offline'); return library; }, peekExerciseLibrary: () => null },
    '@/lib/muscleProgress': { programVolumeLine: () => 'Chest is low' }, '@/lib/muscleVolume': { programVolume: () => new Map(), lowMainMuscles: () => [], volumeRows: () => [] },
    '@/lib/volumeSuggestions': { volumeSuggestions: (_program: object, rows: object[]) => (rows.length > 0 ? [{ label: 'Chest', title: 'Add Chest Press' }] : []) },
    '~/lib/anatomy': { BODY_MUSCLES: [] }, '~/lib/bodyGlass': { BODY_BOX: { width: 1, height: 2 } },
    './Capsule': { Capsule: ({ title, accessibilityLabel }: { title: string; accessibilityLabel: string }) => createElement('button', { 'aria-label': accessibilityLabel }, title) },
    './MuscleFigure': { choosing: () => ({ element: {} }) },
  }, { compile: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const program = { days: [] };
  try {
    await act(async () => root.render(createElement(ProgramWeek, { program, width: 375, head: 0, foot: 600, wordsHeight: 80, measureWords: Empty, active: true, onFix: Empty })));
    expect(host.querySelector('button')).toBeNull();
    library = [{ id: 'chest-press' }];
    await signalReturns({ reads: true });
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Add Chest Press');
  } finally { act(() => root.unmount()); }
});

it('says the same sets and reps in Reorder and the saved Program view', async () => {
  const exercise = { id: 'r', exercise: { name: 'Bench' }, target_sets: 4, target_reps_min: 8, target_reps_max: 10 };
  const day = { id: 'day', day_name: 'Upper', exercises: [exercise] };
  const split = { id: 's', is_active: true, name: 'Power', days: [day] };
  const imports = {
    ...shared, 'react-native': { View: Wrap }, '@/lib/splitDraft': splitDraft,
    'expo-router': { useLocalSearchParams: () => ({ day: 'day', id: 's' }), Stack: { Screen: Empty } },
    '~/lib/program': targets, '~/lib/programTargets': targets, '~/theme/blanc': { useBlanc: () => ({}), space: {} },
    '~/components/BlancText': { BlancText: Wrap },
  };
  const List = Object.assign(Wrap, { ForEach: ({ data }: { data: { spoken: string }[] }) => createElement('span', null, data[0].spoken) });
  const { default: Reorder } = loadNativeModule<{ default: Component }>('app/program-reorder.tsx', {
    ...imports, '@expo/ui/swift-ui': { List, Host: Wrap },
    '@expo/ui/swift-ui/modifiers': { listStyle: Empty, scrollContentBackground: Empty, environment: Empty },
    '@/stores/splitEditStore': { useSplitEditStore: () => ({ ...split, days: [{ ...day, exercises: [{ ...exercise, target_sets_min: 4, target_sets_max: 4 }] }] }) },
    '~/components/GlassButton': { GlassButton: Empty },
  }, { compile: true });
  const { default: Program } = loadNativeModule<{ default: Component }>('app/(tabs)/train/program-view.tsx', {
    ...imports, '@/lib/muscleProgress': { programVolumeLine: Empty }, '@/lib/muscleVolume': { lowMainMuscles: () => [], programVolume: Empty },
    '@/lib/programSummary': programSummary, '@/stores/appStore': { useAppStore: () => split },
    '~/components/Row': { Row: ({ accessibilityLabel }: { accessibilityLabel?: string }) => createElement('span', null, accessibilityLabel && silentAccessibility.speak(accessibilityLabel)) },
    '~/components/TabScroll': { TabScroll: Wrap }, '~/components/Section': { Section: Wrap }, '~/components/Label': { Label: Wrap }, '~/components/Capsule': {},
  }, { compile: true });
  const host = document.createElement('div'), root = createRoot(host);
  try {
    for (const Screen of [Reorder, Program]) {
      await act(async () => root.render(createElement(Screen)));
      expect(host.textContent).toContain('Bench, 4 sets of 8 to 10 reps');
    }
  } finally { act(() => root.unmount()); }
});
