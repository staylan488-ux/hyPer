// @vitest-environment happy-dom
import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as timer from '@/lib/restTimer';
import * as format from '../native/src/lib/format';
import * as controls from '../native/src/lib/restControls';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Rest = {
  useRestStore: { getState: () => { session: timer.RestTimerSession | null }; setState: (value: { session: timer.RestTimerSession }) => void };
  startRest: (id: string) => void;
  stopRest: () => void;
  pauseRest: () => void;
};
const lift = { exerciseId: 'bench', name: 'Bench' };
type Movement = { setSkipped: (workout: string, movement: typeof lift, skip: boolean) => Promise<boolean> };

function setup(adaptive = true) {
  const stored = vi.fn();
  let saved = false;
  const write = vi.fn(async (_workout: string, _exercise: string, skipped: boolean) => { saved = skipped; });
  const app = create(() => ({ currentWorkout: { id: 'w', sets: [] }, skipWorkoutExercise: write }));
  const pending = create(() => ({ workoutId: 'w', skips: {} as Record<string, boolean> }));
  const session = {
    usePendingSkips: pending,
    useFocusStore: create(() => ({ exerciseId: null })),
    liveSessionModel: () => ({ current: (pending.getState().skips.bench ?? saved) ? null : { movement: lift, setNumber: 2 } }),
  };
  const shared = {
    'react-native': { Alert: { alert: vi.fn() } }, '@/stores/appStore': { useAppStore: app },
    './session': session, './haptics': { haptics: { error: vi.fn() } },
  };
  const rest = loadNativeModule<Rest>('lib/rest.ts', {
    ...shared, zustand: { create }, '@/lib/exerciseLibrary': { peekExerciseLibrary: () => [] },
    '@/lib/restPreferences': { resolveRestSeconds: () => 60 },
    '@/lib/restTimer': { ...timer, clearRestTimerSession: vi.fn(), saveRestTimerSession: stored },
    '@/lib/restTimerWorkoutGuard': {}, '@/stores/authStore': {}, '~/platform/liveActivity': {},
    '~/platform/restNotifications': {}, '../../modules/hyper-activity': {},
    './accessibility': silentAccessibility, './adaptive': { adaptive }, './restControls': controls,
  }, { compile: true });
  const movement = loadNativeModule<Movement>('lib/movement.ts', {
    ...shared, './rest': rest, './notes': { afterNotes: (_id: string, run: () => Promise<void>) => run() },
  }, { compile: true });
  const original = timer.createRestTimerSession('w', 90, new Date(), { loggedSetId: 'set' });
  rest.useRestStore.setState({ session: original });
  return {
    original, rest, write, stored, read: () => rest.useRestStore.getState().session,
    skip: (skipped = true) => movement.setSkipped('w', lift, skipped),
  };
}

describe('last movement skipped from either workout screen', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('restores a failed skip at the original deadline with the receipt intact', async () => {
    const { original, write, skip, read, stored } = setup();
    write.mockRejectedValueOnce(new Error('offline'));
    const pending = skip();
    expect(read()).toBeNull();
    vi.advanceTimersByTime(6000);
    expect(await pending).toBe(false);
    expect(read()).toMatchObject({ remainingSeconds: 84, endsAt: original.endsAt, loggedSetId: 'set' });
    expect(stored).toHaveBeenCalledWith(read());
  });

  it('undo restores a running or paused timer, even while a skip is being saved', async () => {
    const { skip, read, rest } = setup();
    rest.pauseRest();
    const first = skip();
    expect(read()).toBeNull();
    vi.advanceTimersByTime(5000);
    const undo = skip(false);
    expect(read()).toMatchObject({ status: 'paused', remainingSeconds: 90 });
    await Promise.all([first, undo]);
    expect(read()?.status).toBe('paused');
  });

  it.each(['ended', 'replaced', 'expired'])('does not resurrect an %s rest on Undo', async (mode) => {
    const { skip, read, rest } = setup();
    await skip();
    expect(read()).toBeNull();
    if (mode === 'ended') rest.stopRest();
    if (mode === 'replaced') rest.startRest('curl');
    if (mode === 'expired') vi.advanceTimersByTime(100_000);
    await skip(false);
    if (mode === 'replaced') expect(read()?.exerciseId).toBe('curl');
    else expect(read()).toBeNull();
  });

  it('leaves a newer timer alone when a pending skip lands', async () => {
    const { skip, read, rest } = setup();
    const pending = skip();
    rest.startRest('curl');
    await pending;
    expect(read()?.exerciseId).toBe('curl');
  });

  it('keeps the non-adaptive rest running', async () => {
    const { skip, read, original } = setup(false);
    await skip();
    expect(read()).toEqual(original);
  });
});

it('shows target and comparison outcomes once on the receipt, and removes them after a correction', async () => {
  const Wrap = ({ children }: PropsWithChildren) => createElement('div', null, children);
  const Empty = () => null;
  const animation = { delay: () => animation, duration: () => animation };
  const { RestBreak } = loadNativeModule<{ RestBreak: (props: Record<string, unknown>) => ReactNode }>('components/RestBreak.tsx', {
    'expo-router': {}, 'expo-symbols': { SymbolView: Empty },
    'react-native': { View: Wrap, Pressable: Wrap, useWindowDimensions: () => ({ width: 402, fontScale: 1 }) },
    'react-native-reanimated': { default: { View: Wrap }, FadeIn: animation, FadeOut: animation, FadeInDown: animation },
    '~/lib/accessibility': silentAccessibility, '~/lib/format': format, '~/lib/pourModel': { GLASS_HEIGHT: 240 },
    '@/lib/restTimer': timer,
    '~/lib/rest': { restLeft: () => 60, restSecondsFor: () => 90, useRestStore: create(() => ({ prefs: {}, chosen: null })) }, '~/lib/restControls': controls,
    './RestLength': { unsavedRestLength: () => null },
    '~/platform/restNotifications': { canOfferRestAlerts: async () => false },
    '~/theme/blanc': { useBlanc: () => ({}), editorial: { figure: Empty } }, '~/theme/textSize': { roleScale: () => 1 },
    './BlancText': { BlancText: Wrap }, './Capsule': { CapsuleGroup: Wrap },
    './DailyPage': { MainAction: Empty, Rule: Empty, usePageHeight: () => 800 }, './LiveClock': { useSecondClock: () => 0 },
    './RollingText': { RollingText: Wrap }, './SkipAction': {}, './WorkoutGlass': { WorkoutGlass: Empty },
  }, { compile: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const set = { id: 'set', exercise_id: 'bench', completed: true, weight: 100, reps: 8 };
  const session = { sets: [set], movements: [{ ...lift, sets: [set] }], current: null };
  const show = (text: string, reps = 8) => act(async () => root.render(createElement(RestBreak, {
    rest: timer.createRestTimerSession('w', 90, new Date(), { loggedSetId: 'set' }), session, moment: { ...set, text, reps },
  })));
  try {
    for (const outcome of ['Target hit', 'Beat target · +1 rep', 'Beat last time']) {
      await show(outcome);
      expect(host.textContent?.split(outcome)).toHaveLength(2);
    }
    await show('Target hit', 7);
    expect(host.textContent).not.toMatch(/Target hit|Logged/);
    await show('Logged');
    expect(host.textContent).not.toContain('Logged');
  } finally {
    act(() => root.unmount());
  }
});
