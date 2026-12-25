// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useAppStore } from '@/stores/appStore';
import type { Workout } from '@/types';
import * as format from '../native/src/lib/format';
import * as sessionModel from '../native/src/lib/sessionModel';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

/** Set writes on their way to the server, oldest first, for a test to answer. */
const writes = vi.hoisted(() => [] as { values: unknown; at: string; save: () => void; fail: () => void }[]);
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/saveWorkoutSet', () => ({
  saveWorkoutSet: (target: { completed_at: string }, values: object) => new Promise((resolve, reject) => {
    writes.push({
      values, at: target.completed_at,
      save: () => resolve({ ...target, ...values, completed: true }),
      fail: () => reject(new Error('offline')),
    });
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The movement's sheet, over a workout whose set is saving or did not save.
type Props = Record<string, unknown> & { children?: ReactNode };
const Box = ({ children }: Props) => createElement('div', null, children);
const Empty = () => null;
const Button = ({ title, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, title as string);
const alert = vi.fn();
const inputs: Record<string, (text: string) => void> = {};
let host: HTMLDivElement;
let root: Root;

const DONE = '2026-12-24T17:00:00.000Z';
const store = () => useAppStore.getState();
const set = (number: number) => store().currentWorkout!.sets.find(({ id }) => id === `s${number}`)!;
const fields = () => [...host.querySelectorAll('[data-field]')].map((field) => field.textContent);
const press = (label: string) => act(async () => [...host.querySelectorAll('button')].find((button) => button.textContent === label)!.click());
const answer = (index: number, how: 'save' | 'fail') => act(async () => writes[index][how]());

async function open(edit?: string) {
  const cache = sessionModel.sessionModelCache();
  const { LoggedSetRow } = loadNativeModule<{ LoggedSetRow: (props: Props) => ReactNode }>('components/LoggedSetRow.tsx', {
    'expo-symbols': { SymbolView: Empty }, 'react-native': { View: Box }, './BlancText': { BlancText: Box },
    './Row': { Row: ({ accessibilityLabel, disabled, onPress }: Props) => createElement('button', { onClick: disabled ? undefined : (onPress as () => void) }, `${accessibilityLabel as string}${disabled ? ' (off)' : ''}`) },
    '~/lib/accessibility': silentAccessibility, '~/lib/format': format,
    '~/lib/setEntry': { useEffortScaleStore: () => 'rir', effortLabel: String, effortSpoken: String }, '~/theme/blanc': { useBlanc: () => ({}) },
  });
  const { default: Sheet } = loadNativeModule<{ default: () => ReactNode }>('app/movement.tsx', {
    'expo-router': { router: {}, useLocalSearchParams: () => ({ id: 'row', edit }), useNavigation: () => ({ isFocused: () => true }) }, 'date-fns': dates,
    'react-native': { ActivityIndicator: Empty, Alert: { alert }, Keyboard: { dismiss: vi.fn() }, StyleSheet: { create: (styles: unknown) => styles }, TextInput: Empty, useWindowDimensions: () => ({ fontScale: 1 }), View: Box },
    'react-native-keyboard-controller': { KeyboardAwareScrollView: Box }, 'react-native-reanimated': { default: { View: Box }, FadeIn: { duration: () => ({}) } },
    '@/stores/appStore': { useAppStore }, '~/components/BlancText': { BlancText: Box }, '~/components/Capsule': { Capsule: Button }, '~/components/Chip': { Chip: Empty },
    '~/components/Disclosure': {}, '~/components/Form': { FieldArea: Box, FormNote: Empty }, '~/components/GlassButton': { GlassButton: Empty }, '~/components/Label': { Label: Box },
    '~/components/FigureInput': {
      FigureInput: ({ value, onChangeText, accessibilityLabel }: Props) => {
        inputs[accessibilityLabel as string] = onChangeText as (text: string) => void;
        return createElement('i', { 'data-field': true }, value as string);
      },
    },
    '~/components/LoggedSetRow': { LoggedSetRow }, '~/components/RestLength': {}, '~/components/RollingText': { RollingText: Empty }, '~/components/Row': { Hairline: Empty, Row: Empty },
    '~/components/Section': { Section: Box }, '~/components/Stepper': { Stepper: ({ onMinus }: Props) => createElement(Button, { title: 'Remove a set', onPress: onMinus }) },
    '~/lib/accessibility': silentAccessibility, '~/lib/adaptive': { adaptive: false }, '~/lib/beatLastTime': { gainOnLastTime: () => null },
    '~/lib/haptics': { haptics: { success: vi.fn(), error: vi.fn() } }, '~/lib/howTo': { howToFor: () => null, useHowToFold: () => ({}) }, '~/lib/leaveGuard': { useLeaveGuard: vi.fn() },
    '~/lib/movement': {
      changeSetCount: (_workout: string, exerciseId: string) => store().removeLastUncompletedSet(exerciseId).then(() => true),
      errorMessage: (error: Error) => error.message,
    },
    '~/lib/format': format, '~/lib/notes': { useMovementNote: () => ({ text: '', status: null }), saveNoteNow: vi.fn() }, '~/lib/records': { usePriorRecordsStore: () => undefined }, '~/lib/rest': {},
    '~/lib/session': { useSessionModel: () => cache(useAppStore((state) => state.currentWorkout), { split: null }, null), usePreviousNotesStore: () => undefined, usePreviousTargets: () => ({}) },
    '~/lib/setTargets': {}, '~/lib/sessionModel': sessionModel,
    '~/lib/setEntry': { effortChip: () => ({}), isBodyweight: () => false, setNumbers: (weight: string, reps: string) => ({ weight: Number(weight), reps: Number(reps), issue: null }), setWeightText: (weight: number | null) => String(weight ?? ''), useEffortScaleStore: () => 'rir' },
    '~/theme/blanc': { space: {}, type: {}, useBlanc: () => ({}) },
  }, { compile: true });
  await act(async () => root.render(createElement(Sheet)));
}

beforeEach(() => {
  alert.mockClear();
  writes.length = 0;
  const exercise = { id: 'row', name: 'Barbell Row' };
  const sets = [1, 2, 3].map((number) => ({
    id: `s${number}`, workout_id: 'w1', exercise_id: 'row', set_number: number, exercise, rpe: null,
    ...(number === 1 ? { weight: 80, reps: 8, completed: true, completed_at: DONE } : { weight: null, reps: null, completed: false, completed_at: null }),
  }));
  useAppStore.setState({ unsavedSets: {}, currentWorkout: { id: 'w1', user_id: 'me', split_day_id: 'day', date: '2026-12-24', notes: null, completed: false, sets } as unknown as Workout });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  useAppStore.setState({ currentWorkout: null, unsavedSets: {} });
});

it('keeps a correction being typed when the set turns out not to have saved, and logs it from there', async () => {
  const first = store().logSet('s2', 100, 8).catch(() => 'failed');
  const doneAt = set(2).completed_at;
  await open('s2');
  await act(async () => inputs['Set 2 weight in pounds']('110'));
  await answer(0, 'fail');
  expect(await first).toBe('failed');
  expect(set(2).completed).toBe(false);
  expect(fields()).toEqual(['110', '8']);

  await press('Save');
  expect(writes[1]).toMatchObject({ values: { weight: 110, reps: 8 }, at: doneAt });
  await answer(1, 'save');
  expect(set(2)).toMatchObject({ weight: 110, reps: 8, completed: true, completed_at: doneAt });
  // The editor closes, and the other sets can be corrected again.
  expect(fields()).toEqual([]);
  expect(host.textContent).not.toContain('(off)');
});

it('keeps it through a second failure too', async () => {
  void store().logSet('s2', 100, 8).catch(() => undefined);
  await open('s2');
  await act(async () => inputs['Set 2 weight in pounds']('110'));
  await answer(0, 'fail');
  await press('Save');
  await answer(1, 'fail');
  expect(fields()).toEqual(['110', '8']);
  await press('Retry');
  await answer(2, 'save');
  expect(set(2)).toMatchObject({ weight: 110, completed: true });
});

it('lists a set that did not save with its numbers, to open and save again', async () => {
  void store().logSet('s2', 100, 8).catch(() => undefined);
  await act(async () => { await Promise.resolve(); });
  await answer(0, 'fail');
  await open();
  await press('Set 2, 100 lb × 8, not saved. Edit');
  expect(fields()).toEqual(['100', '8']);
  await press('Save');
  await answer(1, 'save');
  expect(host.textContent).toContain('Set 2, 100 lb × 8. Edit');
});

it('says why a set cannot be taken off while one did not save', async () => {
  void store().logSet('s2', 100, 8).catch(() => undefined);
  await act(async () => { await Promise.resolve(); });
  await answer(0, 'fail');
  await open();
  await press('Remove a set');
  expect(alert).toHaveBeenCalledExactlyOnceWith('Set not removed', 'The set could not save. Retry it before removing a set.');
  expect(store().currentWorkout?.sets).toHaveLength(3);
});
