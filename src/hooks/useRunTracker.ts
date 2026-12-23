// React wiring for the run tracker engine: position source lifecycle, 1s UI
// tick, keep-awake, throttled crash-recovery snapshots, and audio cues on
// engine events. The `PositionSource` port is injectable so preview mode
// replays scripted scenarios through identical code — including a
// simulated clock, so a 10× replay still reads as real pace and elapsed time.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RUN_TRACKER_STORAGE_KEY,
  RUN_TRACKER_TRACE_STORAGE_KEY,
  advanceRecordedSample,
  createTracker,
  defaultTrackerConfig,
  finishTracker,
  hasOtherRunInProgress,
  isPaused,
  isWarmingUp,
  legacyNativeControlCursor,
  manualSplit,
  nativeResumePoint,
  ownedRunSnapshot,
  replaceRunSnapshot,
  toggleRest,
  pauseTracker,
  restoreTracker,
  restoreFinishedRun,
  restoreTrackerTrace,
  resumeTracker,
  serializeFinishedRun,
  serializeTracker,
  serializeTrackerTrace,
  withNativeControlSeq,
  type FinishedRun,
  type GpsSample,
  type GpsTracePoint,
  type RunMode,
  type TrackerEvent,
  type TrackerState,
} from '@/lib/runTracker';
import { playLapCue, playSprintEndCue, playSprintStartCue } from '@/lib/runTrackerCues';
import { hasNativeRun, NativeRun, type NativeRunControl } from '@/lib/nativeBridge';
import { createNativeRunSource, type NativeRunCursors } from '@/lib/nativeRunSource';
import { useKeepAwakeWhile } from '@/lib/keepAwake';
import { onAppVisible } from '@/lib/appVisibility';
import { captureAccountScope } from '@/lib/accountScope';
import { useAuthStore } from '@/stores/authStore';

export interface PositionSource {
  // simulated sources compress delivery but report a consistent clock
  getNowMs: () => number;
  start: (
    onSample: (sample: GpsSample) => void,
    // code: the native recorder's error code, when it gives one
    onError: (message: string, code?: string) => void,
    onControl?: (control: NativeRunControl) => void,
  ) => void;
  stop: (discard?: boolean) => void;
  // Native only: re-deliver samples the recorder persisted while the app was
  // suspended (locked screen); dedup makes it idempotent.
  resync?: () => void;
  // Native only: release JS listeners but keep native recording alive (tab
  // switch mid-run), so background samples are preserved for a later resume.
  detach?: () => void;
}

function createUnavailablePositionSource(): PositionSource {
  return {
    getNowMs: () => Date.now(),
    start: (_onSample, onError) => {
      onError('GPS is not available on this device.');
    },
    stop: () => undefined,
  };
}

function createDefaultPositionSource(
  runId: string,
  resume: boolean,
  cursors?: NativeRunCursors,
  onNativeReset?: (cursors: NativeRunCursors) => void,
  recoverLegacyControls?: (controls: NativeRunControl[]) => number,
): PositionSource {
  return hasNativeRun()
    ? createNativeRunSource(runId, resume, cursors, onNativeReset, recoverLegacyControls)
    : createUnavailablePositionSource();
}

// replays relative-time samples at `timeScale`× while getNowMs advances at the
// same compressed rate from the real start moment
export function createSimulatedSource(samples: GpsSample[], timeScale = 10): PositionSource {
  let interval: number | null = null;
  // bases must be valid from creation: the tracker reads getNowMs() for its
  // start timestamp BEFORE the replay starts
  let baseRealMs = Date.now();
  let baseSimMs = Date.now();

  const getNowMs = () => baseSimMs + (Date.now() - baseRealMs) * timeScale;

  return {
    getNowMs,
    start: (onSample) => {
      baseRealMs = Date.now();
      baseSimMs = baseRealMs;
      let cursor = 0;
      interval = window.setInterval(() => {
        const simNow = getNowMs();
        while (cursor < samples.length && baseSimMs + samples[cursor].t <= simNow) {
          const sample = samples[cursor];
          onSample({ ...sample, t: baseSimMs + sample.t });
          cursor += 1;
        }
        if (cursor >= samples.length && interval != null) {
          window.clearInterval(interval);
          interval = null;
        }
      }, 100);
    },
    stop: () => {
      if (interval != null) {
        window.clearInterval(interval);
        interval = null;
      }
    },
  };
}

const SNAPSHOT_THROTTLE_MS = 5000;
// A lap or sprint cue marks what is happening now. Events replayed from the
// native file after a resume (laps run while the screen was closed) still
// count, without a burst of old tones and haptics.
const CUE_MAX_AGE_MS = 10_000;
const TRACE_SNAPSHOT_THROTTLE_MS = 30_000;
const MAX_IN_MEMORY_TRACE_POINTS = 18_000;

export interface UseRunTracker {
  state: TrackerState | null;
  finishedRun: FinishedRun | null;
  nowMs: number;
  gpsError: string | null;
  resumable: boolean;
  resumed: boolean;
  paused: boolean;
  start: (mode: RunMode, autoLapM: number | null, source?: PositionSource) => void;
  resume: (source?: PositionSource) => void;
  split: () => boolean;
  toggleRest: () => void;
  resting: boolean;
  finish: () => FinishedRun | null;
  discard: () => boolean;
  retain: (run: FinishedRun) => boolean;
  clearFinished: (run: FinishedRun) => boolean;
  isCurrent: () => boolean;
}

interface InitialRunStorage {
  finishedRun: FinishedRun | null;
  interruptedId?: string;
  resumed?: boolean;
}

function readInitialRunStorage(ownerId: string): InitialRunStorage {
  const raw = readSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId);
  const now = Date.now();
  const finishedRun = restoreFinishedRun(raw, now);
  return { finishedRun, interruptedId: finishedRun ? undefined : restoreTracker(raw, now)?.runId };
}

function readSnapshot(key: string, ownerId: string): string | null {
  try {
    return ownedRunSnapshot(localStorage.getItem(key), ownerId);
  } catch {
    return null;
  }
}

function writeSnapshot(key: string, ownerId: string, runId: string, value: string | null, verify = false): boolean {
  try {
    const before = localStorage.getItem(key);
    const after = replaceRunSnapshot(before, ownerId, runId, value, Date.now());
    if (after === null) {
      if (before !== null) localStorage.removeItem(key);
    } else if (before !== after || value !== null) localStorage.setItem(key, after);
    return !verify || localStorage.getItem(key) === after;
  } catch {
    return false;
  }
}

/** RunScreen remounts this hook on account changes. Old callbacks also check the live account. */
export function useRunTracker(ownerId: string): UseRunTracker {
  const [scope] = useState(() => captureAccountScope());
  const isCurrent = useCallback(() => Boolean(ownerId) && scope() && useAuthStore.getState().user?.id === ownerId, [ownerId, scope]);
  const [state, setState] = useState<TrackerState | null>(null);
  const [recovery, setRecovery] = useState<InitialRunStorage>(() => readInitialRunStorage(ownerId));
  const { finishedRun, interruptedId, resumed } = recovery;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [gpsError, setGpsError] = useState<string | null>(null);

  const stateRef = useRef<TrackerState | null>(null);
  const sourceRef = useRef<PositionSource | null>(null);
  const lastSnapshotRef = useRef(0);
  const traceRef = useRef<GpsTracePoint[]>([]);
  const lastTraceSnapshotRef = useRef(0);
  // Native resume from a snapshot without cursors: samples at or before this
  // time were already counted, so the full re-drain must skip them.
  const replayCutoffMsRef = useRef<number | null>(null);
  // The error on screen. A signal error ends with the next fix after it; a
  // storage failure (the recorder's PERSISTENCE_FAILED) stays for the run.
  const gpsErrorRef = useRef<{ atMs: number; stays: boolean } | null>(null);

  const applyEvents = useCallback((events: TrackerEvent[], atMs?: number) => {
    const now = sourceRef.current?.getNowMs() ?? Date.now();
    if (atMs != null && now - atMs > CUE_MAX_AGE_MS) return;
    for (const event of events) {
      if (event.type === 'lap_completed') playLapCue();
      else if (event.type === 'sprint_started') playSprintStartCue();
      else if (event.type === 'sprint_completed') playSprintEndCue();
    }
  }, []);

  const commit = useCallback((next: TrackerState, sampleT?: number) => {
    if (!isCurrent()) return;
    stateRef.current = next;
    setState(next);

    const t = sampleT ?? sourceRef.current?.getNowMs() ?? Date.now();
    if (t - lastSnapshotRef.current >= SNAPSHOT_THROTTLE_MS) {
      lastSnapshotRef.current = t;
      writeSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId, next.runId, serializeTracker(next, t));
      // When the native recorder is active, its durable JSONL file already
      // persists every GPS sample on disk, so skip multi-megabyte synchronous
      // SQLite localStorage writes for the 18,000-point in-memory trace.
      if (!hasNativeRun() && t - lastTraceSnapshotRef.current >= TRACE_SNAPSHOT_THROTTLE_MS) {
        lastTraceSnapshotRef.current = t;
        writeSnapshot(RUN_TRACKER_TRACE_STORAGE_KEY, ownerId, next.runId, serializeTrackerTrace(next.runId, t, traceRef.current, ownerId));
      }
    }
  }, [isCurrent, ownerId]);

  const stopSource = useCallback((discard = false) => {
    sourceRef.current?.stop(discard);
    sourceRef.current = null;
  }, []);

  const retain = useCallback((run: FinishedRun) => {
    if (!isCurrent() || run.ownerId !== ownerId) return false;
    setRecovery({ finishedRun: run });
    return writeSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId, run.runId, serializeFinishedRun(run, Date.now()), true);
  }, [isCurrent, ownerId]);

  const finishAt = useCallback((now: number): FinishedRun | null => {
    const current = stateRef.current;
    if (!current || current.status !== 'running' || !isCurrent()) return null;

    const run = finishTracker(current, now, [...traceRef.current]);
    stopSource(false);
    const finished: TrackerState = { ...current, status: 'finished' };
    stateRef.current = finished;
    setState(finished);
    retain(run);
    writeSnapshot(RUN_TRACKER_TRACE_STORAGE_KEY, ownerId, run.runId, null);
    return run;
  }, [stopSource, isCurrent, ownerId, retain]);

  const attachSource = useCallback(
    (source: PositionSource) => {
      sourceRef.current = source;
      gpsErrorRef.current = null;
      setGpsError(null);
      source.start(
        (sample) => {
          const current = stateRef.current;
          if (!current || current.status !== 'running' || !isCurrent()) return;
          const { state: next, events, observation } = advanceRecordedSample(
            current,
            sample,
            replayCutoffMsRef.current,
          );
          if (observation) {
            traceRef.current.push(observation);
            if (traceRef.current.length > MAX_IN_MEMORY_TRACE_POINTS) {
              traceRef.current = traceRef.current.slice(-MAX_IN_MEMORY_TRACE_POINTS);
            }
          }
          commit(next, sample.t);
          applyEvents(events, sample.t);
          const error = gpsErrorRef.current;
          if (error && !error.stays && sample.t > error.atMs) {
            gpsErrorRef.current = null;
            setGpsError(null);
          }
        },
        (message, code) => {
          const stays = code === 'PERSISTENCE_FAILED';
          // a signal error does not hide a storage failure
          if (!stays && gpsErrorRef.current?.stays) return;
          gpsErrorRef.current = { atMs: source.getNowMs(), stays };
          setGpsError(message);
        },
        (control) => {
          const current = stateRef.current;
          if (!current || current.status !== 'running' || !isCurrent()) return;
          if (control.action === 'split' && isWarmingUp(current)) {
            commit(withNativeControlSeq(current, control.sequence), control.timestampMs);
            return;
          }
          if (control.action === 'finish') {
            finishAt(control.timestampMs);
            return;
          }

          const result = control.action === 'split'
            ? manualSplit(current, control.timestampMs)
            : current.config.mode === 'free'
              ? {
                  state: isPaused(current)
                    ? resumeTracker(current, control.timestampMs)
                    : pauseTracker(current, control.timestampMs),
                  events: [],
                }
              : toggleRest(current, control.timestampMs);
          commit(withNativeControlSeq(result.state, control.sequence), control.timestampMs);
          applyEvents(result.events, control.timestampMs);
        },
      );
    },
    [applyEvents, commit, finishAt, isCurrent],
  );

  // Starting the native source replaces its sole on-disk file. If another
  // account has an interrupted run, never replace an active recording.
  const mounted = useRef(true);
  const withRecorder = useCallback((source: PositionSource | undefined, begin: () => void) => {
    if (!mounted.current || !isCurrent()) return;
    if (!source && hasNativeRun()) {
      const unavailable = () => setGpsError('GPS recording is unavailable. Try again.');
      try {
        if (hasOtherRunInProgress(localStorage.getItem(RUN_TRACKER_STORAGE_KEY), ownerId, Date.now())) {
          void NativeRun.getStatus().then((status) => {
            if (!mounted.current || !isCurrent() || stateRef.current) return;
            if (status.recording && status.runId !== interruptedId) unavailable();
            else begin();
          }, unavailable);
          return;
        }
      } catch {
        unavailable();
        return;
      }
    }
    begin();
  }, [isCurrent, interruptedId, ownerId]);

  const start = useCallback(
    (mode: RunMode, autoLapM: number | null, source?: PositionSource) => {
      if (!isCurrent() || interruptedId || finishedRun || stateRef.current) return;
      const now = source?.getNowMs() ?? Date.now();
      const tracker = { ...createTracker(defaultTrackerConfig(mode, autoLapM), now), ownerId };
      const activeSource = source ?? createDefaultPositionSource(tracker.runId, false);
      traceRef.current = [];
      replayCutoffMsRef.current = null;
      stateRef.current = tracker;
      setState(tracker);
      setRecovery({ finishedRun: null });
      lastSnapshotRef.current = now;
      lastTraceSnapshotRef.current = now;
      writeSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId, tracker.runId, serializeTracker(tracker, now));
      attachSource(activeSource);
    },
    [attachSource, finishedRun, interruptedId, isCurrent, ownerId],
  );

  const resume = useCallback(
    (source?: PositionSource) => {
      if (!interruptedId || !isCurrent() || stateRef.current) return;
      // Native kept recording controls while JS was away. Replay against the
      // saved pause state so a lock-screen Resume does not become another
      // Pause, and background GPS recorded during rest remains excluded.
      const nativeRun = hasNativeRun();
      const restored = restoreTracker(readSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId), Date.now(), {
        preservePause: !source && nativeRun,
      });
      if (!restored || restored.runId !== interruptedId || restored.ownerId !== ownerId) {
        setRecovery(readInitialRunStorage(ownerId));
        return;
      }
      traceRef.current = nativeRun
        ? []
        : restoreTrackerTrace(
            readSnapshot(RUN_TRACKER_TRACE_STORAGE_KEY, ownerId),
            restored.runId,
          );
      stateRef.current = restored;
      setState(restored);
      setRecovery({ finishedRun: null, resumed: true });
      const resumePoint = nativeResumePoint(restored);
      replayCutoffMsRef.current = source || !nativeRun ? null : resumePoint.replayCutoffMs;
      const onNativeReset = (cursors: NativeRunCursors) => {
        // The recorder's sequence is behind the saved cursors (a fresh file,
        // or a sequence that fell back after a failed write), so its numbers
        // repeat ones this snapshot already applied. Filter those by time:
        // anything genuinely new is later than the snapshot's last sample.
        replayCutoffMsRef.current = restored.lastSampleMs;
        const current = stateRef.current;
        if (current?.runId === restored.runId && current.status === 'running') {
          commit({ ...current, nativeSampleSeq: cursors.sample, nativeControlSeq: cursors.control });
        }
      };
      const recoverLegacyControls = restored.legacyNativeControls
        ? (controls: NativeRunControl[]) => {
            const cursor = legacyNativeControlCursor(restored.legacyNativeControls!, controls);
            const current = stateRef.current;
            if (current?.runId === restored.runId && current.status === 'running') {
              commit({ ...current, nativeControlSeq: cursor, legacyNativeControls: undefined });
            }
            return cursor;
          }
        : undefined;
      attachSource(source ?? createDefaultPositionSource(
        restored.runId, true, resumePoint.cursors, onNativeReset, recoverLegacyControls,
      ));
    },
    [attachSource, commit, interruptedId, isCurrent, ownerId],
  );

  const split = useCallback((): boolean => {
    const current = stateRef.current;
    const source = sourceRef.current;
    if (!current || !source || isWarmingUp(current) || !isCurrent()) return false;
    const { state: next, events } = manualSplit(current, source.getNowMs());
    if (next === current) return false;
    commit(next);
    applyEvents(events);
    return true;
  }, [applyEvents, commit, isCurrent]);

  const restToggle = useCallback(() => {
    const current = stateRef.current;
    const source = sourceRef.current;
    if (!current || !source) return;
    const now = source.getNowMs();
    const { state: next, events } = current.config.mode === 'free'
      ? {
          state: isPaused(current) ? resumeTracker(current, now) : pauseTracker(current, now),
          events: [],
        }
      : toggleRest(current, now);
    commit(next);
    applyEvents(events);
  }, [applyEvents, commit]);

  const finish = useCallback((): FinishedRun | null => {
    const source = sourceRef.current;
    return finishAt(source?.getNowMs() ?? Date.now());
  }, [finishAt]);

  const clearRun = useCallback((runId: string) => {
    if (!isCurrent() || !writeSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId, runId, null, true)) return false;
    writeSnapshot(RUN_TRACKER_TRACE_STORAGE_KEY, ownerId, runId, null);
    const hadSource = sourceRef.current != null;
    stopSource(true);
    if (!hadSource && hasNativeRun()) {
      // The native recorder is shared. Another run may have replaced its file.
      void NativeRun.getStatus().then((status) => {
        if (isCurrent() && status.runId === runId) return NativeRun.stopRecording({ discard: true });
      }).catch(() => undefined);
    }
    stateRef.current = null;
    traceRef.current = [];
    return true;
  }, [isCurrent, ownerId, stopSource]);

  // Leave the summary on screen for the entire dismissal.
  const clearFinished = useCallback((run: FinishedRun) =>
    run.ownerId === ownerId && finishedRun?.runId === run.runId && clearRun(run.runId), [clearRun, finishedRun, ownerId]);

  const discard = useCallback(() => {
    const id = interruptedId ?? stateRef.current?.runId;
    if (finishedRun || !id || !isCurrent()) return false;
    if (!clearRun(id)) {
      setGpsError('Could not discard this run. Try again.');
      return false;
    }
    setState(null);
    gpsErrorRef.current = null;
    setGpsError(null);
    setRecovery({ finishedRun: null });
    return true;
  }, [clearRun, finishedRun, interruptedId, isCurrent]);

  // 1s UI tick driven by the source clock (compressed in simulation).
  // depends on the boolean, NOT the state object — state changes on every GPS
  // sample and would reset the interval before it ever fires
  const isRunning = state?.status === 'running';
  useEffect(() => {
    if (!isRunning) return;
    const interval = window.setInterval(() => {
      setNowMs(sourceRef.current?.getNowMs() ?? Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isRunning]);

  // Keep the screen awake while tracking via expo-keep-awake (native/src/platform/keepAwake.ts).
  useKeepAwakeWhile(isRunning);

  // Native: re-drain samples the recorder persisted while the app was
  // suspended (locked screen mid-run), which live listeners never received.
  useEffect(() => {
    if (!isRunning) return;
    return onAppVisible(() => sourceRef.current?.resync?.());
  }, [isRunning]);

  // On unmount: if a run is still active (e.g. navigating to another tab), keep
  // native recording alive in the background and only detach JS listeners — a
  // resume re-drains the durable file. Finish/discard stop recording explicitly.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = stateRef.current;
      const source = sourceRef.current;
      if (source?.detach && current && current.status !== 'finished') {
        // Snapshot exactly what was applied, so the resume cursors and the
        // restored distance match and no sample is counted twice.
        const now = source.getNowMs();
        writeSnapshot(RUN_TRACKER_STORAGE_KEY, ownerId, current.runId, serializeTracker(current, now));
        if (!hasNativeRun()) {
          writeSnapshot(RUN_TRACKER_TRACE_STORAGE_KEY, ownerId, current.runId, serializeTrackerTrace(current.runId, now, traceRef.current, ownerId));
        }
        if (isCurrent()) source.detach();
        else source.stop(false);
        sourceRef.current = null;
      } else {
        stopSource();
      }
    };
  }, [stopSource, isCurrent, ownerId]);

  return {
    state,
    finishedRun,
    // A fix can land just before the next UI tick. Never divide its new
    // distance by an older elapsed time, especially just after a split.
    nowMs: Math.max(nowMs, state?.lastSampleMs ?? 0, state?.lastAcceptedMs ?? 0, state?.lapStartMs ?? 0),
    gpsError,
    resumable: Boolean(interruptedId),
    resumed: Boolean(resumed),
    retain,
    isCurrent,
    clearFinished,
    paused: state != null && isPaused(state),
    start: (mode, autoLapM, source) => withRecorder(source, () => start(mode, autoLapM, source)),
    resume: (source) => { if (interruptedId) withRecorder(source, () => resume(source)); },
    split,
    toggleRest: restToggle,
    resting: state != null && (state.config.mode === 'free' ? isPaused(state) : state.lapKind === 'rest'),
    finish,
    discard,
  };
}
