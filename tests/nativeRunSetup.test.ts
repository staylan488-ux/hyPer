// @vitest-environment happy-dom
import { parseISO, startOfMonth } from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as activitySessions from '@/lib/activitySessions';
import { IncompleteRunSave } from '@/lib/activityDb';
import * as runDisplay from '@/lib/runDisplay';
import * as runTracker from '@/lib/runTracker';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as launchLink from '../native/src/lib/launchLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Start asks for location on the run screen. Without Precise Location every
// fix is a kilometre or more out and the run never locks, so Start says so
// there, with the way to Settings, instead of starting a run that cannot count.

type Permission = { location: string; precise?: boolean; motionAvailable?: boolean };

const box = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
const tracker = {
  state: null as runTracker.TrackerState | null,
  finishedRun: null as runTracker.FinishedRun | null,
  nowMs: 0,
  gpsError: null,
  resumable: false,
  paused: false,
  resting: false,
  start: vi.fn(),
  resume: vi.fn(),
  split: vi.fn(),
  toggleRest: vi.fn(),
  finish: vi.fn(),
  discard: vi.fn(),
  isCurrent: vi.fn(() => true),
  retain: vi.fn<(run: runTracker.FinishedRun) => boolean>(() => true),
  clearFinished: vi.fn(() => true),
};
const discardIncompleteRun = vi.fn<() => Promise<void>>();
const shareDiagnostics = vi.fn<(payload: { content: string }) => Promise<void>>(async () => {});
const presentChoices = vi.fn<(config: { title: string; message?: string; options: string[] }, choose: (index: number) => void, over: boolean) => void>();
const alert = vi.fn<(title: string, message: string, buttons: { text: string; onPress?: () => Promise<void> }[]) => void>();
const announce = vi.fn();
const control = ({ onPress, title, accessibilityLabel, disabled, children }: { onPress: () => void; title?: string; accessibilityLabel?: string; disabled?: boolean; children?: ReactNode }) =>
  createElement('button', { disabled, onClick: onPress }, title ?? accessibilityLabel ?? children);
const requestPermissions = vi.fn<() => Promise<Permission>>();
const openSettings = vi.fn();
const router = { dismiss: vi.fn(), navigate: vi.fn() };
const saveTrackedRun = vi.fn<(run: runTracker.FinishedRun) => Promise<{ id: string; date?: string; started_at?: string } | null>>();
const loadHistoryMonth = vi.fn<(month?: Date) => Promise<void>>();
const selectHistoryDay = vi.fn<(day: Date) => void>();
const markChanged = vi.fn<(...ids: string[]) => void>();

let root: Root;
let host: HTMLDivElement;

async function renderRunScreen({ fallback = false, ownerId = 'anna' } = {}) {
  const haptics = { error: vi.fn(), select: vi.fn(), success: vi.fn(), tap: vi.fn() };
  const useRunTracker = { createSimulatedSource: vi.fn(), useRunTracker: () => tracker };
  const NativeRun = { requestPermissions, syncLiveActivity: vi.fn(async () => undefined), shareDiagnostics };
  const accessibility = { ...silentAccessibility, useLargeText: () => fallback, announce };
  const { MenuRow } = loadNativeModule<Record<string, unknown>>('components/Form.tsx', {
    '~/lib/choices': { presentChoices }, '@expo/ui/swift-ui': {}, '@expo/ui/swift-ui/modifiers': {}, 'expo-symbols': {},
    'react-native': { Pressable: control, useWindowDimensions: () => ({ fontScale: 2 }) },
    '~/lib/accessibility': accessibility, '~/lib/haptics': { haptics },
    '~/theme/blanc': { useBlanc: () => ({}) }, './BlancText': { BlancText: box }, './useNumberEntry': {},
  });
  const runSetup = loadNativeModule<Record<string, unknown>>('lib/runSetup.ts', {
    'react-native': { Alert: { alert: vi.fn() } },
    '@/hooks/useRunTracker': useRunTracker,
    '@/lib/gpsScenarios': { gpsScenarios: [{ id: 'steady', label: 'Steady', build: () => [] }] },
    '@/lib/nativeBridge': { NativeRun },
    '@/lib/runDisplay': runDisplay,
    '~/platform/previewFlag': { isPreviewActive: () => fallback },
    './accessibility': silentAccessibility,
    './haptics': { haptics },
  });
  const { default: RunScreen } = loadNativeModule<{ default: () => ReactNode }>('app/run.tsx', {
    '~/lib/adaptive': { adaptive: fallback },
    '~/lib/choices': { presentChoices },
    '@expo/ui/swift-ui': { Host: box, Picker: ({ onSelectionChange }: { onSelectionChange: (next: string) => void }) => createElement('button', { onClick: () => onSelectionChange('intervals') }, 'Splits'), Text: box },
    '@expo/ui/swift-ui/modifiers': { pickerStyle: () => null, tag: () => null, tint: () => null },
    'date-fns': { format: () => '', parseISO, startOfMonth },
    'expo-router': { router },
    'react-native': {
      Alert: { alert },
      Linking: { openSettings },
      Pressable: control,
      ScrollView: box,
      StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
      View: box,
    },
    'react-native-keyboard-controller': { KeyboardStickyView: box },
    'react-native-reanimated': {
      default: { View: box },
      Easing: { linear: () => 0 },
      ReduceMotion: {},
      useAnimatedStyle: () => ({}),
      useSharedValue: (value: number) => ({ value }),
      withTiming: (value: number) => value,
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@/hooks/useRunTracker': useRunTracker,
    '@/lib/activitySessions': activitySessions,
    '@/lib/activityDb': { discardIncompleteRun, IncompleteRunSave },
    '@/stores/authStore': { useAuthStore: () => ownerId },
    '@/lib/nativeBridge': { NativeRun },
    '@/lib/runDisplay': runDisplay,
    '@/lib/runTracker': runTracker,
    '@/stores/appStore': { useAppStore: { getState: () => ({ saveTrackedRun }) } },
    '~/components/BlancText': { BlancText: ({ children }: { children?: ReactNode }) => createElement('p', null, children) },
    '~/components/Capsule': {
      Capsule: ({ title, onPress }: { title: string; onPress?: () => void }) => createElement('button', { onClick: onPress }, title),
    },
    '~/components/Form': { MenuRow, FieldRow: () => null, FormNote: ({ children }: { children?: ReactNode }) => createElement('p', null, children) },
    '~/components/Label': { Label: box },
    '~/components/Row': { Hairline: () => null, Row: control },
    '~/components/RunAhead': { RunAhead: () => null },
    '~/components/RunTopBar': { closeRun: () => router.dismiss(), RunTopBar: ({ onClose }: { onClose: () => void }) => createElement('button', { onClick: onClose }, 'Close') },
    '~/components/Section': { Section: box },
    '~/lib/accessibility': accessibility,
    '~/lib/haptics': { haptics },
    '~/lib/history': { loadHistoryMonth, markChanged, selectHistoryDay },
    '~/lib/launchLink': launchLink,
    '~/lib/runSetup': runSetup,
    '../../modules/hyper-glass-field': { HyperPathView: null },
    '~/theme/blanc': { space: { gutter: 16, inset: 16 }, useBlanc: () => ({}) },
  });
  await act(async () => { root.render(createElement(RunScreen)); });
}

function button(title: string) {
  return [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === title);
}

async function pressStart(permission: Permission) {
  requestPermissions.mockResolvedValue(permission);
  await act(async () => { button('Start run')!.click(); });
}

describe('starting a run asks for location', () => {
  beforeEach(async () => {
    tracker.finishedRun = null;
    tracker.start.mockReset();
    requestPermissions.mockReset();
    openSettings.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await renderRunScreen();
  });
  afterEach(() => {
    act(() => root.unmount());
    tracker.state = null;
    host.remove();
  });

  it('presents both large-text menus above Run without the path module', async () => {
    await renderRunScreen({ fallback: true });
    await act(async () => button('Splits')!.click());
    for (const title of ['Split', 'Source']) {
      const menu = [...host.querySelectorAll('button')].find((item) => item.textContent!.startsWith(title + ','))!;
      await act(async () => menu.click());
      expect(presentChoices).toHaveBeenLastCalledWith(expect.objectContaining({ title }), expect.any(Function), true);
    }
  });

  it('disables Split during GPS acquisition and announces GPS ready at lock', async () => {
    tracker.state = runTracker.createTracker(runTracker.defaultTrackerConfig('intervals'), 0);
    await renderRunScreen();
    expect(host.textContent).toContain('Acquiring GPS');
    expect(button('Split')!.disabled).toBe(true);
    tracker.state = { ...tracker.state, hasGpsLock: true, warmupCount: 3, lastAcceptedMs: 0 };
    await renderRunScreen();
    expect(button('Split')!.disabled).toBe(false);
    expect(announce).toHaveBeenCalledWith('GPS ready');
  });

  it('stops with the way to Settings when Precise Location is off', async () => {
    await pressStart({ location: 'whenInUse', precise: false, motionAvailable: true });

    expect(tracker.start).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Location is approximate for hyPer. Allow it, with Precise Location, to track runs.');
    await act(async () => { button('Open Settings')!.click(); });
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('holds widget links for this screen’s lifetime', () => {
    expect(launchLink.blocksRunLink('/fuel')).toBe(true);
    act(() => root.unmount());
    expect(launchLink.blocksRunLink('/fuel')).toBe(false);
  });

  it('still says location is off when it is refused', async () => {
    await pressStart({ location: 'denied', precise: false, motionAvailable: true });

    expect(tracker.start).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Location is off for hyPer. Allow it, with Precise Location, to track runs.');
  });

  it('starts with Precise Location on, or when the device does not say', async () => {
    await pressStart({ location: 'whenInUse', precise: true, motionAvailable: true });
    expect(tracker.start).toHaveBeenCalledTimes(1);

    await pressStart({ location: 'always' });
    expect(tracker.start).toHaveBeenCalledTimes(2);
    expect(button('Open Settings')).toBeUndefined();
  });
});

// History may already be open in Train. Save shows it again without a new
// mount, so the save itself reads History's month and the run is listed.
describe('saving a finished run', () => {
  const run: runTracker.FinishedRun = {
    runId: 'run-1', ownerId: 'anna', mode: 'free', startedAtMs: Date.parse('2026-11-04T07:00:00Z'), endedAtMs: Date.parse('2026-11-04T07:30:00Z'),
    totalDistanceM: 5000, elapsedS: 1800, laps: [], reps: [],
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    tracker.retain.mockReturnValue(true);
    tracker.isCurrent.mockReturnValue(true);
    tracker.finishedRun = run;
    saveTrackedRun.mockReset();
    loadHistoryMonth.mockReset().mockResolvedValue();
    markChanged.mockReset();
    router.dismiss.mockReset();
    router.navigate.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await renderRunScreen();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    tracker.finishedRun = null;
  });

  it('reads History’s month again, then opens History on the run’s day', async () => {
    saveTrackedRun.mockResolvedValue({ id: 'activity-1' });
    await act(async () => { button('Save run')!.click(); });

    expect(saveTrackedRun).toHaveBeenCalledWith({ ...run, saveAttempted: true });
    expect(tracker.clearFinished).toHaveBeenCalledWith(run);
    expect(tracker.discard).not.toHaveBeenCalled();
    expect(button('Start run')).toBeUndefined();
    expect(selectHistoryDay).toHaveBeenCalledWith(new Date(run.startedAtMs));
    // First, so a month kept from before the run is not what opens.
    expect(markChanged).toHaveBeenCalledWith('activity-1');
    expect(markChanged.mock.invocationCallOrder[0]).toBeLessThan(selectHistoryDay.mock.invocationCallOrder[0]);
    expect(loadHistoryMonth).toHaveBeenCalledTimes(1);
    expect(loadHistoryMonth.mock.calls[0][0]?.getMonth()).toBe(new Date(run.startedAtMs).getMonth());
    expect(router.navigate).toHaveBeenCalledWith('/train/history');
  });

  it('opens History on the day the saved record is filed under, when a retry reused one dated elsewhere', async () => {
    // The first try made the record in another time zone, on the 5th there; it failed before linking the splits.
    saveTrackedRun.mockResolvedValue({ id: 'activity-1', date: '2026-11-05', started_at: new Date(run.startedAtMs).toISOString() });
    await act(async () => { button('Save run')!.click(); });

    expect(selectHistoryDay).toHaveBeenCalledWith(new Date(2026, 10, 5));
    expect(loadHistoryMonth.mock.calls[0][0]).toEqual(new Date(2026, 10, 1));
    expect(router.navigate).toHaveBeenCalledWith('/train/history');
  });

  it('reads nothing when the save fails', async () => {
    saveTrackedRun.mockResolvedValue(null);
    await act(async () => { button('Save run')!.click(); });

    expect(loadHistoryMonth).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Could not save the run.');
  });

  it('never shows or saves a recovered run belonging to another account', async () => {
    await renderRunScreen({ ownerId: 'ben' });
    expect(button('Save run')).toBeUndefined();
    expect(button('Discard run')).toBeUndefined();
    expect(button('Start run')).toBeDefined();
  });

  it('retains a failed split attachment ID and waits for cleanup before clearing recovery', async () => {
    saveTrackedRun.mockRejectedValue(new IncompleteRunSave('draft', 'Could not attach all the splits.'));
    await act(async () => button('Save run')!.click());
    const pending = tracker.retain.mock.calls.at(-1)![0];
    expect(pending).toMatchObject({ ...run, pendingActivityId: 'draft', saveAttempted: true });
    tracker.finishedRun = pending;
    await renderRunScreen();
    const discard = async () => {
      await act(async () => button('Discard run')!.click());
      await act(async () => alert.mock.calls.at(-1)![2][1].onPress!());
    };
    discardIncompleteRun.mockRejectedValueOnce(new Error('Could not remove the incomplete run.'));
    await discard();
    expect(host.textContent).toContain('Could not remove the incomplete run.');
    expect(button('Try again')).toBeUndefined();
    expect(button('Save run')).toBeDefined();
    expect(tracker.clearFinished).not.toHaveBeenCalled();
    expect(router.dismiss).not.toHaveBeenCalled();
    discardIncompleteRun.mockResolvedValueOnce();
    await discard();
    expect(discardIncompleteRun).toHaveBeenCalledWith(pending);
    expect(tracker.clearFinished).toHaveBeenCalledWith(pending);
    expect(router.dismiss).toHaveBeenCalledOnce();
  });

  it('keeps the screen open when Keep for later cannot be verified, and offers diagnostic export first', async () => {
    tracker.finishedRun = { ...run, pendingActivityId: 'draft', trace: [{ t: 100 } as runTracker.GpsTracePoint] };
    await renderRunScreen();
    await act(async () => button('Close')!.click());
    const [config, choose, over] = presentChoices.mock.calls[0];
    expect(over).toBe(true);
    expect(config.message).toContain('summary and splits');
    expect(config.message).toContain('Export GPS diagnostics');
    await act(async () => choose(config.options.indexOf('Export GPS diagnostics')));
    expect(shareDiagnostics).toHaveBeenCalledOnce();
    expect(shareDiagnostics.mock.calls[0][0].content).not.toMatch(/ownerId|pendingActivityId/);
    tracker.retain.mockReturnValueOnce(false);
    await act(async () => choose(config.options.indexOf('Keep for later')));
    expect(host.textContent).toContain('Could not keep this run');
    expect(router.dismiss).not.toHaveBeenCalled();
    await act(async () => choose(config.options.indexOf('Keep for later')));
    expect(router.dismiss).toHaveBeenCalledOnce();
  });

  it('does not clear recovery or navigate on a late save response after account change', async () => {
    saveTrackedRun.mockImplementationOnce(async () => {
      tracker.isCurrent.mockReturnValue(false);
      return { id: 'saved' };
    });
    await act(async () => button('Save run')!.click());
    expect(tracker.clearFinished).not.toHaveBeenCalled();
    expect(router.dismiss).not.toHaveBeenCalled();
    expect(selectHistoryDay).not.toHaveBeenCalled();
  });
});
