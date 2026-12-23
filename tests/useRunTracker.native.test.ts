import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeRunControl } from '@/lib/nativeBridge';
import type { NativeRunCursors } from '@/lib/nativeRunSource';
import { RUN_TRACKER_STORAGE_KEY, RUN_TRACKER_TRACE_STORAGE_KEY, restoreTracker, restoreFinishedRun, serializeFinishedRun, serializeTracker, createTracker, defaultTrackerConfig, finishTracker, type GpsSample } from '@/lib/runTracker';
import { invalidateAccountScope } from '@/lib/accountScope';
import { playLapCue } from '@/lib/runTrackerCues';
import { useRunTracker } from '@/hooks/useRunTracker';

// Drive the hook's native wiring (tab switch -> resume -> reset callback)
// without a DOM. Slots keep hook identities across explicit rerenders, as in
// barcodeScanner.test.ts.
const hooks = vi.hoisted(() => {
  type Effect = { deps?: readonly unknown[]; setup: () => void | (() => void); cleanup?: () => void };
  const state = { slots: [] as unknown[], cursor: 0, pending: [] as Effect[], effects: [] as Effect[] };
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  return {
    state,
    reset() { state.slots = []; state.cursor = 0; state.pending = []; state.effects = []; },
    commit() { for (const effect of state.pending.splice(0)) { effect.cleanup?.(); effect.cleanup = effect.setup() || undefined; } },
    unmount() { for (const effect of state.effects) { effect.cleanup?.(); effect.cleanup = undefined; } },
    useRef(value: unknown) { const index = state.cursor++; return state.slots[index] ??= { current: value }; },
    useState(initial: unknown) {
      const index = state.cursor++;
      if (!(index in state.slots)) state.slots[index] = typeof initial === 'function' ? initial() : initial;
      return [state.slots[index], (value: unknown) => { state.slots[index] = typeof value === 'function' ? value(state.slots[index]) : value; }];
    },
    useCallback(callback: unknown, deps: readonly unknown[]) {
      const index = state.cursor++;
      const previous = state.slots[index] as { deps: readonly unknown[]; callback: unknown } | undefined;
      if (previous && same(previous.deps, deps)) return previous.callback;
      state.slots[index] = { deps, callback };
      return callback;
    },
    useEffect(setup: Effect['setup'], deps?: readonly unknown[]) {
      const index = state.cursor++;
      const previous = state.slots[index] as Effect | undefined;
      if (previous && same(previous.deps, deps)) { previous.setup = setup; return; }
      const effect = previous ?? { setup };
      effect.setup = setup;
      effect.deps = deps;
      state.slots[index] = effect;
      if (!previous) state.effects.push(effect);
      state.pending.push(effect);
    },
  };
});

type SourceCall = [string, boolean, NativeRunCursors | undefined, ((cursors: NativeRunCursors) => void) | undefined, ((controls: NativeRunControl[]) => number) | undefined];

const native = vi.hoisted(() => {
  const sources: Array<{
    args: unknown[];
    onSample?: (sample: GpsSample) => void;
    onError?: (message: string, code?: string) => void;
    onControl?: (control: NativeRunControl) => void;
    stop: ReturnType<typeof vi.fn>;
    detach: ReturnType<typeof vi.fn>;
  }> = [];
  const createNativeRunSource = vi.fn((...args: unknown[]) => {
    const entry: (typeof sources)[number] = { args, stop: vi.fn(), detach: vi.fn() };
    sources.push(entry);
    return {
      getNowMs: () => Date.now(),
      start: (
        onSample: (sample: GpsSample) => void,
        onError: (message: string, code?: string) => void,
        onControl?: (control: NativeRunControl) => void,
      ) => {
        entry.onSample = onSample;
        entry.onError = onError;
        entry.onControl = onControl;
      },
      stop: entry.stop,
      resync: vi.fn(),
      detach: entry.detach,
    };
  });
  return {
    sources,
    createNativeRunSource,
    isNativeIOS: vi.fn(() => true),
    NativeRun: { getStatus: vi.fn(async () => ({ runId: 'other', recording: false })), stopRecording: vi.fn(async () => undefined) },
  };
});

vi.mock('react', () => ({
  useRef: hooks.useRef, useState: hooks.useState, useCallback: hooks.useCallback, useEffect: hooks.useEffect,
}));
vi.mock('@/lib/nativeBridge', () => ({ isNativeIOS: native.isNativeIOS, hasNativeRun: native.isNativeIOS, NativeRun: native.NativeRun }));
const auth = vi.hoisted(() => ({ id: 'anna' }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: auth.id } }) } }));
vi.mock('@/lib/nativeRunSource', () => ({ createNativeRunSource: native.createNativeRunSource }));
vi.mock('@/lib/keepAwake', () => ({ useKeepAwakeWhile: () => undefined }));
vi.mock('@/lib/runTrackerCues', () => ({
  playLapCue: vi.fn(), playSprintEndCue: vi.fn(), playSprintStartCue: vi.fn(),
}));

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  };
}

const T0 = Date.now();

function sample(seq: number, t = T0 + seq * 1_000): GpsSample {
  return { t, lat: 37.8712 + seq * 0.00003, lon: -122.2601, accuracyM: 5, speedMps: 3, motionDetected: true, nativeSeq: seq };
}

function mount() {
  hooks.reset();
  const ownerId = auth.id;
  const render = () => {
    hooks.state.cursor = 0;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- renders the hook against the mocked React above
    return useRunTracker(ownerId);
  };
  const first = render();
  hooks.commit();
  return { first, render };
}

let storage: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  auth.id = 'anna';
  native.NativeRun.stopRecording.mockClear();
  native.NativeRun.getStatus.mockClear();
  storage = memoryStorage();
  native.sources.length = 0;
  native.isNativeIOS.mockReturnValue(true);
  vi.mocked(playLapCue).mockClear();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { setInterval: () => 0, clearInterval: () => undefined });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

afterEach(() => {
  hooks.unmount();
  vi.unstubAllGlobals();
});

describe('account-bound run recovery', () => {
  it('isolates an interrupted run even if someone else starts and discards a new one', async () => {
    const first = mount();
    first.first.start('intervals', 400);
    const id = first.render().state!.runId;
    hooks.unmount();
    const owner = mount();
    expect(owner.first.resumable).toBe(true);
    auth.id = 'ben';
    owner.first.resume();
    expect(owner.first.discard()).toBe(false);
    expect(native.sources).toHaveLength(1);
    hooks.unmount();
    const other = mount();
    expect(other.first.resumable).toBe(false);
    expect(other.first.finishedRun).toBeNull();
    other.first.resume();
    expect(other.first.discard()).toBe(false);
    expect(native.NativeRun.stopRecording).not.toHaveBeenCalled();
    native.NativeRun.getStatus.mockResolvedValueOnce({ runId: id, recording: true });
    other.first.start('free', null);
    await Promise.resolve();
    expect(other.render().state).toBeNull();
    expect(native.sources).toHaveLength(1);
    other.first.start('free', null);
    await Promise.resolve();
    expect(other.render().discard()).toBe(true);
    hooks.unmount();
    auth.id = 'anna';
    const back = mount();
    back.first.resume();
    expect(back.render()).toMatchObject({ resumed: true, state: { runId: id, ownerId: 'anna' } });
  });

  it('preserves a finished run and pending activity ID across account changes and storage retries', async () => {
    const first = mount();
    first.first.start('intervals', null);
    for (let seq = 1; seq <= 8; seq++) native.sources[0].onSample!(sample(seq));
    const run = { ...first.render().finish()!, pendingActivityId: 'draft', saveAttempted: true };
    expect(run.trace).toHaveLength(8);
    storage.setItem.mockImplementationOnce(() => { throw new Error('full'); });
    expect(first.render().retain(run)).toBe(false);
    storage.setItem.mockImplementationOnce(() => {});
    expect(first.render().retain(run)).toBe(false);
    expect(first.render().retain(run)).toBe(true);
    const kept = restoreFinishedRun(storage.getItem(RUN_TRACKER_STORAGE_KEY), Date.now());
    expect(kept).toMatchObject({ ownerId: 'anna', pendingActivityId: 'draft', laps: run.laps });
    expect(kept?.trace).toBeUndefined();
    hooks.unmount();
    auth.id = 'ben';
    const other = mount();
    expect(other.first.finishedRun).toBeNull();
    expect(other.first.retain(run)).toBe(false);
    expect(other.first.clearFinished(run)).toBe(false);
    hooks.unmount();
    auth.id = 'anna';
    const back = mount();
    expect(back.first.finishedRun).toEqual(kept);
    expect(back.first.clearFinished(run)).toBe(true);
    expect(back.render().finishedRun).toEqual(kept); // dismissal still shows the summary
    await Promise.resolve();
    expect(native.NativeRun.stopRecording).not.toHaveBeenCalled(); // native file belongs to a different run
    expect(storage.getItem(RUN_TRACKER_STORAGE_KEY)).toBeNull();
  });

  it.each(['finished', 'running'])('never assigns an ownerless %s record to whoever signs in', (status) => {
    const state = createTracker(defaultTrackerConfig('free'), T0);
    const raw = status === 'running' ? serializeTracker(state, T0) : serializeFinishedRun(finishTracker(state, T0), T0);
    storage.setItem(RUN_TRACKER_STORAGE_KEY, raw);
    const screen = mount();
    expect(screen.first.resumable).toBe(false);
    expect(screen.first.finishedRun).toBeNull();
    screen.first.resume();
    expect(screen.first.discard()).toBe(false);
    expect(storage.getItem(RUN_TRACKER_STORAGE_KEY)).toBe(raw);
    expect(native.sources).toHaveLength(0);
  });

  it('rejects a delayed discard after sign-out, even if the same account signs in again', () => {
    const run = mount();
    run.first.start('free', null);
    const finished = run.render().finish()!;
    const stale = run.render();
    invalidateAccountScope();
    expect(stale.clearFinished(finished)).toBe(false);
    expect(stale.retain(finished)).toBe(false);
    expect(storage.getItem(RUN_TRACKER_STORAGE_KEY)).not.toBeNull();
  });

  it('ignores Split before lock from either the screen or the recorder, but advances the control cursor', () => {
    const run = mount();
    run.first.start('intervals', null);
    expect(run.render().split()).toBe(false);
    native.sources[0].onControl!({ sequence: 1, timestampMs: T0, action: 'split' });
    expect(run.render().state).toMatchObject({ nativeControlSeq: 1, laps: [], hasGpsLock: false });
    expect(playLapCue).not.toHaveBeenCalled();
    for (let seq = 1; seq <= 3; seq++) native.sources[0].onSample!(sample(seq));
    expect(run.render().state).toMatchObject({ hasGpsLock: true, startedAtMs: T0 + 3000 });
  });
});

describe('useRunTracker native resume wiring', () => {
  it('uses the latest fix with its distance even before the next clock tick', () => {
    const run = mount();
    run.first.start('intervals', 200);
    const last = Date.now() + 12_000;
    for (let seq = 1; seq <= 12; seq++) native.sources[0].onSample!(sample(seq, last - (12 - seq) * 1000));
    expect(run.render().nowMs).toBe(last);
  });

  it('checkpoints represented legacy controls before replaying later controls', () => {
    const run = mount();
    run.first.start('free', null);
    const live = native.sources[0];
    for (let seq = 1; seq <= 12; seq++) live.onSample!(sample(seq));
    live.onControl!({ sequence: 1, timestampMs: T0 + 12_500, action: 'rest' });
    live.onControl!({ sequence: 2, timestampMs: T0 + 14_500, action: 'rest' });
    hooks.unmount();
    const raw = JSON.parse(storage.getItem(RUN_TRACKER_STORAGE_KEY)!);
    delete raw.state.nativeSampleSeq;
    delete raw.state.nativeControlSeq;
    raw.savedAtMs = T0 + 20_000;
    storage.setItem(RUN_TRACKER_STORAGE_KEY, JSON.stringify(raw));

    const back = mount();
    back.first.resume();
    const recover = (native.sources[1].args as SourceCall)[4]!;
    expect(recover([
      { sequence: 1, timestampMs: T0 + 12_500, action: 'rest' },
      { sequence: 2, timestampMs: T0 + 14_500, action: 'rest' },
      { sequence: 3, timestampMs: T0 + 21_000, action: 'rest' },
    ])).toBe(2);
    expect(back.render().state).toMatchObject({ nativeControlSeq: 2, totalPausedMs: 2000 });
    // The real source filters the represented prefix and delivers the later
    // control. The hook retains that pause and its new exact sequence.
    native.sources[1].onControl!({ sequence: 3, timestampMs: T0 + 21_000, action: 'rest' });
    expect(back.render().state).toMatchObject({ nativeControlSeq: 3, pausedAtMs: T0 + 21_000, totalPausedMs: 2000 });
  });

  it('resumes after a tab switch from the cursors of the snapshot flushed on unmount', () => {
    const run = mount();
    run.first.start('free', null);
    const live = native.sources[0];
    for (let seq = 1; seq <= 12; seq++) live.onSample!(sample(seq));
    live.onControl!({ sequence: 1, timestampMs: T0 + 12_500, action: 'split' });
    for (let seq = 13; seq <= 14; seq++) live.onSample!(sample(seq));
    const applied = run.render().state!;
    expect(applied.totalDistanceM).toBeGreaterThan(0);

    // tab switch: listeners detach, native keeps recording
    hooks.unmount();
    expect(live.detach).toHaveBeenCalledTimes(1);
    expect(live.stop).not.toHaveBeenCalled();
    const flushed = restoreTracker(storage.getItem(RUN_TRACKER_STORAGE_KEY), Date.now())!;
    expect(flushed.nativeSampleSeq).toBe(14);
    expect(flushed.nativeControlSeq).toBe(1);
    expect(flushed.totalDistanceM).toBe(applied.totalDistanceM);

    const back = mount();
    expect(back.first.resumable).toBe(true);
    back.first.resume();
    const [runId, resume, cursors, onNativeReset] = native.sources[1].args as SourceCall;
    expect(runId).toBe(applied.runId);
    expect(resume).toBe(true);
    expect(cursors).toEqual({ sample: flushed.nativeSampleSeq, control: flushed.nativeControlSeq });
    expect(onNativeReset).toBeTypeOf('function');

    // cursors carry the resume, so no time cutoff: new samples count (the
    // first re-anchors after the restore gap)
    native.sources[1].onSample!(sample(15));
    native.sources[1].onSample!(sample(16));
    const resumed = back.render().state!;
    expect(resumed.nativeSampleSeq).toBe(16);
    expect(resumed.totalDistanceM).toBeGreaterThan(applied.totalDistanceM);
  });

  it('commits the reset cursors and filters repeated sequences by time', () => {
    const run = mount();
    run.first.start('free', null);
    const live = native.sources[0];
    for (let seq = 1; seq <= 12; seq++) live.onSample!(sample(seq));
    live.onControl!({ sequence: 2, timestampMs: T0 + 12_500, action: 'split' });
    hooks.unmount();
    const flushed = restoreTracker(storage.getItem(RUN_TRACKER_STORAGE_KEY), Date.now())!;

    const back = mount();
    back.first.resume();
    const [, , , onNativeReset] = native.sources[1].args as SourceCall;

    // same file whose sample sequence fell back to 8; controls keep theirs
    onNativeReset!({ sample: 8, control: 2 });
    let state = back.render().state!;
    expect(state.nativeSampleSeq).toBe(8);
    expect(state.nativeControlSeq).toBe(2);

    // 9 and 10 repeat already-applied times; they move the cursor, not the
    // distance
    native.sources[1].onSample!(sample(9, T0 + 10_000));
    native.sources[1].onSample!(sample(10, T0 + 11_000));
    state = back.render().state!;
    expect(state.nativeSampleSeq).toBe(10);
    expect(state.totalDistanceM).toBe(flushed.totalDistanceM);

    // a fresh file resolves with 0 and clears both cursors
    onNativeReset!({ sample: 0, control: 0 });
    state = back.render().state!;
    expect(state.nativeSampleSeq).toBe(0);
    expect(state.nativeControlSeq).toBe(0);
  });

  it('replays an older snapshot without cursors from the start behind a time cutoff', () => {
    const run = mount();
    run.first.start('free', null);
    for (let seq = 1; seq <= 12; seq++) native.sources[0].onSample!(sample(seq));
    hooks.unmount();
    const raw = JSON.parse(storage.getItem(RUN_TRACKER_STORAGE_KEY)!);
    delete raw.state.nativeSampleSeq;
    delete raw.state.nativeControlSeq;
    storage.setItem(RUN_TRACKER_STORAGE_KEY, JSON.stringify(raw));
    const distance = raw.state.totalDistanceM;

    const back = mount();
    back.first.resume();
    expect((native.sources[1].args as SourceCall)[2]).toEqual({ sample: 0, control: 0 });
    for (let seq = 1; seq <= 12; seq++) native.sources[1].onSample!(sample(seq));
    let state = back.render().state!;
    expect(state.totalDistanceM).toBe(distance);
    expect(state.nativeSampleSeq).toBe(12);
    for (let seq = 13; seq <= 14; seq++) native.sources[1].onSample!(sample(seq));
    state = back.render().state!;
    expect(state.totalDistanceM).toBeGreaterThan(distance);
  });
});

describe('useRunTracker GPS errors', () => {
  it('clears a signal error once a fix arrives after it', () => {
    const run = mount();
    run.first.start('free', null);
    const live = native.sources[0];
    live.onSample!(sample(1));

    live.onError!('The GPS signal is temporarily unavailable.', 'LOCATION_UNAVAILABLE');
    expect(run.render().gpsError).toBe('The GPS signal is temporarily unavailable.');
    // a fix from before the error (delivered late) proves nothing
    live.onSample!(sample(2, Date.now() - 5_000));
    expect(run.render().gpsError).toBe('The GPS signal is temporarily unavailable.');
    live.onSample!(sample(3, Date.now() + 1_000));
    expect(run.render().gpsError).toBeNull();
  });

  it('keeps a storage failure in view while samples keep arriving', () => {
    const run = mount();
    run.first.start('free', null);
    const live = native.sources[0];
    // The recorder sends a batch's samples, then the failure to store them.
    live.onSample!(sample(1));
    live.onError!('Run recovery storage failed.', 'PERSISTENCE_FAILED');
    live.onSample!(sample(2, Date.now() + 1_000));
    live.onError!('The GPS signal is temporarily unavailable.', 'LOCATION_UNAVAILABLE');
    live.onSample!(sample(3, Date.now() + 2_000));

    expect(run.render().gpsError).toBe('Run recovery storage failed.');
  });
});

describe('useRunTracker cues', () => {
  it('applies laps replayed after a resume without replaying their cues', () => {
    const away = Date.now() - 300_000;
    const run = mount();
    run.first.start('intervals', 200);
    for (let seq = 1; seq <= 5; seq++) native.sources[0].onSample!(sample(seq, away + seq * 1_000));
    hooks.unmount();

    // The screen comes back minutes later; the recorder kept going.
    const back = mount();
    back.first.resume();
    const resumed = native.sources[1];
    for (let seq = 6; seq <= 60; seq++) resumed.onSample!(sample(seq, away + seq * 1_000));
    resumed.onControl!({ sequence: 1, timestampMs: away + 60_500, action: 'split' });
    for (let seq = 61; seq <= 130; seq++) resumed.onSample!(sample(seq, away + seq * 1_000));

    const replayed = back.render().state!;
    expect(replayed.laps.map((lap) => lap.trigger)).toEqual(['manual', 'auto']);
    expect(playLapCue).not.toHaveBeenCalled();

    // A split taken now still sounds.
    resumed.onControl!({ sequence: 2, timestampMs: Date.now(), action: 'split' });
    expect(back.render().state!.laps).toHaveLength(3);
    expect(playLapCue).toHaveBeenCalledTimes(1);
  });
});

describe('useRunTracker native trace storage, mount parsing, and split return', () => {
  it('reads recovery storage at most once on mount and never touches the trace key', () => {
    const run = mount();
    run.first.start('free', null);
    for (let seq = 1; seq <= 4; seq++) native.sources[0].onSample!(sample(seq));
    hooks.unmount();

    storage.getItem.mockClear();
    const back = mount();
    expect(back.first.resumable).toBe(true);
    expect(storage.getItem).toHaveBeenCalledTimes(1);
    expect(storage.getItem).toHaveBeenCalledWith(RUN_TRACKER_STORAGE_KEY);
  });

  it('skips synchronous SQLite trace writes when native run recording is active', () => {
    const run = mount();
    run.first.start('free', null);
    storage.setItem.mockClear();
    const live = native.sources[0];
    // Feed samples past the 30s trace snapshot throttle.
    for (let seq = 1; seq <= 40; seq++) live.onSample!(sample(seq, T0 + seq * 1_000));
    hooks.unmount();

    const writtenKeys = storage.setItem.mock.calls.map(([key]) => key);
    expect(writtenKeys).toContain(RUN_TRACKER_STORAGE_KEY);
    expect(writtenKeys).not.toContain(RUN_TRACKER_TRACE_STORAGE_KEY);
  });

  it('still persists trace snapshots when native run recording is unavailable', () => {
    native.isNativeIOS.mockReturnValue(false);
    let now = T0;
    let emitSample: ((s: GpsSample) => void) | undefined;
    const customSource = {
      getNowMs: () => now,
      start: (onSample: (s: GpsSample) => void) => { emitSample = onSample; },
      stop: vi.fn(),
    };
    const run = mount();
    run.first.start('free', null, customSource);
    storage.setItem.mockClear();
    for (let seq = 1; seq <= 35; seq++) {
      now = T0 + seq * 1_000;
      emitSample!(sample(seq, now));
    }
    const writtenKeys = storage.setItem.mock.calls.map(([key]) => key);
    expect(writtenKeys).toContain(RUN_TRACKER_TRACE_STORAGE_KEY);
  });

  it('returns true from split() only when a manual split is recorded', () => {
    let now = T0;
    let emitSample: ((s: GpsSample) => void) | undefined;
    const customSource = {
      getNowMs: () => now,
      start: (onSample: (s: GpsSample) => void) => { emitSample = onSample; },
      stop: vi.fn(),
    };

    const run = mount();
    // Not running yet.
    expect(run.first.split()).toBe(false);

    // Free mode ignores manual splits.
    run.first.start('free', null, customSource);
    expect(run.render().split()).toBe(false);
    run.render().discard();

    // Intervals mode records a split, then debounces an immediate second tap.
    run.render().start('intervals', null, customSource);
    for (let seq = 1; seq <= 5; seq++) {
      now = T0 + seq * 1_000;
      emitSample!(sample(seq, now));
    }
    now = T0 + 10_000;
    expect(run.render().split()).toBe(true);
    expect(run.render().state?.laps).toHaveLength(1);
    // Inside 700 ms debounce window.
    now = T0 + 10_200;
    expect(run.render().split()).toBe(false);
    expect(run.render().state?.laps).toHaveLength(1);
    // After debounce window.
    now = T0 + 12_000;
    expect(run.render().split()).toBe(true);
    expect(run.render().state?.laps).toHaveLength(2);
  });
});
