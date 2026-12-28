// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentType, type PropsWithChildren, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as customExercises from '@/lib/customExercises';
import * as exerciseNames from '@/lib/exerciseNames';
import * as splitDraft from '@/lib/splitDraft';
import * as types from '@/types';
import type { Exercise } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { testPage } from './helpers/testPage';

// Editing and hiding the exercises a person made (native/src/lib/ownExercises.ts,
// app/own-exercise.tsx and app/(tabs)/you/exercises.tsx), over the real rules in
// src/lib/ownExercises.ts. Only the database is stood in for.

const api = vi.hoisted(() => ({
  library: null as unknown[] | null,
  calls: [] as Array<{ changes: Record<string, unknown>; id: string }>,
  refuse: null as { code?: string; message: string } | null,
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({ order: async () => (api.library ? { data: api.library, error: null } : { data: null, error: { message: 'offline' } }) }),
      update: (changes: Record<string, unknown>) => ({
        eq: (_column: string, id: string) => ({
          select: () => ({
            maybeSingle: async () => {
              api.calls.push({ changes, id });
              if (api.refuse) return { data: null, error: api.refuse };
              const row = { ...(api.library as Exercise[]).find((entry) => entry.id === id)!, ...changes };
              api.library = api.library!.map((entry) => ((entry as Exercise).id === id ? row : entry));
              return { data: row, error: null };
            },
          }),
        }),
      }),
    }),
  },
}));

import * as exerciseLibrary from '@/lib/exerciseLibrary';
import * as sharedOwn from '@/lib/ownExercises';

const exercise = (id: string, name: string, more: Partial<Exercise> = {}): Exercise => ({
  id, name, user_id: 'me', muscle_group: 'quads', muscle_group_secondary: null, equipment: null, is_compound: false, retired_at: null, ...more,
});
const pendulum = exercise('pendulum', 'Pendulum Squat');
const kick = exercise('kick', 'Cable Kick', { muscle_group: 'glutes', equipment: 'cable', retired_at: '2026-12-01T00:00:00Z' });
const press = exercise('press', 'Leg Press', { user_id: null, muscle_group_secondary: 'glutes', equipment: 'machine' });

const noop = () => {};
const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;

const push = vi.fn();
const alert = vi.fn();
const announce = vi.fn();
const leave = vi.fn();
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
const renewInLineups = vi.fn();
const invalidateMovementHistoryCache = vi.fn();
const calculateWeeklyVolume = vi.fn(async () => {});
const bump = vi.fn();
const loadHistoryMonth = vi.fn(async () => {});

type Program = { days: Array<{ exercises: Array<{ exercise_id: string; exercise: Exercise }> }> };
const programWith = (...rows: Exercise[]): Program => ({ days: [{ exercises: rows.map((row) => ({ exercise_id: row.id, exercise: row })) }] });
const app = create(() => ({
  splits: [] as Program[],
  activeSplit: null as Program | null,
  currentWorkout: null as { id: string; sets: Array<{ id: string; exercise_id: string; exercise: Exercise; weight: number }> } | null,
  historyRevision: 0,
  calculateWeeklyVolume,
}));
const edits = create(() => ({
  draft: null as Program | null,
  undo: null as { message: string; draft: Program } | null,
  awaitingRefresh: null as Program | null,
  dirty: false,
}));
const history = create(() => ({ loaded: false }));

type Own = {
  showEditedExercise: (row: Exercise) => void;
  isOwnExercise: (row: Exercise) => boolean;
  hideOwnExercise: (row: Exercise, hidden: boolean) => Promise<boolean>;
};
const loadOwn = () => loadNativeModule<Own>('lib/ownExercises.ts', {
  'expo-router': { router: { push } },
  'react-native': { Alert: { alert } },
  '@/lib/customExercises': customExercises,
  '@/lib/exerciseLibrary': exerciseLibrary,
  '@/lib/movementHistory': { invalidateMovementHistoryCache },
  '@/lib/ownExercises': sharedOwn,
  '@/lib/splitDraft': splitDraft,
  '@/stores/appStore': { useAppStore: app },
  '@/stores/splitEditStore': { useSplitEditStore: edits },
  './accessibility': { announce },
  './accountData': { useWorkoutsRevision: { getState: () => ({ bump }) } },
  './haptics': { haptics },
  './history': { loadHistoryMonth, useHistoryStore: history },
  './lineup': { renewInLineups },
  './movement': { errorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback) },
});

const root = testPage();
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  api.library = [kick, press, pendulum];
  api.calls.length = 0;
  api.refuse = null;
  exerciseLibrary.invalidateExerciseLibrary();
  app.setState({ splits: [], activeSplit: null, currentWorkout: null, historyRevision: 0 });
  edits.setState({ draft: null, undo: null, awaitingRefresh: null, dirty: false });
  history.setState({ loaded: false });
  host = root.mount();
});
afterEach(root.unmount);

describe('an edit on the screens already open', () => {
  const edited = { ...pendulum, name: 'Pendulum', muscle_group: 'glutes' as const };

  it('reaches the program, the workout under way and a program being edited, and nothing else in them', async () => {
    await exerciseLibrary.getExerciseLibrary();
    const other = programWith(press);
    const sets = [
      { id: 's1', exercise_id: 'pendulum', exercise: pendulum, weight: 100 },
      { id: 's2', exercise_id: 'press', exercise: press, weight: 200 },
    ];
    app.setState({ splits: [programWith(pendulum, press), other], activeSplit: programWith(pendulum), currentWorkout: { id: 'w', sets } });
    edits.setState({ draft: programWith(press, pendulum), undo: { message: 'Removed', draft: programWith(pendulum) }, awaitingRefresh: programWith(pendulum) });

    loadOwn().showEditedExercise(edited);

    const state = app.getState();
    expect(state.splits[0]).toEqual(programWith(edited, press));
    expect(state.splits[1]).toBe(other);
    expect(state.activeSplit).toEqual(programWith(edited));
    // Every logged number stays; only the exercise it names is renewed.
    expect(state.currentWorkout!.sets).toEqual([{ ...sets[0], exercise: edited }, sets[1]]);
    expect(state.currentWorkout!.sets[1]).toBe(sets[1]);
    expect(edits.getState()).toEqual({
      draft: programWith(press, edited), undo: { message: 'Removed', draft: programWith(edited) }, awaitingRefresh: programWith(edited), dirty: false,
    });
    expect(renewInLineups).toHaveBeenCalledWith(edited);
    expect(exerciseLibrary.peekExerciseLibrary()).toEqual([kick, press, edited]);
  });

  it('has History, Lifts and the weekly counts read again', () => {
    loadOwn().showEditedExercise(edited);
    expect(calculateWeeklyVolume).toHaveBeenCalledTimes(1);
    expect(invalidateMovementHistoryCache).toHaveBeenCalledTimes(1);
    expect(bump).toHaveBeenCalledTimes(1);
    expect(app.getState().historyRevision).toBe(1);
    // History that was never opened has nothing to renew.
    expect(loadHistoryMonth).not.toHaveBeenCalled();
    history.setState({ loaded: true });
    loadOwn().showEditedExercise(edited);
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
  });

  it('leaves a workout without the exercise as it is', () => {
    const currentWorkout = { id: 'w', sets: [{ id: 's2', exercise_id: 'press', exercise: press, weight: 200 }] };
    app.setState({ currentWorkout });
    loadOwn().showEditedExercise(edited);
    expect(app.getState().currentWorkout).toBe(currentWorkout);
  });
});

describe('hiding one', () => {
  it('keeps the exercise, only marking it hidden, and says so', async () => {
    await exerciseLibrary.getExerciseLibrary();
    await expect(loadOwn().hideOwnExercise(pendulum, true)).resolves.toBe(true);
    expect(api.calls).toEqual([{ id: 'pendulum', changes: { retired_at: expect.any(String) } }]);
    expect(exerciseLibrary.peekExerciseLibrary()!.find((row) => row.id === 'pendulum')!.retired_at).toBeTruthy();
    expect(haptics.success).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('Pendulum Squat hidden');

    await expect(loadOwn().hideOwnExercise(kick, false)).resolves.toBe(true);
    expect(api.calls[1]).toEqual({ id: 'kick', changes: { retired_at: null } });
    expect(announce).toHaveBeenLastCalledWith('Cable Kick is back in the lists');
  });

  it('changes nothing on screen when it was not saved', async () => {
    await exerciseLibrary.getExerciseLibrary();
    api.refuse = { code: '42501', message: 'permission denied for table exercises' };
    await expect(loadOwn().hideOwnExercise(pendulum, true)).resolves.toBe(false);
    expect(alert).toHaveBeenCalledWith('Not hidden', 'This exercise can’t be changed right now. Try again later.');
    expect(haptics.error).toHaveBeenCalledTimes(1);
    expect(haptics.success).not.toHaveBeenCalled();
    expect(exerciseLibrary.peekExerciseLibrary()).toEqual([kick, press, pendulum]);
    expect(calculateWeeklyVolume).not.toHaveBeenCalled();
  });

  it('is offered for the person’s own saved exercises only', () => {
    const { isOwnExercise } = loadOwn();
    expect(isOwnExercise(pendulum)).toBe(true);
    expect(isOwnExercise(press)).toBe(false);
    expect(isOwnExercise({ ...customExercises.customExercise('Sissy Squat', 'quads', []), user_id: 'me' })).toBe(false);
  });
});

type Field = { value: string; invalid?: boolean; editable?: boolean; onChangeText: (value: string) => void };
type Menu = { value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void };
type Button = { title: string; disabled?: boolean; busy?: boolean; onPress: () => void };
type RowProps = { title: string; detail?: string; disabled?: boolean; quiet?: boolean; onPress: () => void; menu?: Array<{ title: string; run: () => void }> };

/** What the page on screen last drew, by label. */
let fields: Record<string, Field> = {};
let menus: Record<string, Menu> = {};
let buttons: Record<string, Button> = {};
let drawn: Record<string, RowProps> = {};
let guarded: boolean[] = [];
const text = ({ children }: PropsWithChildren) => createElement('span', null, children);

const screenParts = {
  'react-native': { ActivityIndicator: () => createElement('i', { 'data-loading': true }), Keyboard: { dismiss: noop }, RefreshControl: Empty, ScrollView: Wrap, View: Wrap },
  '@/lib/ownExercises': sharedOwn,
  '@/types': types,
  '~/components/BlancText': { BlancText: text },
  '~/components/Capsule': { Capsule: (props: Button) => { buttons[props.title] = props; return null; } },
  '~/components/Label': { Label: Wrap },
  '~/components/Row': { Hairline: Empty, Row: (props: RowProps) => { drawn[props.title] = props; return createElement('p', { 'data-row': props.title }, props.detail); } },
  '~/lib/haptics': { haptics },
};

beforeEach(() => { fields = {}; menus = {}; buttons = {}; drawn = {}; guarded = []; });

describe('the edit page', () => {
  async function open(id = 'pendulum') {
    const { default: Page } = loadNativeModule<{ default: ComponentType }>('app/own-exercise.tsx', {
      ...screenParts,
      'expo-router': { useLocalSearchParams: () => ({ id }) },
      '~/components/Form': {
        FieldRow: (props: Field & { label: string }) => { fields[props.label] = props; return null; },
        MenuRow: (props: Menu & { label: string }) => { menus[props.label] = props; return null; },
        FormNote: ({ alert: bad, children }: PropsWithChildren<{ alert?: boolean }>) => createElement('em', { 'data-alert': String(Boolean(bad)) }, children),
      },
      '~/components/SheetHeader': { SheetHeader: Empty },
      '~/lib/accessibility': { ...silentAccessibility, announce },
      '~/lib/leaveGuard': { useLeaveGuard: (dirty: boolean) => { guarded.push(dirty); return leave; } },
      '~/lib/movement': { errorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback) },
      '~/lib/ownExercises': loadOwn(),
      '~/theme/blanc': { useBlanc: () => ({}) },
    }, { compile: true });
    await act(async () => { root.render(createElement(Page)); });
  }
  const note = () => host.querySelector('em');
  const set = (change: () => void) => act(async () => change());
  const save = () => act(async () => { buttons.Save.onPress(); });

  it('opens on the exercise as it is, with nothing to save', async () => {
    await open('kick');
    expect(fields.Name.value).toBe('Cable Kick');
    expect([menus['Main muscle'].value, menus['Also works'].value, menus.Equipment.value]).toEqual(['glutes', 'none', 'cable']);
    expect(buttons.Save.disabled).toBe(true);
    expect(guarded.at(-1)).toBe(false);
    expect(drawn['Show in lists'].disabled).toBe(false);
  });

  it('saves only what changed, shows it everywhere and closes', async () => {
    await open();
    await set(() => fields.Name.onChangeText('  Pendulum   Squat Machine '));
    await set(() => menus['Also works'].onChange('glutes'));
    await set(() => menus.Equipment.onChange('machine'));
    expect(guarded.at(-1)).toBe(true);
    await save();
    expect(api.calls).toEqual([{ id: 'pendulum', changes: { name: 'Pendulum Squat Machine', muscle_group_secondary: 'glutes', equipment: 'machine' } }]);
    expect(exerciseLibrary.peekExerciseLibrary()!.find((row) => row.id === 'pendulum')).toMatchObject({ name: 'Pendulum Squat Machine', equipment: 'machine' });
    expect(calculateWeeklyVolume).toHaveBeenCalledTimes(1);
    expect(haptics.success).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('says before saving that a muscle change counts past weeks again', async () => {
    await open();
    expect(note()!.textContent).not.toContain('counted again');
    await set(() => menus['Main muscle'].onChange('glutes'));
    expect(note()!.textContent).toContain('counted again');
    // A main muscle can't come second as well.
    expect(menus['Also works'].options.map((option) => option.value)).not.toContain('glutes');
    expect(note()!.dataset.alert).toBe('false');
  });

  it('won’t save without a name, or under one already in the list', async () => {
    await open();
    for (const [name, reason] of [['  ', 'Give the exercise a name.'], ['leg press', '“Leg Press” is already in the list.'], ['Cable kick', 'You already have “Cable Kick”, hidden.']]) {
      await set(() => fields.Name.onChangeText(name));
      expect(note()!.textContent).toContain(reason);
      expect(note()!.dataset.alert).toBe('true');
      expect(buttons.Save.disabled).toBe(true);
      await save();
    }
    expect(api.calls).toEqual([]);
  });

  it('keeps the edit and says why when it was not saved', async () => {
    await open();
    await set(() => fields.Name.onChangeText('Pendulum'));
    api.refuse = { message: 'Network request failed' };
    await save();
    expect(note()!.textContent).toBe('Not saved. Check your connection and try again.');
    expect(fields.Name.value).toBe('Pendulum');
    expect(buttons.Save.disabled).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    api.refuse = null;
    await save();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('hides it, but not over an edit that is not saved', async () => {
    await open();
    await set(() => fields.Name.onChangeText('Pendulum'));
    expect(drawn['Hide from lists'].disabled).toBe(true);
    await act(async () => { drawn['Hide from lists'].onPress(); });
    expect(api.calls).toEqual([]);
    await set(() => fields.Name.onChangeText('Pendulum Squat'));
    await act(async () => { drawn['Hide from lists'].onPress(); });
    expect(api.calls).toEqual([{ id: 'pendulum', changes: { retired_at: expect.any(String) } }]);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('stays open when hiding fails', async () => {
    await open();
    api.refuse = { message: 'Network request failed' };
    await act(async () => { drawn['Hide from lists'].onPress(); });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
    expect(drawn['Hide from lists'].disabled).toBe(false);
  });

  it('never opens a shared exercise, and says when one is not there', async () => {
    await open('press');
    expect(fields.Name).toBeUndefined();
    expect(host.textContent).toContain('isn’t in your list');
  });

  it('offers another try when the list could not be read', async () => {
    const rows = api.library;
    api.library = null;
    await open();
    expect(host.textContent).toContain('Couldn’t load this exercise.');
    api.library = rows;
    await act(async () => { buttons.Retry.onPress(); });
    expect(fields.Name.value).toBe('Pendulum Squat');
  });
});

describe('Your exercises', () => {
  type Swipe = PropsWithChildren<{ name: string; actions: Array<{ label: string; onPress: () => void }> }>;
  let swipes: Record<string, Swipe> = {};
  async function open() {
    swipes = {};
    const { default: Page } = loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/exercises.tsx', {
      ...screenParts,
      'expo-router': { Stack: { Screen: Empty } },
      'react-native-reanimated': { default: { View: Wrap } },
      '~/components/Section': { Section: ({ title, children }: { title: string; children: ReactNode }) => createElement('section', { 'data-section': title }, children) },
      '~/components/SwipeRow': { SwipeRow: (props: Swipe) => { swipes[props.name] = props; return props.children; } },
      '~/components/TabScroll': { TabScroll: Wrap },
      '~/lib/motion': {},
      '~/lib/ownExercises': loadOwn(),
      '~/lib/you': { usePullRefresh: (load: () => Promise<void>) => ({ refreshing: false, refresh: load }) },
    }, { compile: true });
    await act(async () => { root.render(createElement(Page)); });
  }
  const listed = (within: ParentNode = host) => Array.from(within.querySelectorAll('[data-row]'), (node) => node.getAttribute('data-row'));
  const hiddenOnes = () => { const section = host.querySelector('[data-section="Hidden"]'); return section ? listed(section) : []; };

  it('lists the person’s own with their details, hidden ones apart, and opens one to edit', async () => {
    await open();
    expect(listed()).toEqual(['Pendulum Squat', 'Cable Kick']);
    expect(hiddenOnes()).toEqual(['Cable Kick']);
    expect(drawn['Cable Kick']).toMatchObject({ detail: 'Glutes · Cable', quiet: true });
    drawn['Pendulum Squat'].onPress();
    expect(push).toHaveBeenCalledWith({ pathname: '/own-exercise', params: { id: 'pendulum' } });
  });

  it('hides and shows from a swipe or a hold, moving the row between the two', async () => {
    await open();
    expect(swipes['Pendulum Squat'].actions.map((action) => action.label)).toEqual(['Edit', 'Hide']);
    await act(async () => { swipes['Pendulum Squat'].actions[1].onPress(); });
    expect(hiddenOnes()).toEqual(['Cable Kick', 'Pendulum Squat']);
    const show = drawn['Cable Kick'].menu!.find((action) => action.title === 'Show in lists')!;
    await act(async () => { show.run(); });
    expect(hiddenOnes()).toEqual(['Pendulum Squat']);
    expect(api.calls.map((call) => call.id)).toEqual(['pendulum', 'kick']);
  });

  it('says how one gets here when there are none', async () => {
    api.library = [press];
    await open();
    expect(listed()).toEqual([]);
    expect(host.textContent).toContain('No exercises of your own yet');
  });

  it('says when they could not be read, and tries again', async () => {
    const rows = api.library;
    api.library = null;
    await open();
    expect(host.textContent).toContain('Your exercises not loaded');
    expect(host.textContent).not.toContain('No exercises of your own yet');
    api.library = rows;
    await act(async () => { buttons['Try again'].onPress(); });
    expect(listed()).toEqual(['Pendulum Squat', 'Cable Kick']);
  });

  it('names a renamed one at once', async () => {
    await open();
    await act(async () => { loadOwn().showEditedExercise({ ...pendulum, name: 'Pendulum' }); });
    expect(listed()).toEqual(['Pendulum', 'Cable Kick']);
    expect(exerciseNames.savedMovementName({ exercise_id: 'pendulum', exercise_name: 'Pendulum Squat' })).toBe('Pendulum');
  });
});
