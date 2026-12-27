// @vitest-environment happy-dom
import { act, createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from './helpers/testPage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as decimalText from '@/lib/decimalText';
import { buildPastSetUpdate, withPastSet } from '@/lib/historyMonth';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const last = { id: 'first', exercise_id: 'bench', set_number: 1, weight: 100, reps: 8, rpe: 9, completed: true, completed_at: '2026-10-20T18:50:00Z' };
const workout = { id: 'past', date: '2026-10-20', completed_at: '2026-10-20T19:00:00Z', sets: [last] };
const insert = vi.fn<(_workout: string, _exercise: string, _values: object, _id?: string) => Promise<typeof last | null>>(
  async (_workout, _exercise, values) => ({ ...last, id: 'added', completed_at: workout.completed_at, ...values }),
);
const update = vi.fn();
const leave = vi.fn();
const setEntry = loadNativeModule('lib/setEntry.ts', {
  '~/lib/choices': { presentChoices: () => {} },
  '@/lib/decimalText': decimalText,
  'react-native': { ActionSheetIOS: {} },
  './haptics': { haptics: {} },
  zustand: { create },
});
type Field = { value: string; autoFocus?: boolean; onChangeText: (text: string) => void };
let fields: Record<string, Field>;
let button: { title: string; onPress: () => void; disabled: boolean };
let effort: string;
let root: Root;
let host: HTMLDivElement;
let refreshed: boolean;
/** The workout as the last save asked History to show it. */
let shown: { sets: { id: string; reps: number | null; completed: boolean }[] };

async function open(edit = false, bodyweight = false, completed = true) {
  const past = {
    ...workout,
    sets: [{
      ...last,
      ...(bodyweight ? { weight: 0, exercise: { equipment: 'Bodyweight', name: 'Pull-Up' } } : {}),
      ...(completed ? {} : { completed: false, completed_at: null }),
    }],
  };
  const { default: Sheet } = loadNativeModule<{ default: () => ReactNode }>('app/past-set.tsx', {
    '~/lib/adaptive': { adaptive: false },
    'expo-router': { useLocalSearchParams: () => ({ workout: 'past', ...(edit ? { set: 'first' } : { exercise: 'bench', number: '2' }) }) },
    'react-native': { Keyboard: { dismiss: vi.fn() }, View: Wrap, ScrollView: Wrap },
    '@/lib/historyMonth': { buildPastSetUpdate, withPastSet },
    '@/stores/appStore': { useAppStore: create(() => ({ addSetToWorkout: insert, updateSet: update })) },
    '~/components/BlancText': { BlancText: Wrap },
    '~/components/Capsule': { Capsule: (props: typeof button) => { button = props; return null; } },
    '~/components/Chip': { Chip: ({ label }: { label: string }) => { effort = label; return null; } },
    '~/components/FigureInput': {
      FigureInput: (props: Field & { accessibilityLabel: string }) => { fields[props.accessibilityLabel] = props; return null; },
    },
    '~/components/SheetHeader': { SheetHeader: Empty },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics: { success: vi.fn(), error: vi.fn() } },
    '~/lib/history': {
      useHistoryStore: create(() => ({ workouts: [past] })),
      editPastWorkout: async (_id: string, write: () => Promise<(workout: typeof past) => typeof shown>) => {
        const apply = await write().catch(() => null);
        if (!apply) return false;
        shown = apply(past);
        return refreshed;
      },
    },
    '~/lib/leaveGuard': { useLeaveGuard: () => leave },
    '~/lib/setEntry': setEntry,
    '~/theme/blanc': { useBlanc: () => ({}), space: { inset: 16 } },
  });
  await act(async () => root.render(createElement(Sheet)));
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
  fields = {};
  refreshed = true;
});
afterEach(() => { act(() => root.unmount()); });

it('offers the last figures without effort, writing only when a complete set is saved', async () => {
  await open();
  expect(fields['Weight in pounds'].value).toBe('100');
  expect(fields.Reps.value).toBe('8');
  expect(effort).toBe('Add RIR');
  await act(async () => fields.Reps.onChangeText(''));
  expect(button.disabled).toBe(true);
  await act(async () => button.onPress());
  expect(insert).not.toHaveBeenCalled();
  await act(async () => fields.Reps.onChangeText('7'));
  await act(async () => button.onPress());
  expect(insert).toHaveBeenCalledWith('past', 'bench', { weight: 100, reps: 7, rpe: null, completed: true, completed_at: workout.completed_at }, expect.any(String));
  expect(shown.sets).toMatchObject([{ id: 'first', reps: 8 }, { id: 'added', reps: 7, completed: true }]);
  expect(leave).toHaveBeenCalledOnce();
});

it.each([true, false])('accepts the other phone’s correction on an unchanged retry (logged %s)', async (completed) => {
  insert.mockResolvedValueOnce(null);
  await open();
  await act(async () => button.onPress());
  const id = insert.mock.calls[0][3]!;
  insert.mockResolvedValueOnce({ ...last, id, weight: 125, reps: 11, completed });
  await act(async () => button.onPress());
  expect(update).not.toHaveBeenCalled();
  expect(shown.sets).toMatchObject([{ id: 'first' }, { id, weight: 125, reps: 11, completed }]);
  expect(leave).toHaveBeenCalledOnce();
});

it('keeps one History set through a lost save reply and applies corrected reps to that set', async () => {
  insert.mockResolvedValueOnce(null);
  await open();
  await act(async () => button.onPress());
  expect(button.title).toBe('Retry');
  const id = insert.mock.calls[0][3];
  expect(id).toBeTruthy();
  insert.mockResolvedValueOnce({ ...last, id: id!, weight: 125 });
  await act(async () => fields.Reps.onChangeText('9'));
  await act(async () => button.onPress());
  expect(insert.mock.calls[1][3]).toBe(id);
  expect(update).toHaveBeenCalledWith(id, expect.objectContaining({ weight: 125, reps: 9 }));
  expect(leave).toHaveBeenCalledOnce();
});

it('retries a failed refresh on the row just created, without adding a second one', async () => {
  refreshed = false;
  await open();
  await act(async () => button.onPress());
  expect(leave).not.toHaveBeenCalled();
  expect(button.title).toBe('Retry');
  refreshed = true;
  await act(async () => fields.Reps.onChangeText('9'));
  await act(async () => button.onPress());
  expect(insert).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledWith('added', expect.objectContaining({ reps: 9, completed_at: workout.completed_at }));
  expect(leave).toHaveBeenCalledOnce();
});

it('takes rapid Save taps as one insertion and one dismissal', async () => {
  await open();
  await act(async () => {
    button.onPress();
    button.onPress();
  });
  expect(insert).toHaveBeenCalledOnce();
  expect(leave).toHaveBeenCalledOnce();
});

it('writes the figures before confirming a shared placeholder as saved', async () => {
  insert.mockResolvedValueOnce({ ...last, id: 'pending', completed: false });
  await open();
  await act(async () => button.onPress());
  expect(update).toHaveBeenCalledWith('pending', expect.objectContaining({ weight: 100, reps: 8, rpe: null, completed: true }));
  expect(leave).toHaveBeenCalledOnce();
});

it.each([false, true])('shows suggested figures as unlogged in History until the set is actually recorded (large text %s)', async (large) => {
  let spoken = '';
  const row = loadNativeModule<{ LoggedSetRow: (props: { number: number; set: typeof last; unsaved?: 'saving' | 'failed' }) => ReactNode }>('components/LoggedSetRow.tsx', {
    'expo-symbols': { SymbolView: Empty },
    'react-native': { View: Wrap },
    './BlancText': { BlancText: Wrap },
    './Row': {
      Row: (props: { accessibilityLabel: string; detail?: string; trailing?: ReactNode }) => {
        spoken = props.accessibilityLabel;
        return createElement(Fragment, null, props.detail, props.trailing);
      },
    },
    '~/lib/accessibility': { useLargeText: () => large },
    '~/lib/format': { formatSet: () => '100 lb × 8' },
    '~/lib/setEntry': setEntry,
    '~/theme/blanc': { useBlanc: () => ({}) },
  });
  const render = async (completed: boolean, unsaved?: 'saving' | 'failed') => {
    await act(async () => root.render(createElement(row.LoggedSetRow, { number: 1, set: { ...last, completed }, unsaved })));
  };
  await render(false);
  expect(host.textContent).toBe('Not logged');
  expect(spoken).toContain('Not logged');
  expect(spoken).not.toContain('100 lb');
  await render(true);
  expect(host.textContent).toContain('100 lb × 8');
  expect(host.textContent).toContain('RIR 1');
  expect(host.textContent).not.toContain('Saving');
  await render(true, 'failed');
  expect(host.textContent).toContain('Not saved · 100 lb × 8');
  expect(spoken).toContain('100 lb × 8, not saved');
  await render(true, 'saving');
  expect(host.textContent).toContain('Saving · 100 lb × 8');
  expect(spoken).toContain('100 lb × 8, still saving');
});

it('requires complete numbers to log an unfinished set, even if it came with suggestions', async () => {
  await open(true, false, false);
  expect(fields.Reps.value).toBe('8');
  expect(button.title).toBe('Log set');
  await act(async () => fields.Reps.onChangeText(''));
  expect(button.disabled).toBe(true);
  await act(async () => button.onPress());
  expect(update).not.toHaveBeenCalled();
  await act(async () => fields.Reps.onChangeText('10'));
  await act(async () => button.onPress());
  expect(update).toHaveBeenCalledWith('first', expect.objectContaining({ weight: 100, reps: 10, completed: true }));
  expect(insert).not.toHaveBeenCalled();
});

it('names the effect of clearing an existing set and updates it in place', async () => {
  await open(true);
  expect(effort).toBe('RIR 1');
  await act(async () => fields['Weight in pounds'].onChangeText(''));
  expect(button.title).toBe('Mark as not logged');
  await act(async () => button.onPress());
  expect(insert).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledWith('first', expect.objectContaining({ completed: false, completed_at: null }));
});

it('starts on reps for a bodyweight correction and keeps a blank load logged', async () => {
  await open(true, true);
  expect(fields['Added weight in pounds, optional']).toMatchObject({ value: '', autoFocus: false });
  expect(fields.Reps).toMatchObject({ value: '8', autoFocus: true });
  await act(async () => fields.Reps.onChangeText(''));
  expect(button.title).toBe('Mark as not logged');
  await act(async () => fields.Reps.onChangeText('9'));
  expect(button.title).toBe('Save');
  await act(async () => button.onPress());
  expect(update).toHaveBeenCalledWith('first', expect.objectContaining({ weight: 0, reps: 9, completed: true }));
});
