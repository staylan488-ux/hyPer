// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import type { Split, SplitExercise } from '@/types';
import { memoryStorage } from './memoryStorage';

const backend = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: backend.rpc } }));

import { useSplitDraftAutosave } from '@/hooks/useSplitDraftAutosave';
import * as muscleVolume from '@/lib/muscleVolume';
import * as programSummary from '@/lib/programSummary';
import * as splitDraft from '@/lib/splitDraft';
import * as splitDraftStorage from '@/lib/splitDraftStorage';
import { useSplitEditStore } from '@/stores/splitEditStore';
import * as programDays from '../native/src/lib/programDays';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Program in the Adaptive layout (native/src/components/ProgramDays.tsx) on the
// real edit store and the real saving rules (native/src/lib/programEdits.ts):
// a change is made where the movement stands and saves itself.

type Props = Record<string, unknown>;
type Item = { title: string; disabled?: boolean; run?: () => void; children?: Item[] };
type Header = { type: string; label: string; state?: string; disabled?: boolean; items?: Header[]; menu?: { items: Header[] }; onPress?: () => void };
type Stop = ReturnType<typeof programDays.programStops>[number];
type Page = {
  stops: Stop[]; chosen: string | null; panel: { props: Props } | null; note: { props: Props } | null; aside: unknown; week: { line: string } | null;
  whenOf: (stop: Stop) => string | null;
  actionsOf: ((stop: Stop, row: Stop['rows'][number]) => { press: () => void; menu: Item[] }) | null;
  menuOf: (stop: Stop, slot: number) => Item[];
  under: (stop: Stop) => { props: Props };
  onClose: () => void;
};

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};

const row = (day: string, id: string, order: number, sets = 3): SplitExercise => ({
  id: `${day}-${id}`, split_day_id: day, exercise_id: id, exercise: { id, name: id, muscle_group: 'chest', muscle_group_secondary: null, equipment: null, is_compound: false },
  target_sets: sets, target_reps_min: 8, target_reps_max: 12, exercise_order: order, notes: null, superset_group_id: null,
});
const split = (id: string, name: string, active: boolean): Split => ({
  id, user_id: 'user-1', name, description: null, days_per_week: 2, is_active: active,
  days: [
    { id: `${id}-a`, split_id: id, day_name: 'Upper', day_order: 0, exercises: [row(`${id}-a`, 'Bench', 0, 4), row(`${id}-a`, 'Row', 1), row(`${id}-a`, 'Curl', 2)] },
    { id: `${id}-b`, split_id: id, day_name: 'Lower', day_order: 1, exercises: [row(`${id}-b`, 'Squat', 0)] },
  ],
});

const fetchSplits = vi.fn(async () => {});
const clock = create(() => ({ day: '2026-12-21' }));
const resolver = vi.fn(() => (date: Date) => ({ id: dates.format(date, 'yyyy-MM-dd') === '2026-12-21' ? 's1-a' : 's1-b' }));
const alert = vi.fn();
let focus: () => void;
let saved: () => Promise<boolean>;
let undoLabel: string | null;
function reflectWrite() {
  const accepted = useSplitEditStore.getState().awaitingRefresh!;
  const fresh = {
    ...app.getState().splits[0], days: accepted.days.map((day, index) => ({
      ...day, id: day._isNew ? `saved-day-${index}` : day.id, day_name: splitDraft.dayLabel(day, index), split_id: accepted.id,
      exercises: day.exercises.map((entry, slot) => ({
        ...entry, id: entry._isNew ? `saved-row-${slot}` : entry.id, split_day_id: day.id,
      })),
    })),
  };
  app.setState((state) => ({ splits: [fresh, ...state.splits.slice(1)] }));
}
const setWorkoutMode = vi.fn(async () => ({ ok: true }));
const deleteFlexTemplate = vi.fn(async () => {});
const app = create(() => ({
  splits: [] as Split[], workoutMode: 'split' as 'split' | 'flexible', flexTemplates: [] as Props[],
  currentWorkout: null as { id: string; completed: boolean; split_day_id: string } | null,
  fetchSplits, fetchWorkoutMode: async () => {}, fetchCurrentWorkout: async () => {}, fetchFlexTemplates: async () => {}, setWorkoutMode, deleteFlexTemplate,
}));
const auth = create(() => ({ user: { id: 'user-1' } as { id: string } | null }));
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
const push = vi.fn(), editProgram = vi.fn(), newProgram = vi.fn(), startQuickStart = vi.fn(async () => {}), refuseSaving = vi.fn(() => false);
const go = vi.fn();
let hidden: () => void = noop, front = 0;
const returns = new Set<() => void>(), visible = () => returns.forEach((run) => run());
const appVisibility = {
  onAppHidden: (run: () => void) => { hidden = run; return noop; },
  onAppVisible: (run: () => void) => { returns.add(run); return () => { returns.delete(run); }; },
};
let page: Page, options: { headerTitle?: unknown; unstable_headerRightItems: () => Header[] };
let root: Root, host: HTMLDivElement;

function load() {
  const program = {
    deleteProgram: vi.fn(async () => true), editProgram, newProgram, promptDayName: vi.fn(), renameQuickStart: vi.fn(), startQuickStart,
    setActiveProgram: vi.fn(async () => false), useDeletingPrograms: create(() => ({ ids: new Set<string>() })),
    liveWorkoutDayId: (workout: { split_day_id: string } | null) => workout?.split_day_id ?? null,
    refuseRemovingLiveDay: (id: string) => app.getState().currentWorkout?.split_day_id === id, refuseSavingWithoutLiveDay: refuseSaving,
  };
  const edits = loadNativeModule<Props>('lib/programEdits.ts', {
    '@/hooks/useSplitDraftAutosave': { useSplitDraftAutosave },
    '@/lib/appVisibility': appVisibility,
    '@/lib/splitDraft': splitDraft, '@/lib/splitDraftStorage': splitDraftStorage,
    '@/stores/appStore': { useAppStore: app }, '@/stores/authStore': { useAuthStore: auth }, '@/stores/splitEditStore': { useSplitEditStore },
    './accessibility': { screenReaderRunning: () => false }, './program': program,
  }, { compile: true });
  saved = edits.saveProgramEdits as typeof saved;
  return loadNativeModule<{ ProgramDays: () => ReactNode }>('components/ProgramDays.tsx', {
    '@expo/ui/swift-ui': { Host: Wrap, HStack: Wrap, Image: Empty, Menu: Wrap, Button: Empty, Text: Wrap, Toggle: Empty },
    '@expo/ui/swift-ui/modifiers': { accessibilityHidden: noop, contentShape: noop, font: noop, foregroundStyle: noop, frame: noop, lineLimit: noop, shapes: { rectangle: noop } },
    'date-fns': dates,
    'expo-router': { router: { push }, Stack: { Screen: (props: { options: typeof options }) => { options = props.options; return null; } }, useFocusEffect: (run: () => void) => { focus = run; } },
    'expo-symbols': { SymbolView: Empty },
    'react-native': { Alert: { alert }, Pressable: Wrap, View: Wrap, useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1 }) },
    '@/hooks/useAdaptiveSplitScheduling': { useAdaptiveSplitScheduling: () => true },
    '@/lib/adaptiveSplitScheduling': { saveAdaptiveSplitScheduling: vi.fn(async () => {}) },
    '@/lib/appVisibility': appVisibility,
    '@/lib/planSchedule': { createScheduleResolver: resolver },
    '@/lib/programSummary': programSummary, '@/lib/splitDraft': splitDraft, '@/lib/volumeSuggestions': {}, '@/lib/muscleVolume': muscleVolume,
    '@/stores/appStore': { useAppStore: app }, '@/stores/splitEditStore': { useSplitEditStore }, '@/types': {},
    '~/lib/accessibility': silentAccessibility, '~/lib/choices': { presentChoices: vi.fn() }, '~/lib/haptics': { haptics }, '~/lib/program': program,
    '~/lib/programDays': programDays, '~/lib/programEdits': edits,
    '~/lib/accountData': { useCurrentDayKey: () => clock((state) => state.day) },
    '~/lib/today': { useTodayPlan: () => ({ hero: { kind: 'start' }, upNext: null, aheadKnown: true, schedule: {}, scheduleWorkouts: [], adaptiveSchedulingEnabled: true }) },
    '~/lib/workoutBar': { useWorkoutBarShown: () => false }, '~/theme/blanc': { useBlanc: () => ({}) },
    './BlancText': { BlancText: Wrap }, './Capsule': { Capsule: Empty }, './DailyPage': { Headline: Wrap, pageInset: {}, tap: (run: () => void) => run() },
    './HoldMenu': {}, './PlanPage': { PlanPage: (props: Page) => { page = props; return null; }, usePlanPlace: () => ({ front, go }) },
    './ProgramChange': { ProgramChange: Empty }, './ProgramDay': {}, './ProgramWeek': { ProgramWeek: Empty, SmallBody: Empty },
    './TabScroll': { TabScroll: Wrap, tabBarCover: () => 83 }, './UndoBar': { UndoBar: ({ label }: { label: string | null }) => { undoLabel = label; return null; } },
  }, { compile: true }).ProgramDays;
}

let ProgramDays: () => ReactNode;
const show = () => act(async () => root.render(createElement(ProgramDays)));
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const menu = () => options.unstable_headerRightItems()[0].menu!.items;
const find = (items: Header[], label: string): Header | undefined => items.map((item) => (item.label === label ? item : item.items && find(item.items, label))).find(Boolean) as Header | undefined;
const actions = (name: string, at = 0) => page.actionsOf!(page.stops[at], page.stops[at].rows.find((each) => each.name === name)!);
const pick = (items: Item[], title: string): Item => items.flatMap((item) => [item, ...(item.children ?? [])]).find((item) => item.title === title)!;
const names = (at = 0) => page.stops[at].rows.map((each) => each.name);
const savedDays = (call = 0) => backend.rpc.mock.calls[call][1].p_days as { exercises: { exercise_id: string; target_sets: number }[] }[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.clearAllMocks();
  backend.rpc.mockReset().mockResolvedValue({ error: null });
  front = 0;
  clock.setState({ day: '2026-12-21' });
  refuseSaving.mockReturnValue(false);
  fetchSplits.mockReset().mockImplementation(async () => {
    if (useSplitEditStore.getState().awaitingRefresh) reflectWrite();
  });
  useSplitEditStore.getState().cancelEdit();
  app.setState({ splits: [split('s1', 'Upper / Lower', true), split('s2', 'Full body', false)], workoutMode: 'split', flexTemplates: [], currentWorkout: null });
  auth.setState({ user: { id: 'user-1' } });
  host = document.createElement('div');
  root = createRoot(host);
  ProgramDays = load();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('changing a movement where it stands', () => {
  const plus = (sets: number) => act(async () => (page.panel!.props.onChange as (targets: Props) => void)({ target_sets_min: sets, target_sets: sets, target_sets_max: sets }));

  it('lights its layers, and three quick taps are one save', async () => {
    await show();
    await act(async () => actions('Bench').press());
    expect(page.chosen).toBe('Bench');
    expect(options.unstable_headerRightItems()[0]).toMatchObject({ type: 'button', label: 'Done' });
    for (const sets of [5, 6, 7]) { await plus(sets); await later(200); }
    expect(page.stops[0].rows[0].sets).toBe(7);
    expect(backend.rpc).not.toHaveBeenCalled();
    await later(700);
    expect(backend.rpc).toHaveBeenCalledOnce();
    expect(savedDays()[0].exercises[0]).toMatchObject({ exercise_id: 'Bench', target_sets: 7 });
    expect(page.chosen).toBe('Bench');
    await act(async () => page.onClose());
    expect(page.chosen).toBeNull();
  });

  it('saves at once when the app is left, or the page', async () => {
    await show();
    await act(async () => actions('Bench').press());
    await plus(5);
    await act(async () => hidden());
    expect(backend.rpc).toHaveBeenCalledOnce();
    await plus(6);
    await act(async () => root.render(null));
    expect(backend.rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps showing what was saved until the program has been read again', async () => {
    await show();
    await act(async () => actions('Bench').press());
    await plus(6);
    fetchSplits.mockRejectedValueOnce(new Error('offline'));
    await later(700);
    expect(page.note).not.toBeNull();
    // The read after it failed, so the list still holds the old program.
    expect(page.stops[0].rows[0].sets).toBe(6);
    const now = split('s1', 'Upper / Lower', true);
    now.days[0].exercises[0].target_sets = 6;
    await act(async () => app.setState({ splits: [now, split('s2', 'Full body', false)] }));
    expect(page.stops[0].rows[0].sets).toBe(6);
    expect(page.note).toBeNull();
    expect(useSplitEditStore.getState().draft).toBeNull();
  });

  it('shows what an assistant changed while the app was away, once it is back', async () => {
    await show();
    expect(fetchSplits).toHaveBeenCalledOnce();
    const now = split('s1', 'Upper / Lower', true);
    now.days[0].exercises[0].target_sets = 6;
    fetchSplits.mockImplementationOnce(async () => { app.setState({ splits: [now, split('s2', 'Full body', false)] }); });
    await act(async () => visible());
    expect(page.stops[0].rows[0].sets).toBe(6);
    expect(backend.rpc).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    expect(returns.size).toBe(0);
  });

  it('says when a save failed, keeps the change, and tries again when tapped or when the app is back', async () => {
    await show();
    backend.rpc.mockResolvedValue({ error: { message: 'offline' } });
    await act(async () => actions('Bench').press());
    await plus(5);
    await later(700);
    expect(page.note).not.toBeNull();
    expect(haptics.error).toHaveBeenCalled();
    await later(10_000);
    expect(backend.rpc).toHaveBeenCalledOnce();
    await act(async () => visible());
    expect(backend.rpc).toHaveBeenCalledTimes(2);
    backend.rpc.mockResolvedValue({ error: null });
    await act(async () => (page.note!.props.onPress as () => void)());
    expect(page.note).toBeNull();
    expect(page.stops[0].rows[0].sets).toBe(5);
  });

  it('saves a removal only once its Undo has gone', async () => {
    await show();
    await act(async () => pick(actions('Row').menu, 'Remove').run!());
    expect(names()).toEqual(['Bench', 'Curl']);
    await later(3000);
    expect(backend.rpc).not.toHaveBeenCalled();
    await act(async () => useSplitEditStore.getState().undoRemoval());
    expect(names()).toEqual(['Bench', 'Row', 'Curl']);
    await act(async () => pick(actions('Row').menu, 'Remove').run!());
    await later(5000);
    await later(700);
    expect(savedDays().at(0)!.exercises.map((each) => each.exercise_id)).toEqual(['Bench', 'Curl']);
  });

  it('moves a movement from its menu, and offers no way past either end', async () => {
    await show();
    expect(pick(actions('Bench').menu, 'Move earlier').disabled).toBe(true);
    expect(pick(actions('Curl').menu, 'Move later').disabled).toBe(true);
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    expect(names()).toEqual(['Row', 'Bench', 'Curl']);
  });

  it('opens the picker on the edit, for a swap, a superset or a new movement', async () => {
    await show();
    await act(async () => pick(actions('Bench').menu, 'Swap').run!());
    expect(push).toHaveBeenLastCalledWith({ pathname: '/swap', params: { program: 'swap', day: 's1-a', id: 's1-a-Bench' } });
    expect(useSplitEditStore.getState()).toMatchObject({ live: true, draft: { id: 's1' }, isDirty: false });
    await act(async () => (page.under(page.stops[0]).props.onPress as () => void)());
    expect(push).toHaveBeenLastCalledWith({ pathname: '/swap', params: { program: 'add', day: 's1-a' } });
  });
});

describe('changes that never reached the account', () => {
  const keep = () => {
    const draft = splitDraft.splitToDraft(split('s1', 'Upper / Lower', true));
    Object.assign(draft.days[0].exercises[0], { target_sets_min: 6, target_sets: 6, target_sets_max: 6 });
    splitDraftStorage.writeSplitDraft('user-1', draft, null);
  };

  it('are offered on the page, and saved when asked for', async () => {
    keep();
    await show();
    expect(page.note).not.toBeNull();
    expect(page.stops[0].rows[0].sets).toBe(4);
    await act(async () => (page.note!.props.onSave as () => void)());
    await later(700);
    expect(savedDays()[0].exercises[0].target_sets).toBe(6);
  });

  it('are gone once discarded', async () => {
    keep();
    await show();
    await act(async () => (page.note!.props.onDiscard as () => void)());
    expect(page.note).toBeNull();
    await later(2000);
    expect(backend.rpc).not.toHaveBeenCalled();
  });
});

describe('the days', () => {
  it('move, and the one in front stays in front', async () => {
    await show();
    await act(async () => pick(page.menuOf(page.stops[0], 0), 'Move day later').run!());
    expect(page.stops.map((stop) => stop.name)).toEqual(['Lower', 'Upper']);
    expect(go).toHaveBeenLastCalledWith(1);
  });

  it('keep the one a workout is on, and the last one', async () => {
    app.setState({ currentWorkout: { id: 'w', completed: false, split_day_id: 's1-a' } });
    await show();
    expect(page.whenOf(page.stops[0])).toBe('In progress');
    expect(pick(page.menuOf(page.stops[0], 0), 'Remove day').disabled).toBe(true);
    await act(async () => pick(page.menuOf(page.stops[1], 1), 'Remove day').run!());
    app.setState({ currentWorkout: null });
    expect(page.stops).toHaveLength(1);
    expect(pick(page.menuOf(page.stops[0], 0), 'Remove day').disabled).toBe(true);
  });

  it('gain one at the end, brought to the front', async () => {
    await show();
    await act(async () => find(menu(), 'Add a day')!.onPress!());
    expect(page.stops.map((stop) => stop.name)).toEqual(['Upper', 'Lower', 'Day 3']);
    expect(go).toHaveBeenLastCalledWith(2);
  });
});

describe('what is tucked away', () => {
  it('keeps everything the page had: editing, the schedule, how days move, how Train works, and deleting', async () => {
    await show();
    for (const label of ['Edit program', 'Schedule', 'Adaptive schedule', 'Training mode', 'Delete program']) expect(find(menu(), label), label).toBeTruthy();
    expect(find(menu(), 'Adaptive schedule')!.state).toBe('on');
    expect(find(menu(), 'Program days')!.state).toBe('on');
  });

  it('saves before the full editor opens, which reads the program as saved', async () => {
    await show();
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    await act(async () => find(menu(), 'Edit program')!.onPress!());
    expect(backend.rpc).toHaveBeenCalledOnce();
    expect(backend.rpc.mock.invocationCallOrder[0]).toBeLessThan(editProgram.mock.invocationCallOrder[0]);
  });

  it('offers to make another program the active one, and no schedule for it', async () => {
    app.setState({ splits: [split('s2', 'Full body', false)] });
    await show();
    expect(find(menu(), 'Schedule')).toBeUndefined();
    expect(find(menu(), 'Set active')).toBeTruthy();
    expect(page.aside).not.toBeNull();
  });

  it('keeps the mode still while a workout is on', async () => {
    app.setState({ currentWorkout: { id: 'w', completed: false, split_day_id: 's1-a' } });
    await show();
    expect(find(menu(), 'Flexible')!.disabled).toBe(true);
  });

  it('goes to a program just made', async () => {
    await show();
    await act(async () => app.setState((was) => ({ splits: [...was.splits, split('s3', 'New one', false)] })));
    expect(page.stops[0].id).toBe('s3-a');
  });
});

describe('flexible', () => {
  const quick = { id: 'q1', user_id: 'user-1', label: 'Hotel gym', items: [{ exercise_id: 'a', exercise_name: 'Press', order: 0, target_sets: 3, target_reps_min: 8, target_reps_max: 12 }] };

  it('has the quick starts in the days\' places, each with its Start, and no week', async () => {
    app.setState({ workoutMode: 'flexible', flexTemplates: [quick] });
    await show();
    expect(page.stops.map((stop) => stop.name)).toEqual(['Hotel gym']);
    expect(page.week).toBeNull();
    expect(page.actionsOf).toBeNull();
    expect(options.headerTitle).toBe('Quick starts');
    await act(async () => (page.under(page.stops[0]).props.onPress as () => void)());
    expect(startQuickStart).toHaveBeenCalledWith(quick);
  });

  it('brings a quick start back when its delete did not take', async () => {
    app.setState({ workoutMode: 'flexible', flexTemplates: [quick, { ...quick, id: 'q2', label: 'Arms' }] });
    await show();
    await act(async () => pick(page.menuOf(page.stops[0], 0), 'Delete').run!());
    expect(deleteFlexTemplate).toHaveBeenCalledWith('q1');
    expect(haptics.error).toHaveBeenCalled();
    expect(page.stops).toHaveLength(2);
  });
});


describe('inline editing across transitions', () => {
  const store = useSplitEditStore.getState;
  const remove = () => pick(actions('Row').menu, 'Remove').run!();

  it('rolls a mounted program forward at local midnight', async () => {
    await show();
    expect(page.whenOf(page.stops[0])).toBe('Today');
    expect(page.whenOf(page.stops[1])).toBe('Tomorrow');
    await act(async () => clock.setState({ day: '2026-12-22' }));
    expect(page.whenOf(page.stops[1])).toBe('Today');
  });

  it('keeps a new day stable in the picker and closes the movement controls on swap', async () => {
    await show();
    await act(async () => actions('Bench').press());
    await act(async () => (page.panel!.props.onSwap as () => void)());
    expect(page.chosen).toBeNull();
    await act(async () => focus());
    await act(async () => find(menu(), 'Add a day')!.onPress!());
    const day = page.stops[2];
    await act(async () => pick(page.menuOf(day, 2), 'Add movements').run!());
    await act(async () => hidden());
    await later(2000);
    expect(backend.rpc).not.toHaveBeenCalled();
    expect(store().draft?.days[2].id).toBe(day.id);
    await act(async () => store().addExercise(day.id, row(day.id, 'Fly', 0).exercise));
    await act(async () => focus());
    await later(700);
    expect(savedDays()[2].exercises[0].exercise_id).toBe('Fly');
    expect(page.stops[2].id).toBe('saved-day-2');
  });

  it('keeps Reorder alive through an in-flight save and uses the saved ids for the next edit', async () => {
    await show();
    let resolve!: (value: object) => void;
    backend.rpc.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    await act(async () => find(menu(), 'Add a day')!.onPress!());
    const id = page.stops[2].id;
    await act(async () => store().addExercises(id, ['Fly', 'Row'].map((name) => row(id, name, 0).exercise)));
    await later(700);
    await act(async () => pick(page.menuOf(page.stops[2], 2), 'Reorder movements').run!());
    await act(async () => resolve({ error: null }));
    expect(store().draft?.days[2].id).toBe(id);
    const [fly, pull] = store().draft!.days[2].exercises;
    await act(async () => store().moveExerciseTo(id, pull.id, fly.id));
    await later(1200);
    expect(backend.rpc).toHaveBeenCalledOnce();
    await act(async () => focus());
    await later(700);
    expect(savedDays(1)[2]).toMatchObject({ id: 'saved-day-2', exercises: [{ id: 'saved-row-1', exercise_id: 'Row' }, { id: 'saved-row-0', exercise_id: 'Fly' }] });
  });

  it('offers a read retry after a successful save fails to refresh behind a picker', async () => {
    await show();
    let resolve!: (value: object) => void;
    backend.rpc.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    await later(700);
    await act(async () => pick(actions('Bench').menu, 'Swap').run!());
    fetchSplits.mockImplementationOnce(async () => {});
    await act(async () => resolve({ error: null }));
    await act(async () => focus());
    expect(store().refreshFailed).toBe(true);
    expect(page.note).not.toBeNull();
    await act(async () => { expect(await saved()).toBe(true); });
    expect(backend.rpc).toHaveBeenCalledOnce();
    expect(names()).toEqual(['Row', 'Bench', 'Curl']);
  });

  it('waits through Undo on background, immediate save and a save already running', async () => {
    await show();
    let resolve!: (value: object) => void;
    backend.rpc.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    await later(700);
    await act(async () => remove());
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      hidden();
    });
    const copy = splitDraftStorage.readSplitDraft('user-1', 's1');
    expect(copy?.draft.days[0].exercises.map((entry) => entry.exercise_id)).toEqual(['Bench', 'Curl']);
    await act(async () => resolve({ error: null }));
    expect(await saved()).toBe(false);
    await later(3000);
    expect(undoLabel).toBe('Removed Row');
    expect(backend.rpc).toHaveBeenCalledOnce();
    await act(async () => store().undoRemoval());
    await later(700);
    expect(savedDays(1)[0].exercises.map((entry) => entry.exercise_id)).toContain('Row');
  });

  it('rechecks the live workout after Undo and refuses a newly protected removal', async () => {
    await show();
    await act(async () => pick(page.menuOf(page.stops[1], 1), 'Remove day').run!());
    refuseSaving.mockReturnValue(true);
    await later(6000);
    expect(refuseSaving).toHaveBeenCalled();
    expect(backend.rpc).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ isDirty: true, live: true });
  });

  it('does not show another program’s error or Undo', async () => {
    await show();
    await act(async () => remove());
    await act(async () => app.setState({ splits: [split('s2', 'Full body', true)] }));
    expect(undoLabel).toBeNull();
    await act(async () => useSplitEditStore.setState({ error: 'offline' }));
    expect(page.note).toBeNull();
  });

  it('keeps New, Edit and the mode switch on this page after a failed save', async () => {
    await show();
    backend.rpc.mockResolvedValue({ error: { message: 'offline' } });
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    const header = options.headerTitle as () => { props: { onNew: () => void } };
    await act(async () => header().props.onNew());
    await act(async () => find(menu(), 'Edit program')!.onPress!());
    await act(async () => find(menu(), 'Flexible')!.onPress!());
    expect(newProgram).not.toHaveBeenCalled();
    expect(editProgram).not.toHaveBeenCalled();
    expect(setWorkoutMode).not.toHaveBeenCalled();
    expect(names()).toEqual(['Row', 'Bench', 'Curl']);
    expect(store().isDirty).toBe(true);
  });

  it('retries the read alone before handing the saved program to Edit', async () => {
    await show();
    await act(async () => pick(actions('Bench').menu, 'Move later').run!());
    fetchSplits.mockImplementationOnce(async () => {});
    await act(async () => find(menu(), 'Edit program')!.onPress!());
    expect(editProgram).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ refreshFailed: true, isDirty: false });
    await act(async () => find(menu(), 'Edit program')!.onPress!());
    expect(backend.rpc).toHaveBeenCalledOnce();
    expect(editProgram.mock.calls[0][0].days[0].exercises[0].exercise_id).toBe('Row');
  });

  it('requires a recovery decision before any fresh edits', async () => {
    const original = splitDraft.splitToDraft(split('s1', 'Kept name', true));
    splitDraftStorage.writeSplitDraft('user-1', original, null);
    await show();
    await act(async () => remove());
    await act(async () => pick(actions('Bench').menu, 'Swap').run!());
    await later(1200);
    expect(alert).toHaveBeenCalledWith('Unsaved changes', expect.any(String));
    expect(splitDraftStorage.readSplitDraft('user-1', 's1')?.draft).toEqual(original);
    expect(push).not.toHaveBeenCalled();
    expect(backend.rpc).not.toHaveBeenCalled();
  });

  it('dismisses Undo and saves the removal when leaving Program mid-Undo', async () => {
    await show();
    await act(async () => remove());
    expect(store().undo).not.toBeNull();
    expect(backend.rpc).not.toHaveBeenCalled();
    // Tapping Back unmounts ProgramDays before the 5-second Undo bar expires.
    await act(async () => { root.unmount(); });
    await later(0);
    expect(backend.rpc).toHaveBeenCalledOnce();
    expect(store().undo).toBeNull();
    expect(store().draft).toBeNull();
  });

  it('does not lock Program when leaving an inactive program mid-Undo and reopening on the active one', async () => {
    app.setState({ splits: [split('s2', 'Other', false)] });
    await show();
    await act(async () => remove());
    expect(store().undo).not.toBeNull();
    // Leaving Program dismisses s2's Undo and saves it instead of stranding an invisible lock.
    await act(async () => { root.unmount(); });
    await later(0);
    expect(store().undo).toBeNull();
    // Reopen on the active program s1: editing and menu actions work cleanly without "Removal pending".
    root = createRoot(host);
    app.setState({ splits: [split('s1', 'Active', true), split('s2', 'Other', false)] });
    await show();
    await act(async () => find(menu(), 'Edit program')!.onPress!());
    expect(alert).not.toHaveBeenCalledWith('Removal pending', expect.any(String));
    expect(editProgram).toHaveBeenCalledOnce();
  });

  it('explains why Training mode is held during an active Undo bar', async () => {
    await show();
    await act(async () => remove());
    await act(async () => find(menu(), 'Flexible')!.onPress!());
    expect(setWorkoutMode).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Removal pending', expect.any(String));
  });
});
