// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as programQuestions from '@/lib/programQuestions';
import * as muscleProgress from '@/lib/muscleProgress';
import * as muscleVolume from '@/lib/muscleVolume';
import * as programSummary from '@/lib/programSummary';
import * as volumeSuggestions from '@/lib/volumeSuggestions';
import * as setRangeNotes from '@/lib/setRangeNotes';
import * as splitDraft from '@/lib/splitDraft';
import type { DraftDay, DraftSplit } from '@/lib/splitDraft';
import type { StoredSplitDraft } from '@/lib/splitDraftStorage';
import type { Split, Workout } from '@/types';
import * as programTargets from '../native/src/lib/programTargets';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The program editor (native/src/app/program-edit/index.tsx) with the real
// rules in native/src/lib/program.ts. Deleting the live workout's day sets
// its split_day_id to null, and the next workout read drops the session, so
// the editor refuses to remove that day, as it refuses to delete the program.

type MenuItem = { title: string; removes?: boolean; run?: () => void };
type HeaderItem = { label: string; disabled: boolean; onPress: () => void };

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};

const day = (id: string, name: string, order: number): DraftDay => ({ id, day_name: name, day_order: order, exercises: [] });
const push = day('day-push', 'Push', 0);
const pull = day('day-pull', 'Pull', 1);
const program = { id: 'split-1', name: 'Push Pull', days: [push, pull] } as unknown as Split;
const draftOf = (days: DraftDay[]): DraftSplit => ({ id: 'split-1', name: 'Push Pull', description: null, days_per_week: 2, days });

const routerPush = vi.fn();
const getExerciseLibrary = vi.fn(async (): Promise<object[]> => []);
const alert = vi.fn();
const prompt = vi.fn();
const renameDay = vi.fn();
const select = vi.fn();
const saveSplitEdit = vi.fn();
const removeDay = vi.fn();
const app = create(() => ({
  currentWorkout: null as Pick<Workout, 'id' | 'split_day_id' | 'completed'> | null,
  workoutLoadedForUserId: 'user-1' as string | null,
  activeSplit: program as Split | null,
  splits: [program],
  createSplit: noop,
}));
const splitEdit = create(() => ({
  draft: draftOf([push, pull]) as DraftSplit | null,
  isDirty: true, saving: false, error: null, undo: null, restorable: null as StoredSplitDraft | null, baseSignature: null,
  removeDay,
  live: false, child: null as string | null, renameDay,
}));

let root: Root;
let host: HTMLDivElement;
let header: HeaderItem[] = [];
let capsules: string[] = [];
const menus = new Map<string, MenuItem[]>();

function load(dayId?: string) {
  const program = loadNativeModule<Record<string, unknown>>('lib/program.ts', {
    'expo-router': { router: { push: noop } },
    'react-native': { Alert: { alert, prompt } },
    zustand: { create },
    '@/lib/planSchedule': { dismissPlanStartPrompt: noop, shouldPromptPlanStart: async () => false },
    '@/lib/programSummary': programSummary,
    '@/lib/setRangeNotes': setRangeNotes,
    '@/lib/splitDraft': splitDraft,
    '@/stores/appStore': { useAppStore: app },
    '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'user-1' } })) },
    '@/stores/splitEditStore': { useSplitEditStore: splitEdit },
    './programTargets': programTargets,
    './haptics': { haptics: { error: noop, success: noop, select } },
  });
  return loadNativeModule<{ default: () => ReactNode }>('app/program-edit/index.tsx', {
    '@expo/ui/swift-ui': { Host: Wrap, Picker: Wrap, Text: Wrap },
    '@expo/ui/swift-ui/modifiers': { pickerStyle: noop, tag: noop },
    'date-fns': dates,
    'expo-router': {
      router: { back: noop, push: routerPush },
      Stack: { Screen: ({ options }: { options: { unstable_headerRightItems?: () => HeaderItem[] } }) => {
        header = options.unstable_headerRightItems?.() ?? [];
        return null;
      } },
      useIsFocused: () => true,
      useLocalSearchParams: () => ({ mode: 'edit', day: dayId }),
    },
    'expo-symbols': { SymbolView: Empty },
    'react-native': { Alert: { alert }, Keyboard: { dismiss: noop }, ScrollView: Wrap, TextInput: Empty, View: Wrap },
    'react-native-reanimated': { default: { View: Wrap } },
    '@/lib/exerciseLibrary': { getExerciseLibrary, peekExerciseLibrary: () => dayId ? null : [] },
    '@/lib/muscleProgress': muscleProgress,
    '@/lib/muscleVolume': muscleVolume,
    '@/lib/volumeSuggestions': volumeSuggestions,
    '@/lib/splitEditActions': { saveSplitEdit: (...args: unknown[]) => { saveSplitEdit(...args); return Promise.resolve(); } },
    '@/lib/programQuestions': programQuestions,
    '@/lib/programSummary': programSummary,
    '@/lib/splitDraft': splitDraft,
    '@/lib/splitDraftSeed': { blankSplitDraft: noop },
    '@/lib/splitDraftStorage': { NEW_SPLIT_DRAFT_ID: 'new', clearSplitDraft: noop, readSplitDraft: () => null },
    '@/stores/appStore': { useAppStore: app },
    '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'user-1' } })) },
    '@/stores/splitEditStore': { useSplitEditStore: splitEdit },
    '~/components/BlancText': { BlancText: Wrap },
    '~/components/Capsule': { Capsule: ({ title }: { title: string }) => { capsules.push(title); return null; } },
    '~/components/Form': { FieldRow: Empty, FormNote: Wrap },
    '~/components/Label': { Label: Wrap },
    '~/components/Row': {
      Hairline: Empty,
      Row: ({ title, menu }: { title: string; menu?: MenuItem[] }) => {
        if (menu) menus.set(title, menu);
        return null;
      },
    },
    '~/components/Section': { Section: Wrap },
    '~/components/SwipeRow': {
      SwipeRow: ({ name, actions, children }: PropsWithChildren<{ name: string; actions: { label: string; onPress: () => void }[] }>) =>
        createElement(Fragment, null, children, actions.map((action) =>
          createElement('button', { key: action.label, 'data-swipe': `${name}:${action.label}`, onClick: action.onPress }, action.label))),
    },
    '~/components/UndoBar': { UndoBar: Empty },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics: { tap: noop, select: noop, success: noop, error: noop } },
    '~/lib/motion': {},
    '~/lib/program': program,
    '~/theme/blanc': { space: { inset: 16, gutter: 20, section: 28 }, type: {}, useBlanc: () => ({}) },
  });
}

async function open(dayId?: string) {
  const { default: ProgramEditScreen } = load(dayId);
  await act(async () => { root.render(createElement(ProgramEditScreen)); });
}
const swipe = (name: string) => host.querySelector<HTMLButtonElement>(`[data-swipe="${name}:Remove"]`)!;
const save = () => act(async () => { header.find((item) => item.label === 'Save' || item.label === 'Create')!.onPress(); });

beforeEach(() => {
  alert.mockClear();
  routerPush.mockClear();
  capsules = [];
  prompt.mockClear();
  renameDay.mockClear();
  saveSplitEdit.mockClear();
  removeDay.mockClear();
  menus.clear();
  app.setState({ currentWorkout: { id: 'w1', split_day_id: 'day-push', completed: false }, workoutLoadedForUserId: 'user-1' });
  splitEdit.setState({ draft: draftOf([push, pull]), live: false, child: null, isDirty: true, restorable: null });
  select.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('opening a day from the program view', () => {
  beforeEach(() => {
    app.setState({ currentWorkout: null });
    splitEdit.setState({ isDirty: false });
  });

  it('opens that day in the editor', async () => {
    await open(pull.id);
    expect(routerPush).toHaveBeenCalledWith({ pathname: '/program-edit/day', params: { id: pull.id } });
  });

  it('stays on the program while kept unsaved edits wait for Restore or Discard', async () => {
    // A change made inside the day would otherwise overwrite the kept draft.
    splitEdit.setState({
      restorable: { version: 1, draft: draftOf([pull]), savedAt: Date.parse('2026-11-07T10:00:00Z'), baseSignature: null },
    });
    await open(pull.id);
    expect(routerPush).not.toHaveBeenCalled();
    expect(capsules).toEqual(expect.arrayContaining(['Discard them', 'Restore']));
  });

  it('reads the library for its suggestions again once the signal is back', async () => {
    getExerciseLibrary.mockClear().mockRejectedValueOnce(new Error('offline'));
    await open(pull.id);
    expect(getExerciseLibrary).toHaveBeenCalledTimes(1);
    await signalReturns({ reads: true });
    expect(getExerciseLibrary).toHaveBeenCalledTimes(2);
  });
});

describe('building a program', () => {
  it('requires a name and at least one day before creating, including on a stale tap', async () => {
    const draft = { ...draftOf([pull]), _isNew: true };
    splitEdit.setState({ draft: { ...draft, name: '  ' } });
    await open();
    expect(header[0]).toMatchObject({ label: 'Create', disabled: true });
    await save();
    expect(saveSplitEdit).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    act(() => splitEdit.setState({ draft }));
    expect(header[0].disabled).toBe(false);
    const tap = header[0].onPress;
    act(() => splitEdit.setState({ draft: { ...draft, days: [] } }));
    expect(header[0].disabled).toBe(true);
    expect(host.textContent).toContain('Add at least one training day.');
    tap();
    expect(saveSplitEdit).not.toHaveBeenCalled();
  });

  it('holds the live draft until Rename saves or cancels, and reports a disappeared day', async () => {
    splitEdit.setState({ live: true });
    await open();
    const rename = () => menus.get('Pull')?.find((entry) => entry.title === 'Rename')?.run?.();
    rename();
    expect(splitEdit.getState().child).toBe('prompt');
    prompt.mock.calls[0][2][0].onPress();
    expect(splitEdit.getState().child).toBeNull();
    rename();
    await act(async () => splitEdit.setState({ draft: draftOf([push]) }));
    prompt.mock.calls[1][2][1].onPress('New name');
    expect(renameDay).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Day not renamed', expect.any(String));
    expect(splitEdit.getState().child).toBeNull();
  });

  it('starts typing over a generated name and keeps a custom name editable', async () => {
    splitEdit.setState({ draft: draftOf([{ ...push, day_name: 'Day 1' }, pull]) });
    await open();
    const rename = (label: string) => menus.get(label)?.find((item) => item.title === 'Rename')?.run?.();
    rename('Day 1');
    expect(prompt.mock.calls[0][0]).toBe('Rename Day 1');
    expect(prompt.mock.calls[0][4]).toBe('');
    const submit = prompt.mock.calls[0][2][1].onPress;
    submit('');
    expect(renameDay).not.toHaveBeenCalled();
    submit('Upper ');
    expect(renameDay).toHaveBeenCalledWith('day-push', 'Upper');
    rename('Pull');
    expect(prompt.mock.calls[1][4]).toBe('Pull');
  });
});

describe('editing the program of a workout in progress', () => {
  it('blocks removing a cached day and saving a restored draft until this account’s workout read succeeds', async () => {
    app.setState({ currentWorkout: null, workoutLoadedForUserId: null });
    await open();
    await act(async () => { swipe('Push').click(); });
    expect(removeDay).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Workout still loading', expect.any(String));

    // A saved draft can already omit a day without pressing Remove this launch.
    act(() => splitEdit.setState({ draft: draftOf([pull]) }));
    await save();
    expect(saveSplitEdit).not.toHaveBeenCalled();

    // A marker for another account cannot unlock this one.
    app.setState({ workoutLoadedForUserId: 'another-user' });
    await save();
    expect(saveSplitEdit).not.toHaveBeenCalled();

    app.setState({ workoutLoadedForUserId: 'user-1' });
    await save();
    expect(saveSplitEdit).toHaveBeenCalledTimes(1);
  });

  it('allows creating a new program while the workout read is pending', async () => {
    app.setState({ currentWorkout: null, workoutLoadedForUserId: null });
    splitEdit.setState({ draft: { ...draftOf([pull]), _isNew: true } });
    await open();
    await save();
    expect(saveSplitEdit).toHaveBeenCalledTimes(1);
  });

  it('refuses to remove the live workout\'s day, and removes any other', async () => {
    await open();

    await act(async () => { swipe('Push').click(); });
    expect(removeDay).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Finish your workout first', 'Today\'s workout is Push.');

    await act(async () => { swipe('Pull').click(); });
    expect(removeDay).toHaveBeenCalledWith('day-pull');
  });

  it('keeps the hold menu open for the refusal on the live day only', async () => {
    await open();
    expect(menus.get('Push')?.find((item) => item.title === 'Remove day')?.removes).toBe(false);
    expect(menus.get('Pull')?.find((item) => item.title === 'Remove day')?.removes).toBe(true);
  });

  it('lets the day go once the workout is finished', async () => {
    app.setState({ currentWorkout: { id: 'w1', split_day_id: 'day-push', completed: true } });
    await open();

    await act(async () => { swipe('Push').click(); });
    expect(removeDay).toHaveBeenCalledWith('day-push');
    expect(alert).not.toHaveBeenCalled();
  });

  it('refuses to save a draft that left the live workout\'s day out', async () => {
    // A restored draft from before the workout started, without Push.
    splitEdit.setState({ draft: draftOf([pull]) });
    await open();

    await save();
    expect(saveSplitEdit).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Finish your workout first', 'Today\'s workout is Push.');

    splitEdit.setState({ draft: draftOf([push, pull]) });
    await save();
    expect(saveSplitEdit).toHaveBeenCalledTimes(1);
  });

  it('saves without the day when the workout came from another program', async () => {
    app.setState({ currentWorkout: { id: 'w1', split_day_id: 'day-other', completed: false } });
    splitEdit.setState({ draft: draftOf([pull]) });
    await open();

    await save();
    expect(saveSplitEdit).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });
});
