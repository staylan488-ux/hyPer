// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as preferences from '@/lib/restPreferences';
import * as timer from '@/lib/restTimer';
import * as format from '../native/src/lib/format';
import * as controls from '../native/src/lib/restControls';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { silentAccessibility } from './helpers/silentAccessibility';

vi.mock('@/lib/supabase', () => ({ supabase: { from: () => ({ upsert: async () => ({}) }) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A movement's saved rest, seen, changed and kept from the rest itself and from
// the movement's page, with the app's own rest store underneath.

type Props = Record<string, unknown> & { children?: ReactNode };
type Store = { session: timer.RestTimerSession | null; prefs: preferences.RestPreferences; chosen: number | null };
type Rest = {
  useRestStore: { getState: () => Store; setState: (value: Partial<Store>) => void };
  adjustRest: (seconds: number) => void;
  pauseRest: () => void;
  restSecondsFor: (exerciseId: string | null) => number;
  restLeft: (session: timer.RestTimerSession | null, now: number) => number | null;
  setRestLength: (exerciseId: string | null, seconds: number) => void;
  startRest: (exerciseId: string | null, loggedSetId?: string, from?: Date) => void;
  useRestPreferences: () => void;
};

const announce = vi.fn();
const prompt = vi.fn();
const alert = vi.fn();
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
const accessibility = { ...silentAccessibility, announce };
let trackRenders = 0;

const Wrap = ({ children }: Props) => createElement('div', null, children);
const Empty = () => null;
const Text = ({ children }: Props) => createElement('span', null, children);
const Pressable = ({ children, accessibilityLabel, accessibilityState, disabled, onPress }: Props) => createElement('button', {
  'aria-label': accessibilityLabel, 'aria-expanded': (accessibilityState as { expanded?: boolean } | undefined)?.expanded, disabled, onClick: onPress,
} as Record<string, unknown>, children);
const Chip = ({ label, selected, onPress }: Props) => {
  trackRenders += 1;
  return createElement('button', { 'data-chip': selected ? 'chosen' : 'open', onClick: onPress } as Record<string, unknown>, label as string);
};
const animation = { delay: () => animation, duration: () => animation };
const reanimated = { default: { View: Wrap }, FadeIn: animation, FadeOut: animation, FadeInDown: animation };
const blanc = { useBlanc: () => ({}), editorial: { figure: Empty }, space: { labelPad: 18, gutter: 16, section: 26 } };
const lat = { exerciseId: 'lat', name: 'Lat Pull-down', sets: [] };
const row = { exerciseId: 'row', name: 'Seated Row', sets: [] };

function loadRest(adaptive = true, own: Partial<typeof preferences> = {}) {
  return loadNativeModule<Rest>('lib/rest.ts', {
    'react-native': {}, zustand: { create }, '@/lib/exerciseLibrary': { peekExerciseLibrary: () => [] },
    '@/lib/restPreferences': { ...preferences, ...own }, '@/lib/restTimer': timer, '@/lib/restTimerWorkoutGuard': {},
    '@/stores/appStore': { useAppStore: create(() => ({ currentWorkout: { id: 'w', sets: [] } })) },
    '@/stores/authStore': { useAuthStore: create(() => ({ user: { id: 'me' } })) },
    '~/platform/liveActivity': {}, '~/platform/restNotifications': {}, '../../modules/hyper-activity': {},
    './session': { liveSessionModel: () => null }, './haptics': { haptics }, './accessibility': accessibility,
    './adaptive': { adaptive }, './restControls': controls,
  }, { compile: true });
}

let rest: Rest;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  trackRenders = 0;
  rest = loadRest();
  rest.setRestLength('lat', 60);
  rest.setRestLength('row', 120);
  rest.startRest('lat');
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

const session = () => rest.useRestStore.getState().session;
const buttons = () => [...host.querySelectorAll('button')];
const press = (find: string) => act(() => {
  const button = buttons().find((item) => item.textContent === find || item.getAttribute('aria-label') === find);
  if (!button) throw new Error(`No ${find} in ${buttons().map((item) => item.getAttribute('aria-label') ?? item.textContent).join(' | ')}`);
  button.click();
});
const chips = () => [...host.querySelectorAll('[data-chip]')].map((chip) => chip.textContent);
const type = (value: string) => act(() => {
  const options = prompt.mock.calls.at(-1)![2] as { text: string; onPress: (value: string) => void }[];
  options.find((option) => option.text === 'Set')!.onPress(value);
});
const wait = (seconds: number) => act(() => { vi.advanceTimersByTime(seconds * 1000); });

describe('the saved length and the rest under way', () => {
  it('saves another movement without moving this rest', () => {
    const before = session();
    rest.setRestLength('row', 180);
    expect(session()).toBe(before);
    expect(rest.restSecondsFor('row')).toBe(180);
    expect(rest.restSecondsFor('lat')).toBe(60);
  });

  it('counts the rest after a slow save from the tap, and starts none that is already over', () => {
    rest.startRest('lat', 'set-1', new Date(Date.now() - 20_000));
    expect(rest.restLeft(session(), Date.now())).toBe(40);
    rest.startRest('lat', 'set-2', new Date(Date.now() - 60_000));
    expect(session()).toBeNull();
  });

  it('asks for the lengths saved on another phone again once the signal is back', async () => {
    const fromServer = vi.fn(async (userId: string) => preferences.loadRestPreferences(userId));
    rest = loadRest(true, { loadRestPreferencesAsync: fromServer });
    const Probe = () => {
      rest.useRestPreferences();
      return null;
    };
    await act(async () => root.render(createElement(Probe)));
    expect(rest.restSecondsFor('squat')).not.toBe(240);
    fromServer.mockImplementation(async (userId) => ({ ...preferences.loadRestPreferences(userId), squat: { restSeconds: 240, updatedAt: '2026-12-01T00:00:00Z' } }));
    await signalReturns({ reads: true });
    expect(rest.restSecondsFor('squat')).toBe(240);
    expect(rest.restSecondsFor('lat')).toBe(60);
  });

  it('leaves another movement\'s rest alone in the previous layout too', () => {
    rest = loadRest(false);
    rest.startRest('lat');
    const before = session();
    rest.setRestLength('row', 180);
    expect(session()).toBe(before);
  });

  it('moves the rest of the same movement, keeping the time already rested', () => {
    vi.advanceTimersByTime(20_000);
    rest.setRestLength('lat', 180);
    expect(session()).toMatchObject({ durationSeconds: 180, remainingSeconds: 160 });
  });

  it('moves a rest that follows no movement', () => {
    rest.startRest(null);
    rest.setRestLength('row', 300);
    expect(session()?.durationSeconds).toBe(300);
  });

  it('saves a length the rest already runs to without touching the deadline', () => {
    rest.adjustRest(30);
    const before = session();
    rest.setRestLength('lat', 90);
    expect(session()).toBe(before);
    expect(rest.restSecondsFor('lat')).toBe(90);
  });

  it('adds time up to an hour, and never takes any back doing so', () => {
    rest.setRestLength('lat', 3590);
    rest.adjustRest(30);
    expect(session()?.durationSeconds).toBe(3600);
    rest.useRestStore.setState({ session: { ...session()!, durationSeconds: 3630 } });
    const before = session();
    rest.adjustRest(30);
    expect(session()).toBe(before);
    rest.adjustRest(-30);
    expect(session()?.durationSeconds).toBe(3600);
  });
});

function loadLength() {
  return loadNativeModule<Record<string, unknown>>('components/RestLength.tsx', {
    'react-native': { Alert: { prompt, alert }, Pressable, View: Wrap }, '@/lib/restTimer': timer,
    '~/lib/accessibility': accessibility, '~/lib/format': format, '~/lib/haptics': { haptics }, '~/lib/rest': rest,
    '~/theme/blanc': blanc, './BlancText': { BlancText: Text }, './Chip': { Chip },
  }, { compile: true });
}

describe('the rest page', () => {
  async function open(upNext: typeof lat | null = lat) {
    const liveClock = loadNativeModule<Record<string, unknown>>('components/LiveClock.tsx', {
      'react-native': { View: Wrap }, '~/lib/accessibility': accessibility, '~/lib/format': format, '~/theme/blanc': blanc, './BlancText': { BlancText: Text },
    }, { compile: true });
    const TextAction = ({ label, onPress }: Props) => createElement(Pressable, { accessibilityLabel: label, onPress });
    const { RestBreak } = loadNativeModule<{ RestBreak: (props: Props) => ReactNode }>('components/RestBreak.tsx', {
      'expo-router': {}, 'expo-symbols': { SymbolView: Empty },
      'react-native': { View: Wrap, Pressable, useWindowDimensions: () => ({ width: 393, fontScale: 1 }) },
      'react-native-reanimated': reanimated, '@/lib/restTimer': timer,
      '~/lib/accessibility': accessibility, '~/lib/format': format, '~/lib/pourModel': { GLASS_HEIGHT: 224 },
      '~/lib/rest': rest, '~/lib/restControls': controls,
      '~/platform/restNotifications': { canOfferRestAlerts: async () => false },
      '~/theme/blanc': blanc, '~/theme/textSize': { roleScale: () => 1 },
      './BlancText': { BlancText: Text }, './Capsule': { CapsuleGroup: Wrap },
      './DailyPage': { MainAction: Empty, Rule: Empty, TextAction, tap: (run: () => void) => run(), usePageHeight: () => 710 },
      './LiveClock': liveClock, './RollingText': { RollingText: Text }, './SkipAction': { SkipAction: Empty },
      './RestLength': loadLength(), './WorkoutGlass': { WorkoutGlass: Empty },
    }, { compile: true });
    const model = { sets: [], movements: [lat, row], current: upNext && { movement: upNext, setNumber: 2 } };
    const Page = () => {
      const now = (rest.useRestStore as unknown as (pick: (state: Store) => Store['session']) => Store['session'])((state) => state.session);
      return now && createElement(RestBreak, { rest: now, session: model, next: '', moment: null, showList: Empty, skip: Empty });
    };
    await act(async () => root.render(createElement(Page)));
  }
  const saved = () => buttons().find((button) => button.hasAttribute('aria-expanded'));
  const save = () => buttons().find((button) => button.textContent?.startsWith('Save'));

  it('says the saved length in one line, with nothing to save', async () => {
    await open();
    expect(saved()?.textContent).toBe('1:00 after each set');
    expect(saved()?.getAttribute('aria-label')).toBe('Rest after each Lat Pull-down set, 1 minute');
    expect(save()).toBeUndefined();
    expect(chips()).toEqual([]);
  });

  it('names the movement it follows when another is up next', async () => {
    await open(row);
    expect(saved()?.textContent).toBe('Lat Pull-down · 1:00');
  });

  it('names no movement for a rest that follows none', async () => {
    rest.useRestStore.setState({ chosen: 90 });
    rest.startRest(null);
    await open(null);
    expect(saved()?.textContent).toBe('Rest length · 1:30');
    press('Add 30 seconds');
    press('Save 2 minutes as the rest length');
    expect(saved()?.textContent).toBe('Rest length · 2:00');
  });

  it('chooses a length in place, folds back, and counts the time already rested', async () => {
    await open();
    wait(20);
    press('Rest after each Lat Pull-down set, 1 minute');
    expect(chips()).toEqual(['1:00', '1:30', '2:00', '3:00', '5:00', 'Custom']);
    expect(host.querySelector('[data-chip="chosen"]')?.textContent).toBe('1:00');
    press('3:00');
    expect(chips()).toEqual([]);
    expect(saved()?.textContent).toBe('3:00 after each set');
    expect(session()).toMatchObject({ durationSeconds: 180, remainingSeconds: 160 });
    expect(haptics.select).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenLastCalledWith('3 minutes saved for Lat Pull-down');
    rest.startRest('lat');
    expect(session()?.durationSeconds).toBe(180);
  });

  it('closes without changing anything', async () => {
    await open();
    press('Rest after each Lat Pull-down set, 1 minute');
    press('Close rest lengths');
    expect(chips()).toEqual([]);
    expect(rest.restSecondsFor('lat')).toBe(60);
  });

  it('takes a custom length, and keeps the choices open for one it can\'t read', async () => {
    await open();
    press('Rest after each Lat Pull-down set, 1 minute');
    press('Custom');
    type('soon');
    expect(haptics.error).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledOnce();
    expect(chips()).toHaveLength(6);
    press('Custom');
    type('2:30');
    expect(saved()?.textContent).toBe('2:30 after each set');
    press('Rest after each Lat Pull-down set, 2 minutes 30 seconds');
    expect(host.textContent).toContain('Lat Pull-down · 2:30');
    expect(host.querySelector('[data-chip="chosen"]')?.textContent).toBe('Custom');
  });

  it('says so when a shorter length ends the rest', async () => {
    rest.setRestLength('lat', 180);
    await open();
    wait(100);
    press('Rest after each Lat Pull-down set, 3 minutes');
    press('1:30');
    expect(session()).toBeNull();
    expect(announce).toHaveBeenLastCalledWith('1 minute 30 seconds saved for Lat Pull-down. Rest ended');
  });

  it('keeps a rest adjusted to three minutes with one tap, and starts the next one there', async () => {
    await open();
    for (const shown of ['1:30', '2:00', '2:30', '3:00']) {
      press('Add 30 seconds');
      expect(save()?.textContent).toBe(`Save ${shown}`);
      // Only Save changes what the movement rests next time.
      expect(saved()?.textContent).toBe('1:00 after each set');
      expect(rest.restSecondsFor('lat')).toBe(60);
    }
    const before = session();
    press('Save 3 minutes for Lat Pull-down');
    expect(session()).toBe(before);
    expect(haptics.success).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenLastCalledWith('3 minutes saved for Lat Pull-down');
    expect(save()).toBeUndefined();
    expect(saved()?.textContent).toBe('3:00 after each set');
    act(() => rest.startRest('lat'));
    expect(session()?.durationSeconds).toBe(180);
  });

  it('drops Save once the rest is back at the saved length, and offers a shorter one', async () => {
    rest.setRestLength('lat', 120);
    await open();
    press('Add 30 seconds');
    press('Subtract 30 seconds');
    expect(save()).toBeUndefined();
    press('Subtract 30 seconds');
    expect(save()?.textContent).toBe('Save 1:30');
  });

  it('stops adding at an hour', async () => {
    rest.setRestLength('lat', 3580);
    await open();
    expect(buttons().find((button) => button.getAttribute('aria-label') === 'Add 30 seconds')?.disabled).toBe(true);
  });

  it('keeps the lengths still while the countdown ticks', async () => {
    await open();
    press('Rest after each Lat Pull-down set, 1 minute');
    const drawn = trackRenders;
    wait(3);
    expect(host.textContent).toContain('0:57');
    expect(trackRenders).toBe(drawn);
  });
});

describe('the movement\'s page', () => {
  async function open(movement: typeof lat, adaptive = true) {
    const { Row } = loadNativeModule<{ Row: (props: Props) => ReactNode }>('components/Row.tsx', {
      'expo-symbols': { SymbolView: Empty }, 'react-native': { Pressable, StyleSheet: { hairlineWidth: 0.5 }, View: Wrap },
      '~/lib/accessibility': accessibility, '~/lib/haptics': { haptics }, '~/theme/blanc': blanc, './BlancText': { BlancText: Text },
      './HoldMenu': { hasHoldMenu: false }, './SwipeRow': { closeOpenSwipeRow: () => false, useSwipeActions: () => null },
    }, { compile: true });
    const { default: Page } = loadNativeModule<{ default: () => ReactNode }>('app/movement.tsx', {
      'expo-router': { router: {}, useLocalSearchParams: () => ({ id: movement.exerciseId }), useNavigation: () => ({}) }, 'date-fns': {},
      'react-native': { Alert: { alert }, StyleSheet: { create: (styles: unknown) => styles }, TextInput: Empty, View: Wrap },
      'react-native-keyboard-controller': { KeyboardAwareScrollView: Wrap }, 'react-native-reanimated': reanimated,
      '@/stores/appStore': { useAppStore: create(() => ({ unsavedSets: {} })) }, '~/components/BlancText': { BlancText: Text }, '~/components/Capsule': {}, '~/components/Chip': {},
      '~/components/Disclosure': { Disclosure: Empty }, '~/components/FigureInput': {}, '~/components/Form': { FieldArea: Wrap, FormNote: Text },
      '~/components/GlassButton': { GlassButton: Empty }, '~/components/Label': { Label: Wrap }, '~/components/LoggedSetRow': {},
      '~/components/RestLength': loadLength(), '~/components/RollingText': { RollingText: Text }, '~/components/Row': { Row, Hairline: Empty },
      '~/components/Section': { Section: Wrap }, '~/components/Stepper': { Stepper: Empty },
      '~/lib/accessibility': accessibility, '~/lib/adaptive': { adaptive }, '~/lib/beatLastTime': {}, '~/lib/haptics': { haptics },
      '~/lib/howTo': { howToFor: () => null, useHowToFold: () => ({}) }, '~/lib/leaveGuard': {}, '~/lib/movement': {}, '~/lib/format': format,
      '~/lib/notes': { useMovementNote: () => ({ text: '', status: null }), saveNoteNow: Empty }, '~/lib/records': { usePriorRecordsStore: () => undefined },
      '~/lib/rest': rest,
      '~/lib/session': {
        usePreviousNotesStore: () => undefined, usePreviousTargets: () => null, usePreviousHistory: () => null, usePreviousStarts: () => null,
        useSessionModel: () => ({ workoutId: 'w', movements: [lat, row], sets: [], current: null, flexible: false }),
      },
      '~/lib/setTargets': { sessionTargets: () => null }, '~/lib/sessionModel': { movementLine: () => '' },
      '~/lib/setEntry': { useEffortScaleStore: () => 'rir' }, '~/theme/blanc': { ...blanc, type: {} },
    }, { compile: true });
    await act(async () => root.render(createElement(Page)));
  }
  const value = () => buttons().find((button) => button.getAttribute('aria-label')?.startsWith('Rest after each set'));

  it('shows the movement\'s rest and changes it in place, leaving a rest after another movement running', async () => {
    const before = session();
    await open(row);
    expect(value()?.textContent).toBe('Rest2:00');
    expect(value()?.getAttribute('aria-expanded')).toBe('false');
    press('Rest after each set, 2 minutes');
    expect(value()?.getAttribute('aria-expanded')).toBe('true');
    press('3:00');
    expect(value()?.textContent).toBe('Rest3:00');
    expect(chips()).toEqual([]);
    expect(haptics.select).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenLastCalledWith('3 minutes saved for Seated Row');
    expect(session()).toBe(before);
  });

  it('takes a custom length and moves the rest that follows this movement', async () => {
    await open(lat);
    press('Rest after each set, 1 minute');
    press('Custom');
    type('4');
    expect(value()?.textContent).toBe('Rest4:00');
    expect(session()?.durationSeconds).toBe(240);
  });

  it('closes on a second tap, and stays out of the previous layout', async () => {
    await open(row);
    press('Rest after each set, 2 minutes');
    press('Rest after each set, 2 minutes');
    expect(chips()).toEqual([]);
    await open(row, false);
    expect(value()).toBeUndefined();
  });
});
