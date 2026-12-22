// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as movementOrder from '@/lib/movementOrder';
import type { WorkoutSet } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as format from '../native/src/lib/format';
import type { Movement, SessionModel } from '../native/src/lib/sessionModel';
import * as nativeSetTargets from '../native/src/lib/setTargets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The day while it is trained (native/src/components/WorkoutDay.tsx): what is
// done, what is up now and what is still to come, with every change made in
// place. Its rows are the ones the page before Start uses (RunRow.tsx).

type Props = Record<string, unknown> & { children?: ReactNode };
type Action = { label: string; onPress: () => void };

const Box = ({ children }: Props) => createElement('div', null, children);
const Empty = () => null;
const Text = ({ children }: Props) => createElement('span', null, children);
/** Each row's VoiceOver actions, by what it is called. */
let spokenActions: Record<string, string[]> = {};
const Pressable = ({ children, accessibilityLabel, accessibilityState, accessibilityActions, onPress }: Props) => {
  spokenActions[accessibilityLabel as string] = ((accessibilityActions as { label: string }[] | undefined) ?? []).map(({ label }) => label);
  return createElement('div', {
    onClick: onPress as () => void,
    'data-row': 'true',
    'aria-label': accessibilityLabel as string,
    'aria-expanded': (accessibilityState as { expanded?: boolean } | undefined)?.expanded,
  }, children);
};
const TextAction = ({ label, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, label as string);
const animated = { duration: () => animated, withInitialValues: () => animated };
const blanc = { BlancText: Text };
const page = {
  pageInset: {}, row: {}, between: {}, TextAction,
  tap: (run: () => void) => run(),
  moveActions: (actions: { label: string }[]) => ({ accessibilityActions: actions }),
};
/** Each row's swipe, by movement. */
let swipes: Record<string, Action[]> = {};
let list: { enabled: boolean; revision: number; onMove: (key: string, index: number) => void; onHold: (key: string) => void };

const runRow = loadNativeModule<Record<string, unknown>>('components/RunRow.tsx', {
  'expo-symbols': { SymbolView: Empty },
  'react-native': { Pressable, View: Box },
  'react-native-reanimated': { default: { View: Box }, FadeInDown: animated },
  '~/lib/accessibility': { ...silentAccessibility, speak: (text: string) => text, useLargeText: () => false },
  '~/lib/format': format,
  '~/lib/motion': { blockExit: animated },
  '~/theme/blanc': { useBlanc: () => ({}) },
  './BlancText': blanc,
  './DailyPage': page,
  './SwipeRow': {
    SwipeRow: ({ name, actions, children }: Props) => {
      swipes[name as string] = actions as Action[];
      return createElement('div', null, children);
    },
  },
});

const push = vi.fn();
const alert = vi.fn();
const announce = vi.fn();
const reorderMovements = vi.fn(async (..._order: unknown[]) => { void _order; });
const confirmRemoveMovement = vi.fn();
const { WorkoutDay } = loadNativeModule<{ WorkoutDay: (props: Props) => ReactNode }>('components/WorkoutDay.tsx', {
  'expo-router': { router: { push } },
  'react-native': { Alert: { alert }, View: Box },
  'react-native-reanimated': { default: { View: Box }, LinearTransition: animated },
  '@/lib/movementOrder': movementOrder,
  '~/lib/accessibility': { ...silentAccessibility, announce },
  '~/lib/format': format,
  '~/lib/haptics': { haptics: { error: vi.fn() } },
  '~/lib/movement': { confirmRemoveMovement, errorMessage: (_error: unknown, fallback: string) => fallback, reorderMovements },
  '~/lib/setEntry': { parseNumber: Number },
  '~/lib/setTargets': nativeSetTargets,
  './BlancText': blanc,
  './DailyPage': page,
  './DragList': {
    DragList: ({ items, ...props }: Props) => {
      list = props as unknown as typeof list;
      return createElement('div', null, ...(items as { node: ReactNode }[]).map((item) => item.node));
    },
  },
  './RunRow': runRow,
  './Tally': { Tally: ({ accessibilityLabel }: Props) => createElement('i', null, accessibilityLabel as string) },
}, { compile: true });

/** `logged`: the sets done, as [weight, reps]. */
function movement(id: string, name: string, total: number, logged: [number, number][] = [], more: Partial<Movement> = {}): Movement {
  const sets = Array.from({ length: total }, (_, index) => ({
    id: `${id}${index + 1}`, exercise_id: id, set_number: index + 1, completed: index < logged.length,
    weight: logged[index]?.[0] ?? null, reps: logged[index]?.[1] ?? null, rpe: null,
  })) as unknown as WorkoutSet[];
  return {
    exerciseId: id, name, sets, done: logged.length, plan: { target_reps_min: 8, target_reps_max: 10 },
    substitutesFor: null, range: null, canAddSet: true, canRemoveSet: true, note: '', superset: null,
    skipped: false, endedEarly: false, added: false, ...more,
  } as unknown as Movement;
}

const bench = movement('bench', 'Bench Press', 3, [[90, 6], [90, 6], [90, 5]]);
const rowing = movement('row', 'Barbell Row', 3, [[80, 9]]);
const pulldown = movement('pull', 'Lat Pulldown', 3);
const raise = movement('raise', 'Lateral Raise', 2);

function sessionOf(movements: Movement[], currentId: string | null, more: Partial<SessionModel> = {}): SessionModel {
  const up = movements.find(({ exerciseId }) => exerciseId === currentId);
  const sets = movements.flatMap((entry) => (entry.skipped ? entry.sets.filter((set) => set.completed) : entry.sets));
  return {
    workoutId: 'w1', dayName: 'Upper A', flexible: false, movements, sets, doneCount: sets.filter((set) => set.completed).length,
    current: up ? { movement: up, set: up.sets[up.done], setNumber: up.done + 1, index: 0, blocked: null } : null,
    ...more,
  } as unknown as SessionModel;
}

let root: Root;
let host: HTMLDivElement;
const onChoose = vi.fn();
const onSkip = vi.fn();
const onBringBack = vi.fn();

async function show(session: SessionModel, props: Props = {}) {
  await act(async () => root.render(createElement(WorkoutDay, {
    session, resting: false, next: '80 lb × 9', drafts: {}, previous: {}, targets: new Map(), onChoose, onSkip, onBringBack, ...props,
  })));
}
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-row]')];
const rowOf = (name: string) => rows().find((row) => row.getAttribute('aria-label')?.startsWith(name))!;
const press = async (element: HTMLElement) => act(async () => element.click());
const choices = () => [...host.querySelectorAll('button')].map((button) => button.textContent).filter((label) => label !== 'Add');
const choice = (label: string) => [...host.querySelectorAll('button')].find((button) => button.textContent === label)!;

beforeEach(() => {
  vi.clearAllMocks();
  spokenActions = {};
  swipes = {};
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the day while it is trained', () => {
  it('says what was lifted, what is up now and what is still to come', async () => {
    await show(sessionOf([bench, rowing, pulldown], 'row'));
    expect(host.textContent).toContain('Upper A · 4 of 9 sets done');
    expect(rows().map((row) => row.getAttribute('aria-label'))).toEqual([
      'Bench Press, done, 90 lb × 6, 6, 5',
      'Barbell Row, now, Set 2 of 3 · 80 lb × 9',
      'Lat Pulldown, 3 sets of 8–10',
    ]);
    // Only the movement up now shows its sets as marks.
    expect([...host.querySelectorAll('i')].map((mark) => mark.textContent)).toEqual(['1 of 3 sets done']);
  });

  it('opens a movement\'s choices in place, and doing it now is one of them', async () => {
    await show(sessionOf([bench, rowing, pulldown], 'row'), { previous: { pull: { 1: { weight: 100, reps: 10, rpe: null } } } });
    expect(choices()).toEqual([]);
    await press(rowOf('Lat Pulldown'));
    expect(onChoose).not.toHaveBeenCalled();
    expect(rowOf('Lat Pulldown').getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('Last time 100 lb × 10');
    expect(choices()).toEqual(['Do now', 'Swap', 'Skip', 'Sets & note']);
    await press(choice('Do now'));
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('pull');
    expect(choices()).toEqual([]);
  });

  it('offers what comes next, not now, while resting', async () => {
    await show(sessionOf([bench, rowing, pulldown], 'row'), { resting: true });
    expect(rowOf('Barbell Row').getAttribute('aria-label')).toContain('Barbell Row, next,');
    await press(rowOf('Lat Pulldown'));
    expect(choices()[0]).toBe('Do next');
  });

  it('says how much a skip drops once open, and keeps the swipe short', async () => {
    await show(sessionOf([bench, rowing, pulldown], 'row'));
    expect(swipes['Barbell Row'].map(({ label }) => label)).toEqual(['Swap', 'Skip']);
    await press(rowOf('Barbell Row'));
    expect(choices()).toEqual(['Swap', 'Skip last 2 sets', 'Sets & note']);
    await press(choice('Skip last 2 sets'));
    expect(onSkip).toHaveBeenCalledExactlyOnceWith(rowing);
  });

  it('brings a skipped or ended movement back into its place', async () => {
    const skipped = { ...pulldown, skipped: true };
    const ended = { ...rowing, skipped: true, endedEarly: true };
    await show(sessionOf([ended, skipped, raise], 'raise'));
    expect(rowOf('Barbell Row').getAttribute('aria-label')).toBe('Barbell Row, ended early, 80 lb × 9');
    expect(rowOf('Lat Pulldown').getAttribute('aria-label')).toBe('Lat Pulldown, Skipped for this workout');
    for (const [name, back] of [['Barbell Row', ended], ['Lat Pulldown', skipped]] as const) {
      await press(rowOf(name));
      expect(choices()).toEqual(['Bring back', 'Swap', 'Sets & note']);
      await press(choice('Bring back'));
      expect(onBringBack).toHaveBeenLastCalledWith(back);
    }
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('opens a finished movement\'s sets straight away: there is nothing else to choose', async () => {
    await show(sessionOf([bench, rowing], 'row'));
    await press(rowOf('Bench Press'));
    expect(push).toHaveBeenCalledExactlyOnceWith({ pathname: '/movement', params: { id: 'bench' } });
    expect(choices()).toEqual([]);
    expect(swipes['Bench Press']).toEqual([]);
  });

  it('takes out only what this workout brought in', async () => {
    const added = { ...raise, added: true };
    await show(sessionOf([rowing, pulldown, added], 'row'));
    expect(swipes['Lat Pulldown'].map(({ label }) => label)).not.toContain('Remove');
    expect(swipes['Lateral Raise'].map(({ label }) => label)).toContain('Remove');
    await act(async () => swipes['Lateral Raise'].find(({ label }) => label === 'Remove')!.onPress());
    expect(confirmRemoveMovement).toHaveBeenCalledExactlyOnceWith('w1', added);
    await show(sessionOf([bench, rowing], 'row', { flexible: true }));
    expect(swipes['Bench Press'].map(({ label }) => label)).toEqual(['Remove']);
  });

  it('keeps numbers typed on another movement in sight', async () => {
    await show(sessionOf([rowing, pulldown], 'row'), { drafts: { 'pull:pull1': { weight: '105', reps: '9', rpe: null } } });
    expect(rowOf('Lat Pulldown').textContent).toContain('3 sets of 8–10 · 105 lb × 9 entered');
  });

  it('saves a new order as it drops, and puts the old one back when that fails', async () => {
    await show(sessionOf([bench, rowing, pulldown, raise], 'row'));
    await act(async () => list.onMove('raise', 1));
    expect(reorderMovements).toHaveBeenCalledExactlyOnceWith('w1', ['bench', 'raise', 'row', 'pull'], true);
    expect(list.revision).toBe(0);
    reorderMovements.mockRejectedValueOnce(new Error('offline'));
    await act(async () => list.onMove('raise', 0));
    expect(alert).toHaveBeenCalledExactlyOnceWith('Order not saved', 'Check your connection and try again.');
    expect(list.revision).toBe(1);
    expect(list.enabled).toBe(true);
  });

  it('gives VoiceOver every choice and move without opening the row', async () => {
    await show(sessionOf([bench, rowing, pulldown, raise], 'row'));
    expect(spokenActions['Lat Pulldown, 3 sets of 8–10']).toEqual(['Move up', 'Move down', 'Do now', 'Swap', 'Skip', 'Sets & note']);
    expect(spokenActions['Bench Press, done, 90 lb × 6, 6, 5']).toEqual(['Move down']);
  });
});
