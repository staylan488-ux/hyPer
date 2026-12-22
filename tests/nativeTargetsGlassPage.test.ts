// @vitest-environment happy-dom
import { act, createElement, Fragment, useEffect, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import type { NutritionProfile } from '@/lib/nutritionProfile';
import * as nutritionWizard from '@/lib/nutritionWizard';
import * as settingsUx from '@/lib/settingsUx';
import type { TargetDraft } from '@/lib/settingsUx';
import * as targetGlass from '../native/src/lib/targetGlass';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Targets in the Adaptive layout (native/src/components/TargetsGlass.tsx) on
// its real saving rules (native/src/lib/targetEdits.ts, targetResume.ts): a
// target is changed where it stands, saves itself and can be taken back.

const USER = 'user-1';
type Target = TargetDraft & { user_id: string };
type Header = { type: string; label: string; onPress?: () => void; menu?: { items: Header[] } };
type Change = { targets: TargetDraft; target: targetGlass.Target; burn: number | null; kilograms: number | null; canStep: (by: 1 | -1) => boolean; onStep: (by: 1 | -1) => boolean };
type Notice = { title: string; line: string; action: { title: string; onPress: () => void } | null };
type Glass = { shares: number[]; chosen: number };
type Props = Record<string, unknown>;
type PressableProps = PropsWithChildren<{ accessibilityLabel?: string; disabled?: boolean; onPress?: () => void }>;

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};
const Pressable = ({ accessibilityLabel, disabled, onPress, children }: PressableProps) => createElement('button', { 'data-label': accessibilityLabel, disabled, onClick: onPress }, children);

const saved: Target = { user_id: USER, calories: 2600, protein: 190, carbs: 280, fat: 80, source: 'adaptive' };
const profile = { user_id: USER, goal: 'maintain', rate_pct_per_week: 0, unit_system: 'imperial', adaptive_enabled: true, expenditure_kcal: 2600, expenditure_confidence: 'stable' } as unknown as NutritionProfile;

const updateMacroTarget = vi.fn<(target: Partial<Target>) => Promise<void>>();
const refreshAdaptiveTargets = vi.fn(async () => 'updated');
const app = create(() => ({
  macroTarget: saved as Target | null, nutritionProfile: profile as NutritionProfile | null,
  macroTargetLoadedForUserId: USER as string | null, nutritionProfileLoadedForUserId: USER as string | null,
  updateMacroTarget, refreshAdaptiveTargets,
}));
const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: USER } }));
const status = create<{ status: string; message: { text: string; alert?: boolean } | null }>(() => ({ status: 'ready', message: null }));
const weights = create(() => ({ history: [{ kilograms: 78.4 }] as { kilograms: number }[], unit: 'lb', historySince: '2026-09-24' as string | null }));
const loadTargets = vi.fn(async () => true);
const push = vi.fn();
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };

let hidden: () => void = noop, visible: () => void = noop, weekly: object | null = null;
let glass: Glass, change: Change | null, notice: Notice | null, options: { unstable_headerRightItems: () => Header[] };
let pan: { update: (event: { translationY: number }) => void; end: () => void };
let root: Root, host: HTMLDivElement, TargetsGlass: () => ReactNode;

/** Keeps what a part of the page was given for as long as it is on the screen. */
function onScreen<Given>(props: Given, now: () => Given | null, keep: (props: Given | null) => void) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- called as a component's own body
  useEffect(() => {
    keep(props);
    return () => { if (now() === props) keep(null); };
  });
  return null;
}

/** A gesture that keeps what it was given, so a test can be the finger. */
function gesture(keep?: (run: typeof pan) => void) {
  const run = { update: noop as (event: { translationY: number }) => void, end: noop };
  const built = { enabled: () => built, activeOffsetY: () => built, onUpdate: (fn: typeof run.update) => { run.update = fn; return built; }, onFinalize: (fn: () => void) => { run.end = fn; keep?.(run); return built; }, onEnd: () => built };
  return built;
}

function load() {
  const compile = { compile: true };
  const you = { loadTargets, loadWeights: vi.fn(), useAnalysisModeStore: create(() => ({ mode: 'gemini' })), usePullRefresh: () => ({ refreshing: false, refresh: noop }), useTargetsStore: status, useWeightStore: weights };
  const targetEdits = loadNativeModule<Props>('lib/targetEdits.ts', {
    zustand: { create }, '@/lib/appVisibility': { onAppHidden: (run: () => void) => { hidden = run; return noop; }, onAppVisible: (run: () => void) => { visible = run; return noop; } },
    '@/lib/settingsUx': settingsUx, '@/stores/appStore': { useAppStore: app }, '@/stores/authStore': { useAuthStore: auth }, './targetGlass': targetGlass,
  }, compile);
  const resume = loadNativeModule<Props>('lib/targetResume.ts', {
    '@/lib/settingsUx': settingsUx, '@/stores/appStore': { useAppStore: app }, '@/stores/authStore': { useAuthStore: auth }, './haptics': { haptics }, './targetEdits': targetEdits, './you': you,
  });
  return loadNativeModule<{ TargetsGlass: () => ReactNode }>('components/TargetsGlass.tsx', {
    'expo-router': { router: { push }, Stack: { Screen: (props: { options: typeof options }) => { options = props.options; return null; } }, useIsFocused: () => true },
    'expo-symbols': { SymbolView: Empty },
    'react-native': { Pressable, RefreshControl: Empty, ScrollView: Wrap, View: Wrap, useWindowDimensions: () => ({ width: 420, height: 912, fontScale: 1 }) },
    'react-native-gesture-handler': { GestureDetector: Wrap, Gesture: { Pan: () => gesture((run) => { pan = run; }), Tap: () => gesture(), Exclusive: noop } },
    'react-native-reanimated': { default: { View: Wrap }, FadeIn: { duration: () => ({ reduceMotion: noop }) }, FadeOut: { duration: () => ({ reduceMotion: noop }) }, ReduceMotion: {}, useAnimatedStyle: noop, withSpring: (to: number) => to },
    'react-native-worklets': { scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args) },
    '@/lib/nutritionWizard': nutritionWizard, '@/lib/photoAnalysis': { getPhotoWorkerSettings: () => ({ url: '' }) }, '@/lib/settingsUx': settingsUx,
    '@/stores/appStore': { useAppStore: app }, '@/stores/authStore': { useAuthStore: auth },
    '~/lib/accessibility': silentAccessibility, '~/lib/format': { formatWhole: (value: number) => Math.round(value).toLocaleString('en-US') }, '~/lib/haptics': { haptics },
    '~/lib/targetEdits': targetEdits, '~/lib/targetGlass': targetGlass, '~/lib/targetResume': resume, '~/lib/you': you,
    '~/lib/workoutBar': { useWorkoutBarShown: () => false }, '~/platform/previewFlag': { isPreviewActive: () => false },
    '~/theme/blanc': { figureLead: () => 0, restingFigure: {}, space: { gutter: 16 }, useBlancTheme: () => ({ c: {}, dark: true, contrast: false }) },
    '../../modules/hyper-glass-field': { HyperSharesView: (props: Glass) => { glass = props; return null; } },
    './ActionNoticeRow': { ActionNoticeRow: (props: Notice) => onScreen(props, () => notice, (now) => { notice = now; }) },
    './BlancText': { BlancText: Wrap }, './Capsule': { Capsule: ({ title, onPress }: { title: string; onPress: () => void }) => createElement('button', { 'data-label': title, onClick: onPress }) },
    './DailyPage': { Headline: Wrap, pageTop: 47, tap: (run: () => void) => run() }, './Label': { Label: Wrap }, './LeaderLine': { LeaderLine: Empty }, './RollingText': { RollingText: Wrap },
    './TabScroll': { tabBarCover: () => 83 }, './TargetChange': { TargetChange: (props: Change) => onScreen(props, () => change, (now) => { change = now; }) },
    './TargetChangeRow': { TargetChangeRow: () => createElement('i', { 'data-weekly': '' }), useShownTargetChange: () => weekly }, './WeightNudgeRow': { WeightNudgeRow: Empty, useWeightNudge: () => null },
  }, compile).TargetsGlass;
}

const show = () => act(async () => root.render(createElement(TargetsGlass)));
const does = (run: () => unknown) => act(async () => { run(); });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = (label: string) => {
  const button = [...host.querySelectorAll('button')].find((each) => each.dataset.label?.startsWith(label));
  if (!button) throw new Error(`No ${label} in ${[...host.querySelectorAll('button')].map((each) => each.dataset.label).join(', ')}`);
  return does(() => button.click());
};
/** Presses what the notice offers. */
const answer = () => { const { onPress } = notice!.action!; return does(onPress); };
const labels = () => [...host.querySelectorAll('button')].map((each) => each.dataset.label);
const header = () => options.unstable_headerRightItems();
const step = (by: 1 | -1) => act(async () => { change!.onStep(by); });
const numbers = ({ calories, protein, carbs, fat }: TargetDraft) => [calories, protein, carbs, fat];

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  weekly = null;
  updateMacroTarget.mockReset().mockImplementation(async (next) => { app.setState((state) => ({ macroTarget: { ...state.macroTarget!, ...next } })); });
  app.setState({ macroTarget: saved, nutritionProfile: profile, macroTargetLoadedForUserId: USER, nutritionProfileLoadedForUserId: USER });
  auth.setState({ user: { id: USER } });
  status.setState({ status: 'ready', message: null });
  host = document.createElement('div');
  root = createRoot(host);
  TargetsGlass = load();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('Targets at rest', () => {
  it('is the orb with its numbers, why they are so, and the two ways to new ones', async () => {
    await show();
    expect(glass.shares.map((share) => Math.round(share * 100))).toEqual([29, 43, 28]);
    expect(glass.chosen).toBe(-1);
    expect(labels()).toEqual(['2,600 calories a day', 'Maintain, right at your daily burn', 'Protein, 190 grams', 'Carbs, 280 grams', 'Fat, 80 grams', 'Calculate for me', 'Ask the coach']);
    await press('Maintain');
    expect(push).toHaveBeenCalledWith('/you/adaptation');
    expect(header()[0].menu!.items.map((item) => item.label)).toEqual(['Type exact numbers', 'Daily burn']);
    header()[0].menu!.items[0].onPress!();
    expect(push).toHaveBeenLastCalledWith('/targets-edit');
  });

  it('keeps this week’s change, with its own Undo, in the one place for news', async () => {
    weekly = {};
    await show();
    expect(host.querySelector('[data-weekly]')).not.toBeNull();
    expect(notice).toBeNull();
  });

  it('offers every way to a first target, and says when none could be loaded', async () => {
    app.setState({ macroTarget: null, nutritionProfile: null });
    await show();
    expect(host.textContent).toContain('No targets yet');
    expect(labels()).toEqual(expect.arrayContaining(['Calculate for me', 'Ask the coach']));
    expect(host.textContent).toContain('Set my own numbers');
    expect(glass.shares).toEqual([0, 0, 0]);
    expect(header()).toEqual([]);
    await act(async () => status.setState({ status: 'error' }));
    expect(host.textContent).toContain('Targets not loaded');
    expect(host.textContent).not.toContain('Set my own numbers');
    await press('Try again');
    expect(loadTargets).toHaveBeenCalledTimes(2);
  });

  it('says so when the numbers do not add up, or a refresh failed', async () => {
    app.setState({ macroTarget: { ...saved, protein: 120, carbs: 200, fat: 60, source: 'manual' } });
    await show();
    expect(notice).toMatchObject({ title: 'Your macros add up to 1,820', line: 'Change one and the others make it 2,600.' });
    // The way back to adapting is still there.
    expect(header()[0].menu!.items.map((item) => item.label)).toContain('Let them adapt');
    await act(async () => status.setState({ status: 'error' }));
    expect(notice).toMatchObject({ title: 'Couldn’t refresh your targets', action: { title: 'Try again' } });
  });
});

describe('changing one', () => {
  it('lights its layer, and three quick steps are one save', async () => {
    await show();
    await press('Protein');
    expect(glass.chosen).toBe(0);
    expect(change).toMatchObject({ target: 'protein', burn: 2600, kilograms: 78.4 });
    expect(header()[0]).toMatchObject({ type: 'button', label: 'Done' });
    for (let count = 0; count < 3; count += 1) { await step(1); await later(200); }
    expect(numbers(change!.targets)).toEqual([2600, 205, 271, 77]);
    expect(updateMacroTarget).not.toHaveBeenCalled();
    await later(700);
    expect(updateMacroTarget).toHaveBeenCalledOnce();
    expect(updateMacroTarget).toHaveBeenCalledWith({ calories: 2600, protein: 205, carbs: 271, fat: 77, source: 'manual' });
    await does(() => header()[0].onPress!());
    expect(glass.chosen).toBe(-1);
    expect(notice).toMatchObject({ title: 'Set by hand', line: 'These stay put until you let them adapt.', action: { title: 'Undo' } });
  });

  it('follows a finger on the glass from where the drag began', async () => {
    await show();
    await press('Fat');
    await act(async () => pan.update({ translationY: -20 }));
    const once = change!.targets.fat;
    expect(once).toBeGreaterThan(80);
    await act(async () => pan.update({ translationY: -20 }));
    expect(change!.targets.fat).toBe(once);
    await act(async () => pan.update({ translationY: 0 }));
    expect(numbers(change!.targets)).toEqual(numbers(saved));
    await act(async () => pan.end());
    await later(700);
    expect(updateMacroTarget).not.toHaveBeenCalled();
  });

  it('is no change when it ends where it began: nothing is set by hand, and nothing is there to take back', async () => {
    await show();
    await press('Carbs');
    await step(1);
    await later(700);
    await step(-1);
    await later(700);
    await does(() => header()[0].onPress!());
    expect(app.getState().macroTarget).toMatchObject({ ...saved });
    expect(notice?.title).toBe('Adapts on Mondays');
  });

  it('takes back one change at a time, and with the first how the targets were kept', async () => {
    await show();
    await press('Protein');
    await step(1);
    await press('2,600');
    await step(-1);
    expect(change!.targets.calories).toBe(2550);
    await does(() => header()[0].onPress!());
    await answer();
    expect(numbers(app.getState().macroTarget!)).toEqual([2600, 195, 277, 79]);
    expect(app.getState().macroTarget!.source).toBe('manual');
    await answer();
    expect(app.getState().macroTarget).toEqual(saved);
    expect(notice?.title).toBe('Adapts on Mondays');
  });

  it('saves at once when the app is left, or the page', async () => {
    await show();
    await press('Protein');
    await step(1);
    await act(async () => hidden());
    expect(updateMacroTarget).toHaveBeenCalledOnce();
    await step(1);
    await act(async () => root.render(null));
    expect(updateMacroTarget).toHaveBeenCalledTimes(2);
    expect(app.getState().macroTarget!.protein).toBe(200);
  });

  it('keeps a change that could not be saved, says so, and tries again when tapped or when the app is back', async () => {
    updateMacroTarget.mockRejectedValue(new Error('offline'));
    await show();
    await press('Protein');
    await step(1);
    await later(700);
    await does(() => header()[0].onPress!());
    expect(notice).toMatchObject({ title: 'Not saved yet', action: { title: 'Try again' } });
    expect(labels()).toContain('Protein, 195 grams');
    await answer();
    expect(updateMacroTarget).toHaveBeenCalledTimes(2);
    updateMacroTarget.mockImplementation(async (next) => { app.setState({ macroTarget: { ...saved, ...next } }); });
    await act(async () => visible());
    expect(updateMacroTarget).toHaveBeenCalledTimes(3);
    expect(notice?.title).toBe('Set by hand');
  });

  it('sends the newest numbers when they changed while a save was on its way', async () => {
    let land: () => void = noop;
    updateMacroTarget.mockImplementationOnce((next) => new Promise((resolve) => { land = () => { app.setState({ macroTarget: { ...saved, ...next } }); resolve(); }; }));
    await show();
    await press('Protein');
    await step(1);
    await later(700);
    await step(1);
    await later(700);
    expect(updateMacroTarget).toHaveBeenCalledOnce();
    expect(change!.targets.protein).toBe(200);
    await act(async () => land());
    expect(updateMacroTarget).toHaveBeenCalledTimes(2);
    expect(app.getState().macroTarget!.protein).toBe(200);
  });

  it('is never saved to someone else’s account', async () => {
    await show();
    await press('Protein');
    await step(1);
    await act(async () => { auth.setState({ user: { id: 'user-2' } }); });
    await later(700);
    expect(updateMacroTarget).not.toHaveBeenCalled();
  });

  it('waits for this launch’s own read, so the phone’s older copy is never saved over newer numbers', async () => {
    app.setState({ macroTargetLoadedForUserId: null });
    await show();
    await press('Protein');
    expect(change).toBeNull();
    expect(glass.chosen).toBe(-1);
  });
});

describe('letting them adapt again', () => {
  it('hands them back to the weekly update, says so, and can be taken back', async () => {
    const mine = { ...saved, protein: 220, carbs: 250, source: 'manual' as const };
    app.setState({ macroTarget: mine });
    refreshAdaptiveTargets.mockImplementation(async () => { app.setState({ macroTarget: { ...saved, protein: 140, carbs: 355, fat: 70 } }); return 'updated'; });
    await show();
    expect(notice).toMatchObject({ title: 'Set by hand', action: { title: 'Let them adapt' } });
    await answer();
    expect(updateMacroTarget).toHaveBeenCalledWith({ calories: 2600, protein: 220, carbs: 250, fat: 80, source: 'calculated' });
    expect(refreshAdaptiveTargets).toHaveBeenCalledWith({ force: true });
    expect(labels()).toContain('Protein, 140 grams');
    expect(notice).toMatchObject({ title: 'Adaptive targets are on', action: { title: 'Undo' } });
    await answer();
    expect(app.getState().macroTarget).toEqual(mine);
    expect(notice).toMatchObject({ title: 'Set by hand', action: { title: 'Let them adapt' } });
  });
});
