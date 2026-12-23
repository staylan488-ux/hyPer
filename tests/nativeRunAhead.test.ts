// @vitest-environment happy-dom
import { act, createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as runDisplay from '@/lib/runDisplay';
import * as runPath from '../native/src/lib/runPath';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Before a run in the Adaptive layout (native/src/components/RunAhead.tsx) on
// its real set-up (native/src/lib/runSetup.ts): the path, the two ways to run,
// how long a split is, and starting.

type Props = Record<string, unknown>;
type Glass = { stone: number; cut: number; heat: number; stage: number[]; active: boolean };
type Choice = { title: string; options: string[]; cancelButtonIndex: number };
type PressableProps = PropsWithChildren<{ accessibilityLabel?: string; accessibilityState?: { selected?: boolean }; accessible?: boolean; disabled?: boolean; onPress?: () => void }>;

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Box = ({ accessibilityLabel, accessibilityElementsHidden, children }: PropsWithChildren<{ accessibilityLabel?: string; accessibilityElementsHidden?: boolean }>) =>
  createElement('div', { 'data-says': accessibilityLabel, 'data-hidden': accessibilityElementsHidden ? '' : undefined }, children);
const Text = ({ children }: PropsWithChildren) => createElement('span', null, children);
const Pressable = ({ accessibilityLabel, accessibilityState, accessible, disabled, onPress, children }: PressableProps) =>
  accessible === false ? null : createElement('button', { 'data-label': accessibilityLabel, 'data-chosen': accessibilityState?.selected ? '' : undefined, disabled, onClick: onPress }, children);
const Action = ({ title, label, spoken, disabled, onPress }: { title?: string; label?: string; spoken?: string; disabled?: boolean; onPress: () => void }) =>
  createElement('button', { 'data-label': spoken ?? title ?? label, disabled, onClick: onPress }, title ?? label);

const tracker = { state: null, gpsError: null as string | null, resumable: false, start: vi.fn(), resume: vi.fn(), discard: vi.fn() };
const requestPermissions = vi.fn<() => Promise<{ location: string; precise?: boolean } | null>>();
const openSettings = vi.fn();
const alert = vi.fn<(title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => void>();
const presentChoices = vi.fn<(config: Choice, choose: (index: number) => void, over?: boolean) => void>();
const haptics = { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() };
const simulated = { kind: 'simulated' };
const device = { preview: false, keyboard: 0, large: false, still: false, reader: false, last: null as number | null };

let glass: Glass | null, root: Root, host: HTMLDivElement, Page: () => ReactNode, running = false;

function load() {
  const accessibility = { ...silentAccessibility, useLargeText: () => device.large, useReduceMotion: () => device.still, useScreenReader: () => device.reader };
  const { useRunSetup } = loadNativeModule<{ useRunSetup: (from: typeof tracker) => Props }>('lib/runSetup.ts', {
    'react-native': { Alert: { alert } },
    '@/hooks/useRunTracker': { createSimulatedSource: () => simulated },
    '@/lib/gpsScenarios': { gpsScenarios: [{ id: 'steady', label: 'Steady 5k', build: () => [] }] },
    '@/lib/nativeBridge': { NativeRun: { requestPermissions } },
    '@/lib/runDisplay': runDisplay,
    '~/platform/previewFlag': { isPreviewActive: () => device.preview },
    './accessibility': accessibility, './haptics': { haptics },
  }, { compile: true });
  const timed = { delay: () => timed, duration: () => timed, reduceMotion: () => timed };
  const { RunAhead } = loadNativeModule<{ RunAhead: (props: Props) => ReactNode }>('components/RunAhead.tsx', {
    'expo-router': { useIsFocused: () => true },
    'react-native': { Keyboard: { dismiss: vi.fn() }, Linking: { openSettings }, Pressable, ScrollView: Wrap, View: Box, useWindowDimensions: () => ({ width: 420, height: 912, fontScale: 1 }) },
    'react-native-keyboard-controller': { KeyboardStickyView: Wrap, useKeyboardState: (select: (state: { height: number }) => unknown) => select({ height: device.keyboard }) },
    'react-native-reanimated': { default: { View: Box }, FadeIn: timed, FadeOut: timed, ReduceMotion: {}, useAnimatedStyle: () => ({}), withSpring: (to: number) => to, withTiming: (to: number) => to },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 68, bottom: 34, left: 0, right: 0 }) },
    '@/lib/runDisplay': runDisplay,
    '~/lib/accessibility': accessibility, '~/lib/choices': { presentChoices }, '~/lib/haptics': { haptics }, '~/lib/lastRun': { useLastRunDistance: () => device.last }, '~/lib/runPath': runPath,
    '~/theme/blanc': { restingFigure: {}, space: { gutter: 16, inset: 16 }, useBlanc: () => ({}), useBlancTheme: () => ({ c: {}, dark: true, contrast: false }) },
    '../../modules/hyper-glass-field': { HyperPathView: (props: Glass) => { glass = props; return createElement('i', { 'data-path': '' }); } },
    './BlancText': { BlancText: Text }, './Capsule': { Capsule: Action }, './DailyPage': { TextAction: Action },
    './FigureInput': { FigureInput: ({ value, onChangeText, accessibilityLabel }: { value: string; onChangeText: (text: string) => void; accessibilityLabel: string }) => createElement('button', { 'data-label': accessibilityLabel, 'data-value': value, ref: (field: HTMLElement | null) => { if (field) type = onChangeText; } }) },
    './GlassButton': { GlassButton: Pressable }, './LeaderLine': { LeaderLine: () => null }, './RunTopBar': { RunTopBar: ({ title, right }: { title: string; right: ReactNode }) => createElement('header', null, title, right) },
  }, { compile: true });
  return function Run() {
    const setup = useRunSetup(tracker);
    return createElement(RunAhead, { tracker: { ...tracker }, setup, running }, running ? createElement('b', null, 'The run') : null);
  };
}

let type: (text: string) => void = () => {};
const show = () => act(async () => root.render(createElement(Page)));
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const find = (label: string) => [...host.querySelectorAll('button')].find((each) => each.dataset.label === label);
const press = (label: string) => {
  const button = find(label);
  if (!button) throw new Error(`No ${label} in ${[...host.querySelectorAll('button')].map((each) => each.dataset.label).join(', ')}`);
  return act(async () => button.click());
};
const chosen = () => [...host.querySelectorAll('[data-chosen]')].map((each) => (each as HTMLElement).dataset.label);
const says = (label: string) => host.querySelector(`[data-says="${label}"]`);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  requestPermissions.mockResolvedValue({ location: 'whenInUse', precise: true });
  Object.assign(tracker, { gpsError: null, resumable: false });
  Object.assign(device, { preview: false, keyboard: 0, large: false, still: false, reader: false, last: null });
  running = false;
  glass = null;
  host = document.createElement('div');
  root = createRoot(host);
  Page = load();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('a long run ahead', () => {
  it('is one whole path, with how far you went last time beside it', async () => {
    device.last = 4023.36;
    await show();
    expect(glass).toMatchObject({ cut: 0, heat: 0, active: true });
    expect(host.textContent).toContain('One unbroken run, with your pace as you go.');
    expect(says('Last run, 2.50 miles')).not.toBeNull();
    expect(chosen()).toContain('Long run');
  });

  it('says nothing about a last run until there is one', async () => {
    await show();
    expect(host.textContent).not.toContain('Last run');
  });

  it('starts at once, with no split length', async () => {
    await show();
    await press('Start run');
    expect(tracker.start).toHaveBeenCalledExactlyOnceWith('free', null, undefined);
  });

  it('keeps the split lengths out of VoiceOver’s way', async () => {
    await show();
    expect(find('Every 400 meters')!.closest('[data-hidden]')).not.toBeNull();
    await press('Splits');
    expect(find('Every 400 meters')!.closest('[data-hidden]')).toBeNull();
  });
});

describe('splits ahead', () => {
  it('cut the path into stones as long as the split, and start with it', async () => {
    await show();
    await press('Splits');
    expect(glass).toMatchObject({ cut: 1, stone: runPath.stoneLength(400) });
    expect(says('Each split, 400 meters')).not.toBeNull();
    await press('Every 1600 meters');
    expect(glass!.stone).toBe(runPath.stoneLength(1600));
    expect(host.textContent).toContain('A new split every 1600 m, hands free.');
    expect(chosen()).toEqual(['Splits', 'Every 1600 meters']);
    await press('Start run');
    expect(tracker.start).toHaveBeenCalledExactlyOnceWith('intervals', 1600, undefined);
  });

  it('can be cut by hand', async () => {
    await show();
    await press('Splits');
    await press('By hand, each time you tap Split');
    expect(glass!.cut).toBe(2);
    expect(host.textContent).toContain('A new split each time you tap Split.');
    await press('Start run');
    expect(tracker.start).toHaveBeenCalledExactlyOnceWith('intervals', null, undefined);
  });

  it('can be a distance you type, which must be one before it starts', async () => {
    await show();
    await press('Splits');
    await press('Custom distance');
    await act(async () => type('5'));
    expect(find('Start run')!.disabled).toBe(true);
    expect(host.textContent).toContain('Enter a whole number from 10 to 100,000 m.');
    expect(glass!.stone).toBe(runPath.stoneLength(400));
    await act(async () => type('800'));
    expect(glass!.stone).toBe(runPath.stoneLength(800));
    await press('Start run');
    expect(tracker.start).toHaveBeenCalledExactlyOnceWith('intervals', 800, undefined);
  });

  it('keep the length chosen through a look at Long run', async () => {
    await show();
    await press('Splits');
    await press('Every 200 meters');
    await press('Long run');
    expect(glass!.cut).toBe(0);
    await press('Splits');
    expect(glass).toMatchObject({ cut: 1, stone: runPath.stoneLength(200) });
  });
});

describe('starting', () => {
  it('says where location is off, with the way to Settings, instead of starting', async () => {
    requestPermissions.mockResolvedValue({ location: 'denied' });
    await show();
    await press('Start run');
    expect(tracker.start).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Location is off for hyPer. Allow it, with Precise Location, to track runs.');
    await press('Open Settings');
    expect(openSettings).toHaveBeenCalledOnce();
    requestPermissions.mockResolvedValue({ location: 'whenInUse', precise: true });
    await press('Start run');
    expect(tracker.start).toHaveBeenCalledOnce();
    expect(find('Open Settings')).toBeUndefined();
  });

  it('sends heat along the path while the run comes in over it, then lets the path go', async () => {
    await show();
    const [horizon, feet, focal, under] = glass!.stage;
    expect(feet).toBeLessThan(912);
    expect(under).toBeLessThan(0.5);
    running = true;
    await show();
    expect(glass!.heat).toBe(2);
    // It opens out past both ends of the screen, with nothing of it held back.
    expect(horizon).toBeGreaterThan(0);
    expect(glass!.stage[0]).toBeLessThan(0);
    expect(glass!.stage[1]).toBeGreaterThan(912);
    expect(glass!.stage[2]).toBeGreaterThan(focal!);
    expect(glass!.stage[3]).toBe(1);
    expect(host.textContent).toContain('The run');
    expect(find('Start run')).toBeUndefined();
    await later(1000);
    expect(host.querySelector('[data-path]')).not.toBeNull();
    await later(1000);
    expect(host.querySelector('[data-path]')).toBeNull();
    expect(host.textContent).toContain('The run');
  });

  it.each(['still', 'reader', 'large'] as const)('goes straight to the run with nothing to watch (%s)', async (setting) => {
    device[setting] = true;
    await show();
    expect(find('Start run')).toBeDefined();
    running = true;
    await show();
    expect(host.textContent).toContain('The run');
    if (setting !== 'large') expect(glass!.heat).toBe(0);
    await later(300);
    expect(host.querySelector('[data-path]')).toBeNull();
  });

  it('shows what went wrong with the position', async () => {
    tracker.gpsError = 'Location is not available.';
    await show();
    expect(host.textContent).toContain('Location is not available.');
  });
});

describe('an interrupted run', () => {
  beforeEach(() => { tracker.resumable = true; });

  it('lies warm where it stopped, to pick back up', async () => {
    await show();
    expect(glass).toMatchObject({ cut: 0, heat: 1 });
    expect(host.textContent).toContain('Run in progress');
    expect(find('Start run')).toBeUndefined();
    expect(find('Splits')).toBeUndefined();
    await press('Resume run');
    expect(tracker.resume).toHaveBeenCalledOnce();
  });

  it('is only discarded once you say so', async () => {
    await show();
    await press('Discard interrupted run');
    expect(tracker.discard).not.toHaveBeenCalled();
    const [title, , buttons] = alert.mock.calls[0];
    expect(title).toBe('Discard the interrupted run?');
    buttons.find((button) => button.text === 'Discard')!.onPress!();
    expect(tracker.discard).toHaveBeenCalledOnce();
  });
});

describe('where the position comes from', () => {
  it('is only asked in sample mode, over the run', async () => {
    await show();
    expect(find('Position source')).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    device.preview = true;
    await show();
    await press('Position source');
    const [config, choose, over] = presentChoices.mock.calls[0];
    expect(config.options).toEqual(['Real GPS', 'Simulated steady 5k (10×)', 'Cancel']);
    expect(over).toBe(true);
    await press('Start run');
    expect(tracker.start).toHaveBeenLastCalledWith('free', null, simulated);
    await act(async () => choose(0));
    await press('Start run');
    expect(requestPermissions).toHaveBeenCalledOnce();
    expect(tracker.start).toHaveBeenLastCalledWith('free', null, undefined);
  });
});
